package demo

import (
	"archive/zip"
	"compress/flate"
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/platform/storage"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/store"
)

// submitTimeout 是一次投稿的总时长上限。
//
// 比普通查询宽得多：一个 200 MiB 的包要解压、要算哈希、要逐个写到存储。
// 它不是「慢查询」保护，而是「客户端连不上时不要永远占着 goroutine」的兜底。
const submitTimeout = SubmitTimeout

// SubmitTimeout 是一次投稿的总时长上限。传出去是为了让传输层与领域层
// 用同一个值——两处各写一个 5 分钟，改一处另一处不会跟着变。
const SubmitTimeout = 5 * time.Minute

// maxIdempotencyKeyLen 与 `demos.idempotency_key` 的长度约束一致。
//
// 在领域层先挡，是因为越界到库里只会变成一个 23514——那个错误对客户端毫无意义，
// 而这里可以说清楚「你的幂等键太长了」。
const maxIdempotencyKeyLen = 128

// Service 是作品域的服务。
type Service struct {
	pool  *pgxpool.Pool
	q     *store.Queries
	files storage.Store
	// limits 是解压的四道数值闸，由配置注入（默认值与运行手册一致）；
	// 其中 MaxUncompressed 是安全硬上限，站点值 demo.upload_extracted_mib 只能在其内收紧。
	limits storage.Limits
	// maxPackageBytes 是部署上限（UPLOAD_MAX_PACKAGE_MIB），站点值 demo.upload_package_mib
	// 只能在其内收紧。
	maxPackageBytes int64
	log             *slog.Logger
	// inspectGate 是 package-inspection 的进程内频率/并发闸（#872）。
	inspectGate *inspectGate
}

// New 组装服务。files 与 q 都必须非 nil——投稿没有「降级运行」这一说。
func New(pool *pgxpool.Pool, q *store.Queries, files storage.Store, limits storage.Limits, maxPackageBytes int64, log *slog.Logger) *Service {
	if log == nil {
		log = slog.Default()
	}
	return &Service{pool: pool, q: q, files: files, limits: limits, maxPackageBytes: maxPackageBytes, log: log, inspectGate: newInspectGate()}
}

// staged 是一次投稿在本地暂存出来的东西。
type staged struct {
	// dir 是整个暂存目录（原始包也放这里）。
	dir string
	// contentDir 是**待上传文件**所在的根：zip 是 dir/content，单文件是 dir 本身。
	// 上传时必须用它拼路径，不能用 dir——那是本文件曾经踩过的坑。
	contentDir string
	// files 是相对路径列表（`/` 分隔），与 dir 里的真实文件一一对应。
	files []string
	// entryPath 是入口文件的相对路径。
	entryPath string
	// singleFile 非空表示这是单文件作品（`html` / `svg`）。
	singleFile string
	// format 是「类型允许什么」里用的格式串（见 shapes.go）。
	format string
	// sourcePath 是原始上传包（zip 才有；单文件不额外存一份）。
	// 它会被当成清单里的 `source.zip` 一行，与站内文件走同一条内容寻址。
	sourcePath string
	totalBytes int64
	manifest   string
}

// Submit 处理一次投稿，并在进入域层时读取一次设置、冻结本次请求的上传上限。
//
// 顺序：校验元数据 → 暂存（解压/校验）→ 落库（一个短事务）→ 上传文件 → 完成。
//
// 为什么不是「先上传再落库」：上传需要 slug，而 slug 要等数据库判唯一。
// 为什么不是「落库与上传同一个事务」：上传 200 MiB 可能几十秒，长事务会占住连接、
// 阻塞 vacuum。折中是**先落库再上传，失败就把这一行删掉**——这一行是同一请求里刚建的、
// 从未对外可见（`draft` + `pending`），删它不构成数据丢失。
func (s *Service) Submit(ctx context.Context, in SubmitInput) (SubmitResult, error) {
	if err := in.validate(); err != nil {
		return SubmitResult{}, err
	}
	return s.submit(ctx, in, s.EffectiveUploadLimits(ctx))
}

// SubmitWithLimits 处理一次投稿，使用调用方在请求开始时已冻结的上传上限。
//
// HTTP 入口在读取请求体之前读取一次设置并传入，保证在途请求沿用发起时的单包与解压上限。
func (s *Service) SubmitWithLimits(ctx context.Context, in SubmitInput, uploadLimits UploadLimits) (SubmitResult, error) {
	if err := in.validate(); err != nil {
		return SubmitResult{}, err
	}
	return s.submit(ctx, in, uploadLimits)
}

func (s *Service) submit(ctx context.Context, in SubmitInput, uploadLimits UploadLimits) (SubmitResult, error) {
	var out SubmitResult

	if uploadLimits.MaxPackageBytes > 0 && in.PackageSize > uploadLimits.MaxPackageBytes {
		return out, fmt.Errorf("%w（%d > %d 字节）", ErrPackageTooLarge, in.PackageSize, uploadLimits.MaxPackageBytes)
	}

	// 幂等键：空串与「没给」是一回事（都表示这次调用不要求幂等）。
	in.IdempotencyKey = strings.TrimSpace(in.IdempotencyKey)
	if len([]rune(in.IdempotencyKey)) > maxIdempotencyKeyLen {
		return out, fmt.Errorf("%w：幂等键最长 %d 个字符", ErrInvalidInput, maxIdempotencyKeyLen)
	}
	// 先查重放，且查在解压之前：重放请求不该付出任何一次解压成本——
	// 它本来就不会新建任何东西。
	if in.IdempotencyKey != "" {
		row, err := s.q.FindDemoByIdempotencyKey(ctx, store.FindDemoByIdempotencyKeyParams{
			AuthorID:       int8(in.AuthorID),
			IdempotencyKey: text(in.IdempotencyKey),
		})
		if err == nil {
			return replayOf(row), nil
		}
		if !errors.Is(err, pgx.ErrNoRows) {
			return out, fmt.Errorf("demo: 查幂等键失败: %w", err)
		}
	}
	ctx, cancel := context.WithTimeout(ctx, submitTimeout)
	defer cancel()

	// 外链作品没有字节可交付：不走解压、不落盘，只建一条「有地址的版本」。
	// 它仍要过类型校验——`link` 收的是 `url`，别的类型给地址一样是 400。
	if strings.TrimSpace(in.ExternalURL) != "" {
		return s.submitURL(ctx, in)
	}

	st, cleanup, err := s.stageWithLimits(ctx, in, uploadLimits.Extract)
	if err != nil {
		return out, err
	}
	defer cleanup()

	if err := s.checkFormat(ctx, in.DemoType, st.format); err != nil {
		return out, err
	}

	slug, revID, proposalIDs, replay, err := s.createRow(ctx, in, &st)
	if err != nil {
		return out, err
	}
	if replay != nil {
		// 并发的另一个请求刚刚用同一个 key 落了行：把它那条还回去，
		// 本次不新建、也不上传。
		return *replay, nil
	}
	out.DownloadOnly = IsDownloadOnly(in.DemoType, st.entryPath)
	out.Slug = slug
	out.RevisionNo = 1
	out.ModerationState = "pending"
	out.LifecycleState = "draft"
	out.ModelProposalIDs = proposalIDs

	// 从这里开始，数据库里已经有这一行了。任何失败都要把它清掉。
	if err := s.upload(ctx, revID, st); err != nil {
		s.compensate(ctx, slug, st)
		return SubmitResult{}, err
	}
	return out, nil
}

// submitURL 处理外链作品：校验类型收不收 `url`，然后建一条只有地址的版本。
//
// 与普通投稿共用 createRow（slug 唯一冲突重试、模型声明、分类、幂等键都在里面），
// 只是版本里没有文件清单、事后也没有上传这一步。
func (s *Service) submitURL(ctx context.Context, in SubmitInput) (SubmitResult, error) {
	var out SubmitResult
	if err := s.checkFormat(ctx, in.DemoType, FormatURL); err != nil {
		return out, err
	}
	slug, _, proposalIDs, replay, err := s.createRow(ctx, in, nil)
	if err != nil {
		return out, err
	}
	if replay != nil {
		return *replay, nil
	}
	return SubmitResult{
		Slug:             slug,
		RevisionNo:       1,
		ModerationState:  "pending",
		LifecycleState:   "draft",
		ModelProposalIDs: proposalIDs,
	}, nil
}

// checkFormat 判断「作者声明的类型」收不收「实际传上来的东西」。
//
// 在此之前这两件事互不相干：选「压缩包作品」投一个 .html 也能过，类型只是个
// 标签。判在解压之后、落库之前——格式必须来自真实内容，不能听作者说。
func (s *Service) checkFormat(ctx context.Context, demoType, format string) error {
	row, err := s.q.GetDemoTypeFormats(ctx, demoType)
	if errors.Is(err, pgx.ErrNoRows) {
		return fmt.Errorf("%w: 作品类型不存在：%s", ErrInvalidInput, demoType)
	}
	if err != nil {
		return fmt.Errorf("demo: 读作品类型失败: %w", err)
	}
	for _, f := range row.Formats {
		if f == format {
			return nil
		}
	}
	if len(row.Formats) == 0 {
		return fmt.Errorf("%w: 「%s」这个类型还不收作品文件，请换一个类型", ErrInvalidInput, row.Name)
	}
	return fmt.Errorf("%w: 「%s」不收这种文件（检测到 %s）；它可以收：%s",
		ErrInvalidInput, row.Name, format, strings.Join(row.Formats, "、"))
}

// stage 用服务注入的基准限制暂存（供单测直接验证 stage 的成员/清理行为）。
func (s *Service) stage(ctx context.Context, in SubmitInput) (staged, func(), error) {
	return s.stageWithLimits(ctx, in, s.limits)
}

// stageWithLimits 把上传包变成一份「即将上传的文件清单」。
func (s *Service) stageWithLimits(ctx context.Context, in SubmitInput, limits storage.Limits) (st staged, cleanup func(), err error) {
	dir, err := os.MkdirTemp("", "demo-submit-*")
	if err != nil {
		return st, func() {}, fmt.Errorf("demo: 创建暂存目录失败: %w", err)
	}
	cleanup = func() { _ = os.RemoveAll(dir) }
	// 暂存失败时调用方拿不到可用的包，清理由创建目录的一侧负责。
	defer func() {
		if err != nil {
			cleanup()
		}
	}()
	st.dir = dir

	zr, zipErr := zip.OpenReader(in.PackagePath)
	if zipErr == nil {
		defer func() { _ = zr.Close() }()
		st, err = s.extractZipInto(ctx, limits, dir, &zr.Reader)
		if err != nil {
			return st, cleanup, err
		}
		st.format, st.entryPath, err = classifyZip(st.files, in.EntryPath)
		if err != nil {
			return st, cleanup, err
		}
		if st.entryPath == "" && (in.DemoType != "zip" || st.format != formatZipDownload) {
			return st, cleanup, fmt.Errorf("%w: 网页和 Godot 压缩包须有唯一的根入口或由作者指定入口路径", ErrBadPackage)
		}
		// manifest 按「内容清单」算，不按 zip 字节算：同样的内容换个打包工具
		// 或换台机器的 mtime，zip 哈希就变了，而设计要求它与打包方式无关。
		st.manifest, err = canonicalManifest(st.contentDir, st.files)
		if err != nil {
			return st, cleanup, fmt.Errorf("demo: 计算清单哈希失败: %w", err)
		}
		// 原始包也存一份：解压逻辑以后修好了能就地重修，用户也能下载原件。
		srcCopy := filepath.Join(dir, "source.zip")
		if err := copyFile(in.PackagePath, srcCopy); err != nil {
			return st, cleanup, fmt.Errorf("demo: 保留原始包失败: %w", err)
		}
		st.sourcePath = srcCopy
		st.singleFile = ""
		return st, cleanup, nil
	}

	// 不是 zip：只接受单个 html / svg。按扩展名判断而不是嗅探内容——
	// 单文件作品的类型是用户声明的，嗅探反而会把「.svg 里带 HTML」这种情况判错。
	//
	// 扩展名只能从 PackageName 取：PackagePath 是 `os.CreateTemp` 的随机名，
	// 没有扩展名。（踩过：这里原来读 PackagePath，于是单文件投稿一律 415。）
	// 形态（接不接受、single_file 记什么、入口叫什么）全部由 shapes.go 决定：
	// 这里再推导一遍就是「同一个事实两个出处」，预览那次 404 就是这么来的。
	ext := strings.ToLower(filepath.Ext(in.PackageName))
	if ext == ".zip" {
		return st, cleanup, fmt.Errorf("%w: 无法读取 ZIP 文件", ErrBadPackage)
	}
	if in.EntryPath != "" {
		return st, cleanup, fmt.Errorf("%w: 只有上传 ZIP 时才能选择入口", ErrInvalidInput)
	}
	kind, ok := singleFileKind(ext)
	if !ok {
		return st, cleanup, fmt.Errorf("%w: 只接受 zip 包或单个 .html / .svg 文件", ErrUnsupportedPackage)
	}
	st.singleFile = kind
	st.format = FormatOfSingleFile(kind)
	name := stagedName(in.PackageName)
	st.contentDir = dir
	if err := copyFile(in.PackagePath, filepath.Join(dir, name)); err != nil {
		return st, cleanup, fmt.Errorf("demo: 暂存文件失败: %w", err)
	}
	info, err := os.Stat(filepath.Join(dir, name))
	if err != nil {
		return st, cleanup, fmt.Errorf("demo: 暂存文件失败: %w", err)
	}
	st.files = []string{name}
	st.entryPath = name
	st.totalBytes = info.Size()
	st.manifest, err = canonicalManifest(dir, st.files)
	if err != nil {
		return st, cleanup, fmt.Errorf("demo: 计算清单哈希失败: %w", err)
	}
	return st, cleanup, nil
}

// extractZipInto 把已打开的 ZIP 安全解压到暂存目录并列出成员，供投稿/换包与
// 提交前检查共用：两处必须走同一套安全闸，否则检查通过的包提交时却可能被拒。
func (s *Service) extractZipInto(ctx context.Context, limits storage.Limits, dir string, zr *zip.Reader) (staged, error) {
	st := staged{dir: dir, contentDir: filepath.Join(dir, "content")}
	if err := checkZipMemberPaths(zr.File); err != nil {
		return staged{}, err
	}
	stats, err := storage.ExtractZip(ctx, zr, st.contentDir, limits)
	if err != nil {
		return staged{}, mapExtractError(err, limits)
	}
	st.totalBytes = stats.Uncompressed
	if err := s.collect(st.contentDir, &st); err != nil {
		return staged{}, err
	}
	return st, nil
}

// checkZipMemberPaths 在落盘前按 storage 的同一归一化口径检查成员相对路径长度。
// 超长路径（含单段超过文件系统上限的）先按 422 拒绝，避免解压时才因 OS 错误变成 503。
func checkZipMemberPaths(files []*zip.File) error {
	for _, f := range files {
		rel := archiveMemberRel(f.Name)
		if n := utf8.RuneCountInString(rel); n > maxArchivePathLen {
			return fmt.Errorf("%w: 压缩包成员路径归一化后为 %d 个字符，超过上限 %d", ErrBadPackage, n, maxArchivePathLen)
		}
	}
	return nil
}

// archiveMemberRel 复刻 storage 对普通成员路径的归一化（目录项、隐藏项跳过），
// 只用于解压前的长度预检；真正的安全校验仍由 storage.ExtractZip 负责。
func archiveMemberRel(name string) string {
	raw := strings.ReplaceAll(name, "\\", "/")
	if strings.HasSuffix(raw, "/") {
		return ""
	}
	parts := make([]string, 0, 4)
	for _, seg := range strings.Split(raw, "/") {
		if seg == "" || seg == "." {
			continue
		}
		if strings.HasPrefix(seg, ".") {
			return "" // 隐藏项跳过；`..` 留给 storage 按非法路径拒绝
		}
		parts = append(parts, seg)
	}
	return strings.Join(parts, "/")
}

// collect 列出解压目录下的全部普通文件（相对路径，`/` 分隔）。
func (s *Service) collect(root string, st *staged) error {
	return filepath.WalkDir(root, func(path string, d os.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() {
			return nil
		}
		rel, err := filepath.Rel(root, path)
		if err != nil {
			return err
		}
		rel = filepath.ToSlash(rel)
		if n := utf8.RuneCountInString(rel); n > maxArchivePathLen {
			return fmt.Errorf("%w: 压缩包成员路径归一化后为 %d 个字符，超过上限 %d", ErrBadPackage, n, maxArchivePathLen)
		}
		st.files = append(st.files, rel)
		return nil
	})
}

// createRow 在数据库里建作品与第一版，返回最终 slug。
//
// slug 冲突靠唯一索引 + 重试解决，不「先查再插」：先查后插有 TOCTOU 窗口，
// 两个并发投稿能同时通过检查。这里把 23505 当成「换一个 slug 再试」的信号。
//
// 返回值第四项非 nil 表示：幂等键撞上了另一个并发请求刚落下的行，
// 调用方应当把它直接当成这次提交的结果（200，而不是 201）。
func (s *Service) createRow(ctx context.Context, in SubmitInput, st *staged) (string, int64, []int64, *SubmitResult, error) {
	base := slugify(in.Title)
	// 标题里没有可用 ASCII 时 slugify 返回空（纯中文标题就是这种情况）。
	// 这时不能用光秃秃的 "demo" 当第一版：第二个纯中文标题投稿会撞上它，
	// 之后全部退化成 "demo-xxxx"，反而把最想要的那个名字占了。
	// 所以从第一次尝试起就带后缀。
	needsSuffix := base == ""
	if base == "" {
		base = "demo"
	}

	var lastErr error
	for attempt := 0; attempt < 5; attempt++ {
		slug := base
		if attempt > 0 || needsSuffix {
			suffix, err := randomSuffix(4)
			if err != nil {
				return "", 0, nil, nil, fmt.Errorf("demo: 生成 slug 失败: %w", err)
			}
			slug = base + "-" + suffix
		}
		if len(slug) > maxSlugLen {
			slug = slug[:maxSlugLen]
		}

		var (
			revID       int64
			proposalIDs []int64
		)
		err := s.inTx(ctx, func(tx pgx.Tx) error {
			q := s.q.WithTx(tx)
			d, err := q.CreateDemo(ctx, store.CreateDemoParams{
				Slug:        slug,
				Title:       text(strings.TrimSpace(in.Title)),
				Description: text(strings.TrimSpace(in.Description)),
				AuthorID:    int8(in.AuthorID),
				// 没给 key 时是 NULL：`uq_demos_idempotency_key` 是部分索引
				// （WHERE idempotency_key IS NOT NULL），不给 key 的投稿之间
				// 永远不会互相冲突。
				//
				// 这里是 `text()` 而不是另写一个函数：空串映射成 NULL 的规则
				// 全仓只有这一条，而「空在业务上合法」是调用点的事实，
				// 不该由两个函数体逐字相同的函数来表达。
				IdempotencyKey: text(in.IdempotencyKey),
			})
			if err != nil {
				return err
			}
			// st 为 nil = 外链作品：没有入口文件、没有清单，只有地址。
			var revIDFromCreate int64
			if st == nil {
				urlRev, urlErr := q.CreateURLRevision(ctx, store.CreateURLRevisionParams{
					DemoID:      d.ID,
					Title:       text(strings.TrimSpace(in.Title)),
					Description: text(strings.TrimSpace(in.Description)),
					DemoType:    in.DemoType,
					ExternalUrl: text(strings.TrimSpace(in.ExternalURL)),
					CreatedBy:   int8(in.AuthorID),
				})
				if urlErr != nil {
					return urlErr
				}
				revIDFromCreate = urlRev.ID
			} else {
				rev, revErr := q.CreateRevision(ctx, store.CreateRevisionParams{
					DemoID:       d.ID,
					Title:        text(strings.TrimSpace(in.Title)),
					Description:  text(strings.TrimSpace(in.Description)),
					DemoType:     in.DemoType,
					EntryPath:    text(st.entryPath),
					SingleFile:   text(st.singleFile),
					ManifestHash: text(st.manifest),
					FileCount:    int8(int64(len(st.files))),
					TotalBytes:   int8(st.totalBytes),
					CreatedBy:    int8(in.AuthorID),
				})
				if revErr != nil {
					return revErr
				}
				revIDFromCreate = rev.ID
			}
			revID = revIDFromCreate

			// 模型声明挂在**这一版**上（MODEL-007），端点上报（#445 的 4d）与生成配置
			// （#831）也在这里落库。放在同一事务里：写失败就等于这次投稿失败，不能出现
			// 「作品建好了、声明丢了」或「声明写了、配置丢了」。
			if err := applyModelDeclarations(ctx, q, revID, in.ModelSlugs, in.ModelCalls, in.ModelConfigs, nil, nil); err != nil {
				return err
			}

			// 随投稿提交的未入库模型收录提案（#590）：与作品同事务写入 proposals + proposal_refs。
			ids, err := applyModelProposals(ctx, q, d.ID, slug, 1, in.AuthorID, in.ModelProposals)
			if err != nil {
				return err
			}
			proposalIDs = ids

			// 分类挂在**作品**上，不在这一版上（见 ClassificationSlugs 的注释）。
			// 同一事务：分类写失败就等于这次投稿失败，不能出现「作品建好了、
			// 打了的标签丢了」——作者下次打开编辑页会看到分类是空的。
			picks, err := resolveClassificationSlugs(ctx, q, in.ClassificationSlugs)
			if err != nil {
				return err
			}
			if err := replaceClassifications(ctx, q, d.ID, picks); err != nil {
				return err
			}

			return q.SetCurrentRevision(ctx, store.SetCurrentRevisionParams{
				ID:                d.ID,
				CurrentRevisionID: int8(revID),
			})
		})
		if err == nil {
			return slug, revID, proposalIDs, nil, nil
		}
		// 输入问题原样往上抛：模型声明不合格（resolveModelRefs）也是在这一层
		// 返回的，若继续往下走会被包成「落库失败: …」，作者会以为是我们这边坏了。
		if errors.Is(err, ErrInvalidInput) {
			return "", 0, nil, nil, err
		}
		if isForeignKeyViolation(err) {
			// 走到这里只可能是 demo_type 不存在（其余外键都由服务端自己填）。
			// 这是输入问题不是服务端故障，必须回 400 而不是 503。
			return "", 0, nil, nil, fmt.Errorf("%w: 作品类型不存在", ErrInvalidInput)
		}
		// 幂等键冲突要先于 slug 冲突判定：两者都是 23505，但处理完全相反——
		// slug 冲突是「换个名字再来一次」，幂等键冲突是「这件事已经做过了，
		// 换名字再来一次只会造出第二条重复的作品」。
		if isUniqueViolation(err) && constraintNameOf(err) == "uq_demos_idempotency_key" {
			row, findErr := s.q.FindDemoByIdempotencyKey(ctx, store.FindDemoByIdempotencyKeyParams{
				AuthorID:       int8(in.AuthorID),
				IdempotencyKey: text(in.IdempotencyKey),
			})
			if findErr != nil {
				return "", 0, nil, nil, fmt.Errorf("demo: 幂等键冲突后回查失败: %w", findErr)
			}
			out := replayOf(row)
			return "", 0, nil, &out, nil
		}
		if !isUniqueViolation(err) {
			return "", 0, nil, nil, fmt.Errorf("demo: 落库失败: %w", err)
		}
		lastErr = err
		s.log.Warn("slug 冲突，换一个再试", "slug", slug, "attempt", attempt+1)
	}
	return "", 0, nil, nil, fmt.Errorf("demo: 无法生成唯一 slug: %w", lastErr)
}

// replayOf 把「查到的已有行」翻译成一次提交的结果。
//
// 审核态与生命周期**取当下的值**，不缓存当初回执里的值：重放回答的是
// 「你那次提交对应的是哪条作品」，而那条作品后来可能已经通过、被驳回、被下架。
// 给一个过期快照，客户端会以为「还在待审」。
func replayOf(row store.FindDemoByIdempotencyKeyRow) SubmitResult {
	return SubmitResult{
		Slug:            row.Slug,
		RevisionNo:      int(row.RevNo),
		ModerationState: row.ModerationState,
		LifecycleState:  row.LifecycleState,
		DownloadOnly:    IsDownloadOnly(row.DemoType, row.EntryPath),
		Replayed:        true,
	}
}

// constraintNameOf 取出唯一/外键冲突的约束名。
//
// 幂等键冲突与 slug 冲突都是 23505，只能靠约束名分辨——不看约束名的话，
// 重传同一个 key 会被当成「slug 撞了，换个名字再试」，于是造出第二条作品。
func constraintNameOf(err error) string {
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) {
		return pgErr.ConstraintName
	}
	return ""
}

// upload 把这一版的全部文件写成「内容寻址对象 + 清单行」。
//
// 与旧写法的区别：不再往 `demos/{slug}/r{n}/` 目录里铺文件。
// 那个布局里「文件属于某个版本」是藏在路径里的，两个版本哪怕 99% 相同也共享零字节；
// 现在每个文件先算 sha256，命中 `blobs` 就只加一行清单（零拷贝），
// 没命中才落一份字节。
//
// 顺序：先写 blob 再写清单行。反过来的话，清单行会短暂指向不存在的字节，
// 而这期间恰好有人打开预览就是 404——虽然窗口极窄，但修它不要钱。
//
// 源包也走这条路：多文件作品的 `source.zip` 在清单里是一行普通文件，
// 单文件作品的原件就是 `index.html` / `index.svg` 本身，没有额外的包。
func (s *Service) upload(ctx context.Context, revID int64, st staged) error {
	entries, err := manifestEntries(st)
	if err != nil {
		return err
	}
	return s.writeManifest(ctx, revID, entries)
}

// compensate 清掉「已落库但上传失败」的残留。
//
// 顺序：先删库再删文件。反过来的话，删文件成功、删库失败会留下一个指向空目录的作品；
// 而先删库最坏只是留几个孤儿对象，那些对象没有任何引用，可以靠将来的 GC 扫掉。
func (s *Service) compensate(ctx context.Context, slug string, st staged) {
	// 补偿用独立 context：请求 context 可能已经取消，那正是需要补偿的时候。
	cctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()

	// 先删库：库行是「作品存在」的唯一凭据。库删失败时文件还在，重跑补偿仍能清干净；
	// 反过来（先删文件再删库）一旦删库失败，就留下一条指向空目录的作品——
	// 它对外可见、点进去什么都没有，比孤儿对象难处理得多。
	//
	// 删 demos 一行即可：版本行由 fk_demo_revisions_demo_id76 的 ON DELETE CASCADE
	// 带走（迁移 0006），current_revision_id 是 SET NULL。
	if err := s.inTx(cctx, func(tx pgx.Tx) error {
		q := s.q.WithTx(tx)
		d, err := q.GetDemoBySlug(cctx, slug)
		if err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				// 库行已经不在了（补偿重跑），继续清文件。
				return nil
			}
			return err
		}
		if err := q.DeleteProposalsForDemoCleanup(cctx, int8(d.ID)); err != nil {
			return err
		}
		return q.DeleteDemoForCleanup(cctx, d.ID)
	}); err != nil {
		// 库删失败：不删文件。留着文件，下一次补偿或 GC 还能按 slug 清掉，
		// 而此刻删文件只会把「库里有行、磁盘没文件」做实。
		s.log.Error("补偿删除作品失败，暂不删文件（可重跑补偿）", "slug", slug, "err", err)
		return
	}

	// **不再删对象**。切到内容寻址之后，一份字节可能被多个版本引用
	// （同一份 index.html 被两个版本、甚至两个作品共享），按 slug 删文件会把
	// 别人的作品一起弄坏。补偿只负责把库行清干净；孤儿 blob 交给将来的 GC
	// （按 blobs.last_ref_at 扫），这也是 docs/已知松点.md 里「没有 GC」那条
	// 从「小瑕疵」变成「必须有」的原因。
	s.log.Warn("补偿已删除库行；对象保留给 GC（内容寻址的对象可能被其他版本引用）",
		"slug", slug, "files", len(st.files))
}

// InTx 在同一个事务里跑 fn，供需要跨查询原子性的调用方复用。
//
// 导出它是为了让「审核 / 导入」这类一次要写好几张表的管理动作共用一个事务语义——
// 各自再 Begin 一次，就会在失败时留下半截数据。
func (s *Service) InTx(ctx context.Context, fn func(tx pgx.Tx) error) error {
	return s.inTx(ctx, fn)
}

func (s *Service) inTx(ctx context.Context, fn func(tx pgx.Tx) error) error {
	if s.pool == nil {
		return errors.New("demo: 数据库未配置")
	}
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if err := fn(tx); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

// mapExtractError 把存储层的解压错误翻成领域错误，避免把实现细节漏给用户。
func mapExtractError(err error, lim storage.Limits) error {
	var corrupt flate.CorruptInputError
	switch {
	case errors.Is(err, storage.ErrTooManyMembers):
		// 不把 storage 的哨兵文本和具体计数（10001 > 10000）透给作者；
		// 只说明上限与计数口径，否则作者会以为目录项不占名额。
		return fmt.Errorf("%w: 压缩包成员数超过上限（最多 %d 个，目录项也计入）", ErrBadPackage, lim.MaxMembers)
	case errors.Is(err, storage.ErrTooLarge), errors.Is(err, storage.ErrSuspiciousRatio):
		return fmt.Errorf("%w: %v", ErrBadPackage, err)
	case errors.Is(err, zip.ErrChecksum), errors.Is(err, zip.ErrFormat), errors.Is(err, zip.ErrAlgorithm),
		errors.Is(err, io.ErrUnexpectedEOF), errors.As(err, &corrupt):
		return fmt.Errorf("%w: 无法读取 ZIP 成员", ErrBadPackage)
	case errors.Is(err, storage.ErrUnsafePath), errors.Is(err, storage.ErrEmptyArchive):
		return fmt.Errorf("%w: %v", ErrBadPackage, err)
	default:
		return fmt.Errorf("demo: 解压失败: %w", err)
	}
}

func copyFile(src, dst string) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer func() { _ = in.Close() }()
	out, err := os.Create(dst)
	if err != nil {
		return err
	}
	if _, err := io.Copy(out, in); err != nil {
		_ = out.Close()
		return err
	}
	return out.Close()
}

func randomSuffix(n int) (string, error) {
	b := make([]byte, n)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return hex.EncodeToString(b), nil
}

func isUniqueViolation(err error) bool {
	var pgErr *pgconn.PgError
	return errors.As(err, &pgErr) && pgErr.Code == "23505"
}

// isForeignKeyViolation 判断是不是外键违反（23503）。
//
// 目前唯一来源是 demo_revisions.demo_type → demo_types：调用方传了格式合法但不存在的类型。
// 这是**输入问题**（400），不是服务端故障（503）——不翻的话它会落到
// writeDemoError 的 default 分支，而契约写的是 400「类型未知」。
func isForeignKeyViolation(err error) bool {
	var pgErr *pgconn.PgError
	return errors.As(err, &pgErr) && pgErr.Code == "23503"
}

// text 把字符串包成可空列。空串按 NULL 处理：标题/描述是"内容列"，
// 按 DDL 约定 §7 不允许 DEFAULT ”，空串与 NULL 在语义上必须是同一件事。
func text(s string) pgtype.Text {
	if s == "" {
		return pgtype.Text{}
	}
	return pgtype.Text{String: s, Valid: true}
}

func int8(v int64) pgtype.Int8 {
	return pgtype.Int8{Int64: v, Valid: true}
}

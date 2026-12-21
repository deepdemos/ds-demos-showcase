package demo

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/store"
)

// 更新作品：追加一个新版本，等复审。
//
// # 为什么是「追加版本」而不是「就地改」
//
// `demo_revisions` 上有不可变触发器（`demo_revision_immutable`，迁移 0009）：
// 一旦创建只允许改 `deleted_at`。这不是阻碍，是设计——审核过的内容必须能原样追溯，
// 否则「他改完又改回去了」这种事没人能证明。
//
// # 为什么旧版本继续对外服务
//
// 迁移 0014 把「当前版本」（`current_revision_id`，作者视角）与「对外版本」
// （`published_revision_id`，访客视角）拆成了两条时间轴。更新只动前者并把审核态
// 打回 `pending`；对外版本要等管理员通过才切换（`SetPublishedRevision`）。
// 所以作者改稿期间，作品在作品库、详情页、预览、下载里都还是上一版——不会
// 因为「有人点了保存」就让线上作品消失半小时。
//
// # 为什么不复制文件
//
// 只改标题时新版本的清单是上一版的整表复制（`CopyRevisionFiles`），
// 每行都指向同一批 blob——零字节新增。换文件时只有真正变了的那几个文件会写新 blob。
var (
	// ErrNotEditable 表示作品当前状态不允许编辑（被平台移除）。
	ErrNotEditable = errors.New("demo: 作品当前状态不允许编辑")
)

// UpdateInput 是一次编辑请求。
//
// 与 SubmitInput 的差异只有一个：**上传包可选**。不传就表示「只改文字」。
// 不拆成两个端点（PATCH 元数据 + PUT 文件）是因为它们的校验、鉴权、复审、
// 留痕完全一样，拆开只会让两份代码慢慢长歪。
type UpdateInput struct {
	// AuthorID 是 users.id（与 demos.author_id 同一口径）。
	AuthorID    int64
	Slug        string
	Title       string
	Description string
	// DemoType 只在同时上传了新包时才允许变——类型是内容决定的，
	// 只改文字却把 web 改成 zip，会让下载与预览指着不同的事实。
	DemoType string
	// ExternalURL 是外链作品的新地址（空串表示沿用上一版）。
	//
	// 不传就沿用：编辑外链作品时改个标题不该把链接清空，而 multipart 里
	// 「没传」与「传空」在浏览器侧无法区分——沿用是唯一安全的方向。
	ExternalURL string
	// PackagePath 为空表示只改文字。
	PackagePath string
	PackageName string
	EntryPath   string
	PackageSize int64
	// ModelSlugs 是这一版声明的模型（slug）。
	//
	// 语义是**整体替换**：请求里给了就以它为准（空列表 = 这一版不声明任何模型），
	// 不给也是空列表。不做「没传就沿用上一版」——multipart 里「没传」与「传了空」
	// 在浏览器侧无法区分（空选择不会产生字段），沿用会让作者永远删掉不了一个声明。
	ModelSlugs []string
	// ModelCalls 是端点上报，语义与 SubmitInput.ModelCalls 相同（整体替换）。
	//
	// 改稿时它是「这一版的上报」：没带版本的那些模型会沿用上一版记过的版本
	// （见 applyModelDeclarations 的 carryOver），不会因为改个标题就变回「未固定」。
	ModelCalls []string
	// ModelConfigs 是这一版的生成配置（#831），语义与 SubmitInput.ModelConfigs 相同。
	//
	// 改稿时**未带某模型的配置项**会沿用上一版给该模型记的配置（与 checkpoint 的
	// 带过来策略一致）；带了的按该项整体替换，只写 {"model":"..."} 表示显式清空。
	ModelConfigs []string
	// ModelProposals 是改稿时顺带提出的「收录模型」提案（#590），语义与 SubmitInput.ModelProposals 相同。
	// 不传不会撤回该作品此前已提交的待审提案；重复提交同名模型幂等跳过。
	ModelProposals []string
	// ClassificationSlugs 是这件作品的内容分类（取 classifications.slug）。
	//
	// **注意：它的语义与 ModelSlugs 不同——不传（空）表示「不改」，不是「清空」。**
	//
	// 为什么这里破例：模型声明挂在版本上，每个新版本本来就该是一份完整的声明，
	// 所以「不传 = 这一版不声明」是对的。分类挂在作品上、与版本无关，而
	// multipart 里「没传」与「传了空」在浏览器侧无法区分——若按整体替换处理，
	// 一个还没加分类控件的旧编辑页（或任何只改标题的脚本）都会把作者辛苦打的
	// 分类顺手清空，而作者从页面上看不出这件事发生过。
	//
	// 代价是「清空分类」目前没有路径：要清空，前端得传一个明确的值。
	// 这一条记在 docs/已知松点.md 第 48 条，等真的需要「清空」时再补一个
	// 显式字段（比如 `classificationSlugs=[]` 的语义位），而不是把它塞回这条路径。
	ClassificationSlugs []string
}

// UpdateResult 是编辑成功后的回执。
type UpdateResult struct {
	DownloadOnly    bool
	Slug            string
	RevisionNo      int
	ModerationState string
	LifecycleState  string
	// FilesChanged 表示这一版是否换了文件（false = 只改了文字）。
	FilesChanged bool
	// ModelProposalIDs 是本次随改稿新建的 new_model 提案 id（重复跳过的不在此列）。
	ModelProposalIDs []int64
}

// Update 追加一个新版本。
//
// 顺序：校验 → 读现状 → 鉴权与状态闸 → （有包就暂存并传字节）→ 事务里写版本、
// 清单、当前版本指针、时间线。
//
// 字节在事务**之前**传：内容寻址的写入是幂等的，重复写不会出错；而把 200 MiB
// 塞进事务会占住连接、阻塞 vacuum，失败时回滚的代价也更高。代价是事务失败会留下
// 孤儿 blob——归 GC 管（松点 33）。
func (s *Service) Update(ctx context.Context, in UpdateInput) (UpdateResult, error) {
	return s.UpdateWithLimits(ctx, in, s.EffectiveUploadLimits(ctx))
}

// UpdateWithLimits 使用调用方在请求开始时已冻结的上传上限追加新版本。
func (s *Service) UpdateWithLimits(ctx context.Context, in UpdateInput, uploadLimits UploadLimits) (UpdateResult, error) {
	var out UpdateResult

	if err := validateMeta(in.Title, in.Description, in.DemoType); err != nil {
		return out, err
	}
	if _, err := validateModelProposals(in.ModelProposals); err != nil {
		return out, err
	}
	if uploadLimits.MaxPackageBytes > 0 && in.PackageSize > uploadLimits.MaxPackageBytes {
		return out, fmt.Errorf("%w（%d > %d 字节）", ErrPackageTooLarge, in.PackageSize, uploadLimits.MaxPackageBytes)
	}

	ctx, cancel := context.WithTimeout(ctx, submitTimeout)
	defer cancel()

	cur, err := s.q.GetDemoForEdit(ctx, in.Slug)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return out, ErrNotFound
		}
		return out, fmt.Errorf("demo: 查作品失败: %w", err)
	}
	// 擦除 / 软删的作品对外不存在，对作者也一样：他的行已经拿走了。
	if cur.DeletedAt.Valid || cur.ErasedAt.Valid {
		return out, ErrNotFound
	}
	// 不是作者就当作不存在，不返回 403——403 会说「这个 slug 是存在的」。
	if !cur.AuthorID.Valid || cur.AuthorID.Int64 != in.AuthorID {
		return out, ErrNotFound
	}
	// 被平台移除的作品不允许作者自行改回来：那是一条只有管理员能走的边。
	if cur.LifecycleState == "removed" {
		return out, ErrNotEditable
	}

	hasPackage := in.PackagePath != ""
	if !hasPackage && in.EntryPath != "" {
		return out, fmt.Errorf("%w: 选择入口必须同时上传新包", ErrInvalidInput)
	}
	if !hasPackage && in.DemoType != "" && in.DemoType != cur.DemoType {
		return out, fmt.Errorf("%w: 换作品类型必须同时上传新的作品包", ErrInvalidInput)
	}
	// 没有当前版本就没法「追加」——正常数据不该出现（投稿必定建 r1），
	// 但要给一条能看懂的错，而不是让 NextRevisionNo 从 0 开始造一个 r1。
	if !cur.CurrentRevisionID.Valid || cur.CurrentRevNo <= 0 {
		return out, fmt.Errorf("%w: 作品还没有任何版本，不能更新", ErrInvalidInput)
	}

	// 这一版的内容元数据：有包就用新的，没包就继承当前版本。
	meta := revisionMeta{
		Title:        text(strings.TrimSpace(in.Title)),
		Description:  text(strings.TrimSpace(in.Description)),
		DemoType:     cur.DemoType,
		EntryPath:    text(cur.EntryPath),
		SingleFile:   text(cur.SingleFile),
		ManifestHash: text(cur.ManifestHash),
		FileCount:    pgtype.Int8{Int64: cur.FileCount, Valid: true},
		TotalBytes:   pgtype.Int8{Int64: cur.TotalBytes, Valid: true},
	}

	// 外链地址：请求里给了就用新的，没给就沿用上一版。
	externalURL := strings.TrimSpace(in.ExternalURL)
	if externalURL != "" && (hasPackage || cur.DemoType != "link") {
		return out, fmt.Errorf("%w: 只有外链作品可设置外部地址，不能同时上传文件", ErrInvalidInput)
	}
	if !hasPackage && externalURL == "" {
		externalURL = strings.TrimSpace(cur.ExternalUrl)
	}
	if externalURL != "" {
		if err := validateExternalURL(externalURL); err != nil {
			return out, err
		}
	}

	var files []blobFile
	if hasPackage {
		if in.DemoType != "" {
			meta.DemoType = in.DemoType
		}
		st, cleanup, err := s.stageWithLimits(ctx, SubmitInput{
			EntryPath:   in.EntryPath,
			Title:       in.Title,
			Description: in.Description,
			DemoType:    meta.DemoType,
			PackagePath: in.PackagePath,
			PackageName: in.PackageName,
			PackageSize: in.PackageSize,
		}, uploadLimits.Extract)
		if err != nil {
			return out, err
		}
		defer cleanup()
		if err := s.checkFormat(ctx, meta.DemoType, st.format); err != nil {
			return out, err
		}

		entries, err := manifestEntries(st)
		if err != nil {
			return out, err
		}
		files, err = s.uploadBlobs(ctx, entries)
		if err != nil {
			return out, err
		}

		meta.EntryPath = text(st.entryPath)
		meta.SingleFile = text(st.singleFile)
		meta.ManifestHash = text(st.manifest)
		meta.FileCount = pgtype.Int8{Int64: int64(len(st.files)), Valid: true}
		meta.TotalBytes = pgtype.Int8{Int64: st.totalBytes, Valid: true}
	}

	var (
		revNo       int
		proposalIDs []int64
	)
	err = s.inTx(ctx, func(tx pgx.Tx) error {
		q := s.q.WithTx(tx)

		next, err := q.NextRevisionNo(ctx, cur.ID)
		if err != nil {
			return fmt.Errorf("算版本号失败: %w", err)
		}
		rev, err := q.AppendRevision(ctx, store.AppendRevisionParams{
			DemoID:       cur.ID,
			RevNo:        next,
			Title:        meta.Title,
			Description:  meta.Description,
			DemoType:     meta.DemoType,
			EntryPath:    meta.EntryPath,
			SingleFile:   meta.SingleFile,
			ManifestHash: meta.ManifestHash,
			FileCount:    meta.FileCount,
			TotalBytes:   meta.TotalBytes,
			// 外链作品的地址随版本走；上传作品这里恒为空（NULL）。
			ExternalUrl: text(externalURL),
			CreatedBy:   pgtype.Int8{Int64: in.AuthorID, Valid: true},
		})
		if err != nil {
			if isForeignKeyViolation(err) {
				return fmt.Errorf("%w: 作品类型不存在", ErrInvalidInput)
			}
			return fmt.Errorf("追加版本失败: %w", err)
		}
		revNo = int(rev.RevNo)

		if hasPackage {
			if err := s.writeManifestRows(ctx, q, rev.ID, files); err != nil {
				return err
			}
		} else {
			// 只改文字：新版本的清单是旧清单的整表复制，指向同一批 blob。
			if err := q.CopyRevisionFiles(ctx, store.CopyRevisionFilesParams{
				TargetRevisionID: rev.ID,
				SourceRevisionID: cur.CurrentRevisionID.Int64,
			}); err != nil {
				return fmt.Errorf("复制清单失败: %w", err)
			}
		}

		// 这一版的模型声明整体替换（语义见 UpdateInput.ModelSlugs 的注释）。
		// 新版本本来没有行，所以「替换」就是写入；不需要先删。
		//
		// 版本从上一版带过来：作者只改标题时表单仍会把当前勾选的模型原样提交一遍，
		// 不带过来的话一次改标题就把「1017 版」变回「未固定」（docs/已知松点.md 第 64 条）。
		carryOver, err := revisionCheckpoints(ctx, q, cur.CurrentRevisionID.Int64)
		if err != nil {
			return err
		}
		// 生成配置同理：只改标题的旧客户端不带 modelConfigs，不能因此抹掉上一版的配置。
		carryOverConfigs, err := revisionGenerationConfigs(ctx, q, cur.CurrentRevisionID.Int64)
		if err != nil {
			return err
		}
		if err := applyModelDeclarations(ctx, q, rev.ID, in.ModelSlugs, in.ModelCalls, in.ModelConfigs, carryOver, carryOverConfigs); err != nil {
			return err
		}

		// 改稿顺带的未入库模型收录提案（#590）：同作品同名幂等跳过，不阻断改稿。
		ids, err := applyModelProposals(ctx, q, cur.ID, cur.Slug, revNo, in.AuthorID, in.ModelProposals)
		if err != nil {
			return err
		}
		proposalIDs = ids

		// 分类是作品级的，改它不产生新版本也不动审核态。
		// 只在**传了**的时候替换：不传 = 不改（理由见 UpdateInput.ClassificationSlugs）。
		if len(in.ClassificationSlugs) > 0 {
			picks, err := resolveClassificationSlugs(ctx, q, in.ClassificationSlugs)
			if err != nil {
				return err
			}
			if err := replaceClassifications(ctx, q, cur.ID, picks); err != nil {
				return err
			}
		}

		if err := q.SetCurrentRevisionForEdit(ctx, store.SetCurrentRevisionForEditParams{
			ID:                cur.ID,
			CurrentRevisionID: pgtype.Int8{Int64: rev.ID, Valid: true},
		}); err != nil {
			return fmt.Errorf("切换当前版本失败: %w", err)
		}

		message := fmt.Sprintf("作者提交第 %d 版，等待复审", revNo)
		if !hasPackage {
			message = fmt.Sprintf("作者更新了标题与简介（第 %d 版），等待复审", revNo)
		}
		if err := q.InsertDemoTimeline(ctx, store.InsertDemoTimelineParams{
			DemoID:  cur.ID,
			Kind:    "edit",
			Column3: message,
			ActorID: pgtype.Int8{Int64: in.AuthorID, Valid: true},
		}); err != nil {
			return fmt.Errorf("写时间线失败: %w", err)
		}
		return nil
	})
	if err != nil {
		return UpdateResult{}, err
	}

	return UpdateResult{
		DownloadOnly:     IsDownloadOnly(meta.DemoType, meta.EntryPath.String),
		Slug:             cur.Slug,
		RevisionNo:       revNo,
		ModerationState:  "pending",
		LifecycleState:   cur.LifecycleState,
		FilesChanged:     hasPackage,
		ModelProposalIDs: proposalIDs,
	}, nil
}

// revisionMeta 是新版本要落库的那几列。抽出来只为让「有包 / 没包」两条路
// 在事务外就把值定下来，事务里不再分支。
type revisionMeta struct {
	Title        pgtype.Text
	Description  pgtype.Text
	DemoType     string
	EntryPath    pgtype.Text
	SingleFile   pgtype.Text
	ManifestHash pgtype.Text
	FileCount    pgtype.Int8
	TotalBytes   pgtype.Int8
}

// validateMeta 检查标题与简介。与 SubmitInput.validate 共用同一套口径。
//
// 文本合法性（UTF-8）也必须在这里过一遍：编辑走 PUT，与投稿走的是两条链路，
// 少了这一步的结果是「同一段非法字节，POST 回 400、PUT 回 503」。
func validateMeta(title, description, demoType string) error {
	if err := validateMetaTexts(title, description, demoType, nil); err != nil {
		return err
	}
	title = strings.TrimSpace(title)
	if title == "" {
		return fmt.Errorf("%w: 标题不能为空", ErrInvalidInput)
	}
	if len([]rune(title)) > maxTitleLen {
		return fmt.Errorf("%w: 标题最多 %d 个字符", ErrInvalidInput, maxTitleLen)
	}
	if len([]rune(description)) > maxDescriptionLen {
		return fmt.Errorf("%w: 描述最多 %d 个字符", ErrInvalidInput, maxDescriptionLen)
	}
	return nil
}

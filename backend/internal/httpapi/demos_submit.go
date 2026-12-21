package httpapi

import (
	"context"
	"errors"
	"io"
	"log/slog"
	"math"
	"mime/multipart"
	"net/http"
	"os"
	"strconv"
	"strings"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/api"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/domain/demo"
)

// maxMultipartMemory 是 multipart 解析时放在内存里的上限。
//
// 超出部分 net/http 会落到临时文件，所以设小一点没关系——真正的体积闸在
// MaxBytesReader 与 domain 层，这里只是「别把表单字段也读到内存里」。
const maxMultipartMemory = 8 << 20

// fallbackMaxUploadBytes 只在作品域未注入/未给出部署上限时兜底，与默认部署上限一致。
const fallbackMaxUploadBytes = 200 << 20

// multipartEnvelopeAllowance 是 multipart 边界与表单字段允许占用的额外请求体字节。
// 单包体积仍由 spillToTemp 精确卡在上限；请求体只多给包装开销，否则恰好等于上限的包
// 会因为 boundary 被 MaxBytesReader 提前挡成 413。
const multipartEnvelopeAllowance = 1 << 20

// uploadLimitsFor 在请求开始时一次性读取并冻结本次请求生效的单包与累计解压上限。
// 之后的上传、校验与解压都使用这个快照，不再重读设置；读不到或非法时回退到部署/安全上限。
func (h *Handler) uploadLimitsFor(ctx context.Context) demo.UploadLimits {
	var limits demo.UploadLimits
	if h.demos != nil {
		qctx, cancel := context.WithTimeout(ctx, queryTimeout)
		limits = h.demos.EffectiveUploadLimits(qctx)
		cancel()
	}
	if limits.MaxPackageBytes <= 0 {
		limits.MaxPackageBytes = fallbackMaxUploadBytes
	}
	return limits
}

func multipartBodyLimit(packageLimit int64) int64 {
	if packageLimit > math.MaxInt64-multipartEnvelopeAllowance {
		return math.MaxInt64
	}
	return packageLimit + multipartEnvelopeAllowance
}

// SubmitDemo 处理投稿。
//
// 与其它端点不同，这里的手写成分更多：oapi-codegen 不会为 multipart 生成绑定器，
// 表单字段与文件都得自己读。
func (h *Handler) SubmitDemo(w http.ResponseWriter, r *http.Request, params api.SubmitDemoParams) {
	if h.demos == nil {
		writeError(w, http.StatusServiceUnavailable, api.Unavailable, "服务暂时不可用")
		return
	}

	// 1) 先认人。**在读请求体之前**做鉴权：未登录的请求不该先吃掉 200 MiB 带宽。
	if h.identity == nil {
		writeError(w, http.StatusServiceUnavailable, api.Unavailable, "服务暂时不可用")
		return
	}
	account, err := h.identity.Me(r.Context(), readSessionCookie(r))
	if err != nil {
		h.writeIdentityError(w, err)
		return
	}

	// 2) 体积硬闸：请求开始时一次读取并冻结本次请求的上传上限（单包 + 解压），
	//    后续上传、校验与解压都沿用这个快照；Content-Length 可能缺失或撒谎，这里套硬上限。
	uploadLimits := h.uploadLimitsFor(r.Context())
	maxBytes := uploadLimits.MaxPackageBytes
	r.Body = http.MaxBytesReader(w, r.Body, multipartBodyLimit(maxBytes))

	if err := r.ParseMultipartForm(maxMultipartMemory); err != nil {
		// MaxBytesReader 触发时返回的是 *http.MaxBytesError。
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			writeError(w, http.StatusRequestEntityTooLarge, api.PayloadTooLarge, "作品包超过体积上限")
			return
		}
		writeError(w, http.StatusBadRequest, api.InvalidParam, "请求格式不对（需要 multipart/form-data）")
		return
	}
	defer func() {
		//nolint:errcheck // 清理临时文件失败不该影响响应
		_ = r.MultipartForm.RemoveAll()
	}()

	entryPath, ok := zipEntryField(w, r)
	if !ok {
		return
	}
	title := strings.TrimSpace(r.FormValue("title"))
	description := strings.TrimSpace(r.FormValue("description"))
	demoType := strings.TrimSpace(r.FormValue("demoType"))
	// modelSlugs 是重复字段（多选），且**可以不出现**——空选择在浏览器侧不产生字段。
	// 用 MultipartForm.Value 而不是 FormValue：后者只返回第一个值，
	// 会把「选了三个模型」悄悄变成「只声明了一个」。
	modelIDs := formValues(r, "modelSlugs")
	// modelCalls 也是重复字段，每一项一个 JSON 对象（端点上报，#445 的 4d）。
	// 这里只负责原样取出来：JSON 解码、规范化与校验都在领域层，好让投稿与编辑
	// 走同一条判据（两处各写一遍迟早判得不一致）。
	modelCalls := formValues(r, "modelCalls")
	// modelConfigs 是生成配置（#831），同样是重复字段、每项一个 JSON 对象字符串；
	// 解析与校验统一在领域层，投稿与编辑走同一套判据。
	modelConfigs := formValues(r, "modelConfigs")
	modelProposals := formValues(r, "modelProposals")
	classificationSlugs := formValues(r, "classificationSlugs")

	// 外链作品没有文件，只有一个地址：这两者互斥，由领域层判。
	// 在这里分支是因为「有没有文件」决定了后面要不要落临时文件——外链走那条路
	// 会被 FormFile 直接挡成 400「缺少作品文件」。
	externalURL := strings.TrimSpace(r.FormValue("externalUrl"))

	var (
		file    io.ReadCloser
		header  *multipart.FileHeader
		pkgPath string
		pkgSize int64
	)
	// 有没有文件要单独探一次：externalUrl 存在时也要知道作者是不是两边都给了。
	// FormFile 可以重复调用（multipart 解析结果被缓存），每次给一个新的 reader。
	_, probe, probeErr := r.FormFile("package")
	hasFile := probeErr == nil
	switch {
	case hasFile && externalURL != "":
		writeError(w, http.StatusBadRequest, api.InvalidParam,
			"要么上传作品文件，要么给一个外部地址（只能给一个）")
		return
	case !hasFile && externalURL == "":
		writeError(w, http.StatusBadRequest, api.InvalidParam, "缺少作品文件 package")
		return
	}
	_ = probe

	if externalURL == "" {
		var err error
		file, header, err = r.FormFile("package")
		if err != nil {
			writeError(w, http.StatusBadRequest, api.InvalidParam, "缺少作品文件 package")
			return
		}
		defer func() { _ = file.Close() }()
	}

	// 3) 把上传包落到本机临时文件。domain 需要随机读、多次读，reader 做不到。
	//    边写边数：不信 Content-Length，也不信 multipart 头部声明的长度。
	var pkgName string
	if file != nil {
		var err error
		pkgPath, pkgSize, err = spillToTemp(file, maxBytes)
		if err != nil {
			var tooLarge *spillTooLarge
			if errors.As(err, &tooLarge) {
				writeError(w, http.StatusRequestEntityTooLarge, api.PayloadTooLarge, "作品包超过体积上限")
				return
			}
			slog.Error("save upload failed", "err", err)
			writeError(w, http.StatusInternalServerError, api.Unavailable, "服务暂时不可用")
			return
		}
		defer func() { _ = os.Remove(pkgPath) }()
		// header.Filename 只用来取扩展名；不参与任何路径拼接。
		pkgName = header.Filename
	}
	ctx, cancel := context.WithTimeout(r.Context(), demo.SubmitTimeout)
	defer cancel()

	var idemKey string
	if params.IdempotencyKey != nil {
		idemKey = *params.IdempotencyKey
	}

	res, err := h.demos.SubmitWithLimits(ctx, demo.SubmitInput{
		EntryPath:           entryPath,
		AuthorID:            account.UserID,
		Title:               title,
		Description:         description,
		DemoType:            demoType,
		PackagePath:         pkgPath,
		PackageName:         pkgName,
		ExternalURL:         externalURL,
		PackageSize:         pkgSize,
		ModelSlugs:          modelIDs,
		ModelCalls:          modelCalls,
		ModelConfigs:        modelConfigs,
		ModelProposals:      modelProposals,
		ClassificationSlugs: classificationSlugs,
		IdempotencyKey:      idemKey,
	}, uploadLimits)
	if err != nil {
		h.writeDemoError(w, err)
		return
	}

	// 201 与 200 的回执体一模一样，区别只在「这次是不是新建的」。
	// 脚本靠它判断要不要重新上传、要不要记一条新的提交日志——
	// 把重放也报成 201，等于告诉调用方「我刚才又建了一条重复作品」。
	status := http.StatusCreated
	if res.Replayed {
		status = http.StatusOK
	}
	writeJSON(w, status, api.SubmissionResult{
		DownloadOnly:     &res.DownloadOnly,
		Slug:             res.Slug,
		RevisionNo:       res.RevisionNo,
		ModerationState:  api.SubmissionResultModerationState(res.ModerationState),
		LifecycleState:   api.LifecycleState(res.LifecycleState),
		ModelProposalIds: proposalIDsPtr(res.ModelProposalIDs),
	})
}

// InspectDemoPackage 检查 ZIP 包并返回候选入口与安全文件清单，不创建草稿。
//
// 与投稿共用登录门、冻结上传上限、multipart 解析、临时文件落盘与解压安全校验；
// 唯一区别是它只暂存检查，不落库也不写存储。
func (h *Handler) InspectDemoPackage(w http.ResponseWriter, r *http.Request) {
	if h.demos == nil {
		writeError(w, http.StatusServiceUnavailable, api.Unavailable, "服务暂时不可用")
		return
	}
	if h.identity == nil {
		writeError(w, http.StatusServiceUnavailable, api.Unavailable, "服务暂时不可用")
		return
	}
	// 先认人再读请求体：未登录的请求不该先吃掉 200 MiB 带宽。
	account, err := h.identity.Me(r.Context(), readSessionCookie(r))
	if err != nil {
		h.writeIdentityError(w, err)
		return
	}

	// 频率/并发闸在 uploadLimitsFor、读取请求体、落盘与解压之前（#872）：
	// 超限请求不碰请求体与临时目录；release 覆盖成功、4xx/5xx、解析/解压失败、取消与 panic。
	release, retryAfter, admitted := h.demos.AcquireInspection(account.UserID)
	if !admitted {
		seconds := int(math.Ceil(retryAfter.Seconds()))
		if seconds < 1 {
			seconds = 1
		}
		w.Header().Set("Retry-After", strconv.Itoa(seconds))
		writeError(w, http.StatusTooManyRequests, api.RateLimited, "检查请求太频繁或已有检查在进行，请稍后再试")
		return
	}
	defer release()

	uploadLimits := h.uploadLimitsFor(r.Context())
	maxBytes := uploadLimits.MaxPackageBytes
	r.Body = http.MaxBytesReader(w, r.Body, multipartBodyLimit(maxBytes))
	if err := r.ParseMultipartForm(maxMultipartMemory); err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			writeError(w, http.StatusRequestEntityTooLarge, api.PayloadTooLarge, "作品包超过体积上限")
			return
		}
		writeError(w, http.StatusBadRequest, api.InvalidParam, "请求格式不对（需要 multipart/form-data）")
		return
	}
	defer func() {
		//nolint:errcheck // 清理临时文件失败不该影响响应
		_ = r.MultipartForm.RemoveAll()
	}()

	file, header, err := r.FormFile("package")
	if err != nil {
		writeError(w, http.StatusBadRequest, api.InvalidParam, "缺少作品文件 package")
		return
	}
	defer func() { _ = file.Close() }()

	pkgPath, pkgSize, err := spillToTemp(file, maxBytes)
	if err != nil {
		var tooLarge *spillTooLarge
		if errors.As(err, &tooLarge) {
			writeError(w, http.StatusRequestEntityTooLarge, api.PayloadTooLarge, "作品包超过体积上限")
			return
		}
		slog.Error("save upload failed", "err", err)
		writeError(w, http.StatusServiceUnavailable, api.Unavailable, "服务暂时不可用")
		return
	}
	defer func() { _ = os.Remove(pkgPath) }()

	ctx, cancel := context.WithTimeout(r.Context(), demo.SubmitTimeout)
	defer cancel()
	res, err := h.demos.InspectPackage(ctx, demo.InspectInput{
		PackagePath: pkgPath,
		PackageName: header.Filename,
		PackageSize: pkgSize,
	}, uploadLimits)
	if err != nil {
		h.writeDemoError(w, err)
		return
	}

	var entry *string
	if res.EntryPath != "" {
		entry = &res.EntryPath
	}
	files := make([]api.DemoFile, 0, len(res.Files))
	for _, f := range res.Files {
		files = append(files, api.DemoFile{Path: f.Path, Size: f.Size, Mime: f.Mime})
	}
	candidates := res.Candidates
	if candidates == nil {
		candidates = []string{}
	}
	writeJSON(w, http.StatusOK, api.PackageInspection{
		Format:     api.PackageInspectionFormat(res.Format),
		EntryPath:  entry,
		Candidates: candidates,
		FileCount:  res.FileCount,
		TotalBytes: res.TotalBytes,
		Files:      files,
	})
}

// entryPath 只能选一个。FormValue 会静默采用同名字段的第一个值。
func zipEntryField(w http.ResponseWriter, r *http.Request) (string, bool) {
	if len(r.MultipartForm.Value["entryPath"]) > 1 {
		writeError(w, http.StatusBadRequest, api.InvalidParam, "只能指定一个 ZIP 入口")
		return "", false
	}
	return r.PostFormValue("entryPath"), true
}

func proposalIDsPtr(ids []int64) *[]int {
	if len(ids) == 0 {
		return nil
	}
	out := make([]int, len(ids))
	for i, id := range ids {
		out[i] = int(id)
	}
	return &out
}

// spillToTemp 把上传内容写进临时文件，返回路径与字节数。
//
// 用临时文件而不是内存：200 MiB 读进内存就是 200 MiB 常驻，几个并发就 OOM。
func spillToTemp(src io.Reader, limit int64) (string, int64, error) {
	f, err := os.CreateTemp("", "demo-upload-*")
	if err != nil {
		return "", 0, err
	}
	path := f.Name()

	// 多读一个字节：读到 1 说明超限，此时内容已经写出去 limit 个字节，直接放弃。
	n, copyErr := io.Copy(f, io.LimitReader(src, limit+1))
	closeErr := f.Close()
	if copyErr != nil {
		_ = os.Remove(path)
		return "", 0, copyErr
	}
	if closeErr != nil {
		_ = os.Remove(path)
		return "", 0, closeErr
	}
	if n > limit {
		_ = os.Remove(path)
		return "", 0, &spillTooLarge{limit: limit}
	}
	return path, n, nil
}

type spillTooLarge struct{ limit int64 }

func (e *spillTooLarge) Error() string { return "作品包超过体积上限" }

// writeDemoError 把领域错误映射成状态码。
func (h *Handler) writeDemoError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, demo.ErrInvalidInput):
		writeError(w, http.StatusBadRequest, api.InvalidParam, messageOf(err))
	case errors.Is(err, demo.ErrPackageTooLarge):
		writeError(w, http.StatusRequestEntityTooLarge, api.PayloadTooLarge, messageOf(err))
	case errors.Is(err, demo.ErrUnsupportedPackage):
		writeError(w, http.StatusUnsupportedMediaType, api.InvalidParam, messageOf(err))
	case errors.Is(err, demo.ErrBadPackage):
		writeError(w, http.StatusUnprocessableEntity, api.InvalidParam, messageOf(err))
	case errors.Is(err, demo.ErrNotFound):
		writeError(w, http.StatusNotFound, api.NotFound, messageOf(err))
	case errors.Is(err, demo.ErrNotEditable):
		// 409 而不是 403：作品的归属没问题，是**状态**不允许改。
		// 「被平台移除后作者不能自行改回」是一条只有管理员能走的边，
		// 说清是状态问题，作者才知道该去申诉而不是重试。
		writeError(w, http.StatusConflict, api.Conflict, messageOf(err))
	case errors.Is(err, demo.ErrLifecycleConflict):
		// 409：归属没问题，是作品当前状态不接受这个动作（已经下架、本来没删……）。
		writeError(w, http.StatusConflict, api.Conflict, messageOf(err))
	case errors.Is(err, demo.ErrRestoreWindowClosed):
		// 409 + 专用码：用户需要知道「不是权限问题，是来晚了」。
		writeError(w, http.StatusConflict, api.RestoreWindowClosed, messageOf(err))
	case errors.Is(err, demo.ErrDerivativePurged):
		// 与「窗口过了」分开：这是系统提前清掉了文件，用户无过错。
		writeError(w, http.StatusConflict, api.DerivativePurged, messageOf(err))
	case errors.Is(err, demo.ErrRevisionNotFound):
		// 404：这个作品没有这个版本号，或者那一版已经擦掉了。
		// 不区分两者——擦除过的版本对外就是不存在，区分会透出「这里曾经有过一版」。
		writeError(w, http.StatusNotFound, api.NotFound, messageOf(err))
	default:
		slog.Error("submit demo failed", "err", err)
		writeError(w, http.StatusServiceUnavailable, api.Unavailable, "服务暂时不可用")
	}
}

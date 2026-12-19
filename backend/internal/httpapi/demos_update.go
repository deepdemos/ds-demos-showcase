package httpapi

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"os"
	"strings"

	"github.com/jackc/pgx/v5"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/api"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/domain/demo"
)

// UpdateDemo 处理「更新作品」。
//
// 与投稿共用同一套 multipart 手写解析（oapi-codegen 不为 multipart 生成绑定器），
// 差别只有一处：`package` 是**可选**的，不传表示只改标题与简介。
func (h *Handler) UpdateDemo(w http.ResponseWriter, r *http.Request, slug string) {
	if h.demos == nil || h.identity == nil {
		writeError(w, http.StatusServiceUnavailable, api.Unavailable, "服务暂时不可用")
		return
	}

	// 先认人再读请求体：未登录的请求不该先吃掉 200 MiB 带宽。
	account, err := h.identity.Me(r.Context(), readSessionCookie(r))
	if err != nil {
		h.writeIdentityError(w, err)
		return
	}

	// 未结申诉期间先挡住写操作（#463 / 生命周期设计 §6.6）。放在读请求体之前：
	// 注定 409 的请求没必要先吃 200 MiB。
	if h.queries != nil {
		ctx, cancel := context.WithTimeout(r.Context(), queryTimeout)
		_, appealErr := h.queries.GetPendingAppealBySlug(ctx, slug)
		cancel()
		if appealErr == nil {
			writeError(w, http.StatusConflict, api.AppealPending, "作品有未结申诉，等处理结束再来；现在不能修改")
			return
		}
		if !errors.Is(appealErr, pgx.ErrNoRows) {
			unavailable(w, appealErr)
			return
		}
	}

	// 按申诉预检之后、读请求体之前一次读取并冻结本次请求的上传上限；
	// 后续上传、校验与解压都沿用这个快照。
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

	entryPath, ok := zipEntryField(w, r)
	if !ok {
		return
	}
	in := demo.UpdateInput{
		EntryPath:   entryPath,
		ExternalURL: strings.TrimSpace(r.FormValue("externalUrl")),
		AuthorID:    account.UserID,
		Slug:        slug,
		Title:       strings.TrimSpace(r.FormValue("title")),
		Description: strings.TrimSpace(r.FormValue("description")),
		DemoType:    strings.TrimSpace(r.FormValue("demoType")),
		// 语义是整体替换（见 UpdateInput.ModelSlugs 的注释）：
		// 表单里没带 modelSlugs 就等于「这一版不声明任何模型」。
		ModelSlugs: formValues(r, "modelSlugs"),
		// 端点上报同样是整体替换（#445 的 4d），校验与投稿共用领域层那一处。
		ModelCalls: formValues(r, "modelCalls"),
		// 生成配置（#831）：未带某模型的配置项时领域层从上一版带过来，显式给了则整体覆盖。
		ModelConfigs:        formValues(r, "modelConfigs"),
		ModelProposals:      formValues(r, "modelProposals"),
		ClassificationSlugs: formValues(r, "classificationSlugs"),
	}

	// package 可选：http.ErrMissingFile 表示这次只改文字。
	file, header, err := r.FormFile("package")
	switch {
	case err == nil:
		defer func() { _ = file.Close() }()
		pkgPath, pkgSize, spillErr := spillToTemp(file, maxBytes)
		if spillErr != nil {
			var tooLarge *spillTooLarge
			if errors.As(spillErr, &tooLarge) {
				writeError(w, http.StatusRequestEntityTooLarge, api.PayloadTooLarge, "作品包超过体积上限")
				return
			}
			slog.Error("save upload failed", "err", spillErr)
			writeError(w, http.StatusInternalServerError, api.Unavailable, "服务暂时不可用")
			return
		}
		defer func() { _ = os.Remove(pkgPath) }()
		in.PackagePath = pkgPath
		in.PackageName = header.Filename
		in.PackageSize = pkgSize
	case errors.Is(err, http.ErrMissingFile):
		// 只改文字。
	default:
		// 文件字段存在但读不出来（超限、multipart 坏了）。
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			writeError(w, http.StatusRequestEntityTooLarge, api.PayloadTooLarge, "作品包超过体积上限")
			return
		}
		writeError(w, http.StatusBadRequest, api.InvalidParam, "作品文件读取失败")
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), demo.SubmitTimeout)
	defer cancel()

	res, err := h.demos.UpdateWithLimits(ctx, in, uploadLimits)
	if err != nil {
		h.writeDemoError(w, err)
		return
	}

	writeJSON(w, http.StatusOK, api.SubmissionResult{
		DownloadOnly:     &res.DownloadOnly,
		Slug:             res.Slug,
		RevisionNo:       res.RevisionNo,
		ModerationState:  api.SubmissionResultModerationState(res.ModerationState),
		LifecycleState:   api.LifecycleState(res.LifecycleState),
		ModelProposalIds: proposalIDsPtr(res.ModelProposalIDs),
	})
}

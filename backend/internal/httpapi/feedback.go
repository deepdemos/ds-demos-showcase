package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/api"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/domain/demo"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/store"
)

// 站内反馈（#522）：提交只要求登录；管理端看得见 open 的队列；
// 裁决复用统一入口 POST /api/v1/admin/reviews/{kind}/{id}（kind=feedback，见 reviews_unified.go）。
//
// 为什么不复用 demo_appeals：申诉有目标作品、通过后要恢复作品；反馈没有对象，
// 唯一产物是一条通知回执。两件事的字段与状态机都不同，塞一张表只会塞出可选列。

const (
	// 与契约（FeedbackSubmission）和 feedbacks 表的 CHECK 同一组数字。
	feedbackBodyMin = 10
	feedbackBodyMax = 2000

	feedbackPageSizeDefault = 20
	feedbackPageSizeMax     = 100
)

// feedbackObjectType 是通知对象类型键（notifications.object_type 的 CHECK 允许小写段）。
const feedbackObjectType = "feedback"

// feedbackNotificationObject 是裁决回执挂的对象：键是反馈编号的十进制串，
// 标题是快照——feedback 行被清理后通知仍能显示（NTF-007）。
func feedbackNotificationObject(id int64) notificationObject {
	key := strconv.FormatInt(id, 10)
	return notificationObject{Type: feedbackObjectType, Key: key, Title: "反馈 #" + key}
}

// SubmitFeedback 对应 POST /api/v1/feedback。
//
// 只要求登录：反馈的全部价值是「普通用户不用 GitHub 也能把话说出来」，
// 加一道权限键等于把它关掉（#522「提交只要求登录，不设权限键」）。
func (h *Handler) SubmitFeedback(w http.ResponseWriter, r *http.Request) {
	if h.queries == nil || h.pool == nil {
		writeError(w, http.StatusServiceUnavailable, api.Unavailable, "服务暂时不可用")
		return
	}
	account, ctx, cancel, ok := h.requireAccount(w, r)
	if !ok {
		return
	}
	defer cancel()

	var body api.FeedbackSubmission
	if err := decodeJSON(w, r, &body); err != nil {
		writeError(w, http.StatusBadRequest, api.InvalidParam, "请求体不是合法的 JSON")
		return
	}
	text := strings.TrimSpace(body.Body)
	if n := len([]rune(text)); n < feedbackBodyMin || n > feedbackBodyMax {
		writeError(w, http.StatusBadRequest, api.InvalidParam, "反馈正文需要 10–2000 个字符")
		return
	}

	tx, err := h.pool.Begin(ctx)
	if err != nil {
		unavailable(w, err)
		return
	}
	defer func() { _ = tx.Rollback(ctx) }()
	q := h.queries.WithTx(tx)
	if _, err = q.LockFeedbackAccount(ctx, account.ID); err != nil {
		unavailable(w, err)
		return
	}
	reached, err := q.FeedbackQuotaReached(ctx, account.ID)
	if err != nil {
		unavailable(w, err)
		return
	}
	if reached {
		writeError(w, http.StatusTooManyRequests, api.RateLimited, "反馈提交已达上限，每小时最多 5 条，24 小时内最多 20 条，请稍后再试")
		return
	}
	row, err := q.CreateFeedback(ctx, store.CreateFeedbackParams{
		AccountID: account.ID,
		Body:      text,
	})
	if err != nil {
		unavailable(w, err)
		return
	}
	if err := tx.Commit(ctx); err != nil {
		unavailable(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, api.FeedbackReceipt{
		Id:        int(row.ID),
		Status:    api.FeedbackReceiptStatusOpen,
		CreatedAt: row.CreatedAt.Time,
	})
}

// ListAdminFeedback 对应 GET /api/v1/admin/feedback。
//
// 默认只出 open：管理端的第一屏是待办队列，不是历史归档。
func (h *Handler) ListAdminFeedback(w http.ResponseWriter, r *http.Request, params api.ListAdminFeedbackParams) {
	if h.queries == nil {
		writeError(w, http.StatusServiceUnavailable, api.Unavailable, "服务暂时不可用")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), queryTimeout)
	defer cancel()

	if _, ok := h.requireActorPermission(ctx, w, r, demo.PermFeedbackReview, "没有反馈处理权限"); !ok {
		return
	}

	page := 1
	if params.Page != nil {
		page = *params.Page
	}
	pageSize := feedbackPageSizeDefault
	if params.PageSize != nil {
		pageSize = *params.PageSize
	}
	if page < 1 || pageSize < 1 || pageSize > feedbackPageSizeMax {
		writeError(w, http.StatusBadRequest, api.InvalidParam, "page 必须 ≥ 1，pageSize 必须在 1–100")
		return
	}
	status := string(api.AdminFeedbackStatusOpen)
	if params.Status != nil {
		status = string(*params.Status)
	}
	switch api.AdminFeedbackStatus(status) {
	case api.AdminFeedbackStatusOpen, api.AdminFeedbackStatusResolved, api.AdminFeedbackStatusDismissed:
	default:
		writeError(w, http.StatusBadRequest, api.InvalidParam, "status 只能是 open / resolved / dismissed")
		return
	}

	total, err := h.queries.CountAdminFeedbacks(ctx, status)
	if err != nil {
		unavailable(w, err)
		return
	}
	rows, err := h.queries.ListAdminFeedbacks(ctx, store.ListAdminFeedbacksParams{
		Status: status, RowLimit: int32(pageSize), RowOffset: int32((page - 1) * pageSize),
	})
	if err != nil {
		unavailable(w, err)
		return
	}

	items := make([]api.AdminFeedback, 0, len(rows))
	for _, row := range rows {
		item := api.AdminFeedback{
			Id:         int(row.ID),
			Body:       row.Body,
			Status:     api.AdminFeedbackStatus(row.Status),
			AuthorName: row.AuthorName,
			CreatedAt:  row.CreatedAt.Time,
		}
		if row.HandledAt.Valid {
			at := row.HandledAt.Time
			item.HandledAt = &at
		}
		if row.HandlerName != "" {
			name := row.HandlerName
			item.HandledByName = &name
		}
		items = append(items, item)
	}
	writeJSON(w, http.StatusOK, api.AdminFeedbackList{
		Items: items, Total: int(total), Page: page, PageSize: pageSize,
	})
}

// reviewFeedback 是统一入口里 kind=feedback 的分支（reviews_unified.go 调用）。
//
// 一个事务里做完三件事：落状态、写审计；通知在提交之后（失败只记日志，
// 与申诉/提案同一处置——通知是附加动作，不能反向改变裁决结果）。
func (h *Handler) reviewFeedback(w http.ResponseWriter, r *http.Request, id string) {
	if h.queries == nil || h.pool == nil {
		writeError(w, http.StatusServiceUnavailable, api.Unavailable, "服务暂时不可用")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), queryTimeout)
	defer cancel()

	feedbackID, err := strconv.ParseInt(id, 10, 64)
	if err != nil || feedbackID < 1 {
		writeError(w, http.StatusBadRequest, api.InvalidParam, "feedback 的 id 必须是正整数")
		return
	}

	authActor, ok := h.requireActorPermission(ctx, w, r, demo.PermFeedbackReview, "没有反馈处理权限")
	if !ok {
		return
	}
	actor := demoActorOf(authActor)

	var body api.ReviewDecision
	if err := decodeJSON(w, r, &body); err != nil {
		writeError(w, http.StatusBadRequest, api.InvalidParam, "请求体不是合法的 JSON")
		return
	}

	var afterStatus, notifyKind string
	switch api.ReviewDecisionDecision(body.Decision) {
	case api.ReviewDecisionDecisionResolve:
		afterStatus, notifyKind = "resolved", "feedback.resolved"
	case api.ReviewDecisionDecisionDismiss:
		afterStatus, notifyKind = "dismissed", "feedback.dismissed"
	default:
		writeError(w, http.StatusBadRequest, api.InvalidParam,
			"feedback 的 decision 只能是 resolve 或 dismiss")
		return
	}

	reason := ""
	if body.Reason != nil {
		reason = strings.TrimSpace(*body.Reason)
	}
	if len([]rune(reason)) > 500 {
		writeError(w, http.StatusUnprocessableEntity, api.InvalidParam, "裁决说明最多 500 个字符")
		return
	}

	row, err := h.queries.GetFeedbackForReview(ctx, feedbackID)
	if errors.Is(err, pgx.ErrNoRows) {
		writeError(w, http.StatusNotFound, api.NotFound, "反馈不存在")
		return
	}
	if err != nil {
		unavailable(w, err)
		return
	}
	if row.Status != "open" {
		writeError(w, http.StatusConflict, api.Conflict, "反馈已经处理过了")
		return
	}

	tx, err := h.pool.Begin(ctx)
	if err != nil {
		unavailable(w, err)
		return
	}
	defer func() { _ = tx.Rollback(ctx) }()
	q := h.queries.WithTx(tx)

	if _, err := q.DecideFeedback(ctx, store.DecideFeedbackParams{
		Status:    afterStatus,
		HandledBy: pgtype.Int8{Int64: actor.UserID, Valid: actor.UserID != 0},
		ID:        feedbackID,
	}); errors.Is(err, pgx.ErrNoRows) {
		writeError(w, http.StatusConflict, api.Conflict, "反馈已经处理过了")
		return
	} else if err != nil {
		unavailable(w, err)
		return
	}

	before, _ := json.Marshal(map[string]string{"status": "open"})
	after, _ := json.Marshal(map[string]string{"status": afterStatus})
	if err := q.InsertAuditLog(ctx, store.InsertAuditLogParams{
		ActorID:    pgtype.Int8{Int64: actor.AccountID, Valid: actor.AccountID != 0},
		ActorRole:  actor.Role,
		Action:     "review",
		EntityType: "feedback",
		EntityID:   feedbackID,
		Before:     before,
		After:      after,
		Reason:     reason,
	}); err != nil {
		unavailable(w, err)
		return
	}
	if err := tx.Commit(ctx); err != nil {
		unavailable(w, err)
		return
	}

	// 回执给提交人：操作者本人就是提交人时跳过（NTF-004，与作品通知同一口径）。
	if row.AccountID != actor.AccountID {
		h.notifyObject(ctx, row.AccountID, notifyKind, feedbackNotificationObject(feedbackID),
			map[string]string{"reason": reason})
	}

	kind := api.ReviewResultKindFeedback
	writeJSON(w, http.StatusOK, api.ReviewResult{
		Slug:            id,
		ModerationState: api.ReviewResultModerationState(afterStatus),
		Kind:            &kind,
	})
}

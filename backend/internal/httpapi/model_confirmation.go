package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"unicode/utf8"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/api"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/domain/demo"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/domain/identity"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/store"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
)

var (
	errModelNotCandidate = errors.New("模型不能执行候选确认")
	errUpstreamNotFound  = errors.New("上游目录里找不到该条目")
	errUpstreamClaimed   = errors.New("该上游条目已被其他模型认领")
)

func (h *Handler) authorizeCandidateConfirmation(w http.ResponseWriter, r *http.Request) (demo.Actor, bool) {
	actor, err := h.requirePermission(r.Context(), r, permModelGovern)
	if err == nil {
		return actor, true
	}
	if errors.Is(err, identity.ErrAccountRestricted) {
		writeError(w, http.StatusForbidden, api.Forbidden, messageOf(err))
	} else {
		h.writePermissionError(w, err, permModelGovern)
	}
	return demo.Actor{}, false
}

func (h *Handler) ListModelCandidateSuggestions(w http.ResponseWriter, r *http.Request, slug string) {
	if _, ok := h.authorizeCandidateConfirmation(w, r); !ok {
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), queryTimeout)
	defer cancel()

	candidate, err := h.queries.GetModelBySlug(ctx, slug)
	if err != nil {
		writeCandidateConfirmationError(w, err)
		return
	}
	if candidate.Status != string(api.ModelStatusCandidate) || candidate.Resolution != "exact" {
		writeCandidateConfirmationError(w, errModelNotCandidate)
		return
	}

	rows, err := h.queries.ListModelCandidateSuggestions(ctx, store.ListModelCandidateSuggestionsParams{
		CatalogSource: catalogSource,
		RowLimit:      upstreamSearchLimit,
		ModelName:     candidate.Name,
	})
	if err != nil {
		unavailable(w, err)
		return
	}
	items := make([]api.ModelCandidateSuggestion, 0, len(rows))
	for _, row := range rows {
		items = append(items, api.ModelCandidateSuggestion{
			Ref: api.ModelCandidateUpstreamRef{
				Source:     row.Source,
				ProviderId: row.ProviderID,
				ExternalId: row.ExternalID,
			},
			Name:         row.Name,
			ProviderName: row.ProviderName,
			Official:     row.Official,
			OwnerSlug:    strPtrOf(row.OwnerSlug),
		})
	}
	writeJSON(w, http.StatusOK, api.ModelCandidateSuggestionList{Items: items})
}

func (h *Handler) ConfirmModelCandidate(w http.ResponseWriter, r *http.Request, slug string) {
	if h.pool == nil {
		unavailable(w, errNotWired)
		return
	}
	actor, ok := h.authorizeCandidateConfirmation(w, r)
	if !ok {
		return
	}
	var body *api.ModelCandidateConfirmation
	if err := decodeJSON(w, r, &body); err != nil || body == nil {
		writeError(w, http.StatusBadRequest, api.InvalidParam, "请求体必须是 JSON 对象")
		return
	}
	if ref := body.Upstream; ref != nil &&
		(ref.Source != catalogSource || !validCandidateUpstreamID(ref.ProviderId, 128) ||
			!validCandidateUpstreamID(ref.ExternalId, 256)) {
		writeError(w, http.StatusBadRequest, api.InvalidParam, "上游目录、发布方或条目标识无效")
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), queryTimeout)
	defer cancel()
	err := h.confirmModelCandidate(ctx, actor, slug, body.Upstream)
	if errors.Is(err, errUpstreamClaimed) {
		// 事务已经归还连接，回查并发胜出者也能返回归属。
		h.writeCandidateOfferingConflict(ctx, w, *body.Upstream)
		return
	}
	if err != nil {
		writeCandidateConfirmationError(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func validCandidateUpstreamID(id string, maxRunes int) bool {
	return id != "" && id == strings.TrimSpace(id) && !strings.ContainsRune(id, 0) &&
		utf8.RuneCountInString(id) <= maxRunes
}

func (h *Handler) confirmModelCandidate(ctx context.Context, actor demo.Actor, slug string, ref *api.ModelCandidateUpstreamRef) error {
	return pgx.BeginFunc(ctx, h.pool, func(tx pgx.Tx) error {
		q := h.queries.WithTx(tx)
		modelID, err := q.ConfirmModelCandidate(ctx, slug)
		if errors.Is(err, pgx.ErrNoRows) {
			if _, lookupErr := q.GetModelBySlug(ctx, slug); lookupErr != nil {
				return lookupErr
			}
			return errModelNotCandidate
		}
		if err != nil {
			return fmt.Errorf("更新候选状态: %w", err)
		}
		if ref != nil {
			if err := claimCandidateOffering(ctx, q, modelID, *ref); err != nil {
				return err
			}
		}

		after, err := json.Marshal(modelConfirmationAudit{Status: api.ModelStatusActive, Upstream: ref})
		if err != nil {
			return fmt.Errorf("序列化候选审计: %w", err)
		}
		if err := q.InsertAuditLog(ctx, store.InsertAuditLogParams{
			ActorID:    pgtype.Int8{Int64: actor.AccountID, Valid: true},
			ActorRole:  actor.Role,
			Action:     "status_set",
			EntityType: "model",
			EntityID:   modelID,
			Before:     []byte(`{"status":"candidate"}`),
			After:      after,
			Reason:     "",
		}); err != nil {
			return fmt.Errorf("写候选确认审计: %w", err)
		}
		return nil
	})
}

type modelConfirmationAudit struct {
	Status   api.ModelStatus                `json:"status"`
	Upstream *api.ModelCandidateUpstreamRef `json:"upstream,omitempty"`
}

func candidateOfferingKey(ref api.ModelCandidateUpstreamRef) store.FindOfferingOwnerParams {
	return store.FindOfferingOwnerParams{
		Authority:  ref.Source,
		ProviderID: ref.ProviderId,
		ExternalID: ref.ExternalId,
	}
}

func claimCandidateOffering(ctx context.Context, q *store.Queries, modelID int64, ref api.ModelCandidateUpstreamRef) error {
	key := candidateOfferingKey(ref)
	item, err := q.GetCatalogItem(ctx, store.GetCatalogItemParams{
		Source: key.Authority, ProviderID: key.ProviderID, ExternalID: key.ExternalID,
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return errUpstreamNotFound
	}
	if err != nil {
		return fmt.Errorf("读取候选上游条目: %w", err)
	}
	owner, err := q.FindOfferingOwner(ctx, key)
	switch {
	case err == nil:
		// 批准提案时可能已为这条候选认领，不需要再插一次。
		if owner.ID == modelID {
			return nil
		}
		return errUpstreamClaimed
	case !errors.Is(err, pgx.ErrNoRows):
		return fmt.Errorf("读取候选认领归属: %w", err)
	}
	err = q.InsertModelOfferingStrict(ctx, store.InsertModelOfferingStrictParams{
		ModelID:      modelID,
		Authority:    key.Authority,
		ProviderID:   key.ProviderID,
		ProviderName: item.ProviderName,
		ExternalID:   key.ExternalID,
		CanonicalID:  item.CanonicalID,
		IsOfficial:   key.ProviderID == vendorPrefix(item.CanonicalID.String),
	})
	if isUniqueViolation(err) {
		return errUpstreamClaimed
	}
	if err != nil {
		return fmt.Errorf("认领候选上游条目: %w", err)
	}
	return nil
}

func (h *Handler) writeCandidateOfferingConflict(ctx context.Context, w http.ResponseWriter, ref api.ModelCandidateUpstreamRef) {
	owner, err := h.queries.FindOfferingOwner(ctx, candidateOfferingKey(ref))
	if err != nil {
		writeError(w, http.StatusConflict, api.Conflict, errUpstreamClaimed.Error())
		return
	}
	slug := owner.Slug
	if owner.Status == string(api.ModelStatusDeprecated) && owner.MergedIntoSlug != "" {
		slug = owner.MergedIntoSlug
	}
	writeJSON(w, http.StatusConflict, api.Error{
		Code: api.Conflict, Message: offeringClaimConflictMessage(owner), ExistingSlug: &slug,
	})
}

func writeCandidateConfirmationError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		writeError(w, http.StatusNotFound, api.NotFound, "模型不存在")
	case errors.Is(err, errModelNotCandidate):
		writeError(w, http.StatusConflict, api.Conflict, errModelNotCandidate.Error())
	case errors.Is(err, errUpstreamNotFound):
		writeError(w, http.StatusNotFound, api.NotFound, errUpstreamNotFound.Error())
	default:
		unavailable(w, err)
	}
}

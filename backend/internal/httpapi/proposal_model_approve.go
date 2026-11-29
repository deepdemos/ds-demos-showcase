package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/api"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/domain/demo"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/domain/model"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/store"
)

// 批准「收录模型」提案（#593 / 模型域 §4.7）。
//
// # 核心语义：批准 ≠ 可用
//
// 批准一条 new_model 提案只会建出 status = 'candidate'、resolution = 'exact' 的候选模型，
// 并复用手动新建（model_write.go 的 createModelInTx）完成查重、建行与 create 审计——全仓不写
// 第二份建模型逻辑。若提案携带上游三元组（source / provider_id / external_id），同一事务内
// 当场写入 model_offerings 完成认领；若三元组已被占用或模型名 / slug 冲突，整笔事务回滚
// 并返回 409 指明归属。候选模型需经后续治理确认（model.govern）才变为 active。

const (
	newModelProposalNameMax       = 128
	newModelProposalVendorMax     = 64
	newModelProposalProviderIDMax = 128
	newModelProposalExternalIDMax = 256
)

type newModelProposalPayload struct {
	Name        string
	Vendor      string
	Source      string
	ProviderID  string
	ExternalID  string
	HasUpstream bool
}

func payloadStringField(payload map[string]any, key, label string, maxRunes int) (string, *proposalFailure) {
	raw, exists := payload[key]
	if !exists || raw == nil {
		return "", nil
	}
	s, ok := raw.(string)
	if !ok {
		return "", proposalFail(http.StatusUnprocessableEntity, api.InvalidParam, label+"必须是字符串")
	}
	if strings.ContainsRune(s, 0) {
		return "", proposalFail(http.StatusUnprocessableEntity, api.InvalidParam, label+"包含非法空字符（NUL）")
	}
	s = strings.TrimSpace(s)
	if len([]rune(s)) > maxRunes {
		return "", proposalFail(http.StatusUnprocessableEntity, api.InvalidParam,
			fmt.Sprintf("%s最多 %d 个字", label, maxRunes))
	}
	return s, nil
}

// parseNewModelProposalPayload 校验并提取 new_model 提案的 payload。
func parseNewModelProposalPayload(raw []byte) (newModelProposalPayload, *proposalFailure) {
	payload := proposalPayloadMap(raw)

	name, fail := payloadStringField(payload, "name", "new_model 的名称", newModelProposalNameMax)
	if fail != nil {
		return newModelProposalPayload{}, fail
	}
	if name == "" {
		return newModelProposalPayload{}, proposalFail(http.StatusUnprocessableEntity, api.InvalidParam, "new_model 的名称不能为空")
	}
	if model.FallbackModelName(name) {
		return newModelProposalPayload{}, proposalFail(http.StatusUnprocessableEntity, api.InvalidParam,
			"「"+name+"」是系统维护的兜底名（表示说不清具体型号），不能建为模型")
	}

	vendor, fail := payloadStringField(payload, "vendor", "厂商名", newModelProposalVendorMax)
	if fail != nil {
		return newModelProposalPayload{}, fail
	}
	source, fail := payloadStringField(payload, "source", "上游来源（source）", newModelProposalVendorMax)
	if fail != nil {
		return newModelProposalPayload{}, fail
	}
	providerID, fail := payloadStringField(payload, "provider_id", "上游服务方（provider_id）", newModelProposalProviderIDMax)
	if fail != nil {
		return newModelProposalPayload{}, fail
	}
	externalID, fail := payloadStringField(payload, "external_id", "上游模型标识（external_id）", newModelProposalExternalIDMax)
	if fail != nil {
		return newModelProposalPayload{}, fail
	}

	hasProvider := providerID != ""
	hasExternal := externalID != ""
	switch {
	case hasProvider != hasExternal:
		return newModelProposalPayload{}, proposalFail(http.StatusUnprocessableEntity, api.InvalidParam,
			"上游三元组不完整（provider_id 与 external_id 必须同时存在）")
	case hasProvider && hasExternal:
		if source == "" {
			source = catalogSource
		}
		if source != catalogSource {
			return newModelProposalPayload{}, proposalFail(http.StatusUnprocessableEntity, api.InvalidParam,
				fmt.Sprintf("不支持的上游目录来源 %q（当前仅支持 %s）", source, catalogSource))
		}
		return newModelProposalPayload{
			Name:        name,
			Vendor:      vendor,
			Source:      source,
			ProviderID:  providerID,
			ExternalID:  externalID,
			HasUpstream: true,
		}, nil
	case source != "":
		return newModelProposalPayload{}, proposalFail(http.StatusUnprocessableEntity, api.InvalidParam,
			"提案只给了 source，缺少 provider_id 与 external_id")
	default:
		return newModelProposalPayload{
			Name:   name,
			Vendor: vendor,
		}, nil
	}
}

// offeringClaimConflictMessage 把「三元组已被认领」翻成带归属链接的 409 文案（模型域 §4.7.4）。
func offeringClaimConflictMessage(owner store.FindOfferingOwnerRow) string {
	if owner.Status == "deprecated" && owner.MergedIntoSlug != "" {
		return fmt.Sprintf("该上游条目已被已退役模型「%s」（/models/%s）认领，请查看其合并归宿 /models/%s",
			owner.Name, owner.Slug, owner.MergedIntoSlug)
	}
	return fmt.Sprintf("该上游条目已被模型「%s」（/models/%s，状态 %s）认领，不能重复认领",
		owner.Name, owner.Slug, owner.Status)
}

// approveNewModelProposal 执行 new_model 提案批准：锁提案 → 校验与查重 → 复用 createModelInTx 建候选
// → 认领上游条目（若有）→ 挂到作品当前草稿 → 回填提案产物并写审计。
func (h *Handler) approveNewModelProposal(ctx context.Context, actor demo.Actor, id int64) (api.ProposalReviewResult, *proposalFailure) {
	if h.pool == nil {
		return api.ProposalReviewResult{}, proposalFail(http.StatusServiceUnavailable, api.Unavailable, "服务暂时不可用")
	}

	tx, err := h.pool.Begin(ctx)
	if err != nil {
		slog.Error("批准模型提案开启事务失败", "proposal_id", id, "err", err)
		return api.ProposalReviewResult{}, proposalFail(http.StatusServiceUnavailable, api.Unavailable, "服务暂时不可用")
	}
	defer func() { _ = tx.Rollback(ctx) }()

	q := h.queries.WithTx(tx)

	locked, err := q.LockPendingProposalForModel(ctx, id)
	if errors.Is(err, pgx.ErrNoRows) {
		return api.ProposalReviewResult{}, proposalFail(http.StatusConflict, api.Conflict, "提案已经处理过了")
	}
	if err != nil {
		slog.Error("批准模型提案锁行失败", "proposal_id", id, "err", err)
		return api.ProposalReviewResult{}, proposalFail(http.StatusServiceUnavailable, api.Unavailable, "服务暂时不可用")
	}

	parsed, failure := parseNewModelProposalPayload(locked.Payload)
	if failure != nil {
		return api.ProposalReviewResult{}, failure
	}

	sourceDemo, err := q.LockModelProposalSourceDemo(ctx, id)
	if errors.Is(err, pgx.ErrNoRows) {
		return api.ProposalReviewResult{}, proposalFail(http.StatusConflict, api.Conflict,
			"提案没有可用的来源作品，请恢复作品后重试或驳回提案")
	}
	if err != nil {
		slog.Error("批准模型提案锁定来源作品失败", "proposal_id", id, "err", err)
		return api.ProposalReviewResult{}, proposalFail(http.StatusServiceUnavailable, api.Unavailable, "服务暂时不可用")
	}
	if !sourceDemo.CurrentRevisionID.Valid || sourceDemo.CurrentRevisionID == sourceDemo.PublishedRevisionID {
		return api.ProposalReviewResult{}, proposalFail(http.StatusConflict, api.Conflict,
			"该作品当前没有未发布的版本，请作者先提交改稿后再批准提案")
	}

	vendor := parsed.Vendor
	var catalogItem store.GetCatalogItemRow
	if parsed.HasUpstream {
		item, err := q.GetCatalogItem(ctx, store.GetCatalogItemParams{
			Source:     parsed.Source,
			ProviderID: parsed.ProviderID,
			ExternalID: parsed.ExternalID,
		})
		if errors.Is(err, pgx.ErrNoRows) {
			return api.ProposalReviewResult{}, proposalFail(http.StatusUnprocessableEntity, api.InvalidParam,
				"上游目录镜像里找不到该条目，请先同步目录或驳回提案")
		}
		if err != nil {
			slog.Error("批准模型提案查上游镜像失败", "proposal_id", id, "err", err)
			return api.ProposalReviewResult{}, proposalFail(http.StatusServiceUnavailable, api.Unavailable, "服务暂时不可用")
		}
		catalogItem = item

		owner, err := q.FindOfferingOwner(ctx, store.FindOfferingOwnerParams{
			Authority:  parsed.Source,
			ProviderID: parsed.ProviderID,
			ExternalID: parsed.ExternalID,
		})
		switch {
		case err == nil:
			return api.ProposalReviewResult{}, proposalFail(http.StatusConflict, api.Conflict, offeringClaimConflictMessage(owner))
		case !errors.Is(err, pgx.ErrNoRows):
			slog.Error("批准模型提案查认领归属失败", "proposal_id", id, "err", err)
			return api.ProposalReviewResult{}, proposalFail(http.StatusServiceUnavailable, api.Unavailable, "服务暂时不可用")
		}

		if vendor == "" && catalogItem.VendorSlug.Valid && catalogItem.VendorSlug.String != "" {
			vendor = catalogItem.VendorSlug.String
		}
	}

	slug := model.Slug(parsed.Name, vendor)

	// 复用手动新建的唯一建模型逻辑（model_write.go 的 createModelInTx）：
	// 查重、建行（resolution='exact'）与 model:create 审计完全同源，只把状态设为 candidate。
	modelID, err := h.createModelInTx(ctx, q, actor, modelCreate{
		Name:   parsed.Name,
		Slug:   slug,
		Vendor: vendor,
		Status: "candidate",
	})
	if err != nil {
		var conflict *modelConflict
		if errors.As(err, &conflict) {
			return api.ProposalReviewResult{}, proposalFail(http.StatusConflict, api.Conflict, modelConflictMessage(conflict))
		}
		if status, code, msg, ok := modelFieldViolation(err); ok {
			if status == http.StatusConflict {
				// 先释放已中止的事务连接再回查，避免并发冲突时同一协程同时占两条连接把连接池打满。
				_ = tx.Rollback(ctx)
				if existing, lookErr := h.queries.FindModelByNameOrSlug(ctx, store.FindModelByNameOrSlugParams{
					Name: parsed.Name,
					Slug: slug,
				}); lookErr == nil {
					return api.ProposalReviewResult{}, proposalFail(http.StatusConflict, api.Conflict,
						modelConflictMessage(&modelConflict{existing: existing, sameName: existing.Name == parsed.Name}))
				}
				return api.ProposalReviewResult{}, proposalFail(http.StatusConflict, api.Conflict, msg)
			}
			return api.ProposalReviewResult{}, proposalFail(http.StatusUnprocessableEntity, code, msg)
		}
		slog.Error("批准模型提案建候选模型失败", "proposal_id", id, "err", err)
		return api.ProposalReviewResult{}, proposalFail(http.StatusServiceUnavailable, api.Unavailable, "服务暂时不可用")
	}

	if parsed.HasUpstream {
		if err := q.InsertModelOfferingStrict(ctx, store.InsertModelOfferingStrictParams{
			ModelID:      modelID,
			Authority:    parsed.Source,
			ProviderID:   parsed.ProviderID,
			ProviderName: catalogItem.ProviderName,
			ExternalID:   parsed.ExternalID,
			CanonicalID:  catalogItem.CanonicalID,
			IsOfficial:   parsed.ProviderID == vendorPrefix(catalogItem.CanonicalID.String),
		}); err != nil {
			if isUniqueViolation(err) {
				// 先回滚归还连接，再通过连接池查胜出认领方，避免双连接占位死锁。
				_ = tx.Rollback(ctx)
				if owner, lookErr := h.queries.FindOfferingOwner(ctx, store.FindOfferingOwnerParams{
					Authority:  parsed.Source,
					ProviderID: parsed.ProviderID,
					ExternalID: parsed.ExternalID,
				}); lookErr == nil {
					return api.ProposalReviewResult{}, proposalFail(http.StatusConflict, api.Conflict, offeringClaimConflictMessage(owner))
				}
				return api.ProposalReviewResult{}, proposalFail(http.StatusConflict, api.Conflict, "该上游条目已被其他模型认领")
			}
			slog.Error("批准模型提案写入认领失败", "proposal_id", id, "model_id", modelID, "err", err)
			return api.ProposalReviewResult{}, proposalFail(http.StatusServiceUnavailable, api.Unavailable, "服务暂时不可用")
		}
	}

	if err := q.InsertRevisionModel(ctx, store.InsertRevisionModelParams{
		RevisionID: sourceDemo.CurrentRevisionID.Int64,
		ModelID:    modelID,
	}); err != nil {
		slog.Error("批准模型提案挂载声明失败", "proposal_id", id, "model_id", modelID, "err", err)
		return api.ProposalReviewResult{}, proposalFail(http.StatusServiceUnavailable, api.Unavailable, "服务暂时不可用")
	}

	if _, err := q.MarkProposalApproved(ctx, store.MarkProposalApprovedParams{
		ID:         id,
		ResultKind: pgtype.Text{String: "model", Valid: true},
		ResultID:   pgtype.Int8{Int64: modelID, Valid: true},
		ReviewedBy: pgtype.Int8{Int64: actor.UserID, Valid: actor.UserID != 0},
	}); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return api.ProposalReviewResult{}, proposalFail(http.StatusConflict, api.Conflict, "提案已经处理过了")
		}
		slog.Error("批准模型提案更新状态失败", "proposal_id", id, "model_id", modelID, "err", err)
		return api.ProposalReviewResult{}, proposalFail(http.StatusServiceUnavailable, api.Unavailable, "服务暂时不可用")
	}

	// 提案审核审计放在同一事务里（实体域 §4.10 KB-16）：
	// 候选、认领、版本声明、提案状态和审计同生共死。
	beforeJSON, err := json.Marshal(map[string]string{"status": locked.Status})
	if err != nil {
		slog.Error("批准模型提案序列化审计 before 失败", "proposal_id", id, "err", err)
		return api.ProposalReviewResult{}, proposalFail(http.StatusServiceUnavailable, api.Unavailable, "服务暂时不可用")
	}
	afterJSON, err := json.Marshal(map[string]any{
		"status":      "approved",
		"result_kind": "model",
		"result_id":   modelID,
		"revision_id": sourceDemo.CurrentRevisionID.Int64,
	})
	if err != nil {
		slog.Error("批准模型提案序列化审计 after 失败", "proposal_id", id, "err", err)
		return api.ProposalReviewResult{}, proposalFail(http.StatusServiceUnavailable, api.Unavailable, "服务暂时不可用")
	}
	if err := q.InsertAuditLog(ctx, store.InsertAuditLogParams{
		ActorID:    pgtype.Int8{Int64: actor.AccountID, Valid: actor.AccountID != 0},
		ActorRole:  actor.Role,
		Action:     "review",
		EntityType: "proposal",
		EntityID:   id,
		Before:     beforeJSON,
		After:      afterJSON,
		Reason:     "",
	}); err != nil {
		slog.Error("批准模型提案写审核审计失败", "proposal_id", id, "err", err)
		return api.ProposalReviewResult{}, proposalFail(http.StatusServiceUnavailable, api.Unavailable, "服务暂时不可用")
	}

	if err := tx.Commit(ctx); err != nil {
		slog.Error("批准模型提案提交事务失败", "proposal_id", id, "model_id", modelID, "err", err)
		return api.ProposalReviewResult{}, proposalFail(http.StatusServiceUnavailable, api.Unavailable, "服务暂时不可用")
	}
	return api.ProposalReviewResult{Id: int(id), Status: api.ProposalReviewResultStatusApproved}, nil
}

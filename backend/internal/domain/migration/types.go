// Package migration 是旧站到新版迁移工具的核心：读取 #841 导出的批次包、做完整性校验、
// 预演差异、持久化映射账本、手动增量导入与批次回滚。
//
// 边界：
//   - 本包实现通用引擎、账本契约、内置 fixture 适配器（仅合成演练/测试）与旧站实体映射处理器；
//   - #843 模型/分类标签/题目映射复用本包的 Engine、Adapter、迁移账本与 legacy-migrate CLI，
//     不另建独立账本或 CLI；
//   - #844 作者、#845 作品版本文件、#846 互动统计的真实实体处理器后续按票实现 Adapter 并复用
//     migration_records / migration_changes / migration_file_refs；
//   - 工具不访问 OSS、不接触生产凭据、不写 audit_log、不新增权限键。
package migration

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
)

// 与 #841 清单格式对齐的常量。清单格式若在 #868 合并后调整，先改这里与 manifest.go。
const (
	ManifestFormat      = "legacy-export-manifest/v1"
	RecoveryPointFormat = "legacy-migration-recovery-point/v1"

	FixtureAdapterName = "fixture"
	FixtureEntityType  = "fixture_demo"
	FixtureRootPrefix  = "migration-fixture"

	DefaultSource       = "legacy"
	DefaultMinFreeMiB   = int64(256)
	Mebibyte            = int64(1024 * 1024)
	MaxManifestBytes    = int64(256 * Mebibyte)
	MaxRecoverySpecSize = int64(1 * Mebibyte)
)

// migration_changes.action 的取值（与 0053 迁移 CHECK 一致）。
const (
	ActionCreate   = "create"
	ActionUpdate   = "update"
	ActionWithdraw = "withdraw"
	ActionDelete   = "delete"
	ActionRollback = "rollback"
	// ActionConflict 只存放冲突报告，与 create/update 等变更行分开，避免覆盖已有 before-image/续跑记录。
	ActionConflict = "conflict"
)

// migration_changes.status / migration_records.state 的取值。
const (
	RecordActive     = "active"
	RecordWithdrawn  = "withdrawn"
	RecordDeleted    = "deleted"
	RecordRolledBack = "rolled_back"

	ChangePending    = "pending"
	ChangeApplied    = "applied"
	ChangeFailed     = "failed"
	ChangeSkipped    = "skipped"
	ChangeConflict   = "conflict"
	ChangeRolledBack = "rolled_back"

	BatchImporting       = "importing"
	BatchCompleted       = "completed"
	BatchPartial         = "partial"
	BatchFailed          = "failed"
	BatchRolledBack      = "rolled_back"
	BatchRollbackPartial = "rollback_partial"

	StatusPlanned          = "planned"
	StatusIncompleteExport = "incomplete-export"
	StatusPreflightFailed  = "preflight-failed"
	StatusCompleted        = "completed"
	StatusPartial          = "partial"
	StatusFailed           = "failed"
	StatusVerified         = "verified"
	StatusVerifyFailed     = "verify-failed"
	StatusRolledBack       = "rolled_back"
	StatusRollbackPartial  = "rollback_partial"
)

// 计划项动作（plan/import 报告共用；conflict/unchanged 不是 migration_changes.action 的写入值）。
const (
	PlanCreate    = "create"
	PlanUpdate    = "update"
	PlanConflict  = "conflict"
	PlanWithdraw  = "withdraw"
	PlanDelete    = "delete"
	PlanUnchanged = "unchanged"
	PlanMissing   = "missing"
	PlanSkip      = "skip"
)

// 领域错误。可预期错误不 panic，CLI 把错误写到 stderr 并返回非零退出码。
var (
	ErrIncompleteExport     = errors.New("migration: 导出不完整，拒绝写入")
	ErrPreflight            = errors.New("migration: 启动前校验失败")
	ErrIdentityMismatch     = errors.New("migration: 目标身份不匹配")
	ErrRecoveryPointInvalid = errors.New("migration: 恢复点无效")
	ErrTargetObjectNotFound = errors.New("migration: 目标对象不存在")
	ErrUnsupportedEntity    = errors.New("migration: 没有已注册的实体适配器")
	ErrBatchConflict        = errors.New("migration: 批次号已被不同清单占用")
	ErrBatchNotFound        = errors.New("migration: 批次不存在")
	ErrTargetModified       = errors.New("migration: 目标已被人工修改或外部变更")
	ErrInvalidPackage       = errors.New("migration: 批次包无效")
)

// PreflightError 汇总启动前校验失败原因（身份 / 恢复点 / 空间），CLI 据此输出结构化报告。
type PreflightError struct {
	Reasons []string
}

func (e *PreflightError) Error() string {
	return ErrPreflight.Error() + "：" + strings.Join(e.Reasons, "；")
}

func (e *PreflightError) Unwrap() error { return ErrPreflight }

// IncompleteError 包装完整性校验失败原因，确保不触发任何写入或缺失即删除。
type IncompleteError struct {
	Reasons []string
}

func (e *IncompleteError) Error() string {
	return ErrIncompleteExport.Error() + "：" + strings.Join(e.Reasons, "；")
}

func (e *IncompleteError) Unwrap() error { return ErrIncompleteExport }

// TargetObject 是适配器返回的目标对象当前状态快照。
// Digest 是目标状态规范化后的 SHA-256，用于检测人工修改与回滚冲突。
type TargetObject struct {
	EntityType string          `json:"entityType"`
	NewID      string          `json:"newId"`
	Slug       string          `json:"slug,omitempty"`
	Digest     string          `json:"digest"`
	Visible    bool            `json:"visible"`
	Raw        json.RawMessage `json:"raw,omitempty"`
	Files      []TargetFile    `json:"files,omitempty"`
}

// TargetFile 是目标对象引用的文件；StoragePath 是相对 storage root 的路径。
type TargetFile struct {
	Path        string `json:"path"`
	Role        string `json:"role"`
	SHA256      string `json:"sha256"`
	Size        int64  `json:"size"`
	StoragePath string `json:"storagePath"`
}

// PutFile 是待写入目标存储的文件描述：SourcePath 来自 #841 已校验的包内文件。
type PutFile struct {
	StoragePath string
	Path        string
	Role        string
	SourcePath  string
	SHA256      string
	Size        int64
}

// TargetWrite 是 create/update 的写入请求；适配器必须幂等：相同 Desired 重复写入不产生副本。
type TargetWrite struct {
	EntityType    string
	OldID         string
	NewID         string
	Slug          string
	Desired       json.RawMessage
	DesiredDigest string
	Files         []PutFile
}

// TargetWithdraw 是撤回/停止展示请求；只改变可见性，不销毁人工留下的内容字段。
type TargetWithdraw struct {
	EntityType string
	OldID      string
	NewID      string
	Reason     string
}

// TargetRestore 是回滚更新项时恢复 before-image 的请求。
type TargetRestore struct {
	EntityType     string
	OldID          string
	NewID          string
	Before         json.RawMessage
	ExpectedDigest string
}

// Adapter 是实体处理器写入目标环境与读取目标状态的端口。
//
// #843/#844/#845/#846 的真实处理器实现它并注册到 Engine.Adapters；fixture 适配器仅用于
// 合成演练/测试（显式 --adapter fixture）。适配器不直接写迁移账本——账本由引擎维护。
type Adapter interface {
	Name() string
	Handles(entityType string) bool
	// FindBySlug 用于发现目标侧已有同 slug 对象，避免覆盖原有记录（冲突报告）。
	FindBySlug(ctx context.Context, entityType, slug string) (newID string, found bool, err error)
	Read(ctx context.Context, entityType, newID string) (TargetObject, error)
	Write(ctx context.Context, req TargetWrite) (TargetObject, error)
	Withdraw(ctx context.Context, req TargetWithdraw) (TargetObject, error)
	Restore(ctx context.Context, req TargetRestore) (TargetObject, error)
	Remove(ctx context.Context, entityType, newID string) error
	VerifyFile(ctx context.Context, storagePath, sha256 string, size int64) error
	DeleteFile(ctx context.Context, storagePath, sha256 string) error
}

// SourceEntity 是处理器从批次包提取的一个来源对象（引擎用于 hash/账本/差异）。
type SourceEntity struct {
	EntityType    string
	OldID         string
	NewID         string
	Slug          string
	ContentDigest string
	Desired       json.RawMessage
	DesiredDigest string
	Files         []PutFile
	TargetFiles   []TargetFile
	Metadata      map[string]any
}

// Hooks 仅用于测试注入失败/中断点，生产 CLI 不设置。
type Hooks struct {
	AfterTargetWrite func(entityType, oldID, action string) error
	BeforeApply      func(entityType, oldID, action string) error
	FailEntity       func(entityType, oldID, action string) error
}

// TargetOptions 是面向目标环境的启动参数（数据库连接串与存储根从环境变量读取，不进命令行）。
type TargetOptions struct {
	Env            string
	TargetID       string
	Source         string
	RecoveryPoint  string
	MinFreeMiB     int64
	AdapterName    string
	Batch          string
	SkipSpaceCheck bool // 仅测试用
}

// InspectResult 是只读盘点一个已解包批次包的结果（不连目标库、不写任何东西）。
type InspectResult struct {
	Status              string            `json:"status"`
	Batch               string            `json:"batch"`
	CreatedAt           string            `json:"createdAt"`
	AllowlistVersion    string            `json:"allowlistVersion"`
	SourceCapturedAt    string            `json:"sourceCapturedAt"`
	Complete            bool              `json:"complete"`
	CompletenessReasons []string          `json:"completenessReasons"`
	ManifestSHA256      string            `json:"manifestSha256"`
	Tables              []TableSummary    `json:"tables"`
	Files               FilesSummary      `json:"files"`
	QuarantineCount     int               `json:"quarantineCount"`
	MissingFiles        []ManifestMissing `json:"missingFiles"`
	ExcludedDemos       int               `json:"excludedDemos"`
	ExcludedReasons     map[string]int    `json:"excludedReasons"`
	RecheckSummary      map[string]int    `json:"recheckSummary"`
	RecheckChanges      int               `json:"recheckChanges"`
	Appeared            int               `json:"appeared"`
	EntityCount         int               `json:"entityCount"`
}

type TableSummary struct {
	Name  string `json:"name"`
	Rows  int64  `json:"rows"`
	Bytes int64  `json:"bytes"`
}

type FilesSummary struct {
	Count  int64  `json:"count"`
	Bytes  int64  `json:"bytes"`
	Digest string `json:"digest"`
}

// IDString 把 #841 清单里可能是数字或字符串的 ID 统一成字符串，避免 JSON 解码丢精度或报类型错。
type IDString string

func (id *IDString) UnmarshalJSON(b []byte) error {
	s := strings.TrimSpace(string(b))
	if s == "" || s == "null" {
		*id = ""
		return nil
	}
	if strings.HasPrefix(s, `"`) {
		var v string
		if err := json.Unmarshal(b, &v); err != nil {
			return err
		}
		*id = IDString(v)
		return nil
	}
	*id = IDString(s)
	return nil
}

func (id IDString) String() string { return string(id) }

// ManifestMissing 是 #841 清单记录的缺失源文件条目。
type ManifestMissing struct {
	Path   string   `json:"path"`
	Role   string   `json:"role"`
	Reason string   `json:"reason"`
	WorkID IDString `json:"workId,omitempty"`
	Slug   string   `json:"slug,omitempty"`
}

type PlanCounts struct {
	Add       int `json:"add"`
	Update    int `json:"update"`
	Conflict  int `json:"conflict"`
	Withdraw  int `json:"withdraw"`
	Delete    int `json:"delete"`
	Unchanged int `json:"unchanged"`
	Missing   int `json:"missing"`
	Total     int `json:"total"`
}

type PlanItem struct {
	EntityType     string `json:"entityType"`
	OldID          string `json:"oldId"`
	NewID          string `json:"newId,omitempty"`
	Slug           string `json:"slug,omitempty"`
	Action         string `json:"action"`
	IntendedAction string `json:"intendedAction,omitempty"`
	Reason         string `json:"reason,omitempty"`
	ContentDigest  string `json:"contentDigest,omitempty"`
	TargetDigest   string `json:"targetDigest,omitempty"`
	Version        int64  `json:"version,omitempty"`
	ManualConflict bool   `json:"manualConflict,omitempty"`
}

type EstimatedUsage struct {
	FileBytes      int64 `json:"fileBytes"`
	OverheadBytes  int64 `json:"overheadBytes"`
	EstimatedBytes int64 `json:"estimatedBytes"`
	MarginBytes    int64 `json:"marginBytes"`
	RequiredBytes  int64 `json:"requiredBytes"`
	AvailableBytes int64 `json:"availableBytes"`
	MinFreeMiB     int64 `json:"minFreeMiB"`
}

type PreflightReport struct {
	OK            bool           `json:"ok"`
	Reasons       []string       `json:"reasons"`
	Env           string         `json:"env"`
	TargetID      string         `json:"targetId"`
	RecoveryPoint string         `json:"recoveryPoint,omitempty"`
	RecoverySHA   string         `json:"recoveryPointSha256,omitempty"`
	Space         EstimatedUsage `json:"space"`
}

type PlanResult struct {
	Status              string            `json:"status"`
	Complete            bool              `json:"complete"`
	CompletenessReasons []string          `json:"completenessReasons,omitempty"`
	Batch               string            `json:"batch"`
	Env                 string            `json:"env"`
	Source              string            `json:"source"`
	TargetID            string            `json:"targetId"`
	Counts              PlanCounts        `json:"counts"`
	Estimated           EstimatedUsage    `json:"estimated"`
	Preflight           PreflightReport   `json:"preflight"`
	Items               []PlanItem        `json:"items"`
	MissingFiles        []ManifestMissing `json:"missingFiles"`
	Legacy              *LegacyReport     `json:"legacy,omitempty"`
}

type ImportCounts struct {
	Created   int `json:"created"`
	Updated   int `json:"updated"`
	Withdrawn int `json:"withdrawn"`
	Deleted   int `json:"deleted"`
	Unchanged int `json:"unchanged"`
	Conflicts int `json:"conflicts"`
	Failed    int `json:"failed"`
	Skipped   int `json:"skipped"`
}

type ChangeItem struct {
	EntityType     string `json:"entityType"`
	OldID          string `json:"oldId"`
	NewID          string `json:"newId,omitempty"`
	Slug           string `json:"slug,omitempty"`
	Action         string `json:"action"`
	Status         string `json:"status"`
	Reason         string `json:"reason,omitempty"`
	Error          string `json:"error,omitempty"`
	Version        int64  `json:"version,omitempty"`
	ManualConflict bool   `json:"manualConflict,omitempty"`
}

type ImportResult struct {
	Status              string          `json:"status"`
	Complete            bool            `json:"complete"`
	CompletenessReasons []string        `json:"completenessReasons,omitempty"`
	Batch               string          `json:"batch"`
	Env                 string          `json:"env"`
	Source              string          `json:"source"`
	TargetID            string          `json:"targetId"`
	Counts              ImportCounts    `json:"counts"`
	Items               []ChangeItem    `json:"items"`
	Preflight           PreflightReport `json:"preflight"`
	Estimated           EstimatedUsage  `json:"estimated"`
	Legacy              *LegacyReport   `json:"legacy,omitempty"`
}

type VerifyCheck struct {
	Name   string `json:"name"`
	OK     bool   `json:"ok"`
	Detail string `json:"detail,omitempty"`
}

type VerifyResult struct {
	Status              string          `json:"status"`
	Complete            bool            `json:"complete"`
	CompletenessReasons []string        `json:"completenessReasons,omitempty"`
	Batch               string          `json:"batch"`
	Env                 string          `json:"env"`
	Source              string          `json:"source"`
	TargetID            string          `json:"targetId"`
	OK                  bool            `json:"ok"`
	Checks              []VerifyCheck   `json:"checks"`
	Preflight           PreflightReport `json:"preflight"`
	RecordsChecked      int             `json:"recordsChecked"`
	FilesChecked        int             `json:"filesChecked"`
	Legacy              *LegacyReport   `json:"legacy,omitempty"`
}

type RollbackCounts struct {
	Deleted          int `json:"deleted"`
	Restored         int `json:"restored"`
	Protected        int `json:"protected"`
	Conflicts        int `json:"conflicts"`
	Skipped          int `json:"skipped"`
	Failed           int `json:"failed"`
	FilesDeleted     int `json:"filesDeleted"`
	FilesKeptShared  int `json:"filesKeptShared"`
	TombstonesHidden int `json:"tombstonesHidden"`
}

type RollbackResult struct {
	Status    string          `json:"status"`
	Batch     string          `json:"batch"`
	Env       string          `json:"env"`
	Source    string          `json:"source"`
	TargetID  string          `json:"targetId"`
	Counts    RollbackCounts  `json:"counts"`
	Items     []ChangeItem    `json:"items"`
	Preflight PreflightReport `json:"preflight"`
}

// #843 旧站模型 / 分类标签 / 题目映射的常量与报告类型。
//
// 账本复用 #842 的 migration_records / migration_changes / migration_batches 与 0053 迁移：
//   - 实体与关系映射写入 migration_records（entity_type 为下列实体名，old_id 为来源 ID，
//     new_id 为目标 ID 字符串，metadata 保存 matchKind/status/reason/verified 等）；
//   - 待核项写入 migration_records（entity_type=pending_claim，old_id 为去重键摘要，
//     metadata 保存 claimKind/oldId/demoOldId/rawValue/reason/details/status）；
//   - 批次报告写入 migration_batches.report，不新增表、不新增迁移。

const (
	LegacyAdapterName = "legacy-entities"

	LegacyMatchSite    = "site"
	LegacyMatchCatalog = "catalog"
	LegacyMatchAlias   = "alias"
	LegacyMatchNew     = "new"
	LegacyMatchPending = "pending"
	LegacyMatchSkipped = "skipped"
	LegacyMatchRel     = "relation"

	LegacyMappedStatus  = "mapped"
	LegacyPendingStatus = "pending"
	LegacySkippedStatus = "skipped"

	LegacyClaimPending   = "pending"
	LegacyClaimResolved  = "resolved"
	LegacyClaimDismissed = "dismissed"

	LegacyEntityModel               = "model"
	LegacyEntityModelAlias          = "model_alias"
	LegacyEntityModelTag            = "model_tag"
	LegacyEntityModelClaim          = "model_claim"
	LegacyEntityClassification      = "classification"
	LegacyEntityClassificationClaim = "classification_claim"
	LegacyEntityTask                = "task"
	LegacyEntityTaskClaim           = "task_claim"
	LegacyEntityTag                 = "tag"
	LegacyEntityPendingClaim        = "pending_claim"
)

package migration

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"strings"
	"unicode"
)

// 旧站模型 / 分类标签 / 题目映射（#843）的领域类型。
//
// 本文件及同目录 legacy_*.go 都是 additive 文件：不定义也不修改 #842 引擎已有的
// Engine / Adapter / Package / TargetObject 等类型与表。等 #842 合并后，可在同一
// 包里把 LegacyImporter 作为来源实体生产者接入其账本/适配器。
const (
	legacyDefaultSource = "legacy"
	legacyPending       = "pending"
	legacyMapped        = "mapped"
	legacySkipped       = "skipped"

	legacyMatchSite    = "site"
	legacyMatchCatalog = "catalog"
	legacyMatchAlias   = "alias"
	legacyMatchNew     = "new"
	legacyMatchPending = "pending"
	legacyMatchSkipped = "skipped"

	legacyEntityModel          = "model"
	legacyEntityModelAlias     = "model_alias"
	legacyEntityModelTag       = "model_tag"
	legacyEntityClassification = "classification"
	legacyEntityTask           = "task"

	legacyStatusCompleted = "completed"
	legacyStatusPlanned   = "planned"
)

// LegacyImportOptions 为目标环境与来源标识；与 #842 的 env/source 口径一致。
type LegacyImportOptions struct {
	Env    string
	Source string
}

// LegacyID 兼容 #841 清单里数字或字符串形式的旧 ID，避免 JSON 解码丢精度或类型报错。
type LegacyID string

func (id *LegacyID) UnmarshalJSON(b []byte) error {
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
		*id = LegacyID(v)
		return nil
	}
	*id = LegacyID(s)
	return nil
}

func (id LegacyID) String() string { return string(id) }

// 已校验的批次包行。字段与 #868 old-stack-docs-v3 允许导出的列对齐；未导出的列不读取。
type LegacyModelRow struct {
	ID           LegacyID `json:"id"`
	Slug         string   `json:"slug"`
	Name         string   `json:"name"`
	Vendor       string   `json:"vendor"`
	Status       string   `json:"status"`
	Resolution   string   `json:"resolution"`
	MergedIntoID LegacyID `json:"merged_into_id"`
}

type LegacyModelAliasRow struct {
	Alias   string   `json:"alias"`
	ModelID LegacyID `json:"model_id"`
}

type LegacyDemoModelRow struct {
	DemoID  LegacyID `json:"demo_id"`
	ModelID LegacyID `json:"model_id"`
}

type LegacyTagRow struct {
	ID    LegacyID `json:"id"`
	Key   string   `json:"key"`
	Value string   `json:"value"`
}

type LegacyDemoTagRow struct {
	DemoID LegacyID `json:"demo_id"`
	TagID  LegacyID `json:"tag_id"`
}

type LegacyTaskRow struct {
	ID           LegacyID `json:"id"`
	Slug         string   `json:"slug"`
	Title        string   `json:"title"`
	Category     string   `json:"category"`
	Status       string   `json:"status"`
	MergedIntoID LegacyID `json:"merged_into_id"`
}

type LegacyDemoTaskRow struct {
	DemoID LegacyID `json:"demo_id"`
	TaskID LegacyID `json:"task_id"`
}

type LegacyDemoRow struct {
	ID        LegacyID `json:"id"`
	Slug      string   `json:"slug"`
	Title     string   `json:"title"`
	Status    string   `json:"status"`
	Sites     string   `json:"sites"`
	ModelHint string   `json:"model_hint"`
}

// LegacyPackage 是只读解析后的 #841 批次包。
type LegacyPackage struct {
	Dir              string
	Batch            string
	AllowlistVersion string
	ManifestSHA256   string

	Demos        []LegacyDemoRow
	Models       []LegacyModelRow
	ModelAliases []LegacyModelAliasRow
	DemoModels   []LegacyDemoModelRow
	Tags         []LegacyTagRow
	DemoTags     []LegacyDemoTagRow
	Tasks        []LegacyTaskRow
	DemoTasks    []LegacyDemoTaskRow
}

type LegacyEntityCounts struct {
	Total          int `json:"total"`
	Created        int `json:"created"`
	MatchedSite    int `json:"matchedSite"`
	MatchedCatalog int `json:"matchedCatalog"`
	MatchedAlias   int `json:"matchedAlias"`
	Unchanged      int `json:"unchanged"`
	Pending        int `json:"pending"`
	Skipped        int `json:"skipped"`
	Unverified     int `json:"unverified"`
}

type LegacyRelationCounts struct {
	Total     int `json:"total"`
	Applied   int `json:"applied"`
	Unchanged int `json:"unchanged"`
	Pending   int `json:"pending"`
	Skipped   int `json:"skipped"`
}

type LegacyCounts struct {
	Models               LegacyEntityCounts   `json:"models"`
	ModelAliases         LegacyRelationCounts `json:"modelAliases"`
	ModelTags            LegacyEntityCounts   `json:"modelTags"`
	Classifications      LegacyEntityCounts   `json:"classifications"`
	Tasks                LegacyEntityCounts   `json:"tasks"`
	ModelClaims          LegacyRelationCounts `json:"modelClaims"`
	ClassificationClaims LegacyRelationCounts `json:"classificationClaims"`
	TaskClaims           LegacyRelationCounts `json:"taskClaims"`
	TagClaims            LegacyRelationCounts `json:"tagClaims"`
	ModelHints           LegacyRelationCounts `json:"modelHints"`
	SkippedTagKeys       map[string]int       `json:"skippedTagKeys,omitempty"`
	Pending              int                  `json:"pending"`
}

type LegacyPendingItem struct {
	ClaimKind  string         `json:"claimKind"`
	EntityType string         `json:"entityType,omitempty"`
	OldID      string         `json:"oldId,omitempty"`
	DemoOldID  string         `json:"demoOldId,omitempty"`
	RawValue   string         `json:"rawValue,omitempty"`
	Reason     string         `json:"reason"`
	Details    map[string]any `json:"details,omitempty"`
}

type LegacyImportResult struct {
	Status           string              `json:"status"`
	DryRun           bool                `json:"dryRun,omitempty"`
	Env              string              `json:"env"`
	Source           string              `json:"source"`
	Batch            string              `json:"batch"`
	AllowlistVersion string              `json:"allowlistVersion,omitempty"`
	Counts           LegacyCounts        `json:"counts"`
	Pending          []LegacyPendingItem `json:"pending"`
	PendingByReason  map[string]int      `json:"pendingByReason"`
}

func legacyNormalize(s string) string {
	return strings.ToLower(strings.TrimSpace(s))
}

func legacyDigestBytes(b []byte) string {
	sum := sha256.Sum256(b)
	return hex.EncodeToString(sum[:])
}

func legacyDigestJSON(v any) string {
	raw, err := json.Marshal(v)
	if err != nil {
		return ""
	}
	return legacyDigestBytes(raw)
}

// legacyTitleKey / legacyTitleNorm 必须与运行时 domain/entity/titlekey.go 同口径；
// 单测会直接对比 entity.TitleKey / TitleNorm，防止迁移脚本与运行时漂移。
var legacyKeyPunctWhitelist = map[rune]bool{
	'+': true, '#': true, '.': true, '-': true, '_': true, '@': true,
}

func legacyTitleKey(s string) string {
	var b strings.Builder
	for _, r := range s {
		switch {
		case unicode.IsSpace(r), unicode.IsControl(r), unicode.Is(unicode.Cf, r):
			continue
		case unicode.IsPunct(r), unicode.IsSymbol(r):
			if !legacyKeyPunctWhitelist[r] {
				continue
			}
		}
		b.WriteRune(unicode.ToLower(r))
	}
	key := b.String()
	for strings.Contains(key, "..") {
		key = strings.ReplaceAll(key, "..", ".")
	}
	return key
}

func legacyTitleNorm(s string) string {
	var b strings.Builder
	for _, r := range s {
		if unicode.IsLetter(r) || unicode.IsDigit(r) {
			b.WriteRune(unicode.ToLower(r))
		}
	}
	return b.String()
}

// legacyCompareID 按数字/字符串稳定排序旧 ID。
func legacyCompareID(a, b string) int {
	ai, aErr := parseInt64Strict(a)
	bi, bErr := parseInt64Strict(b)
	switch {
	case aErr == nil && bErr == nil:
		if ai < bi {
			return -1
		}
		if ai > bi {
			return 1
		}
		return 0
	case aErr == nil:
		return -1
	case bErr == nil:
		return 1
	default:
		return strings.Compare(a, b)
	}
}

func parseInt64Strict(s string) (int64, error) {
	if s == "" {
		return 0, fmt.Errorf("empty")
	}
	var n int64
	for _, r := range s {
		if r < '0' || r > '9' {
			return 0, fmt.Errorf("not integer")
		}
		n = n*10 + int64(r-'0')
	}
	return n, nil
}

package demo

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/store"
)

// 生成配置（#831）：按「版本 × 模型」记录作者自述的服务商、思考模式、推理强度等。
//
// 为什么挂在 demo_revision_models 而不是新表 / JSONB：它与 checkpoint 是同一个事实粒度
// （这一版里这个模型是怎么被调用的），复用既有主键 (revision_id, model_id) 就能保证
// 「每个模型的配置互相独立」；强类型列 + CHECK 约束让「未填 = NULL」与「显式未知 =
// 'unknown'」在库里就分得开，也方便以后按服务商 / 思考档位筛选（#830）。
//
// 公开口径：服务商只展示可公开的 slug / name / kind；自定义服务商名称与推理提供方
// 是作者自述的公开标签，拒收网址与凭据形态；model_offerings 里的 endpoint / base_url
// 绝不进入生成配置或详情响应。

const (
	// maxModelConfigs 是一次投稿 / 编辑最多带几条生成配置（与 modelCalls 同口径）。
	maxModelConfigs = 50

	// maxModelConfigJSONLen 是单条生成配置（JSON 文本）的长度上限，与契约 maxLength 一致。
	// 最长合法值：model 128 + 自定义名称 100 + 推理提供方 100 + 推理强度 64 + 20 个工具
	// 名称（20×64）+ 量化 64，再加键名与转义；4096 足够又不至于让一条配置塞进一兆。
	maxModelConfigJSONLen = 4096

	// maxProviderNameLen 与 ck_demo_revision_models_provider_name 一致。
	maxProviderNameLen = 100
	// maxInferenceProviderLen 与 ck_demo_revision_models_inference_provider 一致。
	maxInferenceProviderLen = 100
	// maxReasoningEffortLen 与 ck_demo_revision_models_reasoning_effort 一致。
	maxReasoningEffortLen = 64
	// maxThinkingBudgetTokens 与 ck_demo_revision_models_thinking_budget 一致。
	maxThinkingBudgetTokens = 10_000_000
	// maxTools 与 ck_demo_revision_models_tools_used 的 cardinality 上限一致；
	// maxToolNameLen 是单个工具名的长度上限（库层 CHECK 不可对数组元素做子查询，由领域层挡）。
	maxTools       = 20
	maxToolNameLen = 64
	// maxQuantizationLen 与 ck_demo_revision_models_quantization 一致。
	maxQuantizationLen = 64
)

// 服务商类型与思考模式的合法取值，与库层 CHECK / 契约枚举逐字一致。
var (
	validProviderKinds = map[string]struct{}{
		"official":    {},
		"aggregator":  {},
		"self_hosted": {},
		"other":       {},
	}
	validThinkingModes = map[string]struct{}{
		"on":      {},
		"off":     {},
		"auto":    {},
		"unknown": {},
	}
)

// modelConfigInput 是 multipart 里一条 `modelConfigs` JSON 的原始形状。
//
// 字段名与契约描述逐字一致；不认识的键由 DisallowUnknownFields 拒绝，避免把拼错的键
// 静默丢掉（与 modelCalls 同一个理由：作者以为填上了，库里却是空）。
type modelConfigInput struct {
	Model                string              `json:"model"`
	Provider             *modelProviderInput `json:"provider"`
	InferenceProvider    string              `json:"inferenceProvider"`
	ThinkingMode         string              `json:"thinkingMode"`
	ReasoningEffort      string              `json:"reasoningEffort"`
	ThinkingBudgetTokens *int                `json:"thinkingBudgetTokens"`
	Tools                []string            `json:"tools"`
	Quantization         string              `json:"quantization"`
}

// modelProviderInput 是服务商输入的两种形态：
//   - 目录服务商：只给 Slug；
//   - 自定义服务商：给 Name + Kind（不写 providers 主数据）。
//
// 两种混填一律 400，不猜作者想选哪一个。
type modelProviderInput struct {
	Slug string `json:"slug"`
	Name string `json:"name"`
	Kind string `json:"kind"`
}

// generationConfig 是校验规范化之后、可以直接落库的配置；零值 = 未填写。
//
// ProviderID 非 0 表示目录服务商（此时 ProviderName / ProviderKind 为空）；
// ProviderID 为 0 且 ProviderName 非空表示自定义服务商。
type generationConfig struct {
	ProviderID           int64
	ProviderName         string
	ProviderKind         string
	InferenceProvider    string
	ThinkingMode         string
	ReasoningEffort      string
	ThinkingBudgetTokens int32
	Tools                []string
	Quantization         string
}

// isZero 判断这条配置是不是「未填写 / 显式清空」。
func (c generationConfig) isZero() bool {
	return c.ProviderID == 0 && c.ProviderName == "" && c.ProviderKind == "" &&
		c.InferenceProvider == "" && c.ThinkingMode == "" && c.ReasoningEffort == "" &&
		c.ThinkingBudgetTokens == 0 && len(c.Tools) == 0 && c.Quantization == ""
}

// preparedModelConfig 绑定模型指称与配置；ProviderSlug 在解析出模型后再查库换成 ProviderID。
type preparedModelConfig struct {
	ModelRef     string
	ProviderSlug string
	generationConfig
}

// parseModelConfigs 把 multipart 里重复出现的 `modelConfigs` 字段解成结构并校验。
//
// 与 parseModelCalls 相同的编码原因（multipart 字段值只能是字符串）与报错原则：
// 不认识的键、两个对象、超长、越界一律 400；错误信息不回显可能带凭据的原文。
func parseModelConfigs(raw []string) ([]preparedModelConfig, error) {
	if len(raw) == 0 {
		return nil, nil
	}
	if len(raw) > maxModelConfigs {
		return nil, fmt.Errorf("%w: 生成配置最多 %d 条，这次给了 %d 条", ErrInvalidInput, maxModelConfigs, len(raw))
	}
	out := make([]preparedModelConfig, 0, len(raw))
	for i, s := range raw {
		if !utf8.ValidString(s) {
			return nil, fmt.Errorf("%w: 第 %d 条生成配置不是合法的 UTF-8 文本", ErrInvalidInput, i+1)
		}
		if n := utf8.RuneCountInString(s); n > maxModelConfigJSONLen {
			return nil, fmt.Errorf("%w: 单条生成配置最长 %d 个字符，这条有 %d 个", ErrInvalidInput, maxModelConfigJSONLen, n)
		}
		var in modelConfigInput
		dec := json.NewDecoder(strings.NewReader(s))
		dec.DisallowUnknownFields()
		if err := dec.Decode(&in); err != nil {
			return nil, fmt.Errorf("%w: 第 %d 条生成配置不是一个合法的 JSON 对象：%v", ErrInvalidInput, i+1, err)
		}
		if err := dec.Decode(new(json.RawMessage)); err != io.EOF {
			return nil, fmt.Errorf("%w: 第 %d 条生成配置里只能有一个 JSON 对象（后面还有内容）", ErrInvalidInput, i+1)
		}
		prepared, err := prepareModelConfig(in, i+1)
		if err != nil {
			return nil, err
		}
		out = append(out, prepared)
	}
	return out, nil
}

// prepareModelConfig 校验并规范化一条配置；index 只用于错误定位。
func prepareModelConfig(in modelConfigInput, index int) (preparedModelConfig, error) {
	var out preparedModelConfig

	ref := strings.TrimSpace(in.Model)
	if ref == "" {
		return out, fmt.Errorf("%w: 第 %d 条生成配置缺模型指称（model）", ErrInvalidInput, index)
	}
	if n := utf8.RuneCountInString(ref); n > maxModelNameLen {
		return out, fmt.Errorf("%w: 第 %d 条生成配置的模型指称最长 %d 个字", ErrInvalidInput, index, maxModelNameLen)
	}
	out.ModelRef = ref

	if in.Provider != nil {
		slug := strings.TrimSpace(in.Provider.Slug)
		name := strings.TrimSpace(in.Provider.Name)
		kind := strings.TrimSpace(in.Provider.Kind)
		switch {
		case slug != "" && (name != "" || kind != ""):
			return out, fmt.Errorf("%w: 第 %d 条生成配置的 provider 只能给 slug，或给自定义 name 与 kind（二选一）", ErrInvalidInput, index)
		case slug != "":
			out.ProviderSlug = slug
		case name != "" || kind != "":
			if name == "" || kind == "" {
				return out, fmt.Errorf("%w: 第 %d 条生成配置的自定义服务商必须同时填 name 与 kind", ErrInvalidInput, index)
			}
			if err := validatePublicLabel("服务商名称", name, maxProviderNameLen, index); err != nil {
				return out, err
			}
			if _, ok := validProviderKinds[kind]; !ok {
				return out, fmt.Errorf("%w: 第 %d 条生成配置的服务商类型只能是 official / aggregator / self_hosted / other", ErrInvalidInput, index)
			}
			out.ProviderName = name
			out.ProviderKind = kind
		}
	}

	if v := strings.TrimSpace(in.InferenceProvider); v != "" {
		if err := validatePublicLabel("实际推理提供方", v, maxInferenceProviderLen, index); err != nil {
			return out, err
		}
		out.InferenceProvider = v
	}

	if v := strings.TrimSpace(in.ThinkingMode); v != "" {
		if _, ok := validThinkingModes[v]; !ok {
			return out, fmt.Errorf("%w: 第 %d 条生成配置的思考模式只能是 on / off / auto / unknown", ErrInvalidInput, index)
		}
		out.ThinkingMode = v
	}

	if v := strings.TrimSpace(in.ReasoningEffort); v != "" {
		if n := utf8.RuneCountInString(v); n > maxReasoningEffortLen {
			return out, fmt.Errorf("%w: 第 %d 条生成配置的推理强度最长 %d 个字", ErrInvalidInput, index, maxReasoningEffortLen)
		}
		out.ReasoningEffort = v
	}

	if in.ThinkingBudgetTokens != nil {
		v := *in.ThinkingBudgetTokens
		if v < 1 || v > maxThinkingBudgetTokens {
			return out, fmt.Errorf("%w: 第 %d 条生成配置的思考预算需在 1 到 %d 之间", ErrInvalidInput, index, maxThinkingBudgetTokens)
		}
		out.ThinkingBudgetTokens = int32(v)
	}

	if len(in.Tools) > maxTools {
		return out, fmt.Errorf("%w: 第 %d 条生成配置的使用工具最多 %d 个", ErrInvalidInput, index, maxTools)
	}
	if len(in.Tools) > 0 {
		seen := make(map[string]struct{}, len(in.Tools))
		tools := make([]string, 0, len(in.Tools))
		for j, rawTool := range in.Tools {
			tool := strings.TrimSpace(rawTool)
			if tool == "" {
				return out, fmt.Errorf("%w: 第 %d 条生成配置的第 %d 个工具名称为空", ErrInvalidInput, index, j+1)
			}
			if n := utf8.RuneCountInString(tool); n > maxToolNameLen {
				return out, fmt.Errorf("%w: 第 %d 条生成配置的第 %d 个工具名称最长 %d 个字", ErrInvalidInput, index, j+1, maxToolNameLen)
			}
			if _, dup := seen[tool]; dup {
				continue
			}
			seen[tool] = struct{}{}
			tools = append(tools, tool)
		}
		if len(tools) > 0 {
			out.Tools = tools
		}
	}

	if v := strings.TrimSpace(in.Quantization); v != "" {
		if n := utf8.RuneCountInString(v); n > maxQuantizationLen {
			return out, fmt.Errorf("%w: 第 %d 条生成配置的量化方式最长 %d 个字", ErrInvalidInput, index, maxQuantizationLen)
		}
		out.Quantization = v
	}

	// 关闭思考时不留下残留档位：库里也有同一条 CHECK，这里先给作者一句明确的话。
	if out.ThinkingMode == "off" && (out.ReasoningEffort != "" || out.ThinkingBudgetTokens != 0) {
		return out, fmt.Errorf("%w: 第 %d 条生成配置关闭思考（thinkingMode=off）时不能填推理强度或思考预算", ErrInvalidInput, index)
	}

	return out, nil
}

// validatePublicLabel 校验会写进公开详情的作者自述标签（自定义服务商名 / 实际推理提供方）。
//
// 它们不是接口地址，也不该夹带凭据：含 scheme / 路径开头、userinfo、查询串、片段或
// 控制字符一律拒收。错误信息不回显原文——被拒的输入可能正好带着口令。
func validatePublicLabel(field, value string, maxLen, index int) error {
	if n := utf8.RuneCountInString(value); n > maxLen {
		return fmt.Errorf("%w: 第 %d 条生成配置的%s最长 %d 个字", ErrInvalidInput, index, field, maxLen)
	}
	lower := strings.ToLower(value)
	if strings.Contains(value, "://") || strings.HasPrefix(value, "//") ||
		strings.HasPrefix(lower, "http:") || strings.HasPrefix(lower, "https:") ||
		strings.ContainsAny(value, "@?#") {
		return fmt.Errorf("%w: 第 %d 条生成配置的%s不能是网址或包含凭据", ErrInvalidInput, index, field)
	}
	for _, r := range value {
		if unicode.IsControl(r) {
			return fmt.Errorf("%w: 第 %d 条生成配置的%s不能包含控制字符", ErrInvalidInput, index, field)
		}
	}
	return nil
}

// revisionGenerationConfigs 读出上一版给每个模型记的生成配置，改稿时当作默认值。
//
// 只服务「带过来」：显式给了该模型的 modelConfigs 时由调用方整体覆盖（含显式清空），
// 没给的模型沿用这里读到的值（#831 沿用 checkpoint 的带过来策略）。
func revisionGenerationConfigs(ctx context.Context, q *store.Queries, revisionID int64) (map[int64]generationConfig, error) {
	rows, err := q.ListRevisionModelConfigs(ctx, revisionID)
	if err != nil {
		return nil, fmt.Errorf("读上一版的模型生成配置失败: %w", err)
	}
	out := make(map[int64]generationConfig, len(rows))
	for _, r := range rows {
		cfg := generationConfig{
			ProviderName:         r.ProviderName,
			ProviderKind:         r.ProviderKind,
			InferenceProvider:    r.InferenceProvider,
			ThinkingMode:         r.ThinkingMode,
			ReasoningEffort:      r.ReasoningEffort,
			ThinkingBudgetTokens: r.ThinkingBudgetTokens,
			Tools:                r.ToolsUsed,
			Quantization:         r.Quantization,
		}
		if r.ProviderID.Valid {
			// 目录服务商：自定义列在库里本来就是 NULL，这里不用再带回。
			cfg.ProviderID = r.ProviderID.Int64
			cfg.ProviderName = ""
			cfg.ProviderKind = ""
		}
		out[r.ModelID] = cfg
	}
	return out, nil
}

// resolveActiveProviderID 把目录服务商 slug 换成 id；不存在或已停用一律 400。
//
// 历史版本里已经写下的 provider_id 不受影响；这里管的是新写入的配置。
func resolveActiveProviderID(ctx context.Context, q *store.Queries, slug string, cache map[string]int64) (int64, error) {
	if id, ok := cache[slug]; ok {
		return id, nil
	}
	row, err := q.ResolveActiveProvider(ctx, slug)
	if errors.Is(err, pgx.ErrNoRows) {
		return 0, fmt.Errorf("%w: 服务商目录里没有或已停用：%s", ErrInvalidInput, abbreviate(slug))
	}
	if err != nil {
		return 0, fmt.Errorf("查服务商失败: %w", err)
	}
	cache[slug] = row.ID
	return row.ID, nil
}

// textArg 把空串映射成 NULL；生成配置里「未填」统一是 NULL。
func textArg(v string) pgtype.Text {
	if v == "" {
		return pgtype.Text{}
	}
	return pgtype.Text{String: v, Valid: true}
}

// int8Arg 把 0 映射成 NULL。
func int8Arg(v int64) pgtype.Int8 {
	if v == 0 {
		return pgtype.Int8{}
	}
	return pgtype.Int8{Int64: v, Valid: true}
}

// int4Arg 把 0 映射成 NULL。
func int4Arg(v int32) pgtype.Int4 {
	if v == 0 {
		return pgtype.Int4{}
	}
	return pgtype.Int4{Int32: v, Valid: true}
}

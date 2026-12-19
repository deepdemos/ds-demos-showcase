package demo

import (
	"context"
	"errors"
	"os"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"
)

// 生成配置（#831）的领域层验收。
//
// 分两层：纯解析/校验用例不连库，钉住「未填 ≠ 默认档位」「关闭思考不留残档」
// 「公开标签不收网址/凭据」这些口径；集成用例连真库，钉住按版本、按模型独立存取、
// 改稿带过来、显式覆盖/清空、回滚复制，以及目录/自定义服务商两套形态落库不混。

func TestParseModelConfigsNormalizesValidConfig(t *testing.T) {
	got, err := parseModelConfigs([]string{
		`{"model":" deepseek-v4-flash ","provider":{"slug":" deepseek "},"inferenceProvider":"  DeepSeek  ","thinkingMode":"on","reasoningEffort":" high ","thinkingBudgetTokens":1024,"tools":[" Claude Code ","Claude Code","MCP"],"quantization":" fp8 "}`,
		`{"model":"another","provider":{"name":" 本地 Ollama ","kind":"self_hosted"},"thinkingMode":"unknown"}`,
		`{"model":"empty"}`,
	})
	if err != nil {
		t.Fatalf("解析合法配置失败: %v", err)
	}
	if len(got) != 3 {
		t.Fatalf("解析出 %d 条，想要 3", len(got))
	}
	a := got[0]
	if a.ModelRef != "deepseek-v4-flash" || a.ProviderSlug != "deepseek" {
		t.Fatalf("第 1 条模型/目录服务商 = %q/%q，想要 deepseek-v4-flash/deepseek", a.ModelRef, a.ProviderSlug)
	}
	if a.ProviderName != "" || a.ProviderKind != "" {
		t.Fatalf("目录服务商不该带自定义名称/类型：%+v", a)
	}
	if a.InferenceProvider != "DeepSeek" || a.ThinkingMode != "on" || a.ReasoningEffort != "high" ||
		a.ThinkingBudgetTokens != 1024 || a.Quantization != "fp8" {
		t.Fatalf("第 1 条配置字段不对：%+v", a)
	}
	if len(a.Tools) != 2 || a.Tools[0] != "Claude Code" || a.Tools[1] != "MCP" {
		t.Fatalf("工具应去空白、去重并保持顺序，实际 %#v", a.Tools)
	}

	b := got[1]
	if b.ProviderSlug != "" || b.ProviderName != "本地 Ollama" || b.ProviderKind != "self_hosted" {
		t.Fatalf("第 2 条自定义服务商不对：%+v", b)
	}
	if b.ThinkingMode != "unknown" || b.ReasoningEffort != "" || b.ThinkingBudgetTokens != 0 || b.Tools != nil {
		t.Fatalf("第 2 条只填了显式 unknown，不该推断出别的档位：%+v", b)
	}
	if !got[2].generationConfig.isZero() {
		t.Fatalf("只写 model 的项应当显式清空配置：%+v", got[2])
	}
}

func TestParseModelConfigsRejectsInvalid(t *testing.T) {
	tooMany := make([]string, maxModelConfigs+1)
	for i := range tooMany {
		tooMany[i] = `{"model":"m"}`
	}
	long := `{"model":"m","quantization":"` + strings.Repeat("x", maxModelConfigJSONLen) + `"}`
	cases := []struct {
		name    string
		raw     []string
		want    string
		notWant string
	}{
		{"不是 JSON", []string{`model=m`}, "JSON 对象", ""},
		{"两个对象", []string{`{"model":"m"}{"model":"m"}`}, "只能有一个 JSON 对象", ""},
		{"拼错的键", []string{`{"model":"m","thinking":"on"}`}, "JSON 对象", ""},
		{"缺模型", []string{`{"provider":{"slug":"deepseek"}}`}, "缺模型指称", ""},
		{"模型超长", []string{`{"model":"` + strings.Repeat("m", maxModelNameLen+1) + `"}`}, "模型指称最长", ""},
		{"单条超长", []string{long}, "单条生成配置最长", ""},
		{"条数超限", tooMany, "生成配置最多", ""},
		{"目录与自定义混填", []string{`{"model":"m","provider":{"slug":"x","name":"y","kind":"official"}}`}, "二选一", ""},
		{"自定义缺 kind", []string{`{"model":"m","provider":{"name":"本地"}}`}, "同时填 name 与 kind", ""},
		{"自定义缺 name", []string{`{"model":"m","provider":{"kind":"self_hosted"}}`}, "同时填 name 与 kind", ""},
		{"自定义类型非法", []string{`{"model":"m","provider":{"name":"本地","kind":"local"}}`}, "服务商类型", ""},
		{"服务商名称是网址", []string{`{"model":"m","provider":{"name":"https://10.0.0.5:8000/v1","kind":"self_hosted"}}`}, "不能是网址或包含凭据", "10.0.0.5"},
		{"服务商名称夹带口令", []string{`{"model":"m","provider":{"name":"user:secret@host","kind":"aggregator"}}`}, "不能是网址或包含凭据", "secret"},
		{"推理提供方夹带控制字符", []string{`{"model":"m","inferenceProvider":"a\nb"}`}, "不能包含控制字符", ""},
		{"推理提供方是网址", []string{`{"model":"m","inferenceProvider":"https://host/v1"}`}, "不能是网址或包含凭据", "host"},
		{"思考模式非法", []string{`{"model":"m","thinkingMode":"maybe"}`}, "思考模式只能是", ""},
		{"推理强度超长", []string{`{"model":"m","reasoningEffort":"` + strings.Repeat("e", maxReasoningEffortLen+1) + `"}`}, "推理强度最长", ""},
		{"思考预算为 0", []string{`{"model":"m","thinkingBudgetTokens":0}`}, "思考预算需在", ""},
		{"思考预算超上限", []string{`{"model":"m","thinkingBudgetTokens":10000001}`}, "思考预算需在", ""},
		{"工具超条数", []string{`{"model":"m","tools":["a","b","c","d","e","f","g","h","i","j","k","l","m","n","o","p","q","r","s","t","u"]}`}, "最多 20 个", ""},
		{"工具为空串", []string{`{"model":"m","tools":["  "]}`}, "工具名称为空", ""},
		{"工具名超长", []string{`{"model":"m","tools":["` + strings.Repeat("t", maxToolNameLen+1) + `"]}`}, "工具名称最长", ""},
		{"量化方式超长", []string{`{"model":"m","quantization":"` + strings.Repeat("q", maxQuantizationLen+1) + `"}`}, "量化方式最长", ""},
		{"关闭思考仍有强度", []string{`{"model":"m","thinkingMode":"off","reasoningEffort":"high"}`}, "关闭思考", ""},
		{"关闭思考仍有预算", []string{`{"model":"m","thinkingMode":"off","thinkingBudgetTokens":1024}`}, "关闭思考", ""},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			_, err := parseModelConfigs(c.raw)
			if !errors.Is(err, ErrInvalidInput) {
				t.Fatalf("期望 ErrInvalidInput（→400），实际 %v", err)
			}
			if !strings.Contains(err.Error(), c.want) {
				t.Fatalf("错误信息里应当有 %q，实际 %q", c.want, err.Error())
			}
			if c.notWant != "" && strings.Contains(err.Error(), c.notWant) {
				t.Fatalf("400 正文不该回显可能带凭据的输入（出现了 %q）：%q", c.notWant, err.Error())
			}
		})
	}
}

// storedGenerationConfig 是 demo_revision_models 一行的配置列。
type storedGenerationConfig struct {
	ProviderID        pgtype.Int8
	ProviderName      pgtype.Text
	ProviderKind      pgtype.Text
	InferenceProvider pgtype.Text
	ThinkingMode      pgtype.Text
	ReasoningEffort   pgtype.Text
	Budget            pgtype.Int4
	Tools             []string
	Quantization      pgtype.Text
}

func readGenerationConfig(t *testing.T, pool *pgxpool.Pool, slug string, modelID int64) storedGenerationConfig {
	t.Helper()
	var out storedGenerationConfig
	err := pool.QueryRow(context.Background(), `
		SELECT rm.provider_id, rm.provider_name, rm.provider_kind, rm.inference_provider,
		       rm.thinking_mode, rm.reasoning_effort, rm.thinking_budget_tokens,
		       rm.tools_used, rm.quantization
		FROM demo_revision_models rm
		JOIN demos d ON d.current_revision_id = rm.revision_id
		WHERE d.slug = $1 AND rm.model_id = $2`, slug, modelID).Scan(
		&out.ProviderID, &out.ProviderName, &out.ProviderKind, &out.InferenceProvider,
		&out.ThinkingMode, &out.ReasoningEffort, &out.Budget, &out.Tools, &out.Quantization)
	if err != nil {
		t.Fatalf("读生成配置失败（%s / %d）: %v", slug, modelID, err)
	}
	return out
}

func submitWithConfigs(t *testing.T, s *Service, authorID int64, title string, slugs, calls, configs []string) string {
	t.Helper()
	res, err := trySubmitWithConfigs(t, s, authorID, title, slugs, calls, configs)
	if err != nil {
		t.Fatalf("投稿失败: %v", err)
	}
	return res.Slug
}

func trySubmitWithConfigs(t *testing.T, s *Service, authorID int64, title string, slugs, calls, configs []string) (SubmitResult, error) {
	t.Helper()
	zipPath := buildZip(t, map[string]string{"index.html": "<!doctype html><p>gc</p>"})
	info, err := os.Stat(zipPath)
	if err != nil {
		t.Fatalf("读包大小失败: %v", err)
	}
	return s.Submit(context.Background(), SubmitInput{
		AuthorID:     authorID,
		Title:        title,
		Description:  "生成配置",
		DemoType:     "web",
		PackagePath:  zipPath,
		PackageName:  "demo.zip",
		PackageSize:  info.Size(),
		ModelSlugs:   slugs,
		ModelCalls:   calls,
		ModelConfigs: configs,
	})
}

// mkGenerationProvider 直接写 providers 目录行：目前没有同步/管理写入端点（已知松点）。
func mkGenerationProvider(t *testing.T, pool *pgxpool.Pool, slug, name, kind, status string) int64 {
	t.Helper()
	var id int64
	if err := pool.QueryRow(context.Background(), `
		INSERT INTO providers (slug, name, kind, status)
		VALUES ($1, $2, $3, $4)
		ON CONFLICT (slug) DO UPDATE SET name = EXCLUDED.name, kind = EXCLUDED.kind, status = EXCLUDED.status
		RETURNING id`, slug, name, kind, status).Scan(&id); err != nil {
		t.Fatalf("插入服务商 %s 失败: %v", slug, err)
	}
	t.Cleanup(func() {
		ctx := context.Background()
		_, _ = pool.Exec(ctx, `UPDATE demo_revision_models SET provider_id = NULL WHERE provider_id = $1`, id)
		_, _ = pool.Exec(ctx, `DELETE FROM providers WHERE id = $1`, id)
	})
	return id
}

func countDemosByAuthor(t *testing.T, pool *pgxpool.Pool, authorID int64) int {
	t.Helper()
	var n int
	if err := pool.QueryRow(context.Background(), `SELECT count(*) FROM demos WHERE author_id = $1`, authorID).Scan(&n); err != nil {
		t.Fatalf("数作品失败: %v", err)
	}
	return n
}

func TestIntegrationSubmitGenerationConfigPerModel(t *testing.T) {
	pool := testPool(t)
	s := testService(t, pool)
	author := mkAuthor(t, pool, "gc-submit")
	modelA := mkAliasTestModel(t, pool, "it-gc-a", "生成配置模型甲")
	modelB := mkAliasTestModel(t, pool, "it-gc-b", "生成配置模型乙")
	cleanupEndpointTest(t, pool, author, modelA)
	cleanupEndpointTest(t, pool, author, modelB)
	providerID := mkGenerationProvider(t, pool, "it-gc-dir", "目录官方", "official", "active")

	slug := submitWithConfigs(t, s, author, "生成配置·按模型独立",
		[]string{"it-gc-a", "it-gc-b"}, nil, []string{
			`{"model":"it-gc-a","provider":{"slug":"it-gc-dir"},"inferenceProvider":"DeepSeek","thinkingMode":"on","reasoningEffort":"high","thinkingBudgetTokens":4096,"tools":["Claude Code","MCP"],"quantization":"fp8"}`,
			`{"model":"it-gc-b","provider":{"name":"本地 Ollama","kind":"self_hosted"},"thinkingMode":"off"}`,
		})

	a := readGenerationConfig(t, pool, slug, modelA)
	if !a.ProviderID.Valid || a.ProviderID.Int64 != providerID || a.ProviderName.Valid || a.ProviderKind.Valid {
		t.Fatalf("甲的服务商应为目录引用 %d 且自定义列为 NULL：%+v", providerID, a)
	}
	if a.InferenceProvider.String != "DeepSeek" || a.ThinkingMode.String != "on" || a.ReasoningEffort.String != "high" ||
		a.Budget.Int32 != 4096 || a.Quantization.String != "fp8" {
		t.Fatalf("甲的配置字段不对：%+v", a)
	}
	if len(a.Tools) != 2 || a.Tools[0] != "Claude Code" || a.Tools[1] != "MCP" {
		t.Fatalf("甲的工具 = %#v，想要 [Claude Code MCP]", a.Tools)
	}

	b := readGenerationConfig(t, pool, slug, modelB)
	if b.ProviderID.Valid || b.ProviderName.String != "本地 Ollama" || b.ProviderKind.String != "self_hosted" {
		t.Fatalf("乙的服务商应为自定义名称/类型且 provider_id 为 NULL：%+v", b)
	}
	if b.ThinkingMode.String != "off" || b.ReasoningEffort.Valid || b.Budget.Valid || b.Tools != nil {
		t.Fatalf("乙只填了关闭思考，不该沾上甲的档位或工具：%+v", b)
	}
}

func TestIntegrationSubmitWithoutGenerationConfigStaysNull(t *testing.T) {
	pool := testPool(t)
	s := testService(t, pool)
	author := mkAuthor(t, pool, "gc-empty")
	modelID := mkAliasTestModel(t, pool, "it-gc-empty", "生成配置空模型")
	cleanupEndpointTest(t, pool, author, modelID)

	slug := submitWithConfigs(t, s, author, "未填写配置照常投稿", []string{"it-gc-empty"}, nil, nil)
	got := readGenerationConfig(t, pool, slug, modelID)
	if got.ProviderID.Valid || got.ProviderName.Valid || got.ProviderKind.Valid || got.InferenceProvider.Valid ||
		got.ThinkingMode.Valid || got.ReasoningEffort.Valid || got.Budget.Valid || got.Tools != nil || got.Quantization.Valid {
		t.Fatalf("未填写任何生成配置时所有列都应为 NULL（不推断默认档位）：%+v", got)
	}
}

func TestIntegrationGenerationConfigRejectsUnknownModelAndProvider(t *testing.T) {
	pool := testPool(t)
	s := testService(t, pool)
	author := mkAuthor(t, pool, "gc-reject")
	modelID := mkAliasTestModel(t, pool, "it-gc-rej", "生成配置拒收模型")
	cleanupEndpointTest(t, pool, author, modelID)
	mkGenerationProvider(t, pool, "it-gc-hidden", "已停用服务商", "aggregator", "hidden")

	cases := []struct {
		name    string
		configs []string
		want    string
	}{
		{"目录里没有的模型", []string{`{"model":"生成配置里不存在的模型名","thinkingMode":"on"}`}, "生成配置里不存在的模型名"},
		{"目录里没有的服务商", []string{`{"model":"it-gc-rej","provider":{"slug":"it-gc-missing-provider"}}`}, "服务商目录里没有或已停用"},
		{"已停用的服务商", []string{`{"model":"it-gc-rej","provider":{"slug":"it-gc-hidden"}}`}, "服务商目录里没有或已停用"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			_, err := trySubmitWithConfigs(t, s, author, "拒收 "+c.name, []string{"it-gc-rej"}, nil, c.configs)
			if !errors.Is(err, ErrInvalidInput) {
				t.Fatalf("期望 ErrInvalidInput（→400），实际 %v", err)
			}
			if !strings.Contains(err.Error(), c.want) {
				t.Fatalf("错误信息里应当有 %q，实际 %q", c.want, err.Error())
			}
		})
	}
	if n := countDemosByAuthor(t, pool, author); n != 0 {
		t.Fatalf("被拒的投稿不该留下作品行，实际 %d 条", n)
	}
}

func TestIntegrationGenerationConfigAloneDeclaresModel(t *testing.T) {
	pool := testPool(t)
	s := testService(t, pool)
	author := mkAuthor(t, pool, "gc-alone")
	modelID := mkAliasTestModel(t, pool, "it-gc-alone", "生成配置独立声明")
	cleanupEndpointTest(t, pool, author, modelID)

	slug := submitWithConfigs(t, s, author, "只写生成配置也算声明", nil, nil,
		[]string{`{"model":"it-gc-alone","thinkingMode":"auto"}`})
	rev := currentRevisionID(t, pool, slug)
	if !hasDeclaration(t, pool, rev, modelID) {
		t.Fatal("只写 modelConfigs 也应当声明模型（与 modelCalls 同口径）")
	}
	if got := readGenerationConfig(t, pool, slug, modelID); got.ThinkingMode.String != "auto" {
		t.Fatalf("thinking_mode = %q，想要 auto", got.ThinkingMode.String)
	}
}

func TestIntegrationUpdateCarriesAndOverridesGenerationConfig(t *testing.T) {
	pool := testPool(t)
	s := testService(t, pool)
	author := mkAuthor(t, pool, "gc-update")
	modelA := mkAliasTestModel(t, pool, "it-gc-up-a", "生成配置更新甲")
	modelB := mkAliasTestModel(t, pool, "it-gc-up-b", "生成配置更新乙")
	cleanupEndpointTest(t, pool, author, modelA)
	cleanupEndpointTest(t, pool, author, modelB)
	providerID := mkGenerationProvider(t, pool, "it-gc-up-dir", "更新目录服务商", "aggregator", "active")
	ctx := context.Background()

	slug := submitWithConfigs(t, s, author, "改稿带生成配置·第一版",
		[]string{"it-gc-up-a", "it-gc-up-b"}, nil, []string{
			`{"model":"it-gc-up-a","provider":{"slug":"it-gc-up-dir"},"inferenceProvider":"DeepSeek","thinkingMode":"on","reasoningEffort":"high","thinkingBudgetTokens":2048,"tools":["MCP"],"quantization":"fp8"}`,
			`{"model":"it-gc-up-b","provider":{"name":"本地 vLLM","kind":"self_hosted"},"thinkingMode":"unknown"}`,
		})
	approveAndPublish(t, pool, slug)

	// 1) 只改标题、不带 modelConfigs：两个模型的配置都从上一版带过来。
	if _, err := s.Update(ctx, UpdateInput{
		AuthorID:   author,
		Slug:       slug,
		Title:      "改稿带生成配置·只改标题",
		ModelSlugs: []string{"it-gc-up-a", "it-gc-up-b"},
	}); err != nil {
		t.Fatalf("改稿失败: %v", err)
	}
	a := readGenerationConfig(t, pool, slug, modelA)
	if !a.ProviderID.Valid || a.ProviderID.Int64 != providerID || a.ReasoningEffort.String != "high" ||
		a.Budget.Int32 != 2048 || len(a.Tools) != 1 || a.Quantization.String != "fp8" {
		t.Fatalf("只改标题后甲的配置应原样带过来：%+v", a)
	}
	b := readGenerationConfig(t, pool, slug, modelB)
	if b.ProviderName.String != "本地 vLLM" || b.ProviderKind.String != "self_hosted" || b.ThinkingMode.String != "unknown" {
		t.Fatalf("只改标题后乙的自定义服务商/未知档位应带过来：%+v", b)
	}

	// 2) 显式给甲新配置、不给乙：甲整体覆盖（含清掉服务商与工具），乙继续带过来。
	if _, err := s.Update(ctx, UpdateInput{
		AuthorID:     author,
		Slug:         slug,
		Title:        "改稿带生成配置·覆盖甲",
		ModelSlugs:   []string{"it-gc-up-a", "it-gc-up-b"},
		ModelConfigs: []string{`{"model":"it-gc-up-a","thinkingMode":"off"}`},
	}); err != nil {
		t.Fatalf("改稿失败: %v", err)
	}
	a = readGenerationConfig(t, pool, slug, modelA)
	if a.ProviderID.Valid || a.ProviderName.Valid || a.InferenceProvider.Valid || a.ReasoningEffort.Valid ||
		a.Budget.Valid || a.Tools != nil || a.Quantization.Valid || a.ThinkingMode.String != "off" {
		t.Fatalf("显式给了甲的配置应当整体覆盖、不留旧字段：%+v", a)
	}
	b = readGenerationConfig(t, pool, slug, modelB)
	if b.ProviderName.String != "本地 vLLM" || b.ThinkingMode.String != "unknown" {
		t.Fatalf("没给乙的配置应继续沿用上一版：%+v", b)
	}

	// 3) 只写 {"model":"甲"}：显式清空甲的配置；乙仍沿用。
	if _, err := s.Update(ctx, UpdateInput{
		AuthorID:     author,
		Slug:         slug,
		Title:        "改稿带生成配置·清空甲",
		ModelSlugs:   []string{"it-gc-up-a", "it-gc-up-b"},
		ModelConfigs: []string{`{"model":"it-gc-up-a"}`},
	}); err != nil {
		t.Fatalf("改稿失败: %v", err)
	}
	a = readGenerationConfig(t, pool, slug, modelA)
	if a.ProviderID.Valid || a.ProviderName.Valid || a.ProviderKind.Valid || a.InferenceProvider.Valid ||
		a.ThinkingMode.Valid || a.ReasoningEffort.Valid || a.Budget.Valid || a.Tools != nil || a.Quantization.Valid {
		t.Fatalf("只写 model 应显式清空甲的配置：%+v", a)
	}
	b = readGenerationConfig(t, pool, slug, modelB)
	if b.ProviderName.String != "本地 vLLM" {
		t.Fatalf("乙的配置不该被甲的清空影响：%+v", b)
	}
}

func TestIntegrationRestoreCopiesGenerationConfig(t *testing.T) {
	pool := testPool(t)
	s := testService(t, pool)
	author := mkAuthor(t, pool, "gc-restore")
	modelID := mkAliasTestModel(t, pool, "it-gc-restore", "生成配置回滚模型")
	cleanupEndpointTest(t, pool, author, modelID)
	ctx := context.Background()

	slug := submitWithConfigs(t, s, author, "回滚带生成配置·第一版", []string{"it-gc-restore"}, nil,
		[]string{`{"model":"it-gc-restore","provider":{"name":"自建网关","kind":"other"},"inferenceProvider":"DeepSeek","thinkingMode":"on","reasoningEffort":"max","thinkingBudgetTokens":8192,"tools":["Cursor"],"quantization":"Q4_K_M"}`})
	approveAndPublish(t, pool, slug)

	if _, err := s.Update(ctx, UpdateInput{
		AuthorID:     author,
		Slug:         slug,
		Title:        "回滚带生成配置·第二版",
		ModelSlugs:   []string{"it-gc-restore"},
		ModelConfigs: []string{`{"model":"it-gc-restore","thinkingMode":"off"}`},
	}); err != nil {
		t.Fatalf("改稿失败: %v", err)
	}
	if _, err := s.Restore(ctx, slug, 1, author); err != nil {
		t.Fatalf("回滚失败: %v", err)
	}
	got := readGenerationConfig(t, pool, slug, modelID)
	if got.ProviderName.String != "自建网关" || got.ProviderKind.String != "other" ||
		got.InferenceProvider.String != "DeepSeek" || got.ThinkingMode.String != "on" ||
		got.ReasoningEffort.String != "max" || got.Budget.Int32 != 8192 ||
		len(got.Tools) != 1 || got.Tools[0] != "Cursor" || got.Quantization.String != "Q4_K_M" {
		t.Fatalf("回滚到第 1 版应复制那一版的生成配置：%+v", got)
	}
}

// TestIntegrationGenerationConfigDatabaseChecks 钉住库层 CHECK 真的是最后一道：
// 领域层校验被绕过时，关闭思考残留档位、服务商两套形态混填、越界都写不进去。
func TestIntegrationGenerationConfigDatabaseChecks(t *testing.T) {
	pool := testPool(t)
	s := testService(t, pool)
	author := mkAuthor(t, pool, "gc-checks")
	modelID := mkAliasTestModel(t, pool, "it-gc-checks", "生成配置约束模型")
	cleanupEndpointTest(t, pool, author, modelID)
	providerID := mkGenerationProvider(t, pool, "it-gc-checks-prov", "约束服务商", "official", "active")
	slug := submitWithConfigs(t, s, author, "生成配置·库层约束", []string{"it-gc-checks"}, nil, nil)
	ctx := context.Background()

	for _, c := range []struct {
		name string
		sql  string
		args []any
	}{
		{"关闭思考残留强度", `UPDATE demo_revision_models rm SET thinking_mode='off', reasoning_effort='high' FROM demos d WHERE d.slug=$1 AND d.current_revision_id=rm.revision_id AND rm.model_id=$2`, []any{slug, modelID}},
		{"目录服务商混填自定义列", `UPDATE demo_revision_models rm SET provider_id=$3, provider_name='自定义' FROM demos d WHERE d.slug=$1 AND d.current_revision_id=rm.revision_id AND rm.model_id=$2`, []any{slug, modelID, providerID}},
		{"思考预算越界", `UPDATE demo_revision_models rm SET thinking_budget_tokens=0 FROM demos d WHERE d.slug=$1 AND d.current_revision_id=rm.revision_id AND rm.model_id=$2`, []any{slug, modelID}},
		{"思考模式非法", `UPDATE demo_revision_models rm SET thinking_mode='maybe' FROM demos d WHERE d.slug=$1 AND d.current_revision_id=rm.revision_id AND rm.model_id=$2`, []any{slug, modelID}},
		{"工具数组超长", `UPDATE demo_revision_models rm SET tools_used=ARRAY['a','b','c','d','e','f','g','h','i','j','k','l','m','n','o','p','q','r','s','t','u'] FROM demos d WHERE d.slug=$1 AND d.current_revision_id=rm.revision_id AND rm.model_id=$2`, []any{slug, modelID}},
	} {
		t.Run(c.name, func(t *testing.T) {
			if _, err := pool.Exec(ctx, c.sql, c.args...); err == nil {
				t.Fatalf("%s 应当被库层 CHECK 拒绝，实际写进去了", c.name)
			}
		})
	}
}

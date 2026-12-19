package httpapi

import (
	"bytes"
	"context"
	"encoding/json"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/api"
)

// 生成配置（#831）在 HTTP 层的验收：
//   - multipart 里重复的 modelConfigs 被逐项解析，详情按版本返回 config（作者当前版、访客公开版）；
//   - 公开详情只出 ProviderRef（slug/name/kind），不带 providerId、接口地址或凭据；
//   - 旧客户端不带 modelConfigs 只改标题时，上一版配置被带过来；
//   - 坏输入走 400，正文点名原因且不回显可能带凭据的输入。

type generationDetailConfig struct {
	Provider *struct {
		Slug string `json:"slug"`
		Name string `json:"name"`
		Kind string `json:"kind"`
	} `json:"provider"`
	InferenceProvider    *string   `json:"inferenceProvider"`
	ThinkingMode         *string   `json:"thinkingMode"`
	ReasoningEffort      *string   `json:"reasoningEffort"`
	ThinkingBudgetTokens *int      `json:"thinkingBudgetTokens"`
	Tools                *[]string `json:"tools"`
	Quantization         *string   `json:"quantization"`
}

type generationDetailBody struct {
	Models []struct {
		Slug             string                  `json:"slug"`
		GenerationConfig *generationDetailConfig `json:"generationConfig"`
	} `json:"models"`
}

func generationOf(t *testing.T, rec *httptest.ResponseRecorder, modelSlug string) *generationDetailConfig {
	t.Helper()
	if rec.Code != http.StatusOK {
		t.Fatalf("读详情 = %d，想要 200；响应体：%s", rec.Code, rec.Body.String())
	}
	var body generationDetailBody
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("解析详情失败: %v；响应体：%s", err, rec.Body.String())
	}
	for _, m := range body.Models {
		if m.Slug == modelSlug {
			return m.GenerationConfig
		}
	}
	t.Fatalf("详情里没有模型 %q：%s", modelSlug, rec.Body.String())
	return nil
}

func submitWithConfigsHTTP(t *testing.T, h *Handler, sid, title string, slugs, calls, configs []string) *httptest.ResponseRecorder {
	t.Helper()
	var buf bytes.Buffer
	mw := multipart.NewWriter(&buf)
	for _, kv := range [][2]string{{"title", title}, {"description", "简介"}, {"demoType", "web"}} {
		if err := mw.WriteField(kv[0], kv[1]); err != nil {
			t.Fatal(err)
		}
	}
	for _, s := range slugs {
		if err := mw.WriteField("modelSlugs", s); err != nil {
			t.Fatal(err)
		}
	}
	for _, c := range calls {
		if err := mw.WriteField("modelCalls", c); err != nil {
			t.Fatal(err)
		}
	}
	for _, c := range configs {
		if err := mw.WriteField("modelConfigs", c); err != nil {
			t.Fatal(err)
		}
	}
	part, err := mw.CreateFormFile("package", "index.html")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := part.Write([]byte("<!doctype html><p>gc</p>")); err != nil {
		t.Fatal(err)
	}
	if err := mw.Close(); err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest(http.MethodPost, "/api/v1/demos", &buf)
	req.Header.Set("Content-Type", mw.FormDataContentType())
	req.AddCookie(&http.Cookie{Name: sessionCookie, Value: sid})
	rec := httptest.NewRecorder()
	h.SubmitDemo(rec, req, api.SubmitDemoParams{})
	return rec
}

func updateWithConfigsHTTP(t *testing.T, h *Handler, sid, slug, title string, slugs, configs []string) *httptest.ResponseRecorder {
	t.Helper()
	var buf bytes.Buffer
	mw := multipart.NewWriter(&buf)
	if err := mw.WriteField("title", title); err != nil {
		t.Fatal(err)
	}
	for _, s := range slugs {
		if err := mw.WriteField("modelSlugs", s); err != nil {
			t.Fatal(err)
		}
	}
	for _, c := range configs {
		if err := mw.WriteField("modelConfigs", c); err != nil {
			t.Fatal(err)
		}
	}
	if err := mw.Close(); err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest(http.MethodPut, "/api/v1/demos/"+slug, &buf)
	req.Header.Set("Content-Type", mw.FormDataContentType())
	req.AddCookie(&http.Cookie{Name: sessionCookie, Value: sid})
	rec := httptest.NewRecorder()
	NewRouter(h, nil, nil).ServeHTTP(rec, req)
	return rec
}

func mkHTTPProvider(t *testing.T, pool *pgxpool.Pool, slug, name, kind, status string) int64 {
	t.Helper()
	var id int64
	if err := pool.QueryRow(context.Background(), `
		INSERT INTO providers (slug, name, kind, status) VALUES ($1, $2, $3, $4)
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

func TestIntegrationGenerationConfigOverHTTP(t *testing.T) {
	h, idSvc, pool := newModelTestHandler(t)
	tag := uniq()
	modelA := "it-gc-http-a-" + tag
	modelB := "it-gc-http-b-" + tag
	insertModel(t, pool, modelA, "HTTP生成配置甲", "active")
	insertModel(t, pool, modelB, "HTTP生成配置乙", "active")
	providerSlug := "it-gc-http-prov-" + tag
	mkHTTPProvider(t, pool, providerSlug, "目录聚合平台", "aggregator", "active")

	acc, sid := registerVerified(t, pool, idSvc, registerInputFor(t, "生成配置HTTP作者"))
	t.Cleanup(func() { cleanupAuthor(t, pool, acc.Sub) })

	secretEndpoint := "https://private.router.internal:8443/v1"
	rec := submitWithConfigsHTTP(t, h, sid, "生成配置·HTTP", []string{modelA, modelB}, []string{
		`{"ref":"` + modelA + `","endpoint":"` + secretEndpoint + `"}`,
	}, []string{
		`{"model":"` + modelA + `","provider":{"slug":"` + providerSlug + `"},"inferenceProvider":"DeepSeek","thinkingMode":"on","reasoningEffort":"medium","thinkingBudgetTokens":2048,"tools":["Claude Code","MCP"],"quantization":"fp8"}`,
		`{"model":"` + modelB + `","provider":{"name":"本地 Ollama","kind":"self_hosted"},"thinkingMode":"unknown"}`,
	})
	if rec.Code != http.StatusCreated {
		t.Fatalf("投稿 = %d，想要 201；响应体：%s", rec.Code, rec.Body.String())
	}
	var created struct {
		Slug string `json:"slug"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &created); err != nil || created.Slug == "" {
		t.Fatalf("解析投稿回执失败: %v；响应体：%s", err, rec.Body.String())
	}

	detail := getDemoAs(t, h, created.Slug, sid)
	cfgA := generationOf(t, detail, modelA)
	if cfgA == nil || cfgA.Provider == nil {
		t.Fatalf("甲的生成配置或服务商为 nil：%s", detail.Body.String())
	}
	if cfgA.Provider.Slug != providerSlug || cfgA.Provider.Name != "目录聚合平台" || cfgA.Provider.Kind != "aggregator" {
		t.Fatalf("甲的公开服务商 = %+v，想要目录服务商 slug/name/kind", cfgA.Provider)
	}
	if cfgA.InferenceProvider == nil || *cfgA.InferenceProvider != "DeepSeek" ||
		cfgA.ThinkingMode == nil || *cfgA.ThinkingMode != "on" ||
		cfgA.ReasoningEffort == nil || *cfgA.ReasoningEffort != "medium" ||
		cfgA.ThinkingBudgetTokens == nil || *cfgA.ThinkingBudgetTokens != 2048 ||
		cfgA.Quantization == nil || *cfgA.Quantization != "fp8" ||
		cfgA.Tools == nil || len(*cfgA.Tools) != 2 || (*cfgA.Tools)[0] != "Claude Code" {
		t.Fatalf("甲的生成配置字段不完整：%s", detail.Body.String())
	}

	cfgB := generationOf(t, detail, modelB)
	if cfgB == nil || cfgB.Provider == nil || cfgB.Provider.Slug != "" ||
		cfgB.Provider.Name != "本地 Ollama" || cfgB.Provider.Kind != "self_hosted" {
		t.Fatalf("乙的自定义服务商不对：%s", detail.Body.String())
	}
	if cfgB.ThinkingMode == nil || *cfgB.ThinkingMode != "unknown" ||
		cfgB.ReasoningEffort != nil || cfgB.ThinkingBudgetTokens != nil || cfgB.Tools != nil {
		t.Fatalf("乙只标了显式未知，不该被推断出别的档位：%s", detail.Body.String())
	}

	// 公开响应里绝不能出现私人 endpoint、host 或内部 providerId。
	body := detail.Body.String()
	for _, leak := range []string{"private.router.internal", secretEndpoint, `"providerId"`} {
		if strings.Contains(body, leak) {
			t.Fatalf("详情响应泄漏了 %q：%s", leak, body)
		}
	}

	// 目录接口不挂版本：generationConfig 为 null / 缺省。
	list := httptest.NewRecorder()
	h.ListModels(list, httptest.NewRequest(http.MethodGet, "/api/v1/models", nil), api.ListModelsParams{})
	if list.Code != http.StatusOK {
		t.Fatalf("模型目录 = %d，想要 200；响应体：%s", list.Code, list.Body.String())
	}
	var catalog struct {
		Items []struct {
			Slug             string                  `json:"slug"`
			GenerationConfig *generationDetailConfig `json:"generationConfig"`
		} `json:"items"`
	}
	if err := json.Unmarshal(list.Body.Bytes(), &catalog); err != nil {
		t.Fatalf("解析目录失败: %v", err)
	}
	for _, item := range catalog.Items {
		if item.GenerationConfig != nil {
			t.Fatalf("模型目录不该带生成配置（%s）：%+v", item.Slug, item.GenerationConfig)
		}
	}
}

func TestIntegrationGenerationConfigVersionVisibilityOverHTTP(t *testing.T) {
	h, idSvc, pool := newModelTestHandler(t)
	tag := uniq()
	modelSlug := "it-gc-vis-" + tag
	insertModel(t, pool, modelSlug, "生成配置版本可见性", "active")
	providerSlug := "it-gc-vis-prov-" + tag
	mkHTTPProvider(t, pool, providerSlug, "版本服务商", "official", "active")

	acc, sid := registerVerified(t, pool, idSvc, registerInputFor(t, "生成配置版本作者"))
	t.Cleanup(func() { cleanupAuthor(t, pool, acc.Sub) })

	rec := submitWithConfigsHTTP(t, h, sid, "生成配置·版本可见性", []string{modelSlug}, nil, []string{
		`{"model":"` + modelSlug + `","provider":{"slug":"` + providerSlug + `"},"thinkingMode":"on","reasoningEffort":"high"}`,
	})
	if rec.Code != http.StatusCreated {
		t.Fatalf("投稿 = %d，想要 201；响应体：%s", rec.Code, rec.Body.String())
	}
	var created struct {
		Slug string `json:"slug"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &created); err != nil {
		t.Fatalf("解析投稿回执失败: %v", err)
	}
	publishNow(t, pool, created.Slug)

	// 改稿：只带模型 slug、不带 modelConfigs —— 旧客户端行为，应把上一版配置带过来；
	// 然后显式覆盖成关闭思考，验证作者看当前版、访客仍看公开版。
	upd := updateWithConfigsHTTP(t, h, sid, created.Slug, "生成配置·第二版", []string{modelSlug}, nil)
	if upd.Code != http.StatusOK {
		t.Fatalf("改稿 = %d，想要 200；响应体：%s", upd.Code, upd.Body.String())
	}
	authorCfg := generationOf(t, getDemoAs(t, h, created.Slug, sid), modelSlug)
	if authorCfg == nil || authorCfg.ThinkingMode == nil || *authorCfg.ThinkingMode != "on" ||
		authorCfg.ReasoningEffort == nil || *authorCfg.ReasoningEffort != "high" {
		t.Fatalf("只改标题没带 modelConfigs 时作者当前版应带过来原配置：%+v", authorCfg)
	}

	upd = updateWithConfigsHTTP(t, h, sid, created.Slug, "生成配置·第三版", []string{modelSlug}, []string{
		`{"model":"` + modelSlug + `","thinkingMode":"off"}`,
	})
	if upd.Code != http.StatusOK {
		t.Fatalf("改稿 = %d，想要 200；响应体：%s", upd.Code, upd.Body.String())
	}
	authorCfg = generationOf(t, getDemoAs(t, h, created.Slug, sid), modelSlug)
	if authorCfg == nil || authorCfg.Provider != nil || authorCfg.ReasoningEffort != nil ||
		authorCfg.ThinkingMode == nil || *authorCfg.ThinkingMode != "off" {
		t.Fatalf("显式覆盖后作者当前版应为关闭思考且无残留档位：%+v", authorCfg)
	}

	// 访客（无会话）仍看对外版本（第 1 版）的配置，改稿未过审不泄露。
	publicCfg := generationOf(t, getDemoAs(t, h, created.Slug, ""), modelSlug)
	if publicCfg == nil || publicCfg.Provider == nil || publicCfg.Provider.Slug != providerSlug ||
		publicCfg.ThinkingMode == nil || *publicCfg.ThinkingMode != "on" ||
		publicCfg.ReasoningEffort == nil || *publicCfg.ReasoningEffort != "high" {
		t.Fatalf("访客在改稿过审前应看到原版配置：%+v", publicCfg)
	}
}

func TestIntegrationGenerationConfigRejectsOverHTTP(t *testing.T) {
	h, idSvc, pool := newModelTestHandler(t)
	tag := uniq()
	modelSlug := "it-gc-http-bad-" + tag
	insertModel(t, pool, modelSlug, "生成配置拒收HTTP", "active")

	acc, sid := registerVerified(t, pool, idSvc, registerInputFor(t, "生成配置HTTP拒收"))
	t.Cleanup(func() { cleanupAuthor(t, pool, acc.Sub) })

	cases := []struct {
		name    string
		configs []string
		want    string
		notWant string
	}{
		{"关闭思考残留档位", []string{`{"model":"` + modelSlug + `","thinkingMode":"off","reasoningEffort":"high"}`}, "关闭思考", ""},
		{"目录里没有的模型", []string{`{"model":"没有这个模型-` + tag + `"}`}, "没有这个模型-", ""},
		{"目录里没有的服务商", []string{`{"model":"` + modelSlug + `","provider":{"slug":"no-such-provider-` + tag + `"}}`}, "服务商目录里没有或已停用", ""},
		{"自定义服务商夹带凭据", []string{`{"model":"` + modelSlug + `","provider":{"name":"https://user:hunter2@10.0.0.5/v1","kind":"self_hosted"}}`}, "不能是网址或包含凭据", "hunter2"},
		{"拼错的键", []string{`{"model":"` + modelSlug + `","thinking":"on"}`}, "JSON 对象", ""},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			rec := submitWithConfigsHTTP(t, h, sid, "生成配置·拒收 "+c.name, []string{modelSlug}, nil, c.configs)
			if rec.Code != http.StatusBadRequest {
				t.Fatalf("投稿 = %d，想要 400；响应体：%s", rec.Code, rec.Body.String())
			}
			if !strings.Contains(rec.Body.String(), c.want) {
				t.Fatalf("错误信息里应当有 %q，实际：%s", c.want, rec.Body.String())
			}
			if c.notWant != "" && strings.Contains(rec.Body.String(), c.notWant) {
				t.Fatalf("400 正文不该回显凭据（出现了 %q）：%s", c.notWant, rec.Body.String())
			}
		})
	}
}

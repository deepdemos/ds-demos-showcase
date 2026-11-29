package httpapi

import (
	"context"
	"encoding/json"
	"net/http"
	"testing"
)

func TestIntegrationModelImportMatchesLocalAlias(t *testing.T) {
	h, idSvc, pool := newModelTestHandler(t)
	ctx := t.Context()
	providerID := "it-match-" + uniq()
	const externalID = "catalog-alias"
	putCatalogItem(t, pool, providerID, externalID, "Existing Alias", nil)
	if _, err := pool.Exec(ctx,
		"INSERT INTO models (slug, name, status) VALUES ('it-existing-model', 'Existing Model', 'active')"); err != nil {
		t.Fatalf("准备本地模型失败: %v", err)
	}
	if _, err := pool.Exec(ctx,
		"INSERT INTO model_aliases (model_id, alias) SELECT id, 'Existing Alias' FROM models WHERE slug = 'it-existing-model'"); err != nil {
		t.Fatalf("准备模型别名失败: %v", err)
	}
	t.Cleanup(func() {
		if _, err := pool.Exec(context.Background(), "DELETE FROM models WHERE slug = 'it-existing-model'"); err != nil {
			t.Errorf("清理匹配模型失败: %v", err)
		}
	})
	sid := mkAdmin(t, pool, idSvc, "alias")

	body := `{"source":"models.dev","providerId":"` + providerID + `","externalId":"` + externalID + `"}`
	rec := postJSONWithSession(t, h, "/api/v1/admin/models/import/preview", sid, body)
	if rec.Code != http.StatusOK {
		t.Fatalf("预览 = %d，想要 200；响应体：%s", rec.Code, rec.Body.String())
	}
	var preview struct {
		Mode string `json:"mode"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &preview); err != nil {
		t.Fatalf("解析预览失败: %v", err)
	}
	if preview.Mode != "complete" {
		t.Fatalf("应通过别名复用已有模型，实际 mode=%q", preview.Mode)
	}

	apply := postJSONWithSession(t, h, "/api/v1/admin/models/import/apply", sid,
		`{"providerId":"`+providerID+`","externalId":"`+externalID+`","fields":["description"]}`)
	if apply.Code != http.StatusOK {
		t.Fatalf("补全已有模型 = %d，想要 200；响应体：%s", apply.Code, apply.Body.String())
	}
	var count int
	if err := pool.QueryRow(ctx, "SELECT count(*) FROM models WHERE slug = 'it-existing-model'").Scan(&count); err != nil {
		t.Fatalf("回读已有模型失败: %v", err)
	}
	if count != 1 {
		t.Fatalf("已有模型应仍是一条，实际 %d", count)
	}
}

func previewModelTarget(t *testing.T, h *Handler, sid, providerID, externalID string) string {
	t.Helper()
	rec := postJSONWithSession(t, h, "/api/v1/admin/models/import/preview", sid,
		`{"providerId":"`+providerID+`","externalId":"`+externalID+`"}`)
	if rec.Code != http.StatusOK {
		t.Fatalf("预览 = %d，想要 200；响应体：%s", rec.Code, rec.Body.String())
	}
	var preview struct {
		Target *struct {
			Slug string `json:"slug"`
		} `json:"target"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &preview); err != nil || preview.Target == nil {
		t.Fatalf("预览未找到目标: %v body=%s", err, rec.Body.String())
	}
	return preview.Target.Slug
}

func TestIntegrationModelImportPrefersAliasAndFollowsMerge(t *testing.T) {
	h, idSvc, pool := newModelTestHandler(t)
	ctx := context.Background()
	tag := uniq()
	providerID := "it-priority-" + tag
	slugModel := "it-slug-" + tag
	aliasModel := "it-alias-" + tag
	canonical := "shared/" + tag
	insertModel(t, pool, slugModel, "Slug Model "+tag, "active")
	insertModel(t, pool, aliasModel, "Alias Model "+tag, "active")
	if _, err := pool.Exec(ctx, "INSERT INTO model_aliases (alias, model_id) SELECT $1, id FROM models WHERE slug = $2",
		canonical, aliasModel); err != nil {
		t.Fatalf("准备别名失败: %v", err)
	}
	putCatalogItem(t, pool, providerID, slugModel, "Catalog "+tag, map[string]any{"canonical": canonical})
	sid := mkAdmin(t, pool, idSvc, "pr-"+tag[:6])
	if got := previewModelTarget(t, h, sid, providerID, slugModel); got != aliasModel {
		t.Fatalf("别名应优先于 slug，实际 = %s", got)
	}

	mergedSource := "it-source-" + tag
	mergedTarget := "it-target-" + tag
	insertModel(t, pool, mergedSource, "Merged Source "+tag, "active")
	insertModel(t, pool, mergedTarget, "Merged Target "+tag, "active")
	if _, err := pool.Exec(ctx, `UPDATE models SET status='deprecated', merged_into_id =
		(SELECT id FROM models WHERE slug=$2) WHERE slug=$1`, mergedSource, mergedTarget); err != nil {
		t.Fatalf("准备合并源失败: %v", err)
	}
	putCatalogItem(t, pool, providerID, "merged", "Merged "+tag, nil)
	if _, err := pool.Exec(ctx, `INSERT INTO model_offerings
		(model_id, authority, provider_id, provider_name, external_id)
		SELECT id, 'models.dev', $1, $1, 'merged' FROM models WHERE slug=$2`,
		providerID, mergedSource); err != nil {
		t.Fatalf("准备合并认领失败: %v", err)
	}
	if got := previewModelTarget(t, h, sid, providerID, "merged"); got != mergedTarget {
		t.Fatalf("合并源应解析到最终归宿，实际 = %s", got)
	}
}

func TestIntegrationModelImportUsesMirrorCanonical(t *testing.T) {
	h, idSvc, pool := newModelTestHandler(t)
	ctx := context.Background()
	tag := uniq()
	providerID := "it-canonical-" + tag
	canonical := "shared/canon-" + tag
	slug := "it-canon-" + tag
	insertModel(t, pool, slug, canonical, "active")
	putCatalogItem(t, pool, providerID, "catalog-canonical", "Catalog Canonical "+tag,
		map[string]any{"canonical": canonical})
	sid := mkAdmin(t, pool, idSvc, "cn-"+tag[:6])

	// 深链请求没有 canonicalId；服务端必须使用镜像中的 canonical 兜底。
	if got := previewModelTarget(t, h, sid, providerID, "catalog-canonical"); got != slug {
		t.Fatalf("镜像 canonical 未用于匹配，实际 = %s", got)
	}
	apply := postJSONWithSession(t, h, "/api/v1/admin/models/import/apply", sid,
		`{"providerId":"`+providerID+`","externalId":"catalog-canonical","fields":["description"]}`)
	if apply.Code != http.StatusOK {
		t.Fatalf("补全 canonical 模型失败: %d body=%s", apply.Code, apply.Body.String())
	}
	var stored string
	if err := pool.QueryRow(ctx, `SELECT canonical_id FROM model_offerings
		WHERE provider_id=$1 AND external_id='catalog-canonical'`, providerID).Scan(&stored); err != nil || stored != canonical {
		t.Fatalf("apply 未写回镜像 canonical: %q err=%v", stored, err)
	}
}

func TestIntegrationModelImportEmptyCanonicalDoesNotClaim(t *testing.T) {
	h, idSvc, pool := newModelTestHandler(t)
	ctx := context.Background()
	tag := uniq()
	providerID := "it-empty-canonical-" + tag
	unrelated := "it-unrelated-" + tag
	insertModel(t, pool, unrelated, "Unrelated "+tag, "active")
	if _, err := pool.Exec(ctx, `INSERT INTO model_offerings
		(model_id, authority, provider_id, provider_name, external_id, canonical_id)
		SELECT id, 'models.dev', $1, $1, 'old', '' FROM models WHERE slug=$2`,
		providerID, unrelated); err != nil {
		t.Fatalf("准备空 canonical 认领失败: %v", err)
	}
	// 同一个镜像 externalId 连续覆盖 NULL 与空串，两种都不能误认到旧模型。
	putCatalogItem(t, pool, providerID, "new", "No Match "+tag, map[string]any{"canonical": nil})
	sid := mkAdmin(t, pool, idSvc, "ec-"+tag[:6])
	for _, canonical := range []any{nil, "", "   "} {
		if _, err := pool.Exec(ctx, `UPDATE model_catalog_items SET canonical_id=$1
			WHERE provider_id=$2 AND external_id='new'`, canonical, providerID); err != nil {
			t.Fatalf("写入 canonical=%v 失败: %v", canonical, err)
		}
		rec := postJSONWithSession(t, h, "/api/v1/admin/models/import/preview", sid,
			`{"providerId":"`+providerID+`","externalId":"new"}`)
		if rec.Code != http.StatusOK {
			t.Fatalf("预览 = %d，想要 200；body=%s", rec.Code, rec.Body.String())
		}
		var preview struct {
			Mode        string          `json:"mode"`
			Target      json.RawMessage `json:"target"`
			CanonicalID string          `json:"canonicalId"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &preview); err != nil {
			t.Fatal(err)
		}
		if preview.Mode != "create" || len(preview.Target) != 0 {
			t.Fatalf("canonical=%v 不应认领旧模型: mode=%s target=%s", canonical, preview.Mode, preview.Target)
		}
	}
	apply := postJSONWithSession(t, h, "/api/v1/admin/models/import/apply", sid,
		`{"providerId":"`+providerID+`","externalId":"new","fields":["description"]}`)
	if apply.Code != http.StatusOK {
		t.Fatalf("空白 canonical 导入失败: %d body=%s", apply.Code, apply.Body.String())
	}
	var storedNull bool
	if err := pool.QueryRow(ctx, `SELECT canonical_id IS NULL FROM model_offerings
		WHERE provider_id=$1 AND external_id='new'`, providerID).Scan(&storedNull); err != nil || !storedNull {
		t.Fatalf("空白 canonical 落库应为 NULL: storedNull=%v err=%v", storedNull, err)
	}
	var unrelatedName string
	if err := pool.QueryRow(ctx, "SELECT name FROM models WHERE slug=$1", unrelated).
		Scan(&unrelatedName); err != nil || unrelatedName != "Unrelated "+tag {
		t.Fatalf("无关模型被改写: %q err=%v", unrelatedName, err)
	}
}

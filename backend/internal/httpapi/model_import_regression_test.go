package httpapi

import (
	"encoding/json"
	"net/http"
	"testing"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/api"
)

func TestIntegrationModelImportPersistsSelectedLicense(t *testing.T) {
	h, idSvc, pool := newModelTestHandler(t)
	ctx := t.Context()
	purgeImportLeftovers(t, pool, "it-prov", "it-cat-license")
	putCatalogItem(t, pool, "it-prov", "it-cat-license", "IT Catalog License", nil)
	t.Cleanup(func() {
		_, _ = pool.Exec(ctx, "DELETE FROM models WHERE name = 'IT Catalog License'")
	})
	if _, err := pool.Exec(ctx, "DELETE FROM models WHERE name = 'IT Catalog License'"); err != nil {
		t.Fatalf("清理上次导入模型失败: %v", err)
	}
	if _, err := pool.Exec(ctx,
		"UPDATE model_catalog_items SET license = 'Apache-2.0' WHERE provider_id = 'it-prov' AND external_id = 'it-cat-license'"); err != nil {
		t.Fatalf("准备许可证失败: %v", err)
	}
	sid := mkAdmin(t, pool, idSvc, "license")

	body := `{"source":"models.dev","providerId":"it-prov","externalId":"it-cat-license","fields":["license"]}`
	rec := postJSONWithSession(t, h, "/api/v1/admin/models/import/apply", sid, body)
	if rec.Code != http.StatusOK {
		t.Fatalf("导入许可证 = %d，想要 200；响应体：%s", rec.Code, rec.Body.String())
	}
	var created api.Model
	if err := json.Unmarshal(rec.Body.Bytes(), &created); err != nil {
		t.Fatalf("解析导入结果失败: %v", err)
	}
	var license string
	if err := pool.QueryRow(ctx,
		"SELECT ms.license FROM model_specs ms JOIN models m ON m.id = ms.model_id WHERE m.slug = $1", created.Slug).Scan(&license); err != nil {
		t.Fatalf("读导入许可证失败: %v", err)
	}
	if license != "Apache-2.0" {
		t.Fatalf("导入后许可证 = %q，想要 Apache-2.0", license)
	}
}

func TestIntegrationModelImportMatchesLocalAliasDeferredToMatchingFixDeferredToMatchingFix(t *testing.T) {
	h, idSvc, pool := newModelTestHandler(t)
	ctx := t.Context()
	putCatalogItem(t, pool, "it-prov", "it-cat-alias", "Existing Alias", nil)
	if _, err := pool.Exec(ctx, "DELETE FROM models WHERE slug = 'it-existing-model'"); err != nil {
		t.Fatalf("清理上次模型失败: %v", err)
	}
	if _, err := pool.Exec(ctx,
		"INSERT INTO models (slug, name, status) VALUES ('it-existing-model', 'Existing Model', 'active')"); err != nil {
		t.Fatalf("准备本地模型失败: %v", err)
	}
	if _, err := pool.Exec(ctx,
		"INSERT INTO model_aliases (model_id, alias) SELECT id, 'Existing Alias' FROM models WHERE slug = 'it-existing-model'"); err != nil {
		t.Fatalf("准备模型别名失败: %v", err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(ctx, "DELETE FROM models WHERE slug = 'it-existing-model'")
	})
	sid := mkAdmin(t, pool, idSvc, "alias")

	body := `{"source":"models.dev","providerId":"it-prov","externalId":"it-cat-alias"}`
	rec := postJSONWithSession(t, h, "/api/v1/admin/models/import/preview", sid, body)
	if rec.Code != http.StatusOK {
		t.Fatalf("预览 = %d，想要 200；响应体：%s", rec.Code, rec.Body.String())
	}
	var preview struct {
		Mode   string `json:"mode"`
		Target *struct {
			ID int64 `json:"id"`
		} `json:"target"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &preview); err != nil {
		t.Fatalf("解析预览失败: %v", err)
	}
	if preview.Mode != "complete" || preview.Target == nil {
		t.Fatalf("应通过别名复用已有模型，实际 mode=%q target=%v", preview.Mode, preview.Target)
	}

	apply := postJSONWithSession(t, h, "/api/v1/admin/models/import/apply", sid,
		`{"providerId":"it-prov","externalId":"it-cat-alias","fields":["description"]}`)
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

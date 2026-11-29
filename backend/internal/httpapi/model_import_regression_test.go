package httpapi

import (
	"context"
	"encoding/json"
	"net/http"
	"testing"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/api"
)

func TestIntegrationModelImportPersistsSelectedLicense(t *testing.T) {
	h, idSvc, pool := newModelTestHandler(t)
	ctx := t.Context()
	providerID := "it-license-" + uniq()
	const externalID = "catalog-license"
	putCatalogItem(t, pool, providerID, externalID, "IT Catalog License", nil)
	if _, err := pool.Exec(ctx,
		"UPDATE model_catalog_items SET license = 'Apache-2.0' WHERE provider_id = $1 AND external_id = $2",
		providerID, externalID); err != nil {
		t.Fatalf("准备许可证失败: %v", err)
	}
	t.Cleanup(func() {
		if _, err := pool.Exec(context.Background(),
			"DELETE FROM models WHERE name = 'IT Catalog License'"); err != nil {
			t.Errorf("清理许可证模型失败: %v", err)
		}
	})
	sid := mkAdmin(t, pool, idSvc, "license")

	body := `{"source":"models.dev","providerId":"` + providerID +
		`","externalId":"` + externalID + `","fields":["license"]}`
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

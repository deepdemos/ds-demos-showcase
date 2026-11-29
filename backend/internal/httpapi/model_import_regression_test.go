package httpapi

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/api"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/domain/model"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/platform/catalog"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/store"
)

func TestIntegrationModelImportPersistsSelectedLicense(t *testing.T) {
	h, idSvc, pool := newModelTestHandler(t)
	ctx := t.Context()
	providerID := "it-license-" + uniq()
	const externalID = "catalog-license"
	raw := fmt.Sprintf(`{%q:{"id":%q,"name":"IT Provider","models":{%q:{
		"id":%q,"name":"IT Catalog License","license":"Apache-2.0",
		"future":{"enabled":true}}}}}`, providerID, providerID, externalID, externalID)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte(raw))
	}))
	t.Cleanup(server.Close)
	syncer := model.New(pool, store.New(pool), catalog.NewFetcher(server.URL, nil), nil)
	if result, err := syncer.Sync(ctx); err != nil || result.Skipped {
		t.Fatalf("首次同步失败: %+v err=%v", result, err)
	}

	// 升级前快照可能裁掉 license 与未知字段；0044 使旧指纹失效后，同字节也必须重解析。
	if _, err := pool.Exec(ctx, `UPDATE model_catalog_items SET license=NULL,
		raw_json=jsonb_build_object('id', external_id)
		WHERE provider_id=$1 AND external_id=$2`, providerID, externalID); err != nil {
		t.Fatalf("构造升级前快照失败: %v", err)
	}
	if _, err := pool.Exec(ctx,
		"UPDATE model_source_sync SET payload_hash=NULL WHERE source='models.dev'"); err != nil {
		t.Fatalf("模拟迁移指纹失效失败: %v", err)
	}
	if result, err := syncer.Sync(ctx); err != nil || result.Skipped {
		t.Fatalf("相同字节的升级同步不应跳过: %+v err=%v", result, err)
	}
	var mirrorLicense, future string
	if err := pool.QueryRow(ctx, `SELECT license,
		jsonb_extract_path_text(raw_json::jsonb, 'future', 'enabled')
		FROM model_catalog_items WHERE provider_id=$1 AND external_id=$2`,
		providerID, externalID).Scan(&mirrorLicense, &future); err != nil {
		t.Fatalf("读取同步后的镜像失败: %v", err)
	}
	if mirrorLicense != "Apache-2.0" || future != "true" {
		t.Fatalf("升级同步未恢复原始字段: license=%q future=%q", mirrorLicense, future)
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
	previewBody := `{"source":"models.dev","providerId":"` + providerID +
		`","externalId":"` + externalID + `"}`
	previewRec := postJSONWithSession(t, h, "/api/v1/admin/models/import/preview", sid, previewBody)
	if previewRec.Code != http.StatusOK {
		t.Fatalf("预览许可证 = %d body=%s", previewRec.Code, previewRec.Body.String())
	}
	var preview struct{ Fields []api.ModelImportField }
	if err := json.Unmarshal(previewRec.Body.Bytes(), &preview); err != nil {
		t.Fatal(err)
	}
	found := false
	for _, field := range preview.Fields {
		if field.Field == "license" && field.Upstream == "Apache-2.0" && field.Selectable {
			found = true
		}
	}
	if !found {
		t.Fatalf("预览未给出可选许可证: %+v", preview.Fields)
	}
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

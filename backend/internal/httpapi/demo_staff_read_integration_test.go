package httpapi

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestIntegrationDemoStaffReadPermissions(t *testing.T) {
	h, preview, _, pool := newShapeHandler(t)
	router := NewRouter(h, preview, NewDownload(h.queries, preview.files))
	ctx := context.Background()

	for _, role := range []struct{ key, permission string }{
		{"it-staff-read-review", "demo.review"},
		{"it-staff-read-publish", "demo.publish"},
	} {
		if _, err := pool.Exec(ctx, `
WITH new_role AS (
    INSERT INTO roles (key, name, is_builtin) VALUES ($1, $1, false) RETURNING key
)
INSERT INTO role_permissions (role_key, permission_key) SELECT key, $2 FROM new_role`,
			role.key, role.permission); err != nil {
			t.Fatalf("创建单权限角色 %s 失败: %v", role.key, err)
		}
		t.Cleanup(func() {
			if _, err := pool.Exec(ctx, `DELETE FROM roles WHERE key = $1`, role.key); err != nil {
				t.Errorf("清理角色 %s 失败: %v", role.key, err)
			}
		})
	}

	viewers := []struct {
		name, role string
		canRead    bool
	}{
		{"author", "user", true},
		{"review-only", "it-staff-read-review", true},
		{"publish-only", "it-staff-read-publish", true},
		{"stranger", "user", false},
		{"anonymous", "", false},
	}
	sessions := make(map[string]string, len(viewers))
	for i, viewer := range viewers {
		if viewer.role == "" {
			continue
		}
		sub := fmt.Sprintf("ITSTAFFREAD%015d", i+1)
		sid := "it-staff-read-" + viewer.name
		username := fmt.Sprintf("it-staff-read-%d", i+1)
		mkAccount(t, pool, sub, sid, username, viewer.role)
		t.Cleanup(func() {
			if _, err := pool.Exec(ctx, `DELETE FROM web_sessions WHERE id = $1`, sid); err != nil {
				t.Errorf("清理会话 %s 失败: %v", viewer.name, err)
			}
			cleanupAuthor(t, pool, sub)
		})
		sessions[viewer.name] = sid
	}

	const original = "<!doctype html><h1>审核读取用例</h1>"
	slug := submitHTML(t, h, sessions["author"], "待审核稿件", original)
	get := func(path, viewer string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodGet, path, nil)
		if sid := sessions[viewer]; sid != "" {
			req.AddCookie(&http.Cookie{Name: sessionCookie, Value: sid})
		}
		res := httptest.NewRecorder()
		router.ServeHTTP(res, req)
		return res
	}
	apiPath := "/api/v1/demos/" + slug
	previewPath := "/preview/" + slug
	downloadPath := "/download/" + slug
	for _, viewer := range viewers {
		t.Run(viewer.name+"/unpublished", func(t *testing.T) {
			for _, path := range []string{apiPath, apiPath + "/timeline", apiPath + "/revisions", previewPath + "/v1/index.html", downloadPath} {
				want := http.StatusNotFound
				if viewer.canRead && path != downloadPath {
					want = http.StatusOK
				}
				if viewer.name == "anonymous" && path == apiPath+"/revisions" {
					want = http.StatusUnauthorized
				}
				if res := get(path, viewer.name); res.Code != want {
					t.Errorf("GET %s = %d，想要 %d；响应体：%s", path, res.Code, want, res.Body.String())
				}
			}
		})
	}

	publishNow(t, pool, slug)
	const updated = "<!doctype html><h1>复审版本</h1>"
	if res := updateDemo(t, h, sessions["author"], slug, "复审稿件", "简介", []byte(updated)); res.Code != http.StatusOK {
		t.Fatalf("提交复审版本 = %d；响应体：%s", res.Code, res.Body.String())
	}
	for _, viewer := range viewers {
		t.Run(viewer.name+"/pending-revision", func(t *testing.T) {
			wantPreviewRev := "v1"
			if viewer.canRead {
				wantPreviewRev = "v2"
			}
			alias := get(previewPath+"/index.html", viewer.name)
			if base := `<base href="` + previewPath + "/" + wantPreviewRev + `/">`; alias.Code != http.StatusOK || !strings.Contains(alias.Body.String(), base) {
				t.Errorf("预览别名 = %d，想要 %s；响应体：%s", alias.Code, base, alias.Body.String())
			}
			if vary := alias.Header().Get("Vary"); vary != "Cookie" {
				t.Errorf("预览别名 Vary = %q，想要 Cookie", vary)
			}
			versioned := get(previewPath+"/v2/index.html", viewer.name)
			if viewer.canRead {
				if versioned.Code != http.StatusOK {
					t.Errorf("预览复审版本 = %d，想要 200", versioned.Code)
				}
				for _, res := range []*httptest.ResponseRecorder{alias, versioned} {
					if cc := res.Header().Get("Cache-Control"); cc != "private, no-store" {
						t.Errorf("复审内容 Cache-Control = %q，想要 private, no-store", cc)
					}
				}
			} else if versioned.Code != http.StatusNotFound {
				t.Errorf("预览复审版本 = %d，想要 404", versioned.Code)
			}
			download := get(downloadPath, viewer.name)
			if download.Code != http.StatusOK || download.Body.String() != original || !strings.Contains(download.Header().Get("Content-Disposition"), "-v1.html") {
				t.Errorf("下载应返回已发布原件 v1，实际 %d / %q / %q", download.Code, download.Header().Get("Content-Disposition"), download.Body.String())
			}
		})
	}
}

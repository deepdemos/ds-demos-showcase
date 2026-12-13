package httpapi

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/api"
)

func zipBundle(t *testing.T, paths ...string) []byte {
	t.Helper()
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	for _, name := range paths {
		w, err := zw.Create(name)
		if err != nil {
			t.Fatal(err)
		}
		body := name
		if strings.HasSuffix(name, ".html") || strings.HasSuffix(name, ".htm") {
			body = fmt.Sprintf("<html><head></head><body>%s</body></html>", name)
		}
		if _, err := w.Write([]byte(body)); err != nil {
			t.Fatal(err)
		}
	}
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func sendZip(t *testing.T, router http.Handler, sid, slug, kind, entry string, data []byte, want int, moreEntries ...string) api.SubmissionResult {
	t.Helper()
	var b bytes.Buffer
	mw := multipart.NewWriter(&b)
	for k, v := range map[string]string{"title": "ZIP " + uniq(), "demoType": kind, "entryPath": entry} {
		if v != "" {
			if err := mw.WriteField(k, v); err != nil {
				t.Fatal(err)
			}
		}
	}
	for _, extra := range moreEntries {
		if err := mw.WriteField("entryPath", extra); err != nil {
			t.Fatal(err)
		}
	}
	if data != nil {
		file, err := mw.CreateFormFile("package", "bundle.zip")
		if err != nil {
			t.Fatal(err)
		}
		if _, err = file.Write(data); err != nil {
			t.Fatal(err)
		}
	}
	if err := mw.Close(); err != nil {
		t.Fatal(err)
	}
	method, target := http.MethodPost, "/api/v1/demos"
	if slug != "" {
		method, target = http.MethodPut, target+"/"+slug
	}
	req := httptest.NewRequest(method, target, &b)
	req.Header.Set("Content-Type", mw.FormDataContentType())
	req.AddCookie(&http.Cookie{Name: sessionCookie, Value: sid})
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req)
	if rec.Code != want {
		t.Fatalf("%s %s %s %q = %d, want %d: %s", method, target, kind, entry, rec.Code, want, rec.Body.String())
	}
	var result api.SubmissionResult
	if want < 300 {
		if err := json.Unmarshal(rec.Body.Bytes(), &result); err != nil {
			t.Fatal(err)
		}
	}
	return result
}

func TestIntegrationZipClassification(t *testing.T) {
	h, p, id, pool := newShapeHandler(t)
	router := NewRouter(h, p, NewDownload(h.queries, p.files))
	acc, sid := registerVerified(t, pool, id, registerInputFor(t, "zip-shapes"))
	t.Cleanup(func() { cleanupAuthor(t, pool, acc.Sub) })
	for _, tc := range []struct {
		name, kind, choice string
		files              []string
		code               int
		entry              string
	}{
		{"普通文件", "zip", "", []string{"notes.txt"}, 201, ""},
		{"根入口", "zip", "", []string{"index.html"}, 201, "index.html"},
		{"短扩展名", "web", "", []string{"index.htm"}, 201, "index.htm"},
		{"子目录未选", "zip", "", []string{"dist/index.htm"}, 201, ""},
		{"明确子目录", "web", "dist/index.html", []string{"dist/index.html"}, 201, "dist/index.html"},
		{"根入口歧义", "zip", "", []string{"index.htm", "index.html"}, 201, ""},
		{"多目录未选", "zip", "", []string{"index.html", "dist/index.html"}, 201, ""},
		{"多目录已选", "zip", "dist/index.htm", []string{"index.html", "dist/index.htm"}, 201, "dist/index.htm"},
		{"不存在的入口", "zip", "dist/index.htm", []string{"index.html"}, 422, ""},
		{"普通成员不是入口", "zip", "notes.txt", []string{"notes.txt"}, 422, ""},
		{"空包", "zip", "", nil, 422, ""},
		{"网页缺入口", "web", "", []string{"notes.txt"}, 422, ""},
		{"网页未确认", "web", "", []string{"dist/index.html"}, 422, ""},
		{"Godot缺入口", "godot", "", []string{"game.wasm", "game.pck"}, 422, ""},
		{"引擎包不可降级", "zip", "", []string{"game.wasm", "game.pck"}, 422, ""},
		{"Godot缺资源包", "godot", "", []string{"index.html", "game.wasm"}, 400, ""},
		{"Godot已选", "godot", "out/index.htm", []string{"out/index.htm", "out/game.pck", "out/game.wasm"}, 201, "out/index.htm"},
		{"Godot旧引擎", "godot", "", []string{"index.htm", "game.asm.js", "game.pck"}, 201, "index.htm"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			res := sendZip(t, router, sid, "", tc.kind, tc.choice, zipBundle(t, tc.files...), tc.code)
			if tc.code != 201 {
				return
			}
			var entry *string
			if err := pool.QueryRow(t.Context(), `SELECT entry_path FROM demo_revisions r JOIN demos d ON d.current_revision_id=r.id WHERE d.slug=$1`, res.Slug).Scan(&entry); err != nil {
				t.Fatal(err)
			}
			if (entry == nil) != (tc.entry == "") || entry != nil && *entry != tc.entry {
				t.Fatalf("entry_path = %v, want %q", entry, tc.entry)
			}
			if res.DownloadOnly == nil || *res.DownloadOnly != (entry == nil) {
				t.Fatalf("回执不符 %+v", res)
			}
			base := "/preview/" + res.Slug + "/"
			rec := previewGet(p, base, sid)
			if entry == nil {
				if rec.Code != 404 || previewGet(p, base+tc.files[0], sid).Code != 404 {
					t.Fatal("仅下载版本提供了预览")
				}
			} else if rec.Code != 302 || rec.Header().Get("Location") != base+"v1/"+tc.entry {
				t.Fatalf("预览入口 %d %v", rec.Code, rec.Header())
			}
		})
	}
	sendZip(t, router, sid, "", "zip", "index.htm", zipBundle(t, "index.htm", "index.html"), 400, "index.html")
	data := zipBundle(t, "docs.txt")
	sendZip(t, router, sid, "", "zip", "", data[:len(data)-12], 422)
}

func TestIntegrationZipRevisions(t *testing.T) {
	h, p, id, pool := newShapeHandler(t)
	router := NewRouter(h, p, NewDownload(h.queries, p.files))
	acc, sid := registerVerified(t, pool, id, registerInputFor(t, "zip-author"))
	t.Cleanup(func() { cleanupAuthor(t, pool, acc.Sub) })
	mod, other := "zip-review-"+uniq(), "zip-other-"+uniq()
	mkAccount(t, pool, "ITZIPREVIEW", mod, "zip-review", "moderator")
	mkAccount(t, pool, "ITZIPOTHER", other, "zip-other", "user")
	t.Cleanup(func() {
		for _, sub := range []string{"ITZIPREVIEW", "ITZIPOTHER"} {
			if _, err := pool.Exec(context.Background(), "DELETE FROM web_sessions WHERE account_sub=$1", sub); err != nil {
				t.Error(err)
			}
			cleanupAuthor(t, pool, sub)
		}
	})
	archive := zipBundle(t, "dist/index.htm", "dist/style.css")
	slug := sendZip(t, router, sid, "", "zip", "", archive, 201).Slug
	base := "/preview/" + slug + "/"
	checkPreview := func(session, path string, want int) {
		t.Helper()
		rec := previewGet(p, base+path, session)
		if rec.Code != want {
			t.Fatalf("预览 %s = %d, want %d", path, rec.Code, want)
		}
		if want == 200 && !strings.Contains(rec.Body.String(), `<base href="`+base+"v2/dist/"+`">`) {
			t.Fatalf("子目录资源基址 %s", rec.Body.String())
		}
	}
	download := func(session string, want []byte) {
		t.Helper()
		req := httptest.NewRequest("GET", "/download/"+slug, nil)
		if session != "" {
			req.AddCookie(&http.Cookie{Name: sessionCookie, Value: session})
		}
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)
		if want == nil {
			if rec.Code != 404 {
				t.Fatalf("不应下载 %d", rec.Code)
			}
			return
		}
		if rec.Code != 200 || !bytes.Equal(rec.Body.Bytes(), want) || !strings.HasPrefix(rec.Header().Get("Content-Disposition"), "attachment;") {
			t.Fatalf("原包下载 %d %v", rec.Code, rec.Header())
		}
	}
	detail := func(session string, only bool) {
		t.Helper()
		rec := getDemoAs(t, h, slug, session)
		var d api.DemoDetail
		if rec.Code != 200 || json.Unmarshal(rec.Body.Bytes(), &d) != nil || d.DownloadOnly == nil || *d.DownloadOnly != only || !d.Downloadable {
			t.Fatalf("详情不符 %d %s", rec.Code, rec.Body.String())
		}
	}
	for _, viewer := range []string{"", other, sid, mod} {
		download(viewer, nil)
		checkPreview(viewer, "dist/index.htm", 404)
	}
	publishNow(t, pool, slug)
	for _, viewer := range []string{"", other, sid, mod} {
		download(viewer, archive)
		detail(viewer, true)
		for _, path := range []string{"", "v1/", "v1/dist/index.htm", "dist/style.css", "v1/source.zip"} {
			checkPreview(viewer, path, 404)
		}
	}
	sendZip(t, router, other, slug, "web", "dist/index.htm", archive, 404)
	sendZip(t, router, sid, slug, "web", "", archive, 422)
	sendZip(t, router, sid, slug, "web", "", godotZip(t), 400)
	sendZip(t, router, sid, slug, "", "dist/index.htm", nil, 400)
	res := sendZip(t, router, sid, slug, "web", "dist/index.htm", archive, 200)
	if res.RevisionNo != 2 || res.DownloadOnly == nil || *res.DownloadOnly {
		t.Fatal(res)
	}
	for _, viewer := range []string{sid, mod} {
		detail(viewer, false)
		checkPreview(viewer, "", 302)
		checkPreview(viewer, "v2/dist/index.htm", 200)
		checkPreview(viewer, "v1/dist/index.htm", 404)
	}
	for _, viewer := range []string{"", other} {
		detail(viewer, true)
		checkPreview(viewer, "", 404)
		checkPreview(viewer, "v2/dist/index.htm", 404)
		download(viewer, archive)
	}
	publishNow(t, pool, slug)
	files := zipBundle(t, "readme.txt")
	sendZip(t, router, sid, slug, "zip", "", files, 200)
	detail("", false)
	checkPreview("", "v2/dist/index.htm", 200)
	download("", archive)
	for _, viewer := range []string{sid, mod} {
		detail(viewer, true)
		checkPreview(viewer, "readme.txt", 404)
		checkPreview(viewer, "v2/dist/index.htm", 200)
	}
	res = sendZip(t, router, sid, slug, "", "", nil, 200)
	if res.RevisionNo != 4 || res.DownloadOnly == nil || !*res.DownloadOnly {
		t.Fatal(res)
	}
	publishNow(t, pool, slug)
	download("", files)
	checkPreview("", "readme.txt", 404)
	checkPreview(mod, "v1/dist/index.htm", 404)
	checkPreview(sid, "v2/dist/index.htm", 200)
	if rec := restoreRevision(t, h, sid, slug, "2"); rec.Code != 200 {
		t.Fatal(rec.Body.String())
	}
	detail(sid, false)
	detail("", true)
	if rec := previewGet(p, base, sid); rec.Header().Get("Location") != base+"v5/dist/index.htm" {
		t.Fatal(rec.Header())
	}
	publishNow(t, pool, slug)
	if rec := restoreRevision(t, h, sid, slug, "1"); rec.Code != 200 {
		t.Fatal(rec.Body.String())
	}
	detail(mod, true)
	detail("", false)
	checkPreview(mod, "v6/dist/index.htm", 404)
	publishNow(t, pool, slug)
	download("", archive)
	checkPreview("", "dist/index.htm", 404)
	if _, err := pool.Exec(t.Context(), `UPDATE demo_channels SET visibility='hidden' WHERE demo_id=(SELECT id FROM demos WHERE slug=$1)`, slug); err != nil {
		t.Fatal(err)
	}
	for _, viewer := range []string{"", other, mod, sid} {
		download(viewer, nil)
		checkPreview(viewer, "v6/dist/index.htm", 404)
	}
	var list api.RevisionList
	rec := getRevisions(t, h, slug, mod)
	if err := json.Unmarshal(rec.Body.Bytes(), &list); err != nil || len(list.Items) != 6 {
		t.Fatal(rec.Body.String())
	}
	for i, only := range []bool{true, false, true, true, false, true} {
		v := list.Items[i]
		if v.RevNo != 6-i || v.DownloadOnly == nil || *v.DownloadOnly != only {
			t.Fatalf("版本记录不符 %+v", v)
		}
	}
}

func TestIntegrationZipGodotReplacement(t *testing.T) {
	h, p, id, pool := newShapeHandler(t)
	router := NewRouter(h, p, NewDownload(h.queries, p.files))
	acc, sid := registerVerified(t, pool, id, registerInputFor(t, "zip-godot"))
	t.Cleanup(func() { cleanupAuthor(t, pool, acc.Sub) })
	files := zipBundle(t, "guide.txt")
	slug := sendZip(t, router, sid, "", "zip", "", files, 201).Slug
	sendZip(t, router, sid, slug, "godot", "", godotZip(t), 200)
	sendZip(t, router, sid, slug, "", "", files, 422)
	sendZip(t, router, sid, slug, "godot", "", zipBundle(t, "index.html"), 400)
	sendZip(t, router, sid, slug, "zip", "", files, 200)
	res := sendZip(t, router, sid, slug, "", "", files, 200)
	if res.RevisionNo != 4 || res.DownloadOnly == nil || !*res.DownloadOnly {
		t.Fatal(res)
	}
	if rec := restoreRevision(t, h, sid, slug, "2"); rec.Code != 200 {
		t.Fatal(rec.Body.String())
	}
	if rec := previewGet(p, "/preview/"+slug+"/", sid); rec.Header().Get("Location") != "/preview/"+slug+"/v5/index.html" {
		t.Fatal(rec.Header())
	}
}

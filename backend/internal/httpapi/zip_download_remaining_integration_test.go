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
	"slices"
	"strings"
	"testing"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/api"
)

type zipEntry835 struct {
	path string
	body string
}

func zip835(t *testing.T, entries ...zipEntry835) []byte {
	t.Helper()
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	for _, e := range entries {
		w, err := zw.Create(e.path)
		if err != nil {
			t.Fatalf("建 zip 条目 %s 失败: %v", e.path, err)
		}
		if _, err := w.Write([]byte(e.body)); err != nil {
			t.Fatalf("写 zip 条目 %s 失败: %v", e.path, err)
		}
	}
	if err := zw.Close(); err != nil {
		t.Fatalf("收尾 zip 失败: %v", err)
	}
	return buf.Bytes()
}

func inspect835(t *testing.T, router http.Handler, sid, fileName string, data []byte) *httptest.ResponseRecorder {
	t.Helper()
	var buf bytes.Buffer
	mw := multipart.NewWriter(&buf)
	if data != nil {
		part, err := mw.CreateFormFile("package", fileName)
		if err != nil {
			t.Fatalf("建文件字段失败: %v", err)
		}
		if _, err := part.Write(data); err != nil {
			t.Fatalf("写文件字段失败: %v", err)
		}
	}
	if err := mw.Close(); err != nil {
		t.Fatalf("收尾 multipart 失败: %v", err)
	}
	req := httptest.NewRequest(http.MethodPost, "/api/v1/demos/package-inspection", &buf)
	req.Header.Set("Content-Type", mw.FormDataContentType())
	if sid != "" {
		req.AddCookie(&http.Cookie{Name: sessionCookie, Value: sid})
	}
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req)
	return rec
}

func detail835(t *testing.T, h *Handler, slug, sid string) api.DemoDetail {
	t.Helper()
	rec := getDemoAs(t, h, slug, sid)
	if rec.Code != http.StatusOK {
		t.Fatalf("详情 %s（会话 %q）= %d，想要 200：%s", slug, sid, rec.Code, rec.Body.String())
	}
	var d api.DemoDetail
	if err := json.Unmarshal(rec.Body.Bytes(), &d); err != nil {
		t.Fatalf("详情不是合法 JSON: %v（%s）", err, rec.Body.String())
	}
	return d
}

func findMyDemo835(t *testing.T, list api.MyDemoList, slug string) api.MyDemoSummary {
	t.Helper()
	for _, item := range list.Items {
		if item.Slug == slug {
			return item
		}
	}
	t.Fatalf("我的作品里没有 %s", slug)
	return api.MyDemoSummary{}
}

func findReviewItem835(t *testing.T, items []api.ReviewQueueItem, slug string) api.ReviewQueueItem {
	t.Helper()
	for _, item := range items {
		if item.Slug == slug {
			return item
		}
	}
	t.Fatalf("审核队列里没有 %s", slug)
	return api.ReviewQueueItem{}
}

func download835(t *testing.T, router http.Handler, slug, sid string) *httptest.ResponseRecorder {
	t.Helper()
	req := httptest.NewRequest(http.MethodGet, "/download/"+slug, nil)
	if sid != "" {
		req.AddCookie(&http.Cookie{Name: sessionCookie, Value: sid})
	}
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req)
	return rec
}

func checkFiles835(t *testing.T, files []api.DemoFile, count int, total int64, entries ...zipEntry835) {
	t.Helper()
	sorted := append([]zipEntry835(nil), entries...)
	slices.SortFunc(sorted, func(a, b zipEntry835) int { return strings.Compare(a.path, b.path) })
	if len(files) > 500 {
		t.Fatalf("文件清单返回 %d 条，超过上限 500", len(files))
	}
	if len(sorted) > 500 {
		sorted = sorted[:500]
	}
	if len(files) != len(sorted) {
		t.Fatalf("文件清单条数 = %d，想要 %d：%+v", len(files), len(sorted), files)
	}
	for i, want := range sorted {
		got := files[i]
		if got.Path != want.path || got.Size != int64(len(want.body)) || got.Mime == "" {
			t.Fatalf("文件项 %d = %+v，想要 path=%s size=%d 且 mime 非空", i, got, want.path, len(want.body))
		}
		if got.Path == "source.zip" {
			t.Fatal("文件清单不应包含内部 source.zip")
		}
	}
	if fileCount := sumFileCount(entries); count != fileCount || total != sumFileBytes(entries) {
		t.Fatalf("完整计数 = %d/%d，想要 %d/%d", count, total, fileCount, sumFileBytes(entries))
	}
}

func sumFileCount(entries []zipEntry835) int { return len(entries) }

func sumFileBytes(entries []zipEntry835) int64 {
	var n int64
	for _, e := range entries {
		n += int64(len(e.body))
	}
	return n
}

// TestIntegrationZipPackageInspection 覆盖提交前 ZIP 检查：真实 multipart 上传、
// 有无入口、子目录、歧义候选、Godot、500 条上限与拒绝分支，且不创建草稿。
func TestIntegrationZipPackageInspection(t *testing.T) {
	h, p, id, pool := newShapeHandler(t)
	router := NewRouter(h, p, NewDownload(h.queries, p.files))
	acc, sid := registerVerified(t, pool, id, registerInputFor(t, "ZIP 检查作者"))
	t.Cleanup(func() { cleanupAuthor(t, pool, acc.Sub) })

	demoCount := func() int {
		var n int
		if err := pool.QueryRow(context.Background(),
			`SELECT count(*) FROM demos WHERE author_id = (SELECT id FROM users WHERE sub=$1)`, acc.Sub).Scan(&n); err != nil {
			t.Fatalf("数作品行失败: %v", err)
		}
		return n
	}
	before := demoCount()

	readme := zipEntry835{"readme.txt", "hello"}
	config := zipEntry835{"data/config.json", `{"a":1}`}
	rootHTML := zipEntry835{"index.html", "<html>root</html>"}
	rootHTM := zipEntry835{"index.htm", "<html>root htm</html>"}
	css := zipEntry835{"style.css", "body{}"}
	subHTM := zipEntry835{"dist/index.htm", "<html>sub</html>"}
	subCSS := zipEntry835{"dist/style.css", "body{}"}
	subHTML := zipEntry835{"sub/index.html", "<html>sub</html>"}
	wasm := zipEntry835{"game.wasm", "wasm-bytes"}
	pck := zipEntry835{"game.pck", "pck-bytes"}
	outIndex := zipEntry835{"out/index.htm", "<html>godot</html>"}
	outWasm := zipEntry835{"out/game.wasm", "wasm-bytes"}
	outPck := zipEntry835{"out/game.pck", "pck-bytes"}

	cases := []struct {
		name       string
		entries    []zipEntry835
		format     string
		entry      string
		candidates []string
	}{
		{"无入口文件包", []zipEntry835{readme, config}, "zip:download", "", []string{}},
		{"根 index.html 自动选用", []zipEntry835{rootHTML, css}, "zip:html", "index.html", []string{"index.html"}},
		{"根 index.htm 自动选用", []zipEntry835{rootHTM, readme}, "zip:html", "index.htm", []string{"index.htm"}},
		{"单子目录候选不自动确认", []zipEntry835{subHTM, subCSS}, "zip:html", "", []string{"dist/index.htm"}},
		{"多候选歧义不自动执行", []zipEntry835{rootHTML, rootHTM, subHTML}, "zip:html", "", []string{"index.htm", "index.html", "sub/index.html"}},
		{"Godot 根入口", []zipEntry835{rootHTML, wasm, pck}, "zip:godot", "index.html", []string{"index.html"}},
		{"Godot 子目录候选", []zipEntry835{outIndex, outWasm, outPck}, "zip:godot", "", []string{"out/index.htm"}},
		{"Godot 无候选", []zipEntry835{wasm, pck}, "zip:godot", "", []string{}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			rec := inspect835(t, router, sid, "bundle.zip", zip835(t, tc.entries...))
			if rec.Code != http.StatusOK {
				t.Fatalf("检查 = %d，想要 200：%s", rec.Code, rec.Body.String())
			}
			var raw map[string]json.RawMessage
			if err := json.Unmarshal(rec.Body.Bytes(), &raw); err != nil {
				t.Fatalf("检查响应不是合法 JSON: %v", err)
			}
			if _, ok := raw["entryPath"]; !ok {
				t.Fatal("响应缺少 entryPath 字段（无入口时必须是 null 而不是省略）")
			}
			var got api.PackageInspection
			if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
				t.Fatalf("解析检查响应失败: %v", err)
			}
			if string(got.Format) != tc.format {
				t.Fatalf("format = %s，想要 %s", got.Format, tc.format)
			}
			if (got.EntryPath == nil) != (tc.entry == "") || got.EntryPath != nil && *got.EntryPath != tc.entry {
				t.Fatalf("entryPath = %v，想要 %q（无则 nil）", got.EntryPath, tc.entry)
			}
			if got.Candidates == nil || !slices.Equal(got.Candidates, tc.candidates) {
				t.Fatalf("candidates = %#v，想要 %#v（空时为 []）", got.Candidates, tc.candidates)
			}
			checkFiles835(t, got.Files, got.FileCount, got.TotalBytes, tc.entries...)
		})
	}

	t.Run("超过 500 条只返回前 500 但计数完整", func(t *testing.T) {
		entries := make([]zipEntry835, 0, 505)
		for i := 0; i < 505; i++ {
			entries = append(entries, zipEntry835{fmt.Sprintf("bulk/f-%04d.txt", i), "x"})
		}
		rec := inspect835(t, router, sid, "bulk.zip", zip835(t, entries...))
		if rec.Code != http.StatusOK {
			t.Fatalf("检查 = %d，想要 200：%s", rec.Code, rec.Body.String())
		}
		var got api.PackageInspection
		if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
			t.Fatal(err)
		}
		if got.FileCount != 505 || got.TotalBytes != 505 || len(got.Files) != 500 {
			t.Fatalf("计数/条数 = %d/%d/%d，想要 505/505/500", got.FileCount, got.TotalBytes, len(got.Files))
		}
		if got.Files[0].Path != "bulk/f-0000.txt" || got.Files[499].Path != "bulk/f-0499.txt" {
			t.Fatalf("排序截断不符：首 %s 尾 %s", got.Files[0].Path, got.Files[499].Path)
		}
	})

	t.Run("拒绝分支", func(t *testing.T) {
		one := zip835(t, readme)
		if rec := inspect835(t, router, "", "bundle.zip", one); rec.Code != http.StatusUnauthorized {
			t.Fatalf("未登录 = %d，想要 401", rec.Code)
		}
		if rec := inspect835(t, router, sid, "bundle.zip", nil); rec.Code != http.StatusBadRequest {
			t.Fatalf("缺 package = %d，想要 400", rec.Code)
		}
		if rec := inspect835(t, router, sid, "page.html", []byte("<html></html>")); rec.Code != http.StatusUnsupportedMediaType {
			t.Fatalf("HTML 包 = %d，想要 415", rec.Code)
		}
		if rec := inspect835(t, router, sid, "broken.zip", []byte("not a zip")); rec.Code != http.StatusUnprocessableEntity {
			t.Fatalf("损坏 ZIP = %d，想要 422", rec.Code)
		}
		if rec := inspect835(t, router, sid, "empty.zip", zip835(t)); rec.Code != http.StatusUnprocessableEntity {
			t.Fatalf("空 ZIP = %d，想要 422", rec.Code)
		}
		if rec := inspect835(t, router, sid, "unsafe.zip", zip835(t, zipEntry835{"../evil.txt", "x"})); rec.Code != http.StatusUnprocessableEntity {
			t.Fatalf("越界路径 ZIP = %d，想要 422", rec.Code)
		}
	})

	if after := demoCount(); after != before {
		t.Fatalf("检查端点创建了草稿：作品数从 %d 变成 %d", before, after)
	}
}

// TestIntegrationZipDetailQueuesAndVersions 覆盖真实 multipart ZIP 的详情文件清单、
// 草稿 / 审核队列 downloadOnly 适配、跨形态换包、恢复旧版本、越权预览与下载。
func TestIntegrationZipDetailQueuesAndVersions(t *testing.T) {
	h, p, id, pool := newShapeHandler(t)
	router := NewRouter(h, p, NewDownload(h.queries, p.files))
	acc, sid := registerVerified(t, pool, id, registerInputFor(t, "ZIP 详情作者"))
	t.Cleanup(func() { cleanupAuthor(t, pool, acc.Sub) })
	otherAcc, otherSID := registerVerified(t, pool, id, registerInputFor(t, "ZIP 其他用户"))
	t.Cleanup(func() { cleanupAuthor(t, pool, otherAcc.Sub) })
	adminSID := mkAdmin(t, pool, id, "835zd")

	entries := []zipEntry835{
		{"docs/readme.txt", "hello"},
		{"assets/logo.png", "png-bytes"},
		{"src/app.css", "a{}"},
	}
	archive := zip835(t, entries...)
	res := sendZip(t, router, sid, "", "zip", "", archive, 201)
	if res.DownloadOnly == nil || !*res.DownloadOnly {
		t.Fatalf("回执 downloadOnly = %v，想要 true", res.DownloadOnly)
	}
	slug := res.Slug

	// 草稿列表与审核队列：仅下载版本带 downloadOnly=true，review 队列不生成虚假 previewPath。
	_, mine := myDemos(t, h, sid, "")
	if item := findMyDemo835(t, mine, slug); item.DownloadOnly == nil || !*item.DownloadOnly {
		t.Fatalf("我的作品 downloadOnly = %v，想要 true", item.DownloadOnly)
	}
	pendingItem := findReviewItem835(t, fetchReviewQueue(t, h, adminSID, api.ListDemoReviewQueueParamsStatePending).Items, slug)
	if pendingItem.DownloadOnly == nil || !*pendingItem.DownloadOnly || pendingItem.PreviewPath != "" {
		t.Fatalf("待审队列项 = %+v，想要 downloadOnly=true 且 previewPath 为空", pendingItem)
	}
	inboxPending := findReviewItem835(t, getInbox(t, h, adminSID, 100).DemoPending, slug)
	if inboxPending.DownloadOnly == nil || !*inboxPending.DownloadOnly || inboxPending.PreviewPath != "" {
		t.Fatalf("收件箱待审项 = %+v，想要 downloadOnly=true 且 previewPath 为空", inboxPending)
	}

	// 详情按版本给安全文件清单；草稿对访客 404。
	authorDetail := detail835(t, h, slug, sid)
	if authorDetail.DownloadOnly == nil || !*authorDetail.DownloadOnly {
		t.Fatalf("作者详情 downloadOnly = %v，想要 true", authorDetail.DownloadOnly)
	}
	if authorDetail.Files == nil || authorDetail.FileCount == nil || authorDetail.TotalBytes == nil {
		t.Fatalf("详情缺少文件清单字段：%+v", authorDetail)
	}
	checkFiles835(t, *authorDetail.Files, *authorDetail.FileCount, *authorDetail.TotalBytes, entries...)
	for _, viewer := range []string{"", otherSID} {
		if rec := getDemoAs(t, h, slug, viewer); rec.Code != http.StatusNotFound {
			t.Fatalf("草稿对访客 %q = %d，想要 404", viewer, rec.Code)
		}
	}

	// 仅下载版本的所有成员预览与下载在发布前都不可用（作者 / 审核员也不例外）。
	base := "/preview/" + slug + "/"
	checkBlockedPreview := func(viewers ...string) {
		t.Helper()
		for _, viewer := range viewers {
			for _, path := range []string{"", "v1/", "v1/docs/readme.txt", "docs/readme.txt", "v1/source.zip", "source.zip"} {
				if rec := previewGet(p, base+path, viewer); rec.Code != http.StatusNotFound {
					t.Fatalf("预览 %s（%q）= %d，想要 404", path, viewer, rec.Code)
				}
			}
		}
	}
	checkBlockedPreview(sid, adminSID, otherSID, "")
	for _, viewer := range []string{sid, adminSID, otherSID, ""} {
		if rec := download835(t, router, slug, viewer); rec.Code != http.StatusNotFound {
			t.Fatalf("未发布下载（%q）= %d，想要 404", viewer, rec.Code)
		}
	}

	// 审核通过但未发布：沿用待发布队列的 downloadOnly / 空 previewPath。
	reviewDemo(t, h, adminSID, slug, "approve", "")
	approvedItem := findReviewItem835(t, fetchReviewQueue(t, h, adminSID, api.ListDemoReviewQueueParamsStateApprovedUnpublished).Items, slug)
	if approvedItem.DownloadOnly == nil || !*approvedItem.DownloadOnly || approvedItem.PreviewPath != "" {
		t.Fatalf("待发布队列项 = %+v，想要 downloadOnly=true 且 previewPath 为空", approvedItem)
	}
	inboxApproved := findReviewItem835(t, getInbox(t, h, adminSID, 100).ApprovedUnpublished, slug)
	if inboxApproved.DownloadOnly == nil || !*inboxApproved.DownloadOnly || inboxApproved.PreviewPath != "" {
		t.Fatalf("收件箱待发布项 = %+v", inboxApproved)
	}

	publishNow(t, pool, slug)
	for _, viewer := range []string{"", otherSID, sid} {
		d := detail835(t, h, slug, viewer)
		if d.DownloadOnly == nil || !*d.DownloadOnly || d.Downloadable != true {
			t.Fatalf("已发布仅下载详情（%q）downloadOnly=%v downloadable=%v", viewer, d.DownloadOnly, d.Downloadable)
		}
		if d.Files == nil || d.FileCount == nil || d.TotalBytes == nil {
			t.Fatalf("已发布详情缺少文件清单字段")
		}
		checkFiles835(t, *d.Files, *d.FileCount, *d.TotalBytes, entries...)
	}
	checkBlockedPreview(sid, adminSID, otherSID, "")
	for _, viewer := range []string{"", otherSID, sid} {
		rec := download835(t, router, slug, viewer)
		if rec.Code != http.StatusOK || !bytes.Equal(rec.Body.Bytes(), archive) ||
			!strings.HasPrefix(rec.Header().Get("Content-Disposition"), "attachment;") {
			t.Fatalf("原包下载（%q）= %d，头 %v", viewer, rec.Code, rec.Header())
		}
	}

	// 跨形态换包：仅下载 ZIP → 可运行网页 ZIP（子目录入口），访客复审期间仍看旧版。
	webEntries := []zipEntry835{
		{"site/index.html", "<html>new</html>"},
		{"site/app.css", "b{}"},
	}
	webArchive := zip835(t, webEntries...)
	swapped := sendZip(t, router, sid, slug, "web", "site/index.html", webArchive, 200)
	if swapped.RevisionNo != 2 || swapped.DownloadOnly == nil || *swapped.DownloadOnly {
		t.Fatalf("换包回执 = %+v，想要第 2 版且非仅下载", swapped)
	}
	_, mine = myDemos(t, h, sid, "")
	if item := findMyDemo835(t, mine, slug); item.DownloadOnly == nil || *item.DownloadOnly {
		t.Fatalf("换包后我的作品 downloadOnly = %v，想要 false", item.DownloadOnly)
	}
	authorV2 := detail835(t, h, slug, sid)
	if authorV2.DownloadOnly == nil || *authorV2.DownloadOnly {
		t.Fatalf("作者看新版 downloadOnly = %v，想要 false", authorV2.DownloadOnly)
	}
	checkFiles835(t, *authorV2.Files, *authorV2.FileCount, *authorV2.TotalBytes, webEntries...)
	guestV1 := detail835(t, h, slug, "")
	if guestV1.DownloadOnly == nil || !*guestV1.DownloadOnly {
		t.Fatalf("访客复审期间仍应看仅下载的已发布版")
	}
	if guestV1.Files == nil {
		t.Fatal("访客详情缺少文件清单")
	}
	checkFiles835(t, *guestV1.Files, *guestV1.FileCount, *guestV1.TotalBytes, entries...)
	if rec := previewGet(p, base, sid); rec.Code != http.StatusFound || rec.Header().Get("Location") != base+"v2/site/index.html" {
		t.Fatalf("作者预览新版入口 = %d %v", rec.Code, rec.Header())
	}
	if rec := previewGet(p, base+"v2/site/index.html", sid); rec.Code != http.StatusOK {
		t.Fatalf("作者预览新版入口文件 = %d", rec.Code)
	}
	if rec := previewGet(p, base, ""); rec.Code != http.StatusNotFound {
		t.Fatalf("访客预览仍应看旧版仅下载（404），实际 %d", rec.Code)
	}

	// 复审通过后新版对外生效：可预览、可下载新包，文件清单切到新版。
	reviewDemo(t, h, adminSID, slug, "approve", "")
	guestV2 := detail835(t, h, slug, "")
	if guestV2.DownloadOnly == nil || *guestV2.DownloadOnly {
		t.Fatal("通过复审后访客应看到可运行新版")
	}
	checkFiles835(t, *guestV2.Files, *guestV2.FileCount, *guestV2.TotalBytes, webEntries...)
	if rec := previewGet(p, base, ""); rec.Code != http.StatusFound || rec.Header().Get("Location") != base+"v2/site/index.html" {
		t.Fatalf("访客预览新版 = %d %v", rec.Code, rec.Header())
	}
	if rec := download835(t, router, slug, ""); rec.Code != http.StatusOK || !bytes.Equal(rec.Body.Bytes(), webArchive) {
		t.Fatalf("访客下载新版 = %d", rec.Code)
	}

	// 版本恢复：回到第 1 版（仅下载 ZIP）追加第 3 版；对外仍等审核，作者视图立即切回。
	if rec := restoreRevision(t, h, sid, slug, "1"); rec.Code != http.StatusOK {
		t.Fatalf("恢复第 1 版 = %d：%s", rec.Code, rec.Body.String())
	}
	restored := detail835(t, h, slug, sid)
	if restored.DownloadOnly == nil || !*restored.DownloadOnly {
		t.Fatal("恢复仅下载版本后作者详情应仅下载")
	}
	checkFiles835(t, *restored.Files, *restored.FileCount, *restored.TotalBytes, entries...)
	if rec := previewGet(p, base, sid); rec.Code != http.StatusNotFound {
		t.Fatalf("作者预览恢复的仅下载版本 = %d，想要 404", rec.Code)
	}
	if rec := previewGet(p, base+"v2/site/index.html", ""); rec.Code != http.StatusOK {
		t.Fatalf("恢复复审期间访客仍看 v2 可运行版 = %d", rec.Code)
	}
	restorePending := findReviewItem835(t, fetchReviewQueue(t, h, adminSID, api.ListDemoReviewQueueParamsStatePending).Items, slug)
	if restorePending.DownloadOnly == nil || !*restorePending.DownloadOnly || restorePending.PreviewPath != "" {
		t.Fatalf("恢复后的待审队列项 = %+v", restorePending)
	}
	reviewDemo(t, h, adminSID, slug, "approve", "")
	finalGuest := detail835(t, h, slug, "")
	if finalGuest.DownloadOnly == nil || !*finalGuest.DownloadOnly {
		t.Fatal("恢复版本通过后对外应为仅下载")
	}
	checkFiles835(t, *finalGuest.Files, *finalGuest.FileCount, *finalGuest.TotalBytes, entries...)
	if rec := download835(t, router, slug, ""); rec.Code != http.StatusOK || !bytes.Equal(rec.Body.Bytes(), archive) {
		t.Fatalf("恢复后访客下载旧包 = %d", rec.Code)
	}
	for _, path := range []string{"", "v3/", "v3/docs/readme.txt", "v3/source.zip"} {
		if rec := previewGet(p, base+path, ""); rec.Code != http.StatusNotFound {
			t.Fatalf("恢复后仅下载预览 %s = %d，想要 404", path, rec.Code)
		}
	}

	// 下架墓碑态：文件清单为空数组、计数归零，不泄露成员。
	if rec := lifecycleCall(t, h, http.MethodPost, slug+"/archive", sid, nil); rec.Code != http.StatusOK {
		t.Fatalf("下架 = %d：%s", rec.Code, rec.Body.String())
	}
	tomb := detail835(t, h, slug, "")
	if tomb.Files == nil || len(*tomb.Files) != 0 || tomb.FileCount == nil || *tomb.FileCount != 0 ||
		tomb.TotalBytes == nil || *tomb.TotalBytes != 0 {
		t.Fatalf("墓碑态文件清单 = %+v", tomb)
	}
}

// TestIntegrationZipDetailFilesCapAndLegacy 钉子：详情文件清单按 500 条截断但计数完整、
// 隐藏内部 source.zip；没有清单行的旧版本返回空清单与零值而不是报错或编造文件。
func TestIntegrationZipDetailFilesCapAndLegacy(t *testing.T) {
	h, p, id, pool := newShapeHandler(t)
	router := NewRouter(h, p, NewDownload(h.queries, p.files))
	acc, sid := registerVerified(t, pool, id, registerInputFor(t, "ZIP 清单上限作者"))
	t.Cleanup(func() { cleanupAuthor(t, pool, acc.Sub) })

	slug := sendZip(t, router, sid, "", "zip", "", zip835(t, zipEntry835{"readme.txt", "hello"}), 201).Slug
	ctx := context.Background()
	var revID int64
	var blobHash string
	if err := pool.QueryRow(ctx, `
SELECT r.id, (SELECT blob_hash FROM demo_revision_files WHERE revision_id = r.id LIMIT 1)
FROM demo_revisions r JOIN demos d ON d.current_revision_id = r.id WHERE d.slug = $1`, slug).
		Scan(&revID, &blobHash); err != nil {
		t.Fatalf("取版本/清单失败: %v", err)
	}
	if _, err := pool.Exec(ctx, `
INSERT INTO demo_revision_files (revision_id, path, blob_hash, size, mime)
SELECT $1, 'bulk/f-' || lpad(g::text, 4, '0') || '.txt', $2, 1, 'text/plain'
FROM generate_series(0, 504) g`, revID, blobHash); err != nil {
		t.Fatalf("批量造清单行失败: %v", err)
	}
	d := detail835(t, h, slug, sid)
	if d.Files == nil || len(*d.Files) != 500 || d.FileCount == nil || *d.FileCount != 506 ||
		d.TotalBytes == nil || *d.TotalBytes != 510 {
		t.Fatalf("截断/完整计数 = len %v / fileCount %v / totalBytes %v，想要 500/506/510",
			lenOrNil(d.Files), ptrOrNil(d.FileCount), ptrOrNil(d.TotalBytes))
	}
	if (*d.Files)[0].Path != "bulk/f-0000.txt" || (*d.Files)[499].Path != "bulk/f-0499.txt" {
		t.Fatalf("清单排序截断不符：首 %s 尾 %s", (*d.Files)[0].Path, (*d.Files)[499].Path)
	}
	for _, f := range *d.Files {
		if f.Path == "source.zip" {
			t.Fatal("详情文件清单包含内部 source.zip")
		}
	}

	legacySlug := sendZip(t, router, sid, "", "zip", "", zip835(t, zipEntry835{"notes.txt", "old"}), 201).Slug
	if _, err := pool.Exec(ctx, `
DELETE FROM demo_revision_files WHERE revision_id = (
  SELECT current_revision_id FROM demos WHERE slug = $1
)`, legacySlug); err != nil {
		t.Fatalf("清除旧版本清单失败: %v", err)
	}
	legacy := detail835(t, h, legacySlug, sid)
	if legacy.DownloadOnly == nil || !*legacy.DownloadOnly || legacy.Files == nil || len(*legacy.Files) != 0 ||
		legacy.FileCount == nil || *legacy.FileCount != 0 || legacy.TotalBytes == nil || *legacy.TotalBytes != 0 {
		t.Fatalf("无清单旧版本详情 = %+v", legacy)
	}
	if rec := previewGet(p, "/preview/"+legacySlug+"/", sid); rec.Code != http.StatusNotFound {
		t.Fatalf("无清单仅下载旧版本预览 = %d，想要 404", rec.Code)
	}
}

func lenOrNil[T any](p *[]T) int {
	if p == nil {
		return -1
	}
	return len(*p)
}

func ptrOrNil[T any](p *T) any {
	if p == nil {
		return nil
	}
	return *p
}

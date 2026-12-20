package httpapi

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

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
	var createdSubs []string
	newAuthor := func(t *testing.T) string {
		t.Helper()
		acc, sid := registerVerified(t, pool, id, registerInputFor(t, "ZIP 检查作者"))
		createdSubs = append(createdSubs, acc.Sub)
		return sid
	}
	t.Cleanup(func() {
		for _, sub := range createdSubs {
			cleanupAuthor(t, pool, sub)
		}
	})
	countRows := func(table string) int {
		t.Helper()
		var n int
		if err := pool.QueryRow(context.Background(), `SELECT count(*) FROM `+table).Scan(&n); err != nil {
			t.Fatalf("数 %s 行失败: %v", table, err)
		}
		return n
	}
	beforeDemos, beforeBlobs := countRows("demos"), countRows("blobs")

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
	// 长路径边界：500 字符候选原样返回（不截断），501 字符按非法路径 422。
	seg97, seg98 := strings.Repeat("d", 97), strings.Repeat("d", 98)
	path500 := strings.Repeat(seg97+"/", 5) + "index.html"
	path501 := seg98 + "/" + strings.Repeat(seg97+"/", 4) + "index.html"
	if len(path500) != 500 || len(path501) != 501 {
		t.Fatalf("长路径构造长度 = %d/%d，想要 500/501", len(path500), len(path501))
	}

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
		{"500 字符候选路径原样返回", []zipEntry835{{path500, "<html>long</html>"}}, "zip:html", "", []string{path500}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			sid := newAuthor(t)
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
		sid := newAuthor(t)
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
		sid := newAuthor(t)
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
		sidLong := newAuthor(t)
		longRec := inspect835(t, router, sidLong, "long.zip", zip835(t, zipEntry835{path501, "x"}))
		var longErr api.Error
		if longRec.Code != http.StatusUnprocessableEntity || json.Unmarshal(longRec.Body.Bytes(), &longErr) != nil || longErr.Code != api.InvalidParam {
			t.Fatalf("501 字符路径 ZIP = %d / %s，想要 422 invalid_param", longRec.Code, longRec.Body.String())
		}
		oneSeg := inspect835(t, router, sidLong, "long.zip", zip835(t, zipEntry835{strings.Repeat("a", 501), "x"}))
		if oneSeg.Code != http.StatusUnprocessableEntity {
			t.Fatalf("501 字符单段路径 ZIP = %d / %s，想要 422", oneSeg.Code, oneSeg.Body.String())
		}
	})

	if after := countRows("demos"); after != beforeDemos {
		t.Fatalf("检查端点创建了草稿：作品数从 %d 变成 %d", beforeDemos, after)
	}
	if after := countRows("blobs"); after != beforeBlobs {
		t.Fatalf("检查端点写入了存储登记：blobs 从 %d 变成 %d", beforeBlobs, after)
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

func multipart835(t *testing.T, fileName string, data []byte) ([]byte, string) {
	t.Helper()
	var buf bytes.Buffer
	mw := multipart.NewWriter(&buf)
	part, err := mw.CreateFormFile("package", fileName)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := part.Write(data); err != nil {
		t.Fatal(err)
	}
	if err := mw.Close(); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes(), mw.FormDataContentType()
}

func inspectReq835(body io.Reader, contentType, sid string) *http.Request {
	req := httptest.NewRequest(http.MethodPost, "/api/v1/demos/package-inspection", body)
	req.Header.Set("Content-Type", contentType)
	if sid != "" {
		req.AddCookie(&http.Cookie{Name: sessionCookie, Value: sid})
	}
	return req
}

type countingReader835 struct {
	r io.Reader
	n atomic.Int64
}

func (c *countingReader835) Read(p []byte) (int, error) {
	n, err := c.r.Read(p)
	c.n.Add(int64(n))
	return n, err
}

type blockingReader835 struct {
	data    []byte
	started chan struct{}
	release chan struct{}
	once    sync.Once
	pos     int
}

func (b *blockingReader835) Read(p []byte) (int, error) {
	b.once.Do(func() { close(b.started) })
	<-b.release
	if b.pos >= len(b.data) {
		return 0, io.EOF
	}
	n := copy(p, b.data[b.pos:])
	b.pos += n
	return n, nil
}

func wait835(t *testing.T, ch <-chan struct{}, what string) {
	t.Helper()
	select {
	case <-ch:
	case <-time.After(5 * time.Second):
		t.Fatalf("等待%s超时", what)
	}
}

// TestIntegrationZipPackageInspectionRateLimit 覆盖 #872 的频率/并发限额：超限不读请求体
// 不解压、账号隔离、占满并发与失败/取消释放名额，且限额不创建草稿。
func TestIntegrationZipPackageInspectionRateLimit(t *testing.T) {
	h, p, _, pool := newShapeHandler(t)
	router := NewRouter(h, p, NewDownload(h.queries, p.files))
	newAccount := func(t *testing.T, tag string) string {
		t.Helper()
		sub := "it835-" + tag + "-" + uniq()
		mkAccount(t, pool, sub, sub, "835"+tag+uniq(), "user")
		t.Cleanup(func() {
			_, _ = pool.Exec(context.Background(), `DELETE FROM web_sessions WHERE account_sub = $1`, sub)
			cleanupAuthor(t, pool, sub)
		})
		return sub
	}
	valid := zip835(t, zipEntry835{"readme.txt", "hello"})
	validBody, validType := multipart835(t, "bundle.zip", valid)
	corruptBody, corruptType := multipart835(t, "broken.zip", []byte("not a zip"))
	assert429 := func(t *testing.T, rec *httptest.ResponseRecorder) int {
		t.Helper()
		if rec.Code != http.StatusTooManyRequests {
			t.Fatalf("检查 = %d，想要 429：%s", rec.Code, rec.Body.String())
		}
		var e api.Error
		if err := json.Unmarshal(rec.Body.Bytes(), &e); err != nil || e.Code != api.RateLimited {
			t.Fatalf("429 响应体 = %s，想要 code=rate_limited", rec.Body.String())
		}
		n, err := strconv.Atoi(rec.Header().Get("Retry-After"))
		if err != nil || n < 1 {
			t.Fatalf("Retry-After = %q，想要正整数", rec.Header().Get("Retry-After"))
		}
		return n
	}

	// 频率：同一账号 5 次/分钟；第 6 次即使带坏 ZIP 也 429 且读取 0 字节（未解压）。
	sidA := newAccount(t, "a")
	for i := 0; i < 5; i++ {
		if rec := inspect835(t, router, sidA, "bundle.zip", valid); rec.Code != http.StatusOK {
			t.Fatalf("第 %d 次检查 = %d：%s", i+1, rec.Code, rec.Body.String())
		}
	}
	cr := &countingReader835{r: bytes.NewReader(corruptBody)}
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, inspectReq835(cr, corruptType, sidA))
	if sec := assert429(t, rec); sec > 60 {
		t.Fatalf("分钟限流 Retry-After = %d，想要 1..60", sec)
	}
	if n := cr.n.Load(); n != 0 {
		t.Fatalf("超限请求读取了 %d 字节请求体，想要 0", n)
	}
	sidB := newAccount(t, "b")
	if rec := inspect835(t, router, sidB, "bundle.zip", valid); rec.Code != http.StatusOK {
		t.Fatalf("账号 A 限流后账号 B = %d：%s", rec.Code, rec.Body.String())
	}

	// 并发：账号 C 占住名额后同账号第二个请求 429（不读请求体），账号 D 仍可检查；
	// 取消第一个请求后名额释放，后续同账号成功；坏包 422 失败同样释放名额。
	sidC, sidD := newAccount(t, "c"), newAccount(t, "d")
	block := &blockingReader835{data: validBody, started: make(chan struct{}), release: make(chan struct{})}
	ctxC, cancelC := context.WithCancel(context.Background())
	doneC := make(chan struct{})
	recC := httptest.NewRecorder()
	go func() {
		defer close(doneC)
		router.ServeHTTP(recC, inspectReq835(block, validType, sidC).WithContext(ctxC))
	}()
	wait835(t, block.started, "C 请求进入读取上传体")
	crBusy := &countingReader835{r: bytes.NewReader(corruptBody)}
	recBusy := httptest.NewRecorder()
	router.ServeHTTP(recBusy, inspectReq835(crBusy, corruptType, sidC))
	if sec := assert429(t, recBusy); sec != 1 {
		t.Fatalf("并发忙 Retry-After = %d，想要 1", sec)
	}
	if n := crBusy.n.Load(); n != 0 {
		t.Fatalf("并发拒绝读取了 %d 字节请求体，想要 0", n)
	}
	if rec := inspect835(t, router, sidD, "bundle.zip", valid); rec.Code != http.StatusOK {
		t.Fatalf("账号 C 占用并发时账号 D = %d：%s", rec.Code, rec.Body.String())
	}
	cancelC()
	close(block.release)
	wait835(t, doneC, "C 被取消的请求返回")
	if recC.Code == http.StatusOK {
		t.Fatalf("被取消的检查不应成功：%d", recC.Code)
	}
	if rec := inspect835(t, router, sidC, "bundle.zip", valid); rec.Code != http.StatusOK {
		t.Fatalf("取消释放名额后账号 C 检查 = %d：%s", rec.Code, rec.Body.String())
	}
	if rec := inspect835(t, router, sidC, "broken.zip", []byte("not a zip")); rec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("坏包失败 = %d，想要 422", rec.Code)
	}
	if rec := inspect835(t, router, sidC, "bundle.zip", valid); rec.Code != http.StatusOK {
		t.Fatalf("失败释放名额后账号 C 检查 = %d：%s", rec.Code, rec.Body.String())
	}

	// 全进程并发 4：4 个账号占满后第 5 个账号 429（不读请求体），释放一路后可继续。
	blocks := make([]*blockingReader835, 4)
	cancels := make([]context.CancelFunc, 4)
	dones := make([]chan struct{}, 4)
	for i := 0; i < 4; i++ {
		sid := newAccount(t, fmt.Sprintf("g%d", i+1))
		b := &blockingReader835{data: validBody, started: make(chan struct{}), release: make(chan struct{})}
		blocks[i] = b
		ctx, cancel := context.WithCancel(context.Background())
		cancels[i] = cancel
		done := make(chan struct{})
		dones[i] = done
		req := inspectReq835(b, validType, sid).WithContext(ctx)
		go func() {
			defer close(done)
			router.ServeHTTP(httptest.NewRecorder(), req)
		}()
	}
	for i := range blocks {
		wait835(t, blocks[i].started, fmt.Sprintf("全局并发请求 %d 进入读取", i+1))
	}
	sid5 := newAccount(t, "g5")
	crGlobal := &countingReader835{r: bytes.NewReader(corruptBody)}
	recGlobal := httptest.NewRecorder()
	router.ServeHTTP(recGlobal, inspectReq835(crGlobal, corruptType, sid5))
	if sec := assert429(t, recGlobal); sec != 1 {
		t.Fatalf("全局并发满 Retry-After = %d，想要 1", sec)
	}
	if n := crGlobal.n.Load(); n != 0 {
		t.Fatalf("全局并发拒绝读取了 %d 字节请求体，想要 0", n)
	}
	cancels[0]()
	close(blocks[0].release)
	wait835(t, dones[0], "全局并发释放")
	if rec := inspect835(t, router, sid5, "bundle.zip", valid); rec.Code != http.StatusOK {
		t.Fatalf("释放全局并发后账号 5 检查 = %d：%s", rec.Code, rec.Body.String())
	}
	for i := 1; i < 4; i++ {
		cancels[i]()
		close(blocks[i].release)
		wait835(t, dones[i], fmt.Sprintf("全局并发收尾 %d", i+1))
	}
}

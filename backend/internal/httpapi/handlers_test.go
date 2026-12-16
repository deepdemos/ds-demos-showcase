package httpapi

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/api"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/domain/identity"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/store"
)

// ---- 假实现：不起数据库就能测「行 → 响应」的判定 ----

type fakeRow struct {
	values []any
	err    error
}

func (r fakeRow) Scan(dest ...any) error {
	if r.err != nil {
		return r.err
	}
	for i := range dest {
		switch d := dest[i].(type) {
		case *int64:
			*d = r.values[i].(int64)
		case *int32:
			*d = r.values[i].(int32)
		case *string:
			*d = r.values[i].(string)
		case *pgtype.Text:
			*d = r.values[i].(pgtype.Text)
		case *pgtype.Timestamptz:
			*d = r.values[i].(pgtype.Timestamptz)
		case *pgtype.Int8:
			*d = r.values[i].(pgtype.Int8)
		case *bool:
			*d = r.values[i].(bool)
		default:
			panic("fakeRow: unsupported scan target")
		}
	}
	return nil
}

type fakeDB struct{ row pgx.Row }

func (fakeDB) Exec(context.Context, string, ...any) (pgconn.CommandTag, error) {
	return pgconn.CommandTag{}, nil
}

// Query 返回**空的**行集，而不是报错。
//
// 一个详情请求现在会查两次：作品行用 QueryRow，分类用 Query。假库不支持 Query 的话
// 每次详情都会打一条「读作品分类失败」的日志——测试仍然绿，但绿在一个
// 我们自己造出来的错误上，下次真出问题时那条日志就成了噪音。
//
// 空行集是诚实的：这层用例断言的是「从行到响应体」的形状，不是分类内容；
// 分类的读写由 classifications_integration_test.go 用真库钉住。
func (fakeDB) Query(context.Context, string, ...any) (pgx.Rows, error) {
	return &emptyRows{}, nil
}

// emptyRows 是一个立即结束的行集。
//
// 它只需要实现 pgx.Rows 的四个方法：我们从不真的读它（store 生成的代码在
// Next() 返回 false 之后会直接 Close）。
type emptyRows struct{ closed bool }

func (r *emptyRows) Close()                                       {}
func (r *emptyRows) Err() error                                   { return nil }
func (r *emptyRows) CommandTag() pgconn.CommandTag                { return pgconn.CommandTag{} }
func (r *emptyRows) FieldDescriptions() []pgconn.FieldDescription { return nil }
func (r *emptyRows) Next() bool                                   { return false }
func (r *emptyRows) Scan(...any) error                            { return nil }
func (r *emptyRows) Values() ([]any, error)                       { return nil, nil }
func (r *emptyRows) RawValues() [][]byte                          { return nil }
func (r *emptyRows) Conn() *pgx.Conn                              { return nil }

func (r *emptyRows) TypeMap() *pgtype.Map { return nil }

// QueryRow 按 SQL 文本分派。
//
// 为什么要分派：`fakeDB` 只有一行数据，而一个请求可能先后查两张表
// （例如下载先查作品、再查清单）。用同一行糊弄所有查询会让 Scan 类型对不上，
// 症状是一句莫名其妙的 `interface conversion: interface {} is int64, not string`。
// 清单那张表在这里一律返回「没有清单」——绝大多数用例要的是目录回退那条路，
// 需要清单的场景用真库（manifest_integration_test.go）。
func (f fakeDB) QueryRow(_ context.Context, sql string, _ ...any) pgx.Row {
	if strings.Contains(sql, "demo_revision_files") {
		return fakeRow{err: pgx.ErrNoRows}
	}
	return f.row
}

type failingPinger struct{ msg string }

func (f failingPinger) Ping(context.Context) error { return errors.New(f.msg) }

func txt(s string) pgtype.Text { return pgtype.Text{String: s, Valid: true} }
func ts(t time.Time) pgtype.Timestamptz {
	return pgtype.Timestamptz{Time: t, Valid: true}
}

func decode(t *testing.T, body []byte) map[string]any {
	t.Helper()
	var parsed map[string]any
	if err := json.Unmarshal(body, &parsed); err != nil {
		t.Fatalf("invalid json: %v (body=%q)", err, string(body))
	}
	return parsed
}

// ---- /healthz ----

func TestHealthzWithoutPinger(t *testing.T) {
	response := httptest.NewRecorder()
	newTestHandler(nil, nil, nil).GetHealthz(response, httptest.NewRequest(http.MethodGet, "/healthz", nil))

	if response.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", response.Code)
	}
	if got := decode(t, response.Body.Bytes())["status"]; got != "ok" {
		t.Fatalf("expected status ok, got %v", got)
	}
}

func TestHealthzDatabaseDownDoesNotLeak(t *testing.T) {
	const secret = "postgres://user:pass@10.1.2.3:5432/deepdemos"
	response := httptest.NewRecorder()
	newTestHandler(failingPinger{msg: secret}, nil, nil).
		GetHealthz(response, httptest.NewRequest(http.MethodGet, "/healthz", nil))

	if response.Code != http.StatusServiceUnavailable {
		t.Fatalf("expected 503, got %d", response.Code)
	}
	body := response.Body.String()
	if strings.Contains(body, "10.1.2.3") || strings.Contains(body, "postgres://") {
		t.Fatalf("响应体泄漏了内部信息: %s", body)
	}
	if decode(t, response.Body.Bytes())["code"] != "unavailable" {
		t.Fatalf("expected code unavailable, got %s", body)
	}
}

// ---- 列表 ----

func TestListDemosWithoutDatabase(t *testing.T) {
	response := httptest.NewRecorder()
	newTestHandler(nil, nil, nil).ListDemos(response, httptest.NewRequest(http.MethodGet, "/api/v1/demos", nil),
		api.ListDemosParams{})

	if response.Code != http.StatusServiceUnavailable {
		t.Fatalf("expected 503, got %d", response.Code)
	}
}

func TestListDemosRejectsOversizedPageSize(t *testing.T) {
	// 契约里 pageSize 上限 200。超了要 400，不能静默截断成 200——
	// 静默截断会让调用方以为拿到了全部。
	queries := store.New(fakeDB{})
	tooBig := 201
	response := httptest.NewRecorder()
	newTestHandler(nil, queries, nil).ListDemos(response, httptest.NewRequest(http.MethodGet, "/api/v1/demos", nil),
		api.ListDemosParams{PageSize: &tooBig})

	if response.Code != http.StatusBadRequest {
		t.Fatalf("expected 400, got %d", response.Code)
	}
	if decode(t, response.Body.Bytes())["code"] != "invalid_param" {
		t.Fatalf("expected invalid_param, body=%s", response.Body.String())
	}
}

// ---- 详情 ----

func detailRow(state string, title string, deleted, erased bool) store.GetDemoBySlugRow {
	now := time.Now().UTC()
	return store.GetDemoBySlugRow{
		ID:              1,
		Slug:            "demo-slug",
		Title:           pgtype.Text{String: title, Valid: title != ""},
		Description:     pgtype.Text{String: "desc", Valid: title != ""},
		CoverUrl:        pgtype.Text{String: "https://example.test/c.png", Valid: title != ""},
		LifecycleState:  state,
		ModerationState: "approved",
		DemoType:        "web",
		SingleFile:      "",
		// detailRow 默认给「渠道对外可见」+「有对外版本」，因为绝大多数用例要的是
		// 「正常可见的作品」。需要 hidden 渠道或用例要造「没有对外版本」的，
		// 自己改这两列。
		HasVisibleChannel:    true,
		HasPublishedRevision: true,
		PublishedRevNo:       1,
		// 默认按「访客在看」造：没有作者 sub，当前版本与对外版本同源。
		// 要验作者视图的用例自己把 AuthorSub 填上。
		AuthorSub:          "",
		CurrentTitle:       title,
		CurrentDescription: "desc",
		CurrentDemoType:    "web",
		CurrentRevNo:       1,
		CreatedAt:          ts(now),
		UpdatedAt:          ts(now),
		DeletedAt:          pgtype.Timestamptz{Valid: deleted},
		ErasedAt:           pgtype.Timestamptz{Valid: erased},
		// 作者与发布时间（DEMO-042 第 4、7 项）。默认给一个有昵称的作者：
		// 「昵称为空要回退到用户名」是界面的责任，不是这里的默认场景。
		AuthorDisplayName: "测试作者",
		AuthorUsername:    "it-author",
		PublishedAt:       ts(now),
		// 两条版本轴默认留空：模型声明是**按版本**查的第二条 SQL，而这里的假库
		// 只有一行数据、不支持第二条查询（会走「读模型声明失败」那条容错路径，
		// 在绿测试里打一行 ERROR 日志，看起来像缺陷）。
		// 「按版本读模型」由 models_integration_test.go 用真库钉住。
		PublishedRevisionID: pgtype.Int8{},
		CurrentRevisionID:   pgtype.Int8{},
	}
}

func getDemo(t *testing.T, row store.GetDemoBySlugRow) *httptest.ResponseRecorder {
	t.Helper()
	response := httptest.NewRecorder()
	newTestHandler(nil, store.New(fakeDB{row: fakeRow{values: []any{
		row.ID, row.Slug, row.Title, row.Description, row.CoverUrl,
		row.LifecycleState, row.ModerationState, row.CreatedAt, row.UpdatedAt, row.DeletedAt, row.ErasedAt,
		row.DemoType, row.SingleFile, row.HasPublishedRevision, row.PublishedRevNo,
		row.AuthorSub, row.CurrentTitle, row.CurrentDescription, row.CurrentDemoType,
		row.CurrentEntryPath, row.PublishedEntryPath, row.CurrentRevNo,
		row.HasVisibleChannel, row.ViewCount, row.DownloadCount,
		// 作者名（昵称、用户名）、发布时间、两条版本轴的 id（模型声明按版本取）。
		row.AuthorDisplayName, row.AuthorUsername, row.PublishedAt,
		row.PublishedRevisionID, row.CurrentRevisionID,
	}}}), nil).GetDemo(response, httptest.NewRequest(http.MethodGet, "/api/v1/demos/demo-slug", nil), "demo-slug")
	return response
}

func TestGetDemoPublished(t *testing.T) {
	response := getDemo(t, detailRow("published", "标题", false, false))
	if response.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", response.Code)
	}
	body := decode(t, response.Body.Bytes())
	if body["title"] != "标题" {
		t.Fatalf("expected title, got %v", body["title"])
	}
}

func TestGetDemoArchivedIsTombstone(t *testing.T) {
	// 归档的作品仍然可见，但只有标题——「哪个作品不见了」要看得出来，
	// 简介与封面是内容，墓碑不给（`docs/实体域数据结构设计.md` §5.0 的墓碑行）。
	response := getDemo(t, detailRow("archived", "标题", false, false))
	if response.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", response.Code)
	}
	body := decode(t, response.Body.Bytes())
	if body["title"] != "标题" {
		t.Fatalf("墓碑态 title 应保留，实际 %v", body["title"])
	}
	if body["description"] != nil {
		t.Fatalf("墓碑态 description 必须为 null，实际 %v", body["description"])
	}
	if body["lifecycleState"] != "archived" {
		t.Fatalf("expected archived, got %v", body["lifecycleState"])
	}
}

// 墓碑不披露计数。
//
// 「这件作品以前有多少人看过」本身就是关于内容的信息——墓碑页只该告诉读者
// 「这里曾经有过一件作品，作者自己下架了」，不该顺带交出一份热度。
func TestGetDemoTombstoneHidesCounts(t *testing.T) {
	row := detailRow("archived", "标题", false, false)
	row.ViewCount = 4321
	row.DownloadCount = 99

	response := getDemo(t, row)
	body := decode(t, response.Body.Bytes())
	if body["viewCount"] != float64(0) {
		t.Fatalf("墓碑态 viewCount 应为 0，实际 %v", body["viewCount"])
	}
	if body["downloadCount"] != float64(0) {
		t.Fatalf("墓碑态 downloadCount 应为 0，实际 %v", body["downloadCount"])
	}
}

// 软删的作品**对外**不存在，连墓碑都不给。
//
// 这条曾经断言 200 + 墓碑（注释还写着「LIFE-008 统一口径」），而生命周期 §4.1 写的是
// 相反的：「`deleted` / `erased` 对外就是不存在，给墓碑反而等于承认这里有过东西」。
// 墓碑只属于 `archived` / `removed` 这两种「曾经公开过」的档位。
//
// 拿这条旧断言当依据的话，删除一件违规作品会留下一个「作者已删除」的页面——
// 那正是作者删除时最不想留下的痕迹。
func TestGetDemoSoftDeletedIsNotFoundForVisitor(t *testing.T) {
	response := getDemo(t, detailRow("published", "标题", true, false))
	if response.Code != http.StatusNotFound {
		t.Fatalf("访客看软删作品 = %d，想要 404", response.Code)
	}
}

func TestGetDemoDraftIs404(t *testing.T) {
	for _, state := range []string{"draft", "pending", "rejected"} {
		response := getDemo(t, detailRow(state, "标题", false, false))
		if response.Code != http.StatusNotFound {
			t.Fatalf("%s: expected 404, got %d", state, response.Code)
		}
	}
}

func TestGetDemoErasedIs404(t *testing.T) {
	response := getDemo(t, detailRow("published", "标题", false, true))
	if response.Code != http.StatusNotFound {
		t.Fatalf("expected 404, got %d", response.Code)
	}
}

func TestGetDemoNotFound(t *testing.T) {
	response := httptest.NewRecorder()
	newTestHandler(nil, store.New(fakeDB{row: fakeRow{err: pgx.ErrNoRows}}), nil).
		GetDemo(response, httptest.NewRequest(http.MethodGet, "/api/v1/demos/x", nil), "x")

	if response.Code != http.StatusNotFound {
		t.Fatalf("expected 404, got %d", response.Code)
	}
	if decode(t, response.Body.Bytes())["code"] != "not_found" {
		t.Fatalf("expected not_found, got %s", response.Body.String())
	}
}

// newTestHandler 是测试里的 Handler 构造器：不投递邮件（mailer 传 nil），
// 这样断言「204 且不发信」时行为与生产一致。
func newTestHandler(p Pinger, q *store.Queries, id *identity.Service) *Handler {
	return New(p, q, id, nil, nil)
}

// 已发布但没审过的作品不对任何人出内容。
//
// 这个组合当前没有端点能造出来（触发器 trg_demos_guard 还会拦「还有 listed 渠道时
// 退审」），但它一旦能出现，就是「审核形同虚设」的唯一入口——所以要在纯函数层钉住。
// hidden 渠道的作品对外不存在：详情必须 404。
//
// 之前漏了这条判定，于是「列表里看不见、详情页却完整 200」——知道 slug 的人仍能读到
// 标题、简介、封面，而 iframe 预览已经 404，页面变成「有正文、无内容」的半截状态。
func TestGetDemoHiddenChannelIs404(t *testing.T) {
	row := detailRow("published", "标题", false, false)
	row.HasVisibleChannel = false
	response := getDemo(t, row)
	if response.Code != http.StatusNotFound {
		t.Fatalf("hidden 渠道期望 404，实际 %d（body=%s）", response.Code, response.Body.String())
	}
}

// 没有对外版本 = 从没审过、也没发布过，对外不存在。
//
// 这条用例原来的写法是「published + rejected → 404」，**语义已经过期**（迁移 0014）：
// 审核态现在描述「当前版本」，作者改稿后它就是 rejected/pending，而对外内容
// 仍是上一版。继续按审核态判会让作者一提交更新，作品就从作品库消失。
func TestGetDemoWithoutPublishedRevision(t *testing.T) {
	row := detailRow("published", "标题", false, false)
	row.HasPublishedRevision = false
	row.PublishedRevNo = 0
	response := getDemo(t, row)
	if response.Code != http.StatusNotFound {
		t.Fatalf("没有对外版本：expected 404，got %d（body=%s）", response.Code, response.Body.String())
	}
}

// 反过来钉一条：**审核态是 rejected 但有对外版本时，详情仍然 200**。
// 这是版本分离之后唯一新增的可见性组合，也是「作者改稿→复审中」这个真实状态。
func TestGetDemoRejectedButHasPublishedRevision(t *testing.T) {
	row := detailRow("published", "标题", false, false)
	row.ModerationState = "rejected"
	response := getDemo(t, row)
	if response.Code != http.StatusOK {
		t.Fatalf("rejected 但有对外版本：expected 200，got %d（body=%s）", response.Code, response.Body.String())
	}
}

// ZIP submission, replacement, and download through the HTTP API.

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
	// 保留完整目录和可解压的内容，只改变中央目录中的成员 CRC。
	offset := bytes.LastIndex(data, []byte("PK\x01\x02"))
	if offset < 0 || offset+16 >= len(data) {
		t.Fatal("测试包缺少中央目录")
	}
	data[offset+16] ^= 1
	sendZip(t, router, sid, "", "zip", "", data, 422)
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

package httpapi

import (
	"encoding/json"
	"math"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/api"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/domain/identity"
)

// 公开作者页的读路径（#425）：资料、公开作品、大小写、非 active、未知用户。
//
// 反例是这里的重点：作者页是**不需要登录**的公开端点，任何「区分账号状态」
// 的响应差异都会变成探测器——未知用户、被封用户、格式不合法必须同一句话。

func TestIntegrationPublicProfile(t *testing.T) {
	h, _, idSvc := newIdempotencyHandler(t)
	pool := integrationPool(t)

	author, sid := registerVerified(t, pool, idSvc, identity.RegisterInput{
		Email:       "it-author-page@example.com",
		Password:    "correct-horse-battery",
		Username:    "it-author-page",
		DisplayName: "作者页作者",
	})
	t.Cleanup(func() { cleanupAuthor(t, pool, author.Sub) })

	published := submitHTML(t, h, sid, "已发布的作品", "<h1>published</h1>")
	publishNow(t, pool, published)
	// 第二件只投稿不发布：作者页只该出现公开作品。
	submitHTML(t, h, sid, "还没发布的作品", "<h1>draft</h1>")

	getProfile := func(username string) *httptest.ResponseRecorder {
		rec := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodGet, "/api/v1/users/"+username, nil)
		h.GetUserProfile(rec, req, username)
		return rec
	}

	rec := getProfile(author.Username)
	if rec.Code != http.StatusOK {
		t.Fatalf("作者资料 = %d，想要 200（body=%s）", rec.Code, rec.Body.String())
	}
	var profile api.PublicProfile
	if err := json.Unmarshal(rec.Body.Bytes(), &profile); err != nil {
		t.Fatalf("作者资料不是合法 JSON: %v（body=%s）", err, rec.Body.String())
	}
	if profile.Username != author.Username || profile.DisplayName != "作者页作者" {
		t.Fatalf("资料字段不对: %+v", profile)
	}
	if profile.DemoCount != 1 {
		t.Fatalf("公开作品数 = %d，想要 1（草稿不该计入）", profile.DemoCount)
	}
	if profile.AvatarUrl != nil {
		t.Fatalf("没设头像时 avatarUrl 应为 null，实际 %v", *profile.AvatarUrl)
	}

	// 用户名大小写不敏感：uq_profiles_username 建在 lower(username) 上。
	if rec := getProfile(strings.ToUpper(author.Username)); rec.Code != http.StatusOK {
		t.Fatalf("大写用户名 = %d，想要 200", rec.Code)
	}

	list := func(username string) *httptest.ResponseRecorder {
		rec := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodGet, "/api/v1/users/"+username+"/demos", nil)
		h.ListUserDemos(rec, req, username, api.ListUserDemosParams{})
		return rec
	}
	rec = list(author.Username)
	if rec.Code != http.StatusOK {
		t.Fatalf("公开作品列表 = %d，想要 200（body=%s）", rec.Code, rec.Body.String())
	}
	var listBody api.ProfileDemoList
	if err := json.Unmarshal(rec.Body.Bytes(), &listBody); err != nil {
		t.Fatalf("作品列表不是合法 JSON: %v（body=%s）", err, rec.Body.String())
	}
	if listBody.Total != 1 || len(listBody.Items) != 1 {
		t.Fatalf("公开作品列表 = %d 条 / total %d，想要 1", len(listBody.Items), listBody.Total)
	}
	if listBody.Items[0].Slug != published {
		t.Fatalf("列表里是 %q，想要 %q——草稿不该出现在作者页", listBody.Items[0].Slug, published)
	}

	// 作者一个收藏夹都没建过：公开收藏夹是 200 + 空列表，不是 404。
	rec = userCollectionsReq(t, h, strings.ToUpper(author.Username), "", api.ListUserCollectionsParams{})
	if rec.Code != http.StatusOK {
		t.Fatalf("公开收藏夹列表 = %d，想要 200（body=%s）", rec.Code, rec.Body.String())
	}
	var collections api.ProfileCollectionList
	if err := json.Unmarshal(rec.Body.Bytes(), &collections); err != nil {
		t.Fatalf("收藏夹列表不是合法 JSON: %v（body=%s）", err, rec.Body.String())
	}
	if collections.Total != 0 || len(collections.Items) != 0 {
		t.Fatalf("没有收藏夹时应为空列表，实际 total=%d items=%d", collections.Total, len(collections.Items))
	}
	if collections.Page != 1 || collections.PageSize != 12 {
		t.Fatalf("默认分页 = %d/%d，想要 1/12", collections.Page, collections.PageSize)
	}
}

// 未知用户、格式不合法、非 active 账号：两个端点都必须 404，且文案一致。
func TestIntegrationPublicProfileUnknownUser(t *testing.T) {
	h, _, _ := newIdempotencyHandler(t)

	// 请求地址用固定的合法形状：这里要钉的是「处理函数怎么判这个名字」，
	// 不是「带空格的名字能不能拼进 URL」（那会让 httptest 先 panic）。
	cases := []string{"nobody-here-xyz", "ab", "bad!name", "bad name", "toolong-username-xyz"}
	for _, username := range cases {
		rec := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodGet, "/api/v1/users/probe", nil)
		h.GetUserProfile(rec, req, username)
		if rec.Code != http.StatusNotFound {
			t.Fatalf("资料（%q）= %d，想要 404", username, rec.Code)
		}
		if !strings.Contains(rec.Body.String(), "作者不存在") {
			t.Fatalf("资料（%q）的文案 = %s，想要「作者不存在」", username, rec.Body.String())
		}

		rec = httptest.NewRecorder()
		req = httptest.NewRequest(http.MethodGet, "/api/v1/users/probe/demos", nil)
		h.ListUserDemos(rec, req, username, api.ListUserDemosParams{})
		if rec.Code != http.StatusNotFound {
			t.Fatalf("作品列表（%q）= %d，想要 404", username, rec.Code)
		}

		if rec := userCollectionsReq(t, h, username, "", api.ListUserCollectionsParams{}); rec.Code != http.StatusNotFound {
			t.Fatalf("公开收藏夹（%q）= %d，想要 404", username, rec.Code)
		}
	}
}

func TestIntegrationPublicProfileHidesInactive(t *testing.T) {
	h, _, idSvc := newIdempotencyHandler(t)
	pool := integrationPool(t)

	author, _ := registerVerified(t, pool, idSvc, identity.RegisterInput{
		Email:       "it-author-suspended@example.com",
		Password:    "correct-horse-battery",
		Username:    "it-author-susp",
		DisplayName: "受限作者",
	})
	t.Cleanup(func() { cleanupAuthor(t, pool, author.Sub) })

	// suspended 必须同时写 previous_status='active'（ck_accounts_previous_status）。
	if _, err := pool.Exec(t.Context(), `UPDATE accounts SET status = 'suspended', previous_status = 'active' WHERE sub = $1`, author.Sub); err != nil {
		t.Fatalf("改状态失败: %v", err)
	}

	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/api/v1/users/"+author.Username, nil)
	h.GetUserProfile(rec, req, author.Username)
	if rec.Code != http.StatusNotFound {
		t.Fatalf("受限账号的资料 = %d，想要 404", rec.Code)
	}

	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodGet, "/api/v1/users/"+author.Username+"/demos", nil)
	h.ListUserDemos(rec, req, author.Username, api.ListUserDemosParams{})
	if rec.Code != http.StatusNotFound {
		t.Fatalf("受限账号的作品列表 = %d，想要 404", rec.Code)
	}

	if rec := userCollectionsReq(t, h, author.Username, "", api.ListUserCollectionsParams{}); rec.Code != http.StatusNotFound {
		t.Fatalf("受限账号的公开收藏夹 = %d，想要 404", rec.Code)
	}
}

// 公开收藏夹只认 visibility='public' 且非默认：默认夹与私有夹即使主人本人
// 带着会话来请求也不能出现；分页 total 与列表同一 WHERE。
func TestIntegrationPublicUserCollectionsVisibility(t *testing.T) {
	h, _, idSvc := newIdempotencyHandler(t)
	pool := integrationPool(t)

	author, sid := registerVerified(t, pool, idSvc, identity.RegisterInput{
		Email:       "it-user-collections@example.com",
		Password:    "correct-horse-battery",
		Username:    "it-user-colls",
		DisplayName: "收藏夹作者",
	})
	t.Cleanup(func() { cleanupAuthor(t, pool, author.Sub) })

	// 先让默认夹惰性创建，再建私有 / 公开自定义夹。
	defaults := collectionList(t, h, sid)
	if len(defaults.Items) != 1 || !defaults.Items[0].IsDefault {
		t.Fatalf("前置失败：应有一个默认夹，实际 %+v", defaults.Items)
	}
	defaultID := defaults.Items[0].Id

	private := mkCollection(t, h, sid, "私有夹")
	publicOne := mkCollection(t, h, sid, "公开夹一")
	publicTwo := mkCollection(t, h, sid, "公开夹二")
	for _, id := range []int{publicOne.Id, publicTwo.Id} {
		rec := httptest.NewRecorder()
		h.UpdateCollection(rec, collReq(http.MethodPatch, "/api/v1/collections/"+itoa(id), sid,
			`{"visibility":"public"}`), id)
		if rec.Code != http.StatusOK {
			t.Fatalf("把 %d 转公开 = %d，想要 200（body=%s）", id, rec.Code, rec.Body.String())
		}
	}

	// publicOne 里放一件公开作品：itemCount 应与收藏域同源，而不是另算。
	published := submitHTML(t, h, sid, "公开夹里的作品", "<h1>collection item</h1>")
	publishNow(t, pool, published)
	rec := httptest.NewRecorder()
	h.AddCollectionItem(rec, collReq(http.MethodPost, "/api/v1/collections/"+itoa(publicOne.Id)+"/items", sid,
		`{"slug":"`+published+`"}`), publicOne.Id)
	if rec.Code != http.StatusNoContent {
		t.Fatalf("往公开夹加作品 = %d，想要 204（body=%s）", rec.Code, rec.Body.String())
	}

	// 带作者本人的会话请求，且用户名用大写：大小写不敏感，但私有内容仍不出现。
	rec = userCollectionsReq(t, h, strings.ToUpper(author.Username), sid, api.ListUserCollectionsParams{})
	body := decodeUserCollections(t, rec)
	if body.Total != 2 || len(body.Items) != 2 {
		t.Fatalf("公开夹列表 = %d 条 / total %d，想要 2（body=%s）", len(body.Items), body.Total, rec.Body.String())
	}
	seen := map[int]bool{}
	for _, item := range body.Items {
		if item.IsDefault {
			t.Fatalf("默认夹出现在公开列表里: %+v", item)
		}
		if item.Visibility != api.CollectionVisibilityPublic {
			t.Fatalf("非公开夹出现在公开列表里: %+v", item)
		}
		if item.Id == defaultID || item.Id == private.Id {
			t.Fatalf("默认 / 私有夹 id=%d 出现在公开列表里", item.Id)
		}
		if item.Id == publicOne.Id && item.ItemCount != 1 {
			t.Fatalf("公开夹 itemCount = %d，想要 1", item.ItemCount)
		}
		seen[item.Id] = true
	}
	if !seen[publicOne.Id] || !seen[publicTwo.Id] {
		t.Fatalf("公开夹 id 集合 = %v，想要包含 %d 与 %d", seen, publicOne.Id, publicTwo.Id)
	}

	// 上限与作品列表一致：超过 50 是 400，不静默截断。
	tooLarge := 51
	if rec := userCollectionsReq(t, h, author.Username, "", api.ListUserCollectionsParams{PageSize: &tooLarge}); rec.Code != http.StatusBadRequest {
		t.Fatalf("pageSize=51 = %d，想要 400（body=%s）", rec.Code, rec.Body.String())
	}

	// 分页：两页各 1 条，total 始终是 2；第三页为空但仍是 200。
	pageOne, pageTwo := 1, 2
	pageSize := 1
	first := decodeUserCollections(t, userCollectionsReq(t, h, author.Username, "",
		api.ListUserCollectionsParams{Page: &pageOne, PageSize: &pageSize}))
	second := decodeUserCollections(t, userCollectionsReq(t, h, author.Username, "",
		api.ListUserCollectionsParams{Page: &pageTwo, PageSize: &pageSize}))
	if first.Total != 2 || len(first.Items) != 1 || second.Total != 2 || len(second.Items) != 1 {
		t.Fatalf("分页 = %d/%d 条，total %d/%d；想要两页各 1 条、total 2",
			len(first.Items), len(second.Items), first.Total, second.Total)
	}
	if first.Items[0].Id == second.Items[0].Id {
		t.Fatalf("两页返回了同一个夹 id=%d", first.Items[0].Id)
	}
	pageThree := 3
	third := decodeUserCollections(t, userCollectionsReq(t, h, author.Username, "",
		api.ListUserCollectionsParams{Page: &pageThree, PageSize: &pageSize}))
	if third.Total != 2 || len(third.Items) != 0 {
		t.Fatalf("越界页 = %d 条 / total %d，想要 0 / 2", len(third.Items), third.Total)
	}

	// 大 page：page-1 超过 MaxInt32/pageSize 后，int32((page-1)*pageSize) 会溢出成
	// 负 OFFSET（PostgreSQL 报错 → 503）或回绕到别的页。越界页必须是 200 + 空列表，
	// 且 page / total 原样带出。
	hugePage, hugeSize := math.MaxInt32, 50
	huge := decodeUserCollections(t, userCollectionsReq(t, h, author.Username, "",
		api.ListUserCollectionsParams{Page: &hugePage, PageSize: &hugeSize}))
	if huge.Total != 2 || len(huge.Items) != 0 || huge.Page != hugePage || huge.PageSize != hugeSize {
		t.Fatalf("大 page = %d 条 / total %d / page %d / pageSize %d，想要 0 / 2 / %d / %d",
			len(huge.Items), huge.Total, huge.Page, huge.PageSize, hugePage, hugeSize)
	}
}

func userCollectionsReq(t *testing.T, h *Handler, username, sid string, params api.ListUserCollectionsParams) *httptest.ResponseRecorder {
	t.Helper()
	req := httptest.NewRequest(http.MethodGet, "/api/v1/users/probe/collections", nil)
	if sid != "" {
		req.AddCookie(&http.Cookie{Name: sessionCookie, Value: sid})
	}
	rec := httptest.NewRecorder()
	h.ListUserCollections(rec, req, username, params)
	return rec
}

func decodeUserCollections(t *testing.T, rec *httptest.ResponseRecorder) api.ProfileCollectionList {
	t.Helper()
	if rec.Code != http.StatusOK {
		t.Fatalf("公开收藏夹 = %d，想要 200（body=%s）", rec.Code, rec.Body.String())
	}
	var out api.ProfileCollectionList
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		t.Fatalf("收藏夹列表不是合法 JSON: %v（body=%s）", err, rec.Body.String())
	}
	return out
}

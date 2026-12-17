package httpapi

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/api"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/domain/identity"
)

// channelAdminSession 注册一个验证过的账号并提权到 role，返回会话。
// cleanupAuthor 会把它建过的作品一并删掉（避免 demo_revisions 的不可变触发器）。
func channelAdminSession(t *testing.T, pool *pgxpool.Pool, idSvc *identity.Service, tag, role string) string {
	t.Helper()
	acc, sid := registerVerified(t, pool, idSvc, registerInputFor(t, "渠道主数据"+tag))
	t.Cleanup(func() { cleanupAuthor(t, pool, acc.Sub) })
	if role != "user" {
		if _, err := pool.Exec(context.Background(),
			`UPDATE accounts SET role = $1 WHERE sub = $2`, role, acc.Sub); err != nil {
			t.Fatalf("设置角色 %s 失败: %v", role, err)
		}
	}
	return sid
}

func channelMasterByCode(t *testing.T, h *Handler, sid string) map[string]api.ChannelMaster {
	t.Helper()
	rec := channelCall(t, h, http.MethodGet, "/api/v1/admin/channels", sid, nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("读渠道主数据 = %d，想要 200：%s", rec.Code, rec.Body.String())
	}
	var list api.ChannelMasterList
	if err := json.Unmarshal(rec.Body.Bytes(), &list); err != nil {
		t.Fatalf("解析渠道主数据失败: %v", err)
	}
	out := make(map[string]api.ChannelMaster, len(list.Items))
	for _, item := range list.Items {
		out[item.Code] = item
	}
	return out
}

// TestIntegrationListAdminChannels 钉住渠道主数据端点（#801）：
//   - 列表来自 channels 表而不是前端写死的两个渠道；
//   - 新增启用渠道后立即出现；停用（deprecated）后仍返回名字，但状态是 deprecated；
//   - 服务端发布校验不放松：向已停用渠道发布仍 400，向新增的启用渠道可以发布。
func TestIntegrationListAdminChannels(t *testing.T) {
	h, idSvc, pool := newChannelHandler(t)
	ctx := context.Background()

	// 测试改的是共享测试库里的 channels 主数据，先登记清理，保证后续用例看到 deep/astra 原样。
	t.Cleanup(func() {
		_, _ = pool.Exec(ctx, `DELETE FROM demo_channels WHERE channel = 'it_lab'`)
		_, _ = pool.Exec(ctx, `DELETE FROM channels WHERE code = 'it_lab'`)
		_, _ = pool.Exec(ctx, `UPDATE channels SET status = 'active' WHERE code = 'astra'`)
	})
	if _, err := pool.Exec(ctx, `UPDATE channels SET status = 'active' WHERE code = 'astra'`); err != nil {
		t.Fatalf("重置 astra 状态失败: %v", err)
	}
	if _, err := pool.Exec(ctx, `DELETE FROM demo_channels WHERE channel = 'it_lab'`); err != nil {
		t.Fatalf("清残留演示渠道行失败: %v", err)
	}
	if _, err := pool.Exec(ctx, `DELETE FROM channels WHERE code = 'it_lab'`); err != nil {
		t.Fatalf("清残留演示渠道失败: %v", err)
	}

	adminSid := channelAdminSession(t, pool, idSvc, "管理", "admin")
	authorSid := channelAdminSession(t, pool, idSvc, "作者", "user")

	// 初始主数据：deep / astra 都在且启用，顺序沿用 sort（deep 在 astra 前）。
	rec := channelCall(t, h, http.MethodGet, "/api/v1/admin/channels", adminSid, nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("读渠道主数据 = %d，想要 200：%s", rec.Code, rec.Body.String())
	}
	var initial api.ChannelMasterList
	if err := json.Unmarshal(rec.Body.Bytes(), &initial); err != nil {
		t.Fatalf("解析渠道主数据失败: %v", err)
	}
	deepIdx, astraIdx := -1, -1
	for i, item := range initial.Items {
		switch item.Code {
		case "deep":
			deepIdx = i
		case "astra":
			astraIdx = i
		}
	}
	if deepIdx < 0 || astraIdx < 0 || deepIdx > astraIdx {
		t.Fatalf("初始渠道主数据顺序不对: %+v", initial.Items)
	}
	base := channelMasterByCode(t, h, adminSid)
	if base["deep"].Name != "主站" || base["deep"].Status != api.ChannelActive {
		t.Fatalf("deep 渠道 = %+v，想要 主站/active", base["deep"])
	}
	if base["astra"].Status != api.ChannelActive {
		t.Fatalf("astra 渠道 = %+v，想要 active", base["astra"])
	}

	// 在测试库新增一个启用渠道：接口立刻返回它，前端下拉随数据变化。
	if _, err := pool.Exec(ctx,
		`INSERT INTO channels (code, name, sort, status) VALUES ('it_lab', '测试实验室', 99, 'active')`); err != nil {
		t.Fatalf("插入测试渠道失败: %v", err)
	}
	added := channelMasterByCode(t, h, adminSid)
	if added["it_lab"].Name != "测试实验室" || added["it_lab"].Status != api.ChannelActive {
		t.Fatalf("新增渠道 = %+v，想要 测试实验室/active", added["it_lab"])
	}

	// 停用 astra：仍返回但状态变 deprecated（界面据此把它从可选里排除，同时还能展示旧名字）。
	if _, err := pool.Exec(ctx,
		`UPDATE channels SET status = 'deprecated' WHERE code = 'astra'`); err != nil {
		t.Fatalf("停用 astra 失败: %v", err)
	}
	deprecated := channelMasterByCode(t, h, adminSid)
	if deprecated["astra"].Status != api.ChannelDeprecated {
		t.Fatalf("停用后的 astra = %+v，想要 deprecated", deprecated["astra"])
	}
	if deprecated["astra"].Name != "Astra 橱窗" {
		t.Fatalf("停用后的 astra 名字 = %q，仍要保留展示名", deprecated["astra"].Name)
	}

	// 服务端发布校验保留：向已停用渠道发布仍然 400。
	slug := submitHTML(t, h, authorSid, "渠道停用校验", `<!doctype html><p>渠道</p>`)
	if _, err := pool.Exec(ctx,
		`UPDATE demos SET moderation_state = 'approved' WHERE slug = $1`, slug); err != nil {
		t.Fatalf("置审核通过失败: %v", err)
	}
	rec = postJSONWithSession(t, h, "/api/v1/admin/demos/"+slug+"/publish", adminSid,
		`{"channel":"astra","visibility":"listed","lang":"en"}`)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("向已停用渠道发布 = %d，想要 400：%s", rec.Code, rec.Body.String())
	}
	if !strings.Contains(rec.Body.String(), "已停用") {
		t.Fatalf("已停用渠道的报错 = %s，想要说明渠道已停用", rec.Body.String())
	}

	// 新增的启用渠道可以正常发布。
	rec = postJSONWithSession(t, h, "/api/v1/admin/demos/"+slug+"/publish", adminSid,
		`{"channel":"it_lab","visibility":"listed","lang":"zh"}`)
	if rec.Code != http.StatusOK {
		t.Fatalf("向新增渠道发布 = %d，想要 200：%s", rec.Code, rec.Body.String())
	}
	if got := channelsOf(t, pool, slug); len(got) != 1 || got["it_lab"] != "listed" {
		t.Fatalf("发布后渠道行 = %v，想要只有 it_lab/listed", got)
	}
}

// TestIntegrationListAdminChannelsPermission 钉住读主数据的权限边界：
//   - 未登录 401；
//   - 普通用户 / 只有 demo.review 的角色 403；
//   - 只有 demo.publish（moderator / 专门角色）能读——发布面板需要它；
//   - 只有 demo.curate 能读——渠道面板需要它。
func TestIntegrationListAdminChannelsPermission(t *testing.T) {
	h, idSvc, pool := newChannelHandler(t)
	ctx := context.Background()

	const (
		curateRole = "it-chmaster-curate"
		reviewRole = "it-chmaster-review"
	)
	for role, perm := range map[string]string{
		curateRole: "demo.curate",
		reviewRole: "demo.review",
	} {
		if _, err := pool.Exec(ctx, `
INSERT INTO roles (key, name, is_builtin, description)
VALUES ($1, $1, false, '测试：渠道主数据权限')
ON CONFLICT (key) DO NOTHING`, role); err != nil {
			t.Fatalf("创建测试角色 %s 失败: %v", role, err)
		}
		if _, err := pool.Exec(ctx, `
INSERT INTO role_permissions (role_key, permission_key) VALUES ($1, $2)
ON CONFLICT DO NOTHING`, role, perm); err != nil {
			t.Fatalf("绑定 %s -> %s 失败: %v", role, perm, err)
		}
		roleKey := role
		t.Cleanup(func() {
			_, _ = pool.Exec(ctx, `DELETE FROM role_permissions WHERE role_key = $1`, roleKey)
			_, _ = pool.Exec(ctx, `DELETE FROM roles WHERE key = $1`, roleKey)
		})
	}

	userSid := channelAdminSession(t, pool, idSvc, "普通", "user")
	modSid := channelAdminSession(t, pool, idSvc, "审核员", "moderator")
	curateSid := channelAdminSession(t, pool, idSvc, "策展", curateRole)
	reviewSid := channelAdminSession(t, pool, idSvc, "只审", reviewRole)

	cases := []struct {
		name string
		sid  string
		want int
	}{
		{"未登录", "", http.StatusUnauthorized},
		{"普通用户", userSid, http.StatusForbidden},
		{"只有 demo.review", reviewSid, http.StatusForbidden},
		{"moderator 有 demo.publish", modSid, http.StatusOK},
		{"只有 demo.curate", curateSid, http.StatusOK},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			rec := channelCall(t, h, http.MethodGet, "/api/v1/admin/channels", tc.sid, nil)
			if rec.Code != tc.want {
				t.Fatalf("status = %d，想要 %d：%s", rec.Code, tc.want, rec.Body.String())
			}
		})
	}
}

// 渠道上架 / 撤下（松点 26 的结案用例）。
//
// 这一组必须自己有「已发布」的作品：只有 publishDemo 能让作品变成 published，
// 而 publishDemo 之后再加第二个渠道正是以前做不到、现在要钉住的那件事。

func newChannelHandler(t *testing.T) (*Handler, *identity.Service, *pgxpool.Pool) {
	t.Helper()
	return newSortHandler(t)
}

// publishedDemo 造一件「已发布 + 一个 listed 渠道」的作品，返回 slug。
func publishedDemo(t *testing.T, h *Handler, pool *pgxpool.Pool, sid, title string) string {
	t.Helper()
	slug := submitHTML(t, h, sid, title, `<!doctype html><p>渠道用例</p>`)
	publishNow(t, pool, slug)
	return slug
}

// channelCall 发一次渠道请求。body 为空表示 DELETE。
func channelCall(t *testing.T, h *Handler, method, path, sid string, body any) *httptest.ResponseRecorder {
	t.Helper()
	var payload []byte
	if body != nil {
		var err error
		payload, err = json.Marshal(body)
		if err != nil {
			t.Fatalf("序列化请求体失败: %v", err)
		}
	}
	// 自己拼请求：lifecycleCall 会把路径前缀成 /api/v1/demos/，而渠道端点在 /api/v1/admin 下。
	var r *http.Request
	if payload == nil {
		r = httptest.NewRequest(method, path, nil)
	} else {
		r = httptest.NewRequest(method, path, bytes.NewReader(payload))
		r.Header.Set("Content-Type", "application/json")
	}
	if sid != "" {
		r.AddCookie(&http.Cookie{Name: sessionCookie, Value: sid})
	}
	rec := httptest.NewRecorder()
	NewRouter(h, nil, nil).ServeHTTP(rec, r)
	return rec
}

// channelsOf 直接问库：断言落库结果，而不是相信响应体自述。
func channelsOf(t *testing.T, pool *pgxpool.Pool, slug string) map[string]string {
	t.Helper()
	rows, err := pool.Query(context.Background(), `
		SELECT c.channel, c.visibility
		FROM demo_channels c JOIN demos d ON d.id = c.demo_id
		WHERE d.slug = $1`, slug)
	if err != nil {
		t.Fatalf("查渠道失败: %v", err)
	}
	defer rows.Close()
	out := map[string]string{}
	for rows.Next() {
		var ch, vis string
		if err := rows.Scan(&ch, &vis); err != nil {
			t.Fatalf("读渠道失败: %v", err)
		}
		out[ch] = vis
	}
	return out
}

func TestIntegrationAddSecondChannel(t *testing.T) {
	h, idSvc, pool := newChannelHandler(t)
	admin := mkAdmin(t, pool, idSvc, "ch-a")
	slug := publishedDemo(t, h, pool, admin, "多渠道用例")

	// 第一个渠道由 publishNow 造的 deep/listed；这里追加 astra（en）。
	rec := channelCall(t, h, http.MethodPost, "/api/v1/admin/demos/"+slug+"/channels", admin,
		map[string]any{"channel": "astra", "visibility": "listed", "lang": "en"})
	if rec.Code != http.StatusCreated {
		t.Fatalf("追加第二个渠道 = %d，想要 201：%s", rec.Code, rec.Body.String())
	}
	var res api.DemoChannelResult
	if err := json.Unmarshal(rec.Body.Bytes(), &res); err != nil {
		t.Fatalf("解析响应失败: %v", err)
	}
	if !res.Created {
		t.Fatalf("新建渠道应当 created=true，实际 %+v", res)
	}

	got := channelsOf(t, pool, slug)
	if len(got) != 2 || got["astra"] != "listed" {
		t.Fatalf("渠道 = %v，想要 deep+astra 两条且 astra=listed", got)
	}

	// 同渠道再调一次：不是新建，而是改可见性。
	rec = channelCall(t, h, http.MethodPost, "/api/v1/admin/demos/"+slug+"/channels", admin,
		map[string]any{"channel": "astra", "visibility": "unlisted", "lang": "en"})
	if rec.Code != http.StatusOK {
		t.Fatalf("改可见性 = %d，想要 200：%s", rec.Code, rec.Body.String())
	}
	res = api.DemoChannelResult{}
	_ = json.Unmarshal(rec.Body.Bytes(), &res)
	if res.Created {
		t.Fatalf("改已有渠道应当 created=false，实际 %+v", res)
	}
	if got := channelsOf(t, pool, slug); got["astra"] != "unlisted" {
		t.Fatalf("astra 可见性 = %q，想要 unlisted", got["astra"])
	}
}

func TestIntegrationAddChannelRejectsWrongLang(t *testing.T) {
	h, idSvc, pool := newChannelHandler(t)
	admin := mkAdmin(t, pool, idSvc, "ch-b")
	slug := publishedDemo(t, h, pool, admin, "渠道语言用例")

	rec := channelCall(t, h, http.MethodPost, "/api/v1/admin/demos/"+slug+"/channels", admin,
		map[string]any{"channel": "astra", "visibility": "listed", "lang": "zh"})
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("astra + zh = %d，想要 400：%s", rec.Code, rec.Body.String())
	}
}

func TestIntegrationAddChannelRequiresPublished(t *testing.T) {
	h, idSvc, pool := newChannelHandler(t)
	admin := mkAdmin(t, pool, idSvc, "ch-c")
	// 只投稿、不发布：没有对外版本。
	slug := submitHTML(t, h, admin, "没发布过", `<!doctype html><p>x</p>`)

	rec := channelCall(t, h, http.MethodPost, "/api/v1/admin/demos/"+slug+"/channels", admin,
		map[string]any{"channel": "astra", "visibility": "listed", "lang": "en"})
	if rec.Code != http.StatusConflict {
		t.Fatalf("未发布的作品追加渠道 = %d，想要 409：%s", rec.Code, rec.Body.String())
	}
}

func TestIntegrationRemoveChannel(t *testing.T) {
	h, idSvc, pool := newChannelHandler(t)
	admin := mkAdmin(t, pool, idSvc, "ch-d")
	slug := publishedDemo(t, h, pool, admin, "撤渠道用例")

	// 只剩一个渠道且仍是 published：不能撤。
	rec := channelCall(t, h, http.MethodDelete, "/api/v1/admin/demos/"+slug+"/channels/deep", admin, nil)
	if rec.Code != http.StatusConflict {
		t.Fatalf("撤最后一个渠道 = %d，想要 409：%s", rec.Code, rec.Body.String())
	}

	// 挂上第二个渠道之后可以撤第一个。
	rec = channelCall(t, h, http.MethodPost, "/api/v1/admin/demos/"+slug+"/channels", admin,
		map[string]any{"channel": "astra", "visibility": "listed", "lang": "en"})
	if rec.Code != http.StatusCreated {
		t.Fatalf("追加渠道 = %d，想要 201", rec.Code)
	}
	rec = channelCall(t, h, http.MethodDelete, "/api/v1/admin/demos/"+slug+"/channels/deep", admin, nil)
	if rec.Code != http.StatusNoContent {
		t.Fatalf("撤掉非唯一渠道 = %d，想要 204：%s", rec.Code, rec.Body.String())
	}
	if got := channelsOf(t, pool, slug); len(got) != 1 || got["astra"] != "listed" {
		t.Fatalf("撤下后渠道 = %v，想要只剩 astra", got)
	}

	// 撤一个本来没有的渠道：404，而不是「悄悄成功」。
	rec = channelCall(t, h, http.MethodDelete, "/api/v1/admin/demos/"+slug+"/channels/nope", admin, nil)
	if rec.Code != http.StatusNotFound {
		t.Fatalf("撤不存在的渠道 = %d，想要 404：%s", rec.Code, rec.Body.String())
	}
}

func TestIntegrationChannelRequiresCuratePermission(t *testing.T) {
	h, idSvc, pool := newChannelHandler(t)
	// 普通作者自己投稿（有会话，但没有 demo.curate —— 渠道是策展动作，不是投稿动作）。
	acc, sid := registerVerified(t, pool, idSvc, identity.RegisterInput{
		Email:       "it-ch-e@example.com",
		Password:    "channeltest123",
		Username:    "it-ch-e",
		DisplayName: "普通作者",
	})
	t.Cleanup(func() { cleanupAuthor(t, pool, acc.Sub) })
	slug := submitHTML(t, h, sid, "普通作者", `<!doctype html><p>y</p>`)
	publishNow(t, pool, slug)

	rec := channelCall(t, h, http.MethodPost, "/api/v1/admin/demos/"+slug+"/channels", sid,
		map[string]any{"channel": "astra", "visibility": "listed", "lang": "en"})
	if rec.Code != http.StatusForbidden {
		t.Fatalf("没有 demo.curate 就追加渠道 = %d，想要 403：%s", rec.Code, rec.Body.String())
	}
}

// TestIntegrationChannelVisibilityRules 钉住渠道规则（#508）。
//
// 这一条不是「多一个 400」，而是「同一个结果不允许有两种写法」：astra 上 hidden
// 与删掉渠道行完全等价，留着它只会让人以为撤下了 —— 行还在，谁看 demo_channels
// 都以为它还挂在橱窗上。
func TestIntegrationChannelVisibilityRules(t *testing.T) {
	h, idSvc, pool := newChannelHandler(t)
	admin := mkAdmin(t, pool, idSvc, "ch-v")
	slug := publishedDemo(t, h, pool, admin, "渠道规则用例")

	// astra + hidden → 400，而且库里不留行。
	rec := channelCall(t, h, http.MethodPost, "/api/v1/admin/demos/"+slug+"/channels", admin,
		map[string]any{"channel": "astra", "visibility": "hidden", "lang": "en"})
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("astra + hidden = %d，想要 400：%s", rec.Code, rec.Body.String())
	}
	if got := channelsOf(t, pool, slug); len(got) != 1 || got["deep"] != "listed" {
		t.Fatalf("被拒之后渠道 = %v，想要仍然只有 deep/listed", got)
	}
	// 文案要指出下一步做什么，而不是只说「取值非法」。
	if body := rec.Body.String(); !strings.Contains(body, "删掉这个渠道行") {
		t.Fatalf("astra + hidden 的文案 = %s，想要指向「删掉这个渠道行」", body)
	}

	// 同一个渠道的 unlisted 仍然允许（这是 #508 追认的那一档）。
	rec = channelCall(t, h, http.MethodPost, "/api/v1/admin/demos/"+slug+"/channels", admin,
		map[string]any{"channel": "astra", "visibility": "unlisted", "lang": "en"})
	if rec.Code != http.StatusCreated {
		t.Fatalf("astra + unlisted = %d，想要 201：%s", rec.Code, rec.Body.String())
	}

	// deep + hidden 不受影响：主站三档都要。
	rec = channelCall(t, h, http.MethodPost, "/api/v1/admin/demos/"+slug+"/channels", admin,
		map[string]any{"channel": "deep", "visibility": "hidden", "lang": "zh"})
	if rec.Code != http.StatusOK {
		t.Fatalf("deep + hidden = %d，想要 200（同渠道重复调用 = 改可见性）：%s", rec.Code, rec.Body.String())
	}
	if got := channelsOf(t, pool, slug); got["deep"] != "hidden" || got["astra"] != "unlisted" {
		t.Fatalf("渠道 = %v，想要 deep=hidden / astra=unlisted", got)
	}
}

func TestIntegrationAddChannelRequiresApproved(t *testing.T) {
	h, idSvc, pool := newChannelHandler(t)
	admin := mkAdmin(t, pool, idSvc, "ch-f")
	slug := publishedDemo(t, h, pool, admin, "改稿被驳回")

	// 版本分离之后真实存在的状态：线上仍有对外版本，但当前改动被驳回。
	if _, err := pool.Exec(context.Background(),
		`UPDATE demos SET moderation_state = 'rejected' WHERE slug = $1`, slug); err != nil {
		t.Fatalf("造驳回态失败: %v", err)
	}

	rec := channelCall(t, h, http.MethodPost, "/api/v1/admin/demos/"+slug+"/channels", admin,
		map[string]any{"channel": "astra", "visibility": "listed", "lang": "en"})
	if rec.Code != http.StatusConflict {
		t.Fatalf("内容没通过审核就追加渠道 = %d，想要 409：%s", rec.Code, rec.Body.String())
	}
}

// TestIntegrationListDemoChannels 管理端读渠道列表。
//
// 三种「空」必须分开：作品不存在（404）、作品存在但没渠道（200 + []）、
// 没有任何渠道权限（403）。安静返回空数组会让界面把「读不到」画成「没有渠道」。
func TestIntegrationListDemoChannels(t *testing.T) {
	pool := integrationPool(t)
	h, idSvc, _ := newChannelHandler(t)
	author, sid := registerVerified(t, pool, idSvc, registerInputFor(t, "listch"))
	t.Cleanup(func() { cleanupAuthor(t, pool, author.Sub) })

	slug := publishedDemo(t, h, pool, sid, "渠道列表用例")
	adminSid := mkAdmin(t, pool, idSvc, "chlist")

	// 只有 publishDemo 落的那一个渠道。
	rec := channelCall(t, h, http.MethodGet, "/api/v1/admin/demos/"+slug+"/channels", adminSid, nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("读渠道列表 = %d，想要 200：%s", rec.Code, rec.Body.String())
	}
	var list api.DemoChannelList
	if err := json.Unmarshal(rec.Body.Bytes(), &list); err != nil {
		t.Fatalf("解析渠道列表失败: %v", err)
	}
	if len(list.Items) != 1 || list.Items[0].Channel != "deep" {
		t.Fatalf("渠道列表 = %+v，想要只有一个 deep", list.Items)
	}

	// 再加一个渠道：列表要能反映出来，并且按渠道名排序。
	rec = channelCall(t, h, http.MethodPost, "/api/v1/admin/demos/"+slug+"/channels", adminSid,
		map[string]any{"channel": "astra", "visibility": "unlisted", "lang": "en"})
	if rec.Code != http.StatusCreated {
		t.Fatalf("上架 astra = %d，想要 201：%s", rec.Code, rec.Body.String())
	}
	rec = channelCall(t, h, http.MethodGet, "/api/v1/admin/demos/"+slug+"/channels", adminSid, nil)
	list = api.DemoChannelList{}
	if err := json.Unmarshal(rec.Body.Bytes(), &list); err != nil {
		t.Fatalf("解析渠道列表失败: %v", err)
	}
	if len(list.Items) != 2 || list.Items[0].Channel != "astra" || list.Items[1].Channel != "deep" {
		t.Fatalf("渠道列表 = %+v，想要 [astra deep]（按渠道名排序）", list.Items)
	}
	if list.Items[0].Lang != api.DemoChannelLangEn || list.Items[0].Visibility != api.DemoChannelVisibilityUnlisted {
		t.Fatalf("astra 那一行 = %+v，想要 unlisted/en", list.Items[0])
	}

	// 作品存在但没有渠道：空数组，不是 404。
	bare := submitHTML(t, h, sid, "没有渠道的作品", `<!doctype html><p>还没发</p>`)
	rec = channelCall(t, h, http.MethodGet, "/api/v1/admin/demos/"+bare+"/channels", adminSid, nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("没有渠道的作品 = %d，想要 200（空数组）", rec.Code)
	}
	if got := rec.Body.String(); got != "{\"items\":[]}\n" {
		t.Fatalf("没有渠道时的响应 = %s，想要 items 是空数组而不是 null", got)
	}

	// 不存在 → 404。
	rec = channelCall(t, h, http.MethodGet, "/api/v1/admin/demos/no-such-demo/channels", adminSid, nil)
	if rec.Code != http.StatusNotFound {
		t.Fatalf("不存在的作品 = %d，想要 404", rec.Code)
	}

	// 没权限 → 403（作者没有 demo.curate）。
	rec = channelCall(t, h, http.MethodGet, "/api/v1/admin/demos/"+slug+"/channels", sid, nil)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("作者读渠道列表 = %d，想要 403", rec.Code)
	}
	// 未登录 → 401。
	rec = channelCall(t, h, http.MethodGet, "/api/v1/admin/demos/"+slug+"/channels", "", nil)
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("匿名读渠道列表 = %d，想要 401", rec.Code)
	}
}

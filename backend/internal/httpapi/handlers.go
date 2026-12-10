// Package httpapi 实现 api/openapi.yaml 定义的端点。
//
// 分层：这个包只负责「HTTP ↔ 领域判定」，SQL 在 internal/store（sqlc 生成）。
// 路由注册不在这里，在 internal/httpapi/router.go——那里把实现塞进生成的路由表。
package httpapi

// Package httpapi 实现 api/openapi.yaml 定义的端点。
//
// 分层：这个包只负责「HTTP ↔ 领域判定」，SQL 在 internal/store（sqlc 生成）。
// 路由注册不在这里，在 internal/httpapi/router.go——那里把实现塞进生成的路由表。

import (
	"context"
	"encoding/json"
	"errors"
	"github.com/jackc/pgx/v5/pgxpool"
	"io"
	"log/slog"
	"net/http"
	"strings"
	"time"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/api"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/domain/demo"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/domain/identity"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/domain/model"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/platform/mailer"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/store"
)

const (
	// healthzTimeout 是一次健康检查的上限。PG 卡住时不能让 /healthz 跟着挂住。
	healthzTimeout = 2 * time.Second
	// queryTimeout 是业务查询的上限。请求已经被客户端取消了也没关系，context 会先断。
	queryTimeout = 5 * time.Second
	// registerTimeout 比 queryTimeout 宽：注册要跑一次 argon2id（64 MiB / 3 轮），
	// 在慢机器上一次性占掉几百毫秒到一秒，5 秒会误杀。
	registerTimeout = 15 * time.Second

	// 分页口径与治理域 §P5 一致：默认 50，上限 200。
	// maxSearchLen 与契约里 q 的 maxLength 保持一致。
	maxSearchLen = 100
	// maxFilterValues 与契约里筛选参数的 maxItems 保持一致。
	maxFilterValues = 50
	// descriptionExcerptMax 与契约里 DemoSummary.descriptionExcerpt 的 maxLength 保持一致：
	// 按字符（rune）数而不是字节数——「120 个字」在中文语境里就是 120 个字，不是 120 个字节。
	descriptionExcerptMax = 120
	defaultPageSize       = 50
	maxPageSize           = 200
)

// likeEscaper 把 LIKE 的通配符转成字面量。用户搜 `100%` 时想找的是带百分号的
// 作品，不是「100 后面随便什么」；不转义的话 `q=%` 会回到全部作品，而 matchedIn
// 还会把它们全标成「标题命中」——搜索框里那个字符根本不存在于标题。
//
// 与本文件配套的是 SQL 里的 `ESCAPE '\'`：反斜杠本身也要能被搜到，所以它先转。
var likeEscaper = strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`)

// Pinger 是 /healthz 依赖的最小接口，便于单测替换。
type Pinger interface {
	Ping(ctx context.Context) error
}

// Handler 实现 api.ServerInterface。
type Handler struct {
	pinger      Pinger
	pool        *pgxpool.Pool        // 需要显式事务的写路径（申诉恢复）用它
	queries     *store.Queries       // nil 表示未配置数据库
	identity    *identity.Service    // nil 表示身份域未接线
	authz       *identity.Authorizer // nil 表示鉴权未接线（受保护端点回 503）
	mailer      mailer.Mailer        // nil 表示不投递（验证码请求仍然返回 204）
	demos       *demo.Service        // nil 表示作品域未接线
	models      *model.Service       // nil 表示模型域未接线
	demoRuntime *demo.Runtime

	// maxUploadBytes 是上传包的体积硬上限，用来给请求体套 MaxBytesReader。
	maxUploadBytes int64

	// publicStatsCache 让公开概况不必每个请求都 count 一遍公开作品。
	// 30 秒的滞后对这个页面是可见但可接受的；详情见 stats.go。
	publicStatsCache publicStatsCache
}

// New 组装处理器。queries 可以为 nil（未配置数据库），此时业务端点返回 503。
func New(pinger Pinger, queries *store.Queries, identitySvc *identity.Service, m mailer.Mailer, demos *demo.Service) *Handler {
	var authz *identity.Authorizer
	if identitySvc != nil {
		authz = identity.NewAuthorizer(identitySvc, identity.NewStorePermissionChecker(queries))
	}
	h := &Handler{pinger: pinger, queries: queries, identity: identitySvc, authz: authz, mailer: m, demos: demos}
	if demos != nil {
		h.maxUploadBytes = demos.MaxPackageBytes()
	}
	return h
}

// WithModels 注入模型域服务，返回自身以便链式组装。
//
// 用可选注入而不是扩 `New` 的签名：模型域目前只有一个端点用得上，
// 改签名会让 30 多个测试调用点跟着改，收益为零。
// WithPool 注入连接池：只在「必须多语句同一事务」的写路径上使用。
func (h *Handler) WithPool(pool *pgxpool.Pool) *Handler {
	h.pool = pool
	return h
}

func (h *Handler) WithModels(s *model.Service) *Handler {
	h.models = s
	return h
}

func writeJSON(w http.ResponseWriter, status int, body any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	if err := json.NewEncoder(w).Encode(body); err != nil {
		slog.Error("write json failed", "err", err)
	}
}

// decodeJSON 读请求体并拒绝未知字段。
//
// 拒绝未知字段是刻意的：客户端把 `username` 写成 `userName` 时，静默忽略会建出一个
// 用户名为空的账号，而错误信息会在很后面才出现。这里直接 400。
func decodeJSON(w http.ResponseWriter, r *http.Request, dst any) error {
	// 传 w 而不是 nil：超限时 net/http 才会给这次请求打上「连接该关」的标记。
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20))
	dec.DisallowUnknownFields()
	if err := dec.Decode(dst); err != nil {
		return err
	}
	// 只允许一个 JSON 值：后面还有东西说明客户端发错了，静默忽略会让排查变难。
	// 正常的单值请求在这里读到的是 io.EOF，那是成功。
	if err := dec.Decode(&struct{}{}); !errors.Is(err, io.EOF) {
		return errors.New("请求体只能包含一个 JSON 值")
	}
	return nil
}

func writeError(w http.ResponseWriter, status int, code api.ErrorCode, message string) {
	writeJSON(w, status, api.Error{Code: code, Message: message})
}

// unavailable 是「依赖不可用」的统一出口。
// 真实错误只进日志：连接串、主机名、驱动报错都可能出现在里面，而这个响应是公开的。
func unavailable(w http.ResponseWriter, err error) {
	slog.Error("database unavailable", "err", err)
	writeError(w, http.StatusServiceUnavailable, api.Unavailable, "核心资料暂不可访问")
}

// GetHealthz 对应 GET /healthz。
// 200 时返回 {"status":"ok"}；数据库不可用时 503，且不泄漏具体错误（SET-006）。
func (h *Handler) GetHealthz(w http.ResponseWriter, r *http.Request) {
	if h.pinger != nil {
		ctx, cancel := context.WithTimeout(r.Context(), healthzTimeout)
		defer cancel()
		if err := h.pinger.Ping(ctx); err != nil {
			unavailable(w, err)
			return
		}
	}
	writeJSON(w, http.StatusOK, api.Healthz{Status: api.Ok})
}

// preferString：有值就用它，空串退回备用值。
//
// 单独写一个而不是 `if x != ""`：详情页有四处这类取舍，散着写迟早漏掉一处，
// 而漏掉的表现是「作者看到空标题」这种不像 bug 的显示问题。
func preferString(primary string, fallback pgtype.Text) *string {
	if strings.TrimSpace(primary) != "" {
		return textPtr(pgtype.Text{String: primary, Valid: true})
	}
	return textPtr(fallback)
}

// formValues 读一个可以重复出现的 multipart 字段。
//
// 为什么不用 `r.FormValue`：它只返回第一个值。「选了 deepseek-chat 与
// deepseek-reasoner 两个模型」在表单里就是两个同名字段，只用 FormValue 会把
// 第二个悄悄丢掉——作者以为声明了两个，详情页只显示一个。
//
// 空值（全空格）在这里就过滤掉：调用方传空串进来没有意义，
// 而 `[]string{""}` 会让下游的「解析 slug」多跑一次无用查询。
func formValues(r *http.Request, key string) []string {
	if r.MultipartForm == nil {
		return nil
	}
	raw := r.MultipartForm.Value[key]
	if len(raw) == 0 {
		return nil
	}
	out := make([]string, 0, len(raw))
	for _, v := range raw {
		if v = strings.TrimSpace(v); v != "" {
			out = append(out, v)
		}
	}
	return out
}

// paginate 把契约里的 page / pageSize 落成一对可用值。
//
// 上限越界回 400 而不是静默截断：静默截断会让调用方以为拿到了全部。
// 两个列表端点共用这一处，免得各判一次、迟早判得不一致。
func paginate(w http.ResponseWriter, page, pageSize *int) (int, int, bool) {
	p, size := 1, defaultPageSize
	if page != nil {
		p = *page
	}
	if pageSize != nil {
		size = *pageSize
	}
	if size < 1 || size > maxPageSize || p < 1 {
		writeError(w, http.StatusBadRequest, api.InvalidParam, "分页参数超出允许范围")
		return 0, 0, false
	}
	return p, size, true
}

func textPtr(t pgtype.Text) *string {
	if !t.Valid {
		return nil
	}
	value := t.String
	return &value
}

// requireActor：接线检查 → 读 cookie → Authorizer.Require → 映射 401/403/503。
//
// 返回的 ctx 带 queryTimeout，只适合随后的只读查询；写事务（版本恢复这类
// 大写入）要对 `cancel()` 之后用 r.Context()——5 秒的窗口会把「版本大」
// 截成一次假的 503，而客户端断开时 r.Context() 自己会取消。
func (h *Handler) requireActor(w http.ResponseWriter, r *http.Request) (identity.Actor, context.Context, context.CancelFunc, bool) {
	ctx, cancel := context.WithTimeout(r.Context(), queryTimeout)
	if h.authz == nil {
		cancel()
		writeError(w, http.StatusServiceUnavailable, api.Unavailable, "服务暂时不可用")
		return identity.Actor{}, ctx, cancel, false
	}
	actor, err := h.authz.Require(ctx, readSessionCookie(r))
	if err != nil {
		cancel()
		switch {
		case errors.Is(err, identity.ErrUnauthorized):
			writeError(w, http.StatusUnauthorized, api.Unauthorized, "请先登录")
		case errors.Is(err, identity.ErrAccountBanned):
			writeError(w, http.StatusForbidden, api.Forbidden, messageOf(err))
		default:
			slog.Error("authorization failed", "err", err)
			writeError(w, http.StatusServiceUnavailable, api.Unavailable, "服务暂时不可用")
		}
		return identity.Actor{}, ctx, cancel, false
	}
	return actor, ctx, cancel, true
}

// requireActorPermission：接线检查 → 读 cookie → Authorizer.RequirePermission → 映射 401/403/503。
func (h *Handler) requireActorPermission(ctx context.Context, w http.ResponseWriter, r *http.Request, perm, forbiddenMsg string) (identity.Actor, bool) {
	if h.authz == nil {
		writeError(w, http.StatusServiceUnavailable, api.Unavailable, "服务暂时不可用")
		return identity.Actor{}, false
	}
	actor, err := h.authz.RequirePermission(ctx, readSessionCookie(r), perm)
	if err != nil {
		switch {
		case errors.Is(err, identity.ErrUnauthorized):
			writeError(w, http.StatusUnauthorized, api.Unauthorized, "请先登录")
		case errors.Is(err, identity.ErrAccountBanned):
			writeError(w, http.StatusForbidden, api.Forbidden, messageOf(err))
		case errors.Is(err, identity.ErrForbidden):
			writeError(w, http.StatusForbidden, api.Forbidden, forbiddenMsg)
		default:
			slog.Error("authorization failed", "perm", perm, "err", err)
			writeError(w, http.StatusServiceUnavailable, api.Unavailable, "服务暂时不可用")
		}
		return identity.Actor{}, false
	}
	return actor, true
}

func demoActorOf(a identity.Actor) demo.Actor {
	return demo.Actor{AccountID: a.AccountID, UserID: a.UserID, Role: a.Role}
}

// hasStaffDemoReadPerm 判「审核或发布」这一对读取权限。
//
// 返回 error 是刻意的：authz.Check 的失败（查库超时、连接断）不能当成「没有权限」。
// 吞掉它，调用方就会把一次后端故障渲染成 404「作品不存在」或 403「没有权限」，
// 用户拿着这两种答案去问，谁也查不到真正的原因。
func hasStaffDemoReadPerm(ctx context.Context, authz *identity.Authorizer, sub string) (bool, error) {
	if authz == nil || sub == "" {
		return false, nil
	}
	for _, perm := range []string{demo.PermReview, demo.PermPublish} {
		ok, err := authz.Check(ctx, sub, perm)
		if err != nil {
			return false, err
		}
		if ok {
			return true, nil
		}
	}
	return false, nil
}

// excerptOf 把简介摊成列表条目的 descriptionExcerpt（契约 DemoSummary.descriptionExcerpt）。
//
// 没写简介返回 nil——列本身为 NULL，或只有空白字符（空串、换行、全角空格都算没写）。
// 契约里「没写简介」就是 null，界面据此不渲染简介那一行，而不是渲染一个空块。
// 截断交给 truncateRunes；省略号也不在这里加（契约写明由界面自己补）。
func excerptOf(t pgtype.Text) *string {
	if !t.Valid || strings.TrimSpace(t.String) == "" {
		return nil
	}
	excerpt := truncateRunes(t.String, descriptionExcerptMax)
	return &excerpt
}

// truncateRunes 把字符串截到最多 limit 个字符（rune），不在多字节字符中间下刀。
//
// 用 `for i := range s`（rune 起始偏移）而不是 `[]rune(s)`：不命中截断的常态
// （简介本来就短）不需要一次全量拷贝；`s[:i]` 切的永远是 rune 边界，
// 半个汉字在 Go 的字符串里本来就不存在，切出来的子串仍是合法 UTF-8。
func truncateRunes(s string, limit int) string {
	if len(s) <= limit {
		// 字节数都不超 limit，字符数必然不超（每个 rune 至少占 1 字节）。
		return s
	}
	count := 0
	for i := range s {
		if count == limit {
			return s[:i]
		}
		count++
	}
	return s
}

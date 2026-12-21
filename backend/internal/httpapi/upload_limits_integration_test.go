package httpapi

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/api"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/domain/demo"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/domain/identity"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/platform/storage"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/store"
)

func newUploadLimitsHandler(t *testing.T, deployMaxBytes int64, extractLimits storage.Limits) (*Handler, *pgxpool.Pool, *identity.Service, *demo.Service) {
	t.Helper()
	pool := integrationPool(t)
	q := store.New(pool)
	idSvc := integrationIdentity(t, pool)
	files, err := storage.NewLocal(t.TempDir())
	if err != nil {
		t.Fatalf("初始化存储失败: %v", err)
	}
	svc := demo.New(pool, q, files, extractLimits, deployMaxBytes, nil)
	return New(pool, q, idSvc, nil, svc).WithPool(pool), pool, idSvc, svc
}

func resetUploadSettings(t *testing.T, pool *pgxpool.Pool) {
	t.Helper()
	ctx := context.Background()
	del := func() {
		_, _ = pool.Exec(ctx, `DELETE FROM site_settings WHERE key IN ('demo.upload_package_mib','demo.upload_extracted_mib')`)
	}
	del()
	t.Cleanup(del)
}

func setUploadSetting(t *testing.T, pool *pgxpool.Pool, key, rawJSON string) {
	t.Helper()
	if _, err := pool.Exec(context.Background(), `
INSERT INTO site_settings (key, scope, value_type, value)
VALUES ($1, 'site', 'number', $2::jsonb)
ON CONFLICT (key) DO UPDATE
SET value_type = EXCLUDED.value_type, value = EXCLUDED.value, updated_at = now()`, key, rawJSON); err != nil {
		t.Fatalf("写设置 %s=%s 失败: %v", key, rawJSON, err)
	}
}

func clearUploadSetting(t *testing.T, pool *pgxpool.Pool, key string) {
	t.Helper()
	if _, err := pool.Exec(context.Background(), `DELETE FROM site_settings WHERE key = $1`, key); err != nil {
		t.Fatalf("清除设置 %s 失败: %v", key, err)
	}
}

func registerUploadAuthor(t *testing.T, pool *pgxpool.Pool, idSvc *identity.Service, tag string) string {
	t.Helper()
	acc, sid := registerVerified(t, pool, idSvc, identity.RegisterInput{
		Email:       "it-upload-" + tag + "@example.com",
		Password:    "correct-horse-battery",
		Username:    "it-upload-" + tag,
		DisplayName: "上传上限作者",
	})
	t.Cleanup(func() { cleanupAuthor(t, pool, acc.Sub) })
	return sid
}

func multipartZipBody(t *testing.T, title, pkgPath string) ([]byte, string) {
	t.Helper()
	f, err := os.Open(pkgPath)
	if err != nil {
		t.Fatalf("打开测试 ZIP 失败: %v", err)
	}
	defer func() { _ = f.Close() }()

	var body bytes.Buffer
	mw := multipart.NewWriter(&body)
	if err := mw.WriteField("title", title); err != nil {
		t.Fatal(err)
	}
	if err := mw.WriteField("demoType", "web"); err != nil {
		t.Fatal(err)
	}
	part, err := mw.CreateFormFile("package", "bundle.zip")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := io.Copy(part, f); err != nil {
		t.Fatal(err)
	}
	if err := mw.Close(); err != nil {
		t.Fatal(err)
	}
	return body.Bytes(), mw.FormDataContentType()
}

func newMultipartZipRequest(t *testing.T, method, target, sid, title, pkgPath string) *http.Request {
	t.Helper()
	raw, contentType := multipartZipBody(t, title, pkgPath)
	req := httptest.NewRequest(method, target, bytes.NewReader(raw))
	req.Header.Set("Content-Type", contentType)
	req.AddCookie(&http.Cookie{Name: sessionCookie, Value: sid})
	return req
}

func submitZipThroughHTTP(t *testing.T, h *Handler, sid, title, pkgPath string) *httptest.ResponseRecorder {
	t.Helper()
	req := newMultipartZipRequest(t, http.MethodPost, "/api/v1/demos", sid, title, pkgPath)
	rec := httptest.NewRecorder()
	h.SubmitDemo(rec, req, api.SubmitDemoParams{})
	return rec
}

func updateZipThroughHTTP(t *testing.T, h *Handler, sid, slug, title, pkgPath string) *httptest.ResponseRecorder {
	t.Helper()
	req := newMultipartZipRequest(t, http.MethodPut, "/api/v1/demos/"+slug, sid, title, pkgPath)
	rec := httptest.NewRecorder()
	h.UpdateDemo(rec, req, slug)
	return rec
}

func assertNoDemoWithTitle(t *testing.T, pool *pgxpool.Pool, title string) {
	t.Helper()
	var n int
	if err := pool.QueryRow(context.Background(), `SELECT count(*) FROM demos WHERE title = $1`, title).Scan(&n); err != nil {
		t.Fatalf("查作品行失败: %v", err)
	}
	if n != 0 {
		t.Fatalf("被拒的投稿不应留下作品行：title=%q 实际 %d 条", title, n)
	}
}

func TestIntegrationUploadLimitsResolution(t *testing.T) {
	ctx := context.Background()
	_, pool, _, svc := newUploadLimitsHandler(t, 300<<20, storage.DefaultLimits())
	resetUploadSettings(t, pool)

	check := func(wantPkg, wantExtracted int64) {
		t.Helper()
		got := svc.EffectiveUploadLimits(ctx)
		if got.MaxPackageBytes != wantPkg {
			t.Fatalf("MaxPackageBytes = %d，想要 %d", got.MaxPackageBytes, wantPkg)
		}
		if got.Extract.MaxUncompressed != wantExtracted {
			t.Fatalf("MaxUncompressed = %d，想要 %d", got.Extract.MaxUncompressed, wantExtracted)
		}
	}

	// 未配置：读 setting_keys 默认 200/500，再与部署 300 MiB / 安全硬上限 500 MiB 取小。
	check(200<<20, 500<<20)

	// 站点值可收紧。
	setUploadSetting(t, pool, demo.UploadPackageSettingKey, "50")
	setUploadSetting(t, pool, demo.UploadExtractedSettingKey, "120")
	check(50<<20, 120<<20)

	// 站点值不能突破部署上限（300）与安全硬上限（500）。
	setUploadSetting(t, pool, demo.UploadPackageSettingKey, "999")
	setUploadSetting(t, pool, demo.UploadExtractedSettingKey, "999")
	check(300<<20, 500<<20)

	// 存量非法值（非正、非整数、溢出）回退到部署/安全上限，不会放开或清零。
	for _, raw := range []string{"0", "-5", "12.5", "1.0000000000000000001", "0.99999999999999999", "99999999999999999999"} {
		setUploadSetting(t, pool, demo.UploadPackageSettingKey, raw)
		setUploadSetting(t, pool, demo.UploadExtractedSettingKey, raw)
		check(300<<20, 500<<20)
	}

	// 删掉覆盖值（未配置）回到默认值后再与上限取小。
	clearUploadSetting(t, pool, demo.UploadPackageSettingKey)
	clearUploadSetting(t, pool, demo.UploadExtractedSettingKey)
	check(200<<20, 500<<20)

	// 部署上限/安全硬上限低于默认值时，以更小者为准。
	lowLimits := storage.DefaultLimits()
	lowLimits.MaxUncompressed = 20 << 20
	_, _, _, lowSvc := newUploadLimitsHandler(t, 10<<20, lowLimits)
	got := lowSvc.EffectiveUploadLimits(ctx)
	if got.MaxPackageBytes != 10<<20 || got.Extract.MaxUncompressed != 20<<20 {
		t.Fatalf("部署/安全上限未生效：%+v", got)
	}
}

func TestIntegrationSubmitPackageSizeBoundaryAndSettingChanges(t *testing.T) {
	const deployMax = int64(2 << 20)
	h, pool, idSvc, svc := newUploadLimitsHandler(t, deployMax, storage.DefaultLimits())
	resetUploadSettings(t, pool)
	sid := registerUploadAuthor(t, pool, idSvc, "pkg")

	zip1MiB := writeZipWithTotalSize(t, 1<<20)
	zip1MiBPlus1 := writeZipWithTotalSize(t, 1<<20+1)
	zip2MiB := writeZipWithTotalSize(t, 2<<20)
	zip2MiBPlus1 := writeZipWithTotalSize(t, 2<<20+1)

	setUploadSetting(t, pool, demo.UploadPackageSettingKey, "1")

	if rec := submitZipThroughHTTP(t, h, sid, "包边界-1MiB-成功", zip1MiB); rec.Code != http.StatusCreated {
		t.Fatalf("恰好 1 MiB 的包 = %d，想要 201（%s）", rec.Code, rec.Body.String())
	}
	const overTitle = "包边界-1MiB多1字节-拒绝"
	if rec := submitZipThroughHTTP(t, h, sid, overTitle, zip1MiBPlus1); rec.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("1 MiB+1 的包 = %d，想要 413（%s）", rec.Code, rec.Body.String())
	} else if !strings.Contains(rec.Body.String(), "payload_too_large") {
		t.Fatalf("413 响应应带 payload_too_large：%s", rec.Body.String())
	}
	assertNoDemoWithTitle(t, pool, overTitle)

	// 调高设置（仍在部署上限内）后，同一个 1 MiB+1 包通过。
	setUploadSetting(t, pool, demo.UploadPackageSettingKey, "2")
	if rec := submitZipThroughHTTP(t, h, sid, "包边界-调高后1MiB多1字节", zip1MiBPlus1); rec.Code != http.StatusCreated {
		t.Fatalf("调高到 2 MiB 后 1 MiB+1 的包 = %d，想要 201（%s）", rec.Code, rec.Body.String())
	}
	if rec := submitZipThroughHTTP(t, h, sid, "包边界-2MiB-成功", zip2MiB); rec.Code != http.StatusCreated {
		t.Fatalf("恰好 2 MiB 的包 = %d，想要 201（%s）", rec.Code, rec.Body.String())
	}
	const over2Title = "包边界-2MiB多1字节-拒绝"
	if rec := submitZipThroughHTTP(t, h, sid, over2Title, zip2MiBPlus1); rec.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("2 MiB+1 的包 = %d，想要 413（%s）", rec.Code, rec.Body.String())
	}
	assertNoDemoWithTitle(t, pool, over2Title)

	// 站点值高于部署上限也不能突破部署上限。
	setUploadSetting(t, pool, demo.UploadPackageSettingKey, "5")
	if rec := submitZipThroughHTTP(t, h, sid, "包边界-站点超过部署上限", zip2MiBPlus1); rec.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("站点 5 MiB、部署 2 MiB 时 2 MiB+1 的包 = %d，想要 413（%s）", rec.Code, rec.Body.String())
	}

	// 未配置：默认 200 MiB 仍被部署上限 2 MiB 压住。
	clearUploadSetting(t, pool, demo.UploadPackageSettingKey)
	if rec := submitZipThroughHTTP(t, h, sid, "包边界-未配置超部署上限", zip2MiBPlus1); rec.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("未配置时 2 MiB+1 的包 = %d，想要 413（%s）", rec.Code, rec.Body.String())
	}
	if rec := submitZipThroughHTTP(t, h, sid, "包边界-未配置等于部署上限", zip2MiB); rec.Code != http.StatusCreated {
		t.Fatalf("未配置时恰好 2 MiB 的包 = %d，想要 201（%s）", rec.Code, rec.Body.String())
	}

	// 存量非法配置：运行时回退到部署上限，仍有保护。
	ctx := context.Background()
	for _, raw := range []string{"0", "-1", "12.5", "1.0000000000000000001", "0.99999999999999999", "99999999999999999999"} {
		setUploadSetting(t, pool, demo.UploadPackageSettingKey, raw)
		if got := svc.EffectiveUploadLimits(ctx).MaxPackageBytes; got != deployMax {
			t.Fatalf("非法站点值 %s 时单包上限 = %d，想要部署上限 %d", raw, got, deployMax)
		}
	}
	setUploadSetting(t, pool, demo.UploadPackageSettingKey, "0")
	if rec := submitZipThroughHTTP(t, h, sid, "包边界-非法配置-"+"2MiB多1字节", zip2MiBPlus1); rec.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("非法配置回退部署上限后 2 MiB+1 的包 = %d，想要 413（%s）", rec.Code, rec.Body.String())
	}
	if rec := submitZipThroughHTTP(t, h, sid, "包边界-非法配置回退2MiB", zip2MiB); rec.Code != http.StatusCreated {
		t.Fatalf("非法配置回退部署上限后恰好 2 MiB 的包 = %d，想要 201（%s）", rec.Code, rec.Body.String())
	}
}

func TestIntegrationSubmitExtractedSizeBoundaryAndSettingChanges(t *testing.T) {
	baseLimits := storage.DefaultLimits()
	// 把安全硬上限压到 2 MiB，便于用真实 ZIP 测「恰好 / 多 1 字节 / 站点值不能突破」。
	baseLimits.MaxUncompressed = 2 << 20
	h, pool, idSvc, svc := newUploadLimitsHandler(t, 10<<20, baseLimits)
	resetUploadSettings(t, pool)
	sid := registerUploadAuthor(t, pool, idSvc, "ext")

	zip1MiB := writeZipWithUncompressedSize(t, 1<<20)
	zip1MiBPlus1 := writeZipWithUncompressedSize(t, 1<<20+1)
	zip2MiB := writeZipWithUncompressedSize(t, 2<<20)
	zip2MiBPlus1 := writeZipWithUncompressedSize(t, 2<<20+1)

	setUploadSetting(t, pool, demo.UploadExtractedSettingKey, "1")
	if rec := submitZipThroughHTTP(t, h, sid, "解压边界-1MiB-成功", zip1MiB); rec.Code != http.StatusCreated {
		t.Fatalf("累计解压恰好 1 MiB = %d，想要 201（%s）", rec.Code, rec.Body.String())
	}
	const overTitle = "解压边界-1MiB多1字节-拒绝"
	if rec := submitZipThroughHTTP(t, h, sid, overTitle, zip1MiBPlus1); rec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("累计解压 1 MiB+1 = %d，想要 422（%s）", rec.Code, rec.Body.String())
	} else if !strings.Contains(rec.Body.String(), "解压后体积超过上限") {
		t.Fatalf("422 应说明解压体积超限：%s", rec.Body.String())
	}
	assertNoDemoWithTitle(t, pool, overTitle)

	// 调高设置到 2 MiB 后，1 MiB+1 与恰好 2 MiB 通过，2 MiB+1 仍拒绝。
	setUploadSetting(t, pool, demo.UploadExtractedSettingKey, "2")
	if rec := submitZipThroughHTTP(t, h, sid, "解压边界-调高后1MiB多1字节", zip1MiBPlus1); rec.Code != http.StatusCreated {
		t.Fatalf("调高到 2 MiB 后 1 MiB+1 = %d，想要 201（%s）", rec.Code, rec.Body.String())
	}
	if rec := submitZipThroughHTTP(t, h, sid, "解压边界-2MiB-成功", zip2MiB); rec.Code != http.StatusCreated {
		t.Fatalf("累计解压恰好 2 MiB = %d，想要 201（%s）", rec.Code, rec.Body.String())
	}
	const over2Title = "解压边界-2MiB多1字节-拒绝"
	if rec := submitZipThroughHTTP(t, h, sid, over2Title, zip2MiBPlus1); rec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("累计解压 2 MiB+1 = %d，想要 422（%s）", rec.Code, rec.Body.String())
	}
	assertNoDemoWithTitle(t, pool, over2Title)

	// 站点值 100 MiB 不能突破安全硬上限 2 MiB。
	setUploadSetting(t, pool, demo.UploadExtractedSettingKey, "100")
	if rec := submitZipThroughHTTP(t, h, sid, "解压边界-站点超硬上限", zip2MiBPlus1); rec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("站点 100 MiB、硬上限 2 MiB 时 2 MiB+1 = %d，想要 422（%s）", rec.Code, rec.Body.String())
	}
	if rec := submitZipThroughHTTP(t, h, sid, "解压边界-硬上限2MiB-成功", zip2MiB); rec.Code != http.StatusCreated {
		t.Fatalf("站点 100 MiB、硬上限 2 MiB 时恰好 2 MiB = %d，想要 201（%s）", rec.Code, rec.Body.String())
	}

	// 未配置：默认 500 MiB 仍被安全硬上限 2 MiB 压住。
	clearUploadSetting(t, pool, demo.UploadExtractedSettingKey)
	if rec := submitZipThroughHTTP(t, h, sid, "解压边界-未配置超硬上限", zip2MiBPlus1); rec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("未配置时 2 MiB+1 = %d，想要 422（%s）", rec.Code, rec.Body.String())
	}

	// 存量非法配置回退到安全硬上限，且其余安全闸保持不变。
	ctx := context.Background()
	for _, raw := range []string{"0", "-1", "12.5", "1.0000000000000000001", "0.99999999999999999", "99999999999999999999"} {
		setUploadSetting(t, pool, demo.UploadExtractedSettingKey, raw)
		got := svc.EffectiveUploadLimits(ctx)
		if got.Extract.MaxUncompressed != 2<<20 {
			t.Fatalf("非法站点值 %s 时解压上限 = %d，想要硬上限 %d", raw, got.Extract.MaxUncompressed, 2<<20)
		}
		if got.Extract.MaxMembers != baseLimits.MaxMembers || got.Extract.MaxRatio != baseLimits.MaxRatio ||
			got.Extract.RatioMinBytes != baseLimits.RatioMinBytes {
			t.Fatalf("非法站点值 %s 改动了其他安全闸：%+v", raw, got.Extract)
		}
	}
	setUploadSetting(t, pool, demo.UploadExtractedSettingKey, "12.5")
	if rec := submitZipThroughHTTP(t, h, sid, "解压边界-非法配置-"+"2MiB多1字节", zip2MiBPlus1); rec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("非法配置回退硬上限后 2 MiB+1 = %d，想要 422（%s）", rec.Code, rec.Body.String())
	}

	// 在途请求冻结：请求已开始读取请求体后暂停，同时调低单包与解压上限。
	// 这个真实 ZIP 恰好 2 MiB、累计解压略小于 2 MiB：按发起时快照（4 MiB / 2 MiB）应完成；
	// 若后续校验/解压重读新设置（1 MiB / 1 MiB）会被拒绝。
	setUploadSetting(t, pool, demo.UploadPackageSettingKey, "4")
	setUploadSetting(t, pool, demo.UploadExtractedSettingKey, "2")
	inFlightZip := writeZipWithTotalSize(t, 2<<20)
	req, pausedBody := newPausedMultipartZipRequest(t, http.MethodPost, "/api/v1/demos", sid, "解压边界-在途冻结-投稿", inFlightZip)
	paused := startPausedRequest(t, pausedBody, func(rec *httptest.ResponseRecorder) {
		h.SubmitDemo(rec, req, api.SubmitDemoParams{})
	})
	setUploadSetting(t, pool, demo.UploadPackageSettingKey, "1")
	setUploadSetting(t, pool, demo.UploadExtractedSettingKey, "1")
	if rec := paused.resume(t); rec.Code != http.StatusCreated {
		t.Fatalf("在途投稿应沿用发起时的 4 MiB / 2 MiB 上限完成，实际 = %d（%s）", rec.Code, rec.Body.String())
	}

	// 之后的新请求才用新设置（1 MiB / 1 MiB）：2 MiB 包被单包上限 413，小包但解压 1 MiB+1 被 422，1 MiB 恰好通过。
	const afterPausePkgTitle = "解压边界-在途后新请求-包超限"
	if rec := submitZipThroughHTTP(t, h, sid, afterPausePkgTitle, inFlightZip); rec.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("在途请求完成后新投稿 2 MiB 包 = %d，想要 413（%s）", rec.Code, rec.Body.String())
	}
	assertNoDemoWithTitle(t, pool, afterPausePkgTitle)
	const afterPauseExtractTitle = "解压边界-在途后新请求-解压超限"
	if rec := submitZipThroughHTTP(t, h, sid, afterPauseExtractTitle, zip1MiBPlus1); rec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("在途请求完成后新投稿解压 1 MiB+1 = %d，想要 422（%s）", rec.Code, rec.Body.String())
	}
	assertNoDemoWithTitle(t, pool, afterPauseExtractTitle)
	if rec := submitZipThroughHTTP(t, h, sid, "解压边界-在途后新请求-上限内", zip1MiB); rec.Code != http.StatusCreated {
		t.Fatalf("在途请求完成后新投稿恰好 1 MiB = %d，想要 201（%s）", rec.Code, rec.Body.String())
	}
}

func TestIntegrationUpdateDemoUploadLimits(t *testing.T) {
	baseLimits := storage.DefaultLimits()
	baseLimits.MaxUncompressed = 2 << 20
	h, pool, idSvc, _ := newUploadLimitsHandler(t, 4<<20, baseLimits)
	resetUploadSettings(t, pool)
	sid := registerUploadAuthor(t, pool, idSvc, "upd")

	baseZip := writeZipWithTotalSize(t, 4096)
	rec := submitZipThroughHTTP(t, h, sid, "更新上限基线", baseZip)
	if rec.Code != http.StatusCreated {
		t.Fatalf("基线投稿 = %d，想要 201（%s）", rec.Code, rec.Body.String())
	}
	var created api.SubmissionResult
	if err := json.Unmarshal(rec.Body.Bytes(), &created); err != nil {
		t.Fatalf("解析投稿回执失败: %v", err)
	}
	slug := created.Slug

	setUploadSetting(t, pool, demo.UploadPackageSettingKey, "1")
	setUploadSetting(t, pool, demo.UploadExtractedSettingKey, "1")

	overPkg := writeZipWithTotalSize(t, 1<<20+1)
	if rec := updateZipThroughHTTP(t, h, sid, slug, "换包超过单包上限", overPkg); rec.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("换包 1 MiB+1 = %d，想要 413（%s）", rec.Code, rec.Body.String())
	}
	overExtract := writeZipWithUncompressedSize(t, 1<<20+1)
	if rec := updateZipThroughHTTP(t, h, sid, slug, "换包超过解压上限", overExtract); rec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("换包解压 1 MiB+1 = %d，想要 422（%s）", rec.Code, rec.Body.String())
	}
	okZip := writeZipWithUncompressedSize(t, 1<<20)
	if rec := updateZipThroughHTTP(t, h, sid, slug, "换包在上限内", okZip); rec.Code != http.StatusOK {
		t.Fatalf("换包解压恰好 1 MiB = %d，想要 200（%s）", rec.Code, rec.Body.String())
	}

	// 换包在途冻结：请求已开始读取请求体后暂停，同时调低单包与解压上限。
	// 在途 ZIP 恰好 2 MiB、累计解压略小于 2 MiB，按发起时快照（4 MiB / 2 MiB）应换包成功；
	// 若入口与域层重读新设置（1 MiB / 1 MiB）会被 413 或 422 拒绝。
	setUploadSetting(t, pool, demo.UploadPackageSettingKey, "4")
	setUploadSetting(t, pool, demo.UploadExtractedSettingKey, "2")
	inFlightZip := writeZipWithTotalSize(t, 2<<20)
	req, pausedBody := newPausedMultipartZipRequest(t, http.MethodPut, "/api/v1/demos/"+slug, sid, "换包在途冻结", inFlightZip)
	paused := startPausedRequest(t, pausedBody, func(rec *httptest.ResponseRecorder) {
		h.UpdateDemo(rec, req, slug)
	})
	setUploadSetting(t, pool, demo.UploadPackageSettingKey, "1")
	setUploadSetting(t, pool, demo.UploadExtractedSettingKey, "1")
	if rec := paused.resume(t); rec.Code != http.StatusOK {
		t.Fatalf("在途换包应沿用发起时的 4 MiB / 2 MiB 上限完成，实际 = %d（%s）", rec.Code, rec.Body.String())
	}

	// 之后的新换包请求才用新设置（1 MiB / 1 MiB）。
	if rec := updateZipThroughHTTP(t, h, sid, slug, "换包在途后-包超限", inFlightZip); rec.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("在途换包完成后新换包 2 MiB 包 = %d，想要 413（%s）", rec.Code, rec.Body.String())
	}
	if rec := updateZipThroughHTTP(t, h, sid, slug, "换包在途后-解压超限", overExtract); rec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("在途换包完成后新换包解压 1 MiB+1 = %d，想要 422（%s）", rec.Code, rec.Body.String())
	}
	if rec := updateZipThroughHTTP(t, h, sid, slug, "换包在途后-上限内", okZip); rec.Code != http.StatusOK {
		t.Fatalf("在途换包完成后新换包恰好 1 MiB = %d，想要 200（%s）", rec.Code, rec.Body.String())
	}
}

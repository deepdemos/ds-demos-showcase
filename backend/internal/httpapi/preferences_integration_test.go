package httpapi

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/api"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/domain/identity"
)

func TestIntegrationMyPreferences(t *testing.T) {
	h, _, idSvc := newIdempotencyHandler(t)
	pool := integrationPool(t)
	register := func(username string) string {
		account, sid := registerVerified(t, pool, idSvc, identity.RegisterInput{
			Email: username + "@example.com", Username: username,
			Password: "correct-horse-battery", DisplayName: "偏好用户",
		})
		t.Cleanup(func() { cleanupAuthor(t, pool, account.Sub) })
		return sid
	}
	sid := register("it-pref-owner")
	otherSID := register("it-pref-other")
	router := NewRouter(h, nil, nil)
	const path = "/api/v1/me/preferences"
	request := func(method, url, session, body string, want int) *httptest.ResponseRecorder {
		t.Helper()
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, historyReq(method, url, session, body))
		if rec.Code != want {
			t.Fatalf("%s %s: 状态码 %d，想要 %d（%s）", method, url, rec.Code, want, rec.Body.String())
		}
		return rec
	}
	read := func(session string) map[string]json.RawMessage {
		t.Helper()
		response := request(http.MethodGet, path, session, "", http.StatusOK)
		if response.Header().Get("Cache-Control") != "no-store" {
			t.Fatal("个人偏好响应允许缓存")
		}
		var got map[string]json.RawMessage
		if err := json.Unmarshal(response.Body.Bytes(), &got); err != nil {
			t.Fatalf("读取偏好 JSON: %v", err)
		}
		return got
	}
	update := func(body string, status int) {
		t.Helper()
		request(http.MethodPut, path, sid, body, status)
	}
	check := func(session string, wantHistory, wantCollection, wantRetention string) {
		t.Helper()
		got := read(session)
		if string(got["history.record"]) != wantHistory || string(got["collection.public_default"]) != wantCollection ||
			string(got["notify.retention_days"]) != wantRetention {
			t.Fatalf("偏好值不符: %s", got)
		}
	}
	create := func(name, wantVisibility string) {
		t.Helper()
		response := request(http.MethodPost, "/api/v1/collections", sid, `{"name":"`+name+`"}`, http.StatusCreated)
		var got api.Collection
		if err := json.Unmarshal(response.Body.Bytes(), &got); err != nil || string(got.Visibility) != wantVisibility {
			t.Fatalf("收藏夹可见性想要 %s: %s (%v)", wantVisibility, response.Body.String(), err)
		}
	}

	request(http.MethodGet, path, "", "", http.StatusUnauthorized)
	request(http.MethodPut, path, "", `{"history.record":false}`, http.StatusUnauthorized)
	request(http.MethodGet, path+"/1", otherSID, "", http.StatusNotFound)
	check(sid, "true", "false", "90")
	create("设置前", "private")

	first := submitHTML(t, h, sid, "关停前历史", "<h1>first</h1>")
	second := submitHTML(t, h, sid, "关停后历史", "<h1>second</h1>")
	viewAs(t, h, sid, first)
	update(`{"history.record":false,"collection.public_default":true}`, http.StatusNoContent)
	check(sid, "false", "true", "90")
	check(otherSID, "true", "false", "90")
	viewAs(t, h, sid, second)
	history := getHistory(t, h, sid)
	if history.Enabled || len(history.Items) != 1 || history.Items[0].Slug != first {
		t.Fatalf("关闭后的历史应只保留旧记录: %+v", history)
	}
	create("设置后", "public")
	response := request(http.MethodGet, "/api/v1/collections", sid, "", http.StatusOK)
	var collections api.CollectionList
	if err := json.Unmarshal(response.Body.Bytes(), &collections); err != nil {
		t.Fatal(err)
	}
	if len(collections.Items) != 3 {
		t.Fatalf("应有两个自定义夹和一个默认夹: %s", response.Body.String())
	}
	for _, collection := range collections.Items {
		if (collection.IsDefault || collection.Name == "设置前") && string(collection.Visibility) != "private" {
			t.Fatalf("已有夹和默认夹应保持私密: %+v", collection)
		}
	}

	for _, invalid := range []string{
		`{}`,
		`{"history.record":true,"unknown.key":true}`,
		`{"history.record":true,"account_id":1}`,
		`{"history.record":true,"history.max_entries_account":10}`,
		`{"history.record":true,"collection.public_default":"false"}`,
		`{"history.record":true,"collection.public_default":null}`,
		`{"history.record":true,"notify.retention_days":91}`,
	} {
		update(invalid, http.StatusUnprocessableEntity)
		check(sid, "false", "true", "90")
	}
	update(`null`, http.StatusBadRequest)
	update(`[]`, http.StatusBadRequest)
	update(`{"notify.retention_days":30}`, http.StatusNoContent)
	check(sid, "false", "true", "30")
	update(`{"notify.retention_days":90}`, http.StatusNoContent)
	request(http.MethodPut, "/api/v1/me/history/settings", sid, `{"enabled":true}`, http.StatusOK)
	check(sid, "true", "true", "90")
	update(`{"history.record":false}`, http.StatusNoContent)

	const setHistoryActive = `UPDATE setting_keys SET is_active = $1 WHERE key = 'history.record' AND scope = 'user'`
	if _, err := pool.Exec(context.Background(), setHistoryActive, false); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if _, err := pool.Exec(context.Background(), setHistoryActive, true); err != nil {
			t.Error(err)
		}
	})
	check(sid, "false", "true", "90")
	check(otherSID, "true", "false", "90")
	update(`{"history.record":true}`, http.StatusUnprocessableEntity)
	request(http.MethodPut, "/api/v1/me/history/settings", sid, `{"enabled":true}`, http.StatusUnprocessableEntity)
}

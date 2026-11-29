package httpapi

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/api"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/domain/identity"
	"github.com/jackc/pgx/v5/pgxpool"
)

func requestModelConfirmation(router http.Handler, method, slug, sid, body string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(method, "/api/v1/admin/models/"+slug+"/confirmation", strings.NewReader(body))
	if method == http.MethodPost {
		req.Header.Set("Content-Type", "application/json")
	}
	if sid != "" {
		req.AddCookie(&http.Cookie{Name: sessionCookie, Value: sid})
	}
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req)
	return rec
}

func modelConfirmationBody(provider, external string) string {
	return fmt.Sprintf(`{"upstream":{"source":"models.dev","providerId":%q,"externalId":%q}}`, provider, external)
}

func seedConfirmationModel(t *testing.T, pool *pgxpool.Pool, slug, name, status string) {
	t.Helper()
	insertModel(t, pool, slug, name, status)
	t.Cleanup(func() { purgeManualModel(t, pool, slug) })
}

func requireConfirmationStatus(t *testing.T, rec *httptest.ResponseRecorder, want int) {
	t.Helper()
	if rec.Code != want {
		t.Fatalf("状态码 = %d，想要 %d；body=%s", rec.Code, want, rec.Body.String())
	}
}

func TestIntegrationConfirmModelCandidate(t *testing.T) {
	h, idSvc, pool := newModelTestHandler(t)
	h.WithPool(pool)
	tag := uniq()
	sid := mkAdmin(t, pool, idSvc, "conf-"+tag[:8])
	slug := "it-conf-" + tag
	seedConfirmationModel(t, pool, slug, "待确认模型 "+tag, "candidate")
	actor, err := idSvc.Me(context.Background(), sid)
	if err != nil {
		t.Fatal(err)
	}
	activeInDirectory := func() bool {
		rec := getWithSession(t, h, "/api/v1/models?status=active", "")
		requireConfirmationStatus(t, rec, http.StatusOK)
		var list api.ModelList
		if err := json.Unmarshal(rec.Body.Bytes(), &list); err != nil {
			t.Fatal(err)
		}
		for _, item := range list.Items {
			if item.Slug == slug && item.Status == api.ModelStatusActive {
				return true
			}
		}
		return false
	}
	if activeInDirectory() {
		t.Fatal("候选已出现在可用目录")
	}

	router := NewRouter(h, nil, nil)
	requireConfirmationStatus(t, requestModelConfirmation(router, http.MethodPost, slug, sid, "{}"), http.StatusNoContent)
	requireConfirmationStatus(t, requestModelConfirmation(router, http.MethodPost, slug, sid, "{}"), http.StatusConflict)
	if !activeInDirectory() {
		t.Fatal("仅确认后未出现在可用目录")
	}

	var actorID int64
	var before, after string
	var audits, specs, offerings int
	err = pool.QueryRow(context.Background(), `
SELECT (SELECT count(*) FROM audit_log a WHERE a.entity_type = 'model' AND a.entity_id = m.id),
       (SELECT count(*) FROM model_specs s WHERE s.model_id = m.id),
       (SELECT count(*) FROM model_offerings o WHERE o.model_id = m.id),
       a.actor_id, a.before->>'status', a.after->>'status'
FROM models m JOIN audit_log a ON a.entity_type = 'model' AND a.entity_id = m.id AND a.action = 'status_set'
WHERE m.slug = $1`, slug).Scan(&audits, &specs, &offerings, &actorID, &before, &after)
	if err != nil || audits != 1 || specs != 0 || offerings != 0 ||
		actorID != actor.ID || before != "candidate" || after != "active" {
		t.Fatalf("确认落库不符：审计=%d 档案=%d 认领=%d 操作人=%d 状态=%s→%s err=%v",
			audits, specs, offerings, actorID, before, after, err)
	}

	author, authorSID := registerVerified(t, pool, idSvc, identity.RegisterInput{
		Email: "it-conf-author-" + tag + "@example.com", Username: "it-conf-a-" + tag[:8],
		Password: "confirmationtest123", DisplayName: "确认测试作者",
	})
	t.Cleanup(func() { cleanupAuthor(t, pool, author.Sub) })
	rec := submitHTMLWithModels(t, h, authorSID, "确认后声明模型", "<!doctype html><p>确认</p>", []string{slug})
	requireConfirmationStatus(t, rec, http.StatusCreated)
	var created api.SubmissionResult
	if err := json.Unmarshal(rec.Body.Bytes(), &created); err != nil {
		t.Fatal(err)
	}
	got := modelSlugsOf(t, getDemoAs(t, h, created.Slug, authorSID))
	if len(got) != 1 || got[0] != slug {
		t.Fatalf("作品模型声明 = %v，想要 %s", got, slug)
	}
}

func TestIntegrationModelCandidateSuggestionsAndClaim(t *testing.T) {
	h, idSvc, pool := newModelTestHandler(t)
	h.WithPool(pool)
	tag := uniq()
	sid := mkAdmin(t, pool, idSvc, "sugg-"+tag[:8])
	candidate := "it-sugg-" + tag
	owner := "it-sugg-owner-" + tag
	provider := "it-official-" + tag
	aggregator := "it-aggregator-" + tag
	seedConfirmationModel(t, pool, candidate, "Flash_"+tag, "candidate")
	seedConfirmationModel(t, pool, owner, "其他模型 "+tag, "active")
	putCatalogItem(t, pool, provider, "official", "Z FLASH--"+tag, map[string]any{"canonical": provider + "/official"})
	putCatalogItem(t, pool, aggregator, "claimed", "A flash "+tag, map[string]any{"canonical": provider + "/third-party"})
	if _, err := pool.Exec(context.Background(), `
INSERT INTO model_offerings (authority, provider_id, provider_name, external_id, model_id)
SELECT 'models.dev', $1, $1, 'claimed', id FROM models WHERE slug = $2`, aggregator, owner); err != nil {
		t.Fatal(err)
	}

	router := NewRouter(h, nil, nil)
	rec := requestModelConfirmation(router, http.MethodGet, candidate, sid, "")
	requireConfirmationStatus(t, rec, http.StatusOK)
	var list api.ModelCandidateSuggestionList
	if err := json.Unmarshal(rec.Body.Bytes(), &list); err != nil {
		t.Fatal(err)
	}
	if len(list.Items) != 2 || !list.Items[0].Official || list.Items[0].Ref.ExternalId != "official" ||
		list.Items[0].OwnerSlug != nil || list.Items[1].Official || derefString(list.Items[1].OwnerSlug) != owner {
		t.Fatalf("建议排序或认领归属错误：%s", rec.Body.String())
	}

	rec = requestModelConfirmation(router, http.MethodPost, candidate, sid, modelConfirmationBody(aggregator, "claimed"))
	requireConfirmationStatus(t, rec, http.StatusConflict)
	var conflict api.Error
	if err := json.Unmarshal(rec.Body.Bytes(), &conflict); err != nil || derefString(conflict.ExistingSlug) != owner {
		t.Fatalf("409 未返回归属：%s，%v", rec.Body.String(), err)
	}
	requireConfirmationStatus(t, requestModelConfirmation(router, http.MethodPost, candidate, sid, modelConfirmationBody(provider, "missing")), http.StatusNotFound)
	requireConfirmationStatus(t, requestModelConfirmation(router, http.MethodPost, candidate, sid, `{"upstream":{"source":"models.dev"}}`), http.StatusBadRequest)
	requireConfirmationStatus(t, requestModelConfirmation(router, http.MethodPost, candidate, sid, modelConfirmationBody(provider, "official")), http.StatusNoContent)

	var modelSlug string
	var official bool
	if err := pool.QueryRow(context.Background(), `
SELECT m.slug, o.is_official
FROM model_offerings o JOIN models m ON m.id = o.model_id
WHERE o.authority = 'models.dev' AND o.provider_id = $1 AND o.external_id = 'official'
  AND m.status = 'active'`, provider).Scan(&modelSlug, &official); err != nil || modelSlug != candidate || !official {
		t.Fatalf("确认后认领不符：model=%s official=%v err=%v", modelSlug, official, err)
	}
}

func TestIntegrationModelCandidateConfirmationPermissions(t *testing.T) {
	h, idSvc, pool := newModelTestHandler(t)
	h.WithPool(pool)
	tag := uniq()
	slug := "it-conf-perm-" + tag
	seedConfirmationModel(t, pool, slug, "候选权限 "+tag, "candidate")
	account, sid := registerVerified(t, pool, idSvc, identity.RegisterInput{
		Email: "it-conf-mod-" + tag + "@example.com", Username: "it-conf-m-" + tag[:8],
		Password: "confirmationtest123", DisplayName: "提案审核员",
	})
	t.Cleanup(func() { cleanupAuthor(t, pool, account.Sub) })
	if _, err := pool.Exec(context.Background(), `UPDATE accounts SET role = 'moderator' WHERE id = $1`, account.ID); err != nil {
		t.Fatal(err)
	}
	router := NewRouter(h, nil, nil)
	for _, method := range []string{http.MethodGet, http.MethodPost} {
		requireConfirmationStatus(t, requestModelConfirmation(router, method, slug, "", "{}"), http.StatusUnauthorized)
		requireConfirmationStatus(t, requestModelConfirmation(router, method, slug, sid, "{}"), http.StatusForbidden)
	}
	var status string
	if err := pool.QueryRow(context.Background(), `SELECT status FROM models WHERE slug = $1`, slug).Scan(&status); err != nil || status != "candidate" {
		t.Fatalf("越权请求后的状态 = %s，err=%v", status, err)
	}
}

func TestIntegrationModelCandidateConfirmationConcurrentClaim(t *testing.T) {
	h, idSvc, pool := newModelTestHandler(t)
	h.WithPool(pool)
	tag := uniq()
	sid := mkAdmin(t, pool, idSvc, "race-"+tag[:8])
	first, second := "it-race-a-"+tag, "it-race-b-"+tag
	seedConfirmationModel(t, pool, first, "并发甲 "+tag, "candidate")
	seedConfirmationModel(t, pool, second, "并发乙 "+tag, "candidate")
	provider := "it-conf-race-" + tag
	putCatalogItem(t, pool, provider, "race", "并发条目 "+tag, nil)
	router := NewRouter(h, nil, nil)
	results := make(chan *httptest.ResponseRecorder, 2)
	start := make(chan struct{})
	for _, slug := range []string{first, second} {
		go func() {
			<-start
			results <- requestModelConfirmation(router, http.MethodPost, slug, sid, modelConfirmationBody(provider, "race"))
		}()
	}
	close(start)
	won, rejected := <-results, <-results
	if won.Code != http.StatusNoContent {
		won, rejected = rejected, won
	}
	requireConfirmationStatus(t, won, http.StatusNoContent)
	requireConfirmationStatus(t, rejected, http.StatusConflict)
	var active, audits int
	err := pool.QueryRow(context.Background(), `
SELECT count(*) FILTER (WHERE status = 'active'),
       (SELECT count(*) FROM audit_log a WHERE a.entity_type = 'model' AND a.action = 'status_set'
         AND a.entity_id IN (SELECT id FROM models WHERE slug IN ($1, $2)))
FROM models WHERE slug IN ($1, $2)`, first, second).Scan(&active, &audits)
	if err != nil || active != 1 || audits != 1 {
		t.Fatalf("并发确认应只有一笔状态和审计：active=%d audits=%d err=%v", active, audits, err)
	}
}

package httpapi

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/api"
)

// #593 的执行器夹具仍直接造 payload；补上交稿入口正常写入的作品引用。
func attachProposalSourceDraft(t *testing.T, pool *pgxpool.Pool, proposalID int64) {
	t.Helper()
	ctx := context.Background()
	var demoID int64
	if err := pool.QueryRow(ctx, `INSERT INTO demos (slug) VALUES ($1) RETURNING id`,
		"it-proposal-draft-"+uniq()).Scan(&demoID); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if _, err := pool.Exec(ctx, `DELETE FROM demos WHERE id = $1`, demoID); err != nil {
			t.Errorf("清理来源作品失败: %v", err)
		}
	})
	var revisionID int64
	if err := pool.QueryRow(ctx, `INSERT INTO demo_revisions (demo_id, rev_no) VALUES ($1, 1) RETURNING id`,
		demoID).Scan(&revisionID); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `UPDATE demos SET current_revision_id = $1 WHERE id = $2`, revisionID, demoID); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `INSERT INTO proposal_refs (proposal_id, role, demo_id) VALUES ($1, 'subject', $2)`,
		proposalID, demoID); err != nil {
		t.Fatal(err)
	}
}

func serveModelProposalApproval(h *Handler, adminSID string, proposalID int) *httptest.ResponseRecorder {
	rec := httptest.NewRecorder()
	path := fmt.Sprintf("/api/v1/admin/reviews/proposal/%d", proposalID)
	NewRouter(h, nil, nil).ServeHTTP(rec, proposalReq(http.MethodPost, path, adminSID, `{"decision":"approve"}`))
	return rec
}

func requireProposalFromSubmission(t *testing.T, rec *httptest.ResponseRecorder, status int) (string, int) {
	t.Helper()
	if rec.Code != status {
		t.Fatalf("提交作品 = %d，想要 %d；body=%s", rec.Code, status, rec.Body.String())
	}
	var reply struct {
		Slug             string `json:"slug"`
		ModelProposalIDs []int  `json:"modelProposalIds"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &reply); err != nil || len(reply.ModelProposalIDs) != 1 {
		t.Fatalf("解析提案回执失败: %+v，err=%v；body=%s", reply, err, rec.Body.String())
	}
	return reply.Slug, reply.ModelProposalIDs[0]
}

func cleanAttachmentCase(t *testing.T, pool *pgxpool.Pool, sub string, userID int64, modelSlugs ...string) {
	t.Helper()
	t.Cleanup(func() {
		ctx := context.Background()
		if _, err := pool.Exec(ctx, `DELETE FROM proposals WHERE created_by = $1`, userID); err != nil {
			t.Errorf("清理提案失败: %v", err)
		}
		cleanupAuthor(t, pool, sub)
		if _, err := pool.Exec(ctx, `DELETE FROM models WHERE slug = ANY($1::text[])`, modelSlugs); err != nil {
			t.Errorf("清理候选模型失败: %v", err)
		}
	})
}

func TestIntegrationApproveModelProposalAttachesFirstRevision(t *testing.T) {
	h, _, identity := newIdempotencyHandler(t)
	pool := integrationPool(t)
	author, authorSID := registerVerified(t, pool, identity, registerInputFor(t, "首次投稿作者"))
	adminSID := mkAdmin(t, pool, identity, "attach-first")
	modelSlug := "it-attach-first-" + uniq()
	cleanAttachmentCase(t, pool, author.Sub, author.UserID, modelSlug)
	submitted := submitDemoWithModelProposals(t, h, authorSID, "初稿挂声明", nil, []string{`{"name":"` + modelSlug + `"}`})
	slug, proposalID := requireProposalFromSubmission(t, submitted, http.StatusCreated)

	if rec := serveModelProposalApproval(h, adminSID, proposalID); rec.Code != http.StatusOK {
		t.Fatalf("批准初稿提案 = %d；body=%s", rec.Code, rec.Body.String())
	}
	got := modelSlugsOf(t, getDemoAs(t, h, slug, authorSID))
	if !slices.Equal(got, []string{modelSlug}) {
		t.Fatalf("初稿作者详情的声明 = %v，想要 [%s]", got, modelSlug)
	}
	if rec := getDemoAs(t, h, slug, ""); rec.Code != http.StatusNotFound {
		t.Fatalf("正在审核的初稿不能公开读取，got %d", rec.Code)
	}
}

func TestIntegrationApproveModelProposalKeepsPublishedDeclarations(t *testing.T) {
	h, _, identity := newIdempotencyHandler(t)
	pool := integrationPool(t)
	author, authorSID := registerVerified(t, pool, identity, registerInputFor(t, "改稿作者"))
	adminSID := mkAdmin(t, pool, identity, "attach-edit")
	oldModel := "it-attach-old-" + uniq()
	newModel := "it-attach-new-" + uniq()
	insertModel(t, pool, oldModel, oldModel, "active")
	cleanAttachmentCase(t, pool, author.Sub, author.UserID, newModel)

	slug := publishDemoWithModel(t, h, authorSID, "已公开的那版", oldModel)
	publishNow(t, pool, slug)
	proposed := updateDemoWithModelProposals(t, h, authorSID, slug, "提出模型的版本", nil,
		[]string{`{"name":"` + newModel + `"}`})
	_, proposalID := requireProposalFromSubmission(t, proposed, http.StatusOK)

	// 又改一版。批准要挂第三版，提交提案时保留的第二版只供追溯。
	update := updateDemoWithModelProposals(t, h, authorSID, slug, "批准时的当前版本", nil, nil)
	if update.Code != http.StatusOK {
		t.Fatalf("第二次改稿 = %d；body=%s", update.Code, update.Body.String())
	}
	if rec := serveModelProposalApproval(h, adminSID, proposalID); rec.Code != http.StatusOK {
		t.Fatalf("批准改稿提案 = %d；body=%s", rec.Code, rec.Body.String())
	}

	var attachedVersions []int32
	var attachedRevisionID int64
	err := pool.QueryRow(context.Background(), `
SELECT COALESCE(array_agg(r.rev_no ORDER BY r.rev_no), '{}'::int[]), COALESCE(max(r.id), 0)
FROM demos d JOIN demo_revisions r ON r.demo_id = d.id
JOIN demo_revision_models rm ON rm.revision_id = r.id
JOIN models m ON m.id = rm.model_id
WHERE d.slug = $1 AND m.slug = $2`, slug, newModel).Scan(&attachedVersions, &attachedRevisionID)
	if err != nil || !slices.Equal(attachedVersions, []int32{3}) {
		t.Fatalf("模型应只挂批准时的第三版，got %v；err=%v", attachedVersions, err)
	}
	var submittedVersion int
	var auditedRevisionID int64
	err = pool.QueryRow(context.Background(), `
SELECT (p.payload->>'revision_no')::int, (a.after->>'revision_id')::bigint
FROM proposals p JOIN audit_log a ON a.entity_id = p.id
WHERE p.id = $1 AND a.entity_type = 'proposal' AND a.action = 'review'`, proposalID).
		Scan(&submittedVersion, &auditedRevisionID)
	if err != nil || submittedVersion != 2 || auditedRevisionID != attachedRevisionID {
		t.Fatalf("提案应保留第二版，审计应指向实际挂载版本 %d，got version=%d audit=%d；err=%v",
			attachedRevisionID, submittedVersion, auditedRevisionID, err)
	}

	assertPublic := func(modelSlug string, included bool) {
		t.Helper()
		rec, profile := modelProfile(t, h, modelSlug)
		if rec.Code != http.StatusOK {
			t.Fatalf("模型详情 = %d；body=%s", rec.Code, rec.Body.String())
		}
		list := getWithSession(t, h, "/api/v1/demos?model="+modelSlug, "")
		var demos api.DemoList
		if err := json.Unmarshal(list.Body.Bytes(), &demos); list.Code != http.StatusOK || err != nil {
			t.Fatalf("模型筛选 = %d；err=%v；body=%s", list.Code, err, list.Body.String())
		}
		if included {
			if profile.Site.DemoCount != 1 || len(profile.Demos) != 1 || profile.Demos[0].Slug != slug ||
				len(profile.Providers) != 1 || profile.Providers[0].DemoCount != 1 ||
				demos.Total != 1 || len(demos.Items) != 1 || demos.Items[0].Slug != slug {
				t.Fatalf("%s 应只对应作品 %s，模型页=%+v，作品库=%+v", modelSlug, slug, profile, demos)
			}
		} else if profile.Site.DemoCount != 0 || len(profile.Demos) != 0 || len(profile.Providers) != 0 ||
			demos.Total != 0 || len(demos.Items) != 0 {
			t.Fatalf("%s 此时不应有公开关联，模型页=%+v，作品库=%+v", modelSlug, profile, demos)
		}
	}

	if got := modelSlugsOf(t, getDemoAs(t, h, slug, authorSID)); !slices.Equal(got, []string{newModel}) {
		t.Fatalf("作者看到的当前版声明 = %v，想要 [%s]", got, newModel)
	}
	if got := modelSlugsOf(t, getDemoAs(t, h, slug, "")); !slices.Equal(got, []string{oldModel}) {
		t.Fatalf("访客看到的上一版声明 = %v，想要 [%s]", got, oldModel)
	}
	rec := httptest.NewRecorder()
	NewRouter(h, nil, nil).ServeHTTP(rec, proposalReq(http.MethodPost, "/api/v1/admin/reviews/demo/"+slug,
		adminSID, `{"decision":"approve"}`))
	if rec.Code != http.StatusOK {
		t.Fatalf("作品复审 = %d；body=%s", rec.Code, rec.Body.String())
	}
	if got := modelSlugsOf(t, getDemoAs(t, h, slug, "")); !slices.Equal(got, []string{newModel}) {
		t.Fatalf("复审通过后的公开声明 = %v，想要 [%s]", got, newModel)
	}
	assertPublic(oldModel, false)
	assertPublic(newModel, true)
}

func TestIntegrationApproveModelProposalRequiresUnpublishedRevision(t *testing.T) {
	h, _, identity := newIdempotencyHandler(t)
	pool := integrationPool(t)
	author, authorSID := registerVerified(t, pool, identity, registerInputFor(t, "先通过作品的作者"))
	adminSID := mkAdmin(t, pool, identity, "attach-live")
	oldModel := "it-unchanged-" + uniq()
	newModel := "it-rejected-attach-" + uniq()
	insertModel(t, pool, oldModel, oldModel, "active")
	cleanAttachmentCase(t, pool, author.Sub, author.UserID, newModel)
	slug, proposalID := requireProposalFromSubmission(t, submitDemoWithModelProposals(t, h, authorSID, "先发布",
		[]string{oldModel}, []string{`{"name":"` + newModel + `"}`}), http.StatusCreated)
	publishNow(t, pool, slug)

	rec := serveModelProposalApproval(h, adminSID, proposalID)
	if rec.Code != http.StatusConflict || !strings.Contains(rec.Body.String(), "请作者先提交改稿") {
		t.Fatalf("已发布且无草稿应回 409 并提示改稿，got %d；body=%s", rec.Code, rec.Body.String())
	}
	assertModelProposalStillPending(t, pool, proposalID, newModel)
	if got := modelSlugsOf(t, getDemoAs(t, h, slug, "")); !slices.Equal(got, []string{oldModel}) {
		t.Fatalf("拒绝批准后已发布声明 = %v，想要 [%s]", got, oldModel)
	}
}

func TestIntegrationApproveModelProposalWaitsForPublication(t *testing.T) {
	h, _, identity := newIdempotencyHandler(t)
	pool := integrationPool(t)
	author, authorSID := registerVerified(t, pool, identity, registerInputFor(t, "并发审核作者"))
	adminSID := mkAdmin(t, pool, identity, "attach-race")
	modelSlug := "it-attach-race-" + uniq()
	cleanAttachmentCase(t, pool, author.Sub, author.UserID, modelSlug)
	slug, proposalID := requireProposalFromSubmission(t, submitDemoWithModelProposals(t, h, authorSID, "审核竞态", nil,
		[]string{`{"name":"` + modelSlug + `"}`}), http.StatusCreated)

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	review, err := pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = review.Rollback(context.Background()) }()
	if _, err := review.Exec(ctx, `UPDATE demos SET published_revision_id = current_revision_id,
		moderation_state = 'approved' WHERE slug = $1`, slug); err != nil {
		t.Fatal(err)
	}

	finished := make(chan *httptest.ResponseRecorder, 1)
	go func() { finished <- serveModelProposalApproval(h, adminSID, proposalID) }()
	tick := time.NewTicker(10 * time.Millisecond)
	defer tick.Stop()
	for {
		var waiting bool
		err := pool.QueryRow(ctx, `SELECT EXISTS (
			SELECT 1 FROM pg_stat_activity WHERE $1::int = ANY(pg_blocking_pids(pid))
		)`, int32(review.Conn().PgConn().PID())).Scan(&waiting)
		if err != nil {
			t.Fatal(err)
		}
		if waiting {
			break
		}
		select {
		case response := <-finished:
			t.Fatalf("作品审核事务仍未提交，提案却提前返回 %d；body=%s", response.Code, response.Body.String())
		case <-tick.C:
		case <-ctx.Done():
			t.Fatal(ctx.Err())
		}
	}

	if err := review.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	select {
	case response := <-finished:
		if response.Code != http.StatusConflict || !strings.Contains(response.Body.String(), "没有未发布的版本") {
			t.Fatalf("等待事务后应按新版本指针拒绝批准，got %d；body=%s", response.Code, response.Body.String())
		}
	case <-ctx.Done():
		t.Fatal(ctx.Err())
	}
	assertModelProposalStillPending(t, pool, proposalID, modelSlug)
}

func assertModelProposalStillPending(t *testing.T, pool *pgxpool.Pool, proposalID int, modelSlug string) {
	t.Helper()
	var pending, absent bool
	err := pool.QueryRow(context.Background(), `
SELECT status = 'pending' AND result_kind IS NULL AND result_id IS NULL AND reviewed_at IS NULL,
       NOT EXISTS (SELECT 1 FROM models WHERE slug = $2)
       AND NOT EXISTS (SELECT 1 FROM audit_log WHERE entity_type = 'proposal' AND entity_id = $1)
FROM proposals WHERE id = $1`, proposalID, modelSlug).Scan(&pending, &absent)
	if err != nil || !pending || !absent {
		t.Fatalf("失败后应仍待审且无候选或裁决审计，pending=%t absent=%t err=%v", pending, absent, err)
	}
}

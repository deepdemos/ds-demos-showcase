package demo

import (
	"context"
	"slices"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

func assertPublications(t *testing.T, pool *pgxpool.Pool, slug string, want ...string) {
	t.Helper()
	rows, err := pool.Query(t.Context(), `
        SELECT r.rev_no::text || ':' || e.activity_kind
        FROM demo_publication_events e
        JOIN demos d ON d.id = e.demo_id
        JOIN demo_revisions r ON r.id = e.revision_id AND r.demo_id = d.id
        WHERE d.slug = $1 AND e.published_at IS NOT NULL
        ORDER BY e.id`, slug)
	if err != nil {
		t.Fatal(err)
	}
	got, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(got, want) {
		t.Fatalf("公开版本记录 = %v，期待 %v", got, want)
	}
}

func TestIntegrationPublicationHistory(t *testing.T) {
	pool := testPool(t)
	s := testService(t, pool)
	ctx := t.Context()
	author := mkAuthor(t, pool, "pub-history")
	admin := publisher(t, pool, "pub-history")
	slug := submitOne(t, s, author, "pub-history")
	life := LifecycleInput{Actor: actorOf(t, pool, author), Slug: slug}
	approve := func() {
		t.Helper()
		if _, err := s.Review(ctx, admin, ReviewInput{Slug: slug, Approve: true}); err != nil {
			t.Fatal(err)
		}
	}
	approve()
	assertPublications(t, pool, slug)
	if _, err := s.Publish(ctx, admin, PublishInput{Slug: slug, Channel: "deep", Visibility: "unlisted"}); err != nil {
		t.Fatal(err)
	}
	assertPublications(t, pool, slug)
	listed := ChannelInput{Slug: slug, Channel: "deep", Visibility: "listed"}
	for range 2 {
		if _, err := s.AddChannel(ctx, admin, listed); err != nil {
			t.Fatal(err)
		}
	}
	assertPublications(t, pool, slug, "1:first")
	edit := UpdateInput{AuthorID: author, Slug: slug, Title: "仅改标题"}
	if _, err := s.Update(ctx, edit); err != nil {
		t.Fatal(err)
	}
	assertPublications(t, pool, slug, "1:first")
	approve()
	assertPublications(t, pool, slug, "1:first", "2:metadata")

	if _, err := s.Archive(ctx, life); err != nil {
		t.Fatal(err)
	}
	edit.PackagePath = buildZip(t, map[string]string{"index.html": "<html>第二份内容</html>"})
	edit.PackageSize = fileSize(t, edit.PackagePath)
	edit.PackageName = "demo.zip"
	edit.DemoType = "web"
	if _, err := s.Update(ctx, edit); err != nil {
		t.Fatal(err)
	}
	approve()
	assertPublications(t, pool, slug, "1:first", "2:metadata")
	if _, err := s.Unarchive(ctx, life); err != nil {
		t.Fatal(err)
	}
	assertPublications(t, pool, slug, "1:first", "2:metadata", "3:update")

	if _, err := s.Restore(ctx, slug, 1, author); err != nil {
		t.Fatal(err)
	}
	approve()
	if _, err := s.SoftDelete(ctx, life); err != nil {
		t.Fatal(err)
	}
	if _, err := s.RestoreDeleted(ctx, life); err != nil {
		t.Fatal(err)
	}
	assertPublications(t, pool, slug, "1:first", "2:metadata", "3:update", "4:metadata")
}

func TestIntegrationPublicationFinalVisibility(t *testing.T) {
	pool := testPool(t)
	s := testService(t, pool)
	ctx := t.Context()
	slug := approvedOne(t, s, pool, "pub-final")
	admin := publisher(t, pool, "pub-final")
	if _, err := s.Publish(ctx, admin, PublishInput{Slug: slug, Channel: "deep", Visibility: "hidden"}); err != nil {
		t.Fatal(err)
	}
	const change = `UPDATE demo_channels SET visibility=$2
        WHERE demo_id=(SELECT id FROM demos WHERE slug=$1)`
	// 同一事务内临时列出再隐藏，提交后不能有记录。
	err := pgx.BeginFunc(ctx, pool, func(tx pgx.Tx) error {
		for _, visibility := range []string{"listed", "hidden"} {
			if _, err := tx.Exec(ctx, change, slug, visibility); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	assertPublications(t, pool, slug)
	results := make(chan error, 2)
	for _, channel := range []string{"deep", "astra"} {
		go func() {
			_, err := pool.Exec(ctx, `INSERT INTO demo_channels(demo_id, channel, visibility, lang)
                SELECT id, $2, 'listed', 'en' FROM demos WHERE slug=$1
                ON CONFLICT (demo_id,channel) DO UPDATE SET visibility='listed'`, slug, channel)
			results <- err
		}()
	}
	for range 2 {
		if err := <-results; err != nil {
			t.Error(err)
		}
	}
	assertPublications(t, pool, slug, "1:first")
}

func TestIntegrationPublicationChannelRemoval(t *testing.T) {
	pool := testPool(t)
	s := testService(t, pool)
	ctx := t.Context()
	slug := approvedOne(t, s, pool, "pub-detach")
	admin := publisher(t, pool, "pub-detach")
	if _, err := s.Publish(ctx, admin, PublishInput{Slug: slug, Channel: "deep", Visibility: "listed"}); err != nil {
		t.Fatal(err)
	}
	// 保留一个不进公开列表的渠道，允许撤掉唯一列出的渠道。
	if _, err := s.AddChannel(ctx, admin, ChannelInput{Slug: slug, Channel: "astra", Visibility: "unlisted", Lang: "en"}); err != nil {
		t.Fatal(err)
	}
	first := func() time.Time {
		t.Helper()
		var at time.Time
		if err := pool.QueryRow(ctx, `SELECT e.published_at FROM demo_publication_events e
			JOIN demos d ON d.id=e.demo_id WHERE d.slug=$1 AND e.activity_kind='first'`, slug).Scan(&at); err != nil {
			t.Fatal(err)
		}
		return at
	}
	before := first()
	if err := s.RemoveChannel(ctx, admin, slug, "deep"); err != nil {
		t.Fatal(err)
	}
	assertPublications(t, pool, slug, "1:first")
	added, err := s.AddChannel(ctx, admin, ChannelInput{Slug: slug, Channel: "deep", Visibility: "listed"})
	if err != nil || !added.Created {
		t.Fatalf("重新插入已撤渠道: created=%v err=%v", added.Created, err)
	}
	assertPublications(t, pool, slug, "1:first")
	if !first().Equal(before) {
		t.Fatal("重新插入渠道刷新了首发时间")
	}
}

func TestIntegrationPublicationRemoved(t *testing.T) {
	pool := testPool(t)
	s := testService(t, pool)
	ctx := t.Context()
	slug := approvedOne(t, s, pool, "pub-removed")
	admin := publisher(t, pool, "pub-removed")
	if _, err := s.Publish(ctx, admin, PublishInput{Slug: slug, Channel: "deep", Visibility: "hidden"}); err != nil {
		t.Fatal(err)
	}
	setState := func(state string) {
		t.Helper()
		if _, err := pool.Exec(ctx, `UPDATE demos SET lifecycle_state=$2 WHERE slug=$1`, slug, state); err != nil {
			t.Fatal(err)
		}
	}
	setState("removed")
	// 即便渠道已经列出，作品被移除期间也不能产生首发。
	if _, err := pool.Exec(ctx, `UPDATE demo_channels SET visibility='listed'
		WHERE demo_id=(SELECT id FROM demos WHERE slug=$1)`, slug); err != nil {
		t.Fatal(err)
	}
	assertPublications(t, pool, slug)
	setState("published")
	assertPublications(t, pool, slug, "1:first")
	setState("removed")
	setState("published")
	assertPublications(t, pool, slug, "1:first")
}

// 模拟 Publish 已更新作品、还没写渠道。AddChannel 必须在取作品锁时等待，
// 否则会先占住渠道行，再在提交期等待作品锁，形成环路。
func TestIntegrationPublicationLockOrder(t *testing.T) {
	pool := testPool(t)
	s := testService(t, pool)
	slug := approvedOne(t, s, pool, "pub-lock")
	admin := publisher(t, pool, "pub-lock")
	approveAndPublish(t, pool, slug)
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	tx, err := pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = tx.Rollback(t.Context()) }()
	var id int64
	if err := tx.QueryRow(ctx, `SELECT id FROM demos WHERE slug=$1 FOR NO KEY UPDATE`, slug).Scan(&id); err != nil {
		t.Fatal(err)
	}
	done := make(chan error, 1)
	go func() {
		_, err := s.AddChannel(ctx, admin, ChannelInput{Slug: slug, Channel: "deep", Visibility: "hidden"})
		done <- err
	}()
	// 等到确实有另一个连接在等当前事务，避免靠延时猜测写入顺序。
	for {
		var blocked bool
		if err := tx.QueryRow(ctx, `SELECT EXISTS (
			SELECT 1 FROM pg_locks WHERE NOT granted AND pg_backend_pid() = ANY(pg_blocking_pids(pid))
		)`).Scan(&blocked); err != nil {
			t.Fatal(err)
		}
		if blocked {
			break
		}
		select {
		case err := <-done:
			t.Fatalf("渠道写入提前结束: %v", err)
		case <-time.After(10 * time.Millisecond):
		}
	}
	if _, err := tx.Exec(ctx, `SELECT 1 FROM demo_channels WHERE demo_id=$1 FOR UPDATE NOWAIT`, id); err != nil {
		t.Fatalf("渠道行已被抢占: %v", err)
	}
	if err := tx.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	assertPublications(t, pool, slug, "1:first")
}

func TestIntegrationPublicationLink(t *testing.T) {
	pool := testPool(t)
	s := testService(t, pool)
	ctx := t.Context()
	author := mkAuthor(t, pool, "pub-link")
	admin := publisher(t, pool, "pub-link")
	created, err := s.Submit(ctx, SubmitInput{AuthorID: author, Title: "外链作品", DemoType: "link", ExternalURL: "https://example.org/v1"})
	if err != nil {
		t.Fatal(err)
	}
	slug := created.Slug
	approveAndPublish(t, pool, slug)
	for _, approve := range []bool{false, true} {
		if _, err := s.Update(ctx, UpdateInput{AuthorID: author, Slug: slug, Title: "外链作品", ExternalURL: "https://example.org/v2"}); err != nil {
			t.Fatal(err)
		}
		if _, err := s.Review(ctx, admin, ReviewInput{Slug: slug, Approve: approve, Reason: "审核外链"}); err != nil {
			t.Fatal(err)
		}
	}
	assertPublications(t, pool, slug, "1:first", "3:update")
}

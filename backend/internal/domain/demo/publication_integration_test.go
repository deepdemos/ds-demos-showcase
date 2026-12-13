package demo

import (
	"slices"
	"testing"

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

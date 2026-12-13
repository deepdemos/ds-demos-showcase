package main

import (
	"errors"
	"path/filepath"
	"testing"

	"github.com/jackc/pgx/v5/pgconn"
)

func TestIntegrationPublicationUpgrade(t *testing.T) {
	ctx := t.Context()
	conn := newUpgradeTestDB(t)
	dir := t.TempDir()
	schema, migrations := filepath.Join(dir, "schema"), filepath.Join(dir, "migrations")
	copySQLFiles(t, "../../../db/schema", schema)
	upgrade := func(version int) {
		t.Helper()
		copySQLFilesThrough(t, "../../../db/migrations", migrations, version)
		applyUp(ctx, conn, schema, migrations)
	}
	exec := func(sql string) {
		t.Helper()
		if _, err := conn.Exec(ctx, sql); err != nil {
			t.Fatal(err)
		}
	}
	upgrade(49)
	exec(`INSERT INTO demos(slug, lifecycle_state, moderation_state) VALUES
		('listed', 'published', 'approved'), ('never-listed', 'published', 'approved'),
		('off', 'archived', 'approved'), ('draft', 'draft', 'approved');
		INSERT INTO demo_revisions(demo_id, rev_no, demo_type, source)
			SELECT id, 1, 'web', 'upload' FROM demos;
		UPDATE demos d SET current_revision_id=r.id, published_revision_id=r.id
			FROM demo_revisions r WHERE r.demo_id=d.id;
		INSERT INTO demo_channels(demo_id, channel, visibility)
			SELECT id, 'deep', 'listed' FROM demos WHERE slug IN ('listed','off')`)
	upgrade(50)
	check := func(want string) {
		t.Helper()
		var got string
		var valid bool
		err := conn.QueryRow(ctx, `SELECT string_agg(d.slug || ':' || e.activity_kind, ',' ORDER BY d.slug),
			bool_and(d.id IS NOT NULL AND e.created_at IS NOT NULL
				AND (e.published_at IS NULL)=(e.activity_kind='baseline'))
			FROM demo_publication_events e LEFT JOIN demos d ON d.id=e.demo_id`).Scan(&got, &valid)
		if err != nil || got != want || !valid {
			t.Fatalf("公开记录 = %q，期待 %q，关联及时间有效=%v，err=%v", got, want, valid, err)
		}
	}
	const baseline = "listed:baseline,never-listed:baseline,off:baseline"
	check(baseline)
	for _, tc := range []struct{ set, constraint string }{
		{"activity_kind='invalid', published_at=now()", "ck_demo_publication_events_kind"},
		{"published_at=now()", "ck_demo_publication_events_baseline_time"},
		{"activity_kind='first'", "ck_demo_publication_events_baseline_time"},
	} {
		_, err := conn.Exec(ctx, "UPDATE demo_publication_events SET "+tc.set)
		var pgErr *pgconn.PgError
		if !errors.As(err, &pgErr) || pgErr.Code != "23514" || pgErr.ConstraintName != tc.constraint {
			t.Fatalf("期待约束 %s 拦截，得到 %v", tc.constraint, err)
		}
	}
	exec(`UPDATE demos SET lifecycle_state='published' WHERE slug IN ('off','draft');
		INSERT INTO demo_channels(demo_id, channel, visibility)
			SELECT id, 'deep', 'listed' FROM demos WHERE slug IN ('draft','never-listed')`)
	check("draft:first," + baseline)
	exec(`DELETE FROM demos WHERE slug='draft'`)
	check(baseline)
}

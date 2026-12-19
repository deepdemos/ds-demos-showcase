package migration

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
	"testing"
)

type testFileSpec struct {
	Path    string
	Role    string
	Content string
}

type testDemoSpec struct {
	ID            int
	Slug          string
	Title         string
	Description   string
	DemoType      string
	ExternalURL   string
	SingleFile    string
	Prompt        string
	VideoURL      string
	ModelHint     string
	GenRounds     int64
	GenMinutes    int64
	ViewCount     int64
	DownloadCount int64
	AuthorID      int
	GuestName     string
	Files         []testFileSpec
}

type testExcludedSpec struct {
	ID     int
	Slug   string
	Reason string
}

type testRecheckSpec struct {
	WorkID int
	Slug   string
	Change string
	Action string
	Reason string
}

type testPackageSpec struct {
	Batch             string
	CreatedAt         string
	SourceCapturedAt  string
	Demos             []testDemoSpec
	Excluded          []testExcludedSpec
	RecheckChanges    []testRecheckSpec
	MissingFiles      []ManifestMissing
	SkippedFilesystem []SkippedFileEntry
	SkippedTables     []SkippedTableEntry
	OmitSecond        bool
	TamperDemosSHA    bool
	MissingDemosFile  bool
	TamperFirstFile   bool
	OmitTable         string
	FileOrder         []string
	PatchManifest     func(map[string]any)
}

func sha256String(data []byte) string {
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}

func writeTextFile(t *testing.T, full, content string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(full), 0o755); err != nil {
		t.Fatalf("mkdir: %v", err)
	}
	if err := os.WriteFile(full, []byte(content), 0o644); err != nil {
		t.Fatalf("write %s: %v", full, err)
	}
}

func mustJSON(t *testing.T, v any) string {
	t.Helper()
	raw, err := json.MarshalIndent(v, "", "  ")
	if err != nil {
		t.Fatalf("json: %v", err)
	}
	return string(raw) + "\n"
}

// writeTestPackage 按 #841 的 incoming/ 布局生成合成批次包（manifest.json + data/*.jsonl + files/）。
func writeTestPackage(t *testing.T, root string, spec testPackageSpec) string {
	t.Helper()
	dir := root
	if err := os.MkdirAll(filepath.Join(dir, "data"), 0o755); err != nil {
		t.Fatalf("mkdir data: %v", err)
	}
	if spec.Batch == "" {
		spec.Batch = "batch-001"
	}
	if spec.CreatedAt == "" {
		spec.CreatedAt = "2026-12-18T08:00:00Z"
	}
	if spec.SourceCapturedAt == "" {
		spec.SourceCapturedAt = "2026-12-18T07:59:00Z"
	}
	demos := append([]testDemoSpec(nil), spec.Demos...)
	sort.Slice(demos, func(i, j int) bool { return demos[i].ID < demos[j].ID })
	// data/demos.jsonl
	var demoLines []string
	for _, d := range demos {
		demoType := d.DemoType
		if demoType == "" {
			demoType = "web"
		}
		row := map[string]any{
			"id": d.ID, "slug": d.Slug, "title": d.Title, "description": d.Description,
			"cover_url": nil, "cover_thumb_url": nil, "demo_type": demoType,
			"external_url": nilOrString(d.ExternalURL), "prompt": nilOrString(d.Prompt),
			"prompt_id": nil, "video_url": nilOrString(d.VideoURL), "model_hint": nilOrString(d.ModelHint),
			"gen_rounds": nilOrInt64(d.GenRounds), "gen_minutes": nilOrInt64(d.GenMinutes),
			"status": "approved", "sites": "deep",
			"single_file": nilOrString(d.SingleFile), "view_count": d.ViewCount,
			"download_count": d.DownloadCount, "author_id": nilOrInt(d.AuthorID),
			"guest_name": nilOrString(d.GuestName),
			"created_at": "2026-01-01T00:00:00Z", "updated_at": "2026-01-02T00:00:00Z",
		}
		raw, err := json.Marshal(row)
		if err != nil {
			t.Fatalf("marshal demo row: %v", err)
		}
		demoLines = append(demoLines, string(raw))
	}
	demosText := ""
	if len(demoLines) > 0 {
		demosText = strings.Join(demoLines, "\n") + "\n"
	}
	demoBytes := []byte(demosText)
	if err := os.WriteFile(filepath.Join(dir, "data", "demos.jsonl"), demoBytes, 0o644); err != nil {
		t.Fatalf("write demos.jsonl: %v", err)
	}
	if spec.MissingDemosFile {
		_ = os.Remove(filepath.Join(dir, "data", "demos.jsonl"))
	}
	tableNames := []string{"demos", "prompts", "users", "models", "model_aliases", "demo_models", "tags", "demo_tags", "tasks", "demo_tasks"}
	tables := make([]map[string]any, 0, len(tableNames))
	byTable := map[string]int64{}
	for _, name := range tableNames {
		if spec.OmitTable == name {
			continue
		}
		if name == "demos" {
			sum := sha256String(demoBytes)
			if spec.TamperDemosSHA {
				sum = strings.Repeat("0", 64)
			}
			archive := ""
			if len(demoBytes) > 0 {
				archive = "data/demos.jsonl"
			}
			tables = append(tables, map[string]any{
				"name": "demos", "columns": []string{"id", "slug", "title", "external_url", "prompt", "video_url",
					"model_hint", "gen_rounds", "gen_minutes", "status", "sites", "view_count", "download_count"},
				"rows": len(demos), "bytes": len(demoBytes), "sha256": sum, "archivePath": archive,
			})
			byTable["demos"] = int64(len(demos))
			continue
		}
		tables = append(tables, map[string]any{
			"name": name, "columns": []string{"id"}, "rows": 0, "bytes": 0,
			"sha256": emptySHA256, "archivePath": nil,
		})
		byTable[name] = 0
	}
	// files/
	type fileEntry struct {
		Path        string `json:"path"`
		Role        string `json:"role"`
		Size        int64  `json:"size"`
		SHA256      string `json:"sha256"`
		WorkID      int    `json:"workId"`
		Slug        string `json:"slug"`
		ArchivePath string `json:"archivePath"`
	}
	var entries []fileEntry
	for _, d := range demos {
		for _, f := range d.Files {
			rel := fmt.Sprintf("demos/%s/%s", d.Slug, strings.TrimPrefix(f.Path, "/"))
			content := []byte(f.Content)
			full := filepath.Join(dir, "files", filepath.FromSlash(rel))
			writeTextFile(t, full, f.Content)
			role := f.Role
			if role == "" {
				role = "work"
			}
			entries = append(entries, fileEntry{
				Path: rel, Role: role, Size: int64(len(content)), SHA256: sha256String(content),
				WorkID: d.ID, Slug: d.Slug, ArchivePath: "files/" + rel,
			})
		}
	}
	if spec.TamperFirstFile && len(entries) > 0 {
		full := filepath.Join(dir, "files", filepath.FromSlash(entries[0].Path))
		// 保持与夹具文件相同字节数，专门验证摘要不符（而不是大小不符）。
		writeTextFile(t, full, "NO")
	}
	if len(spec.FileOrder) > 0 {
		order := map[string]int{}
		for i, p := range spec.FileOrder {
			order[p] = i
		}
		sort.Slice(entries, func(i, j int) bool { return order[entries[i].Path] < order[entries[j].Path] })
	} else {
		sort.Slice(entries, func(i, j int) bool { return entries[i].Path < entries[j].Path })
	}
	var filesBytes int64
	digestHash := sha256.New()
	for _, entry := range entries {
		filesBytes += entry.Size
		fmt.Fprintf(digestHash, "%s\t%d\t%s\n", entry.Path, entry.Size, entry.SHA256)
	}
	filesDigest := hex.EncodeToString(digestHash.Sum(nil))
	excluded := make([]map[string]any, 0, len(spec.Excluded))
	excludedReasons := map[string]int{}
	for _, ex := range spec.Excluded {
		excluded = append(excluded, map[string]any{"id": ex.ID, "slug": ex.Slug, "reason": ex.Reason, "scope": "demo"})
		excludedReasons[ex.Reason]++
	}
	filesystemSkipped := spec.SkippedFilesystem
	if filesystemSkipped == nil {
		filesystemSkipped = []SkippedFileEntry{}
	}
	tableSkipped := spec.SkippedTables
	if tableSkipped == nil {
		tableSkipped = []SkippedTableEntry{}
	}
	byReason := map[string]int{}
	for _, ex := range spec.Excluded {
		byReason[ex.Reason]++
	}
	for _, item := range filesystemSkipped {
		byReason[item.Reason]++
	}
	for _, item := range tableSkipped {
		byReason[item.Reason]++
	}
	skippedItems := len(excluded) + len(filesystemSkipped) + len(tableSkipped)
	recheckChanges := make([]map[string]any, 0, len(spec.RecheckChanges))
	recheckSummary := map[string]int{"edited": 0, "withdrawn": 0, "deleted": 0, "filesChanged": 0, "reExported": 0, "excluded": 0, "quarantinedUnstable": 0}
	for _, ch := range spec.RecheckChanges {
		recheckChanges = append(recheckChanges, map[string]any{
			"workId": ch.WorkID, "slug": ch.Slug, "change": ch.Change, "action": ch.Action, "reason": ch.Reason,
		})
		switch ch.Change {
		case "withdrawn":
			recheckSummary["withdrawn"]++
		case "deleted":
			recheckSummary["deleted"]++
		case "edited":
			recheckSummary["edited"]++
		}
		if ch.Action == "excluded" {
			recheckSummary["excluded"]++
		}
	}
	missing := spec.MissingFiles
	if missing == nil {
		missing = []ManifestMissing{}
	}
	shaA := strings.Repeat("a", 64)
	shaB := strings.Repeat("b", 64)
	var second any = map[string]any{"label": "snapshot-2", "capturedAt": spec.SourceCapturedAt, "size": 10, "sha256": shaB}
	if spec.OmitSecond {
		second = nil
	}
	var totalRows int64
	for _, v := range byTable {
		totalRows += v
	}
	var filesZone any = map[string]any{
		"count": len(entries), "bytes": filesBytes, "digest": filesDigest, "entries": entries,
	}
	if entries == nil {
		filesZone = map[string]any{"count": 0, "bytes": 0, "digest": filesDigest, "entries": []fileEntry{}}
	}
	manifest := map[string]any{
		"format": ManifestFormat, "batch": spec.Batch, "createdAt": spec.CreatedAt,
		"allowlistVersion": "old-stack-docs-v3",
		"source": map[string]any{
			"capturedAt": spec.SourceCapturedAt, "journalMode": "wal", "walPresent": true, "walSizeAtCapture": 0,
			"first":  map[string]any{"label": "snapshot-1", "capturedAt": spec.SourceCapturedAt, "size": 10, "sha256": shaA},
			"second": second,
		},
		"allowlist":    map[string]any{"version": "old-stack-docs-v3", "tables": []any{}},
		"tables":       tables,
		"files":        filesZone,
		"quarantine":   map[string]any{"count": 0, "blobCount": 0, "blobBytes": 0, "entries": []any{}},
		"missingFiles": missing,
		"skipped": map[string]any{
			"items": skippedItems, "byReason": byReason, "filesystem": filesystemSkipped, "demos": excluded, "tables": tableSkipped,
		},
		"recheck": map[string]any{
			"changes": recheckChanges, "appeared": []any{}, "summary": recheckSummary,
		},
		"excludedDemoReasons": excludedReasons,
		"danglingRelations":   []any{},
		"tempArtifacts":       []any{},
		"summary": map[string]any{
			"candidateWorks": len(demos) + len(excluded), "exportedWorks": len(demos),
			"quarantinedWorks": 0, "excludedDemos": len(excluded),
			"tables": map[string]any{"count": len(byTable), "rows": totalRows, "byTable": byTable},
			"files":  map[string]any{"count": len(entries), "bytes": filesBytes, "digest": filesDigest},
		},
	}
	if spec.PatchManifest != nil {
		spec.PatchManifest(manifest)
	}
	if err := os.WriteFile(filepath.Join(dir, "manifest.json"), []byte(mustJSON(t, manifest)), 0o644); err != nil {
		t.Fatalf("write manifest: %v", err)
	}
	return dir
}

func nilOrString(s string) any {
	if s == "" {
		return nil
	}
	return s
}

func nilOrInt(v int) any {
	if v == 0 {
		return nil
	}
	return v
}

func nilOrInt64(v int64) any {
	if v == 0 {
		return nil
	}
	return v
}

func writeRecoveryPoint(t *testing.T, dir, env, targetID, backupID, artifactContent string) string {
	t.Helper()
	artifactPath := filepath.Join(dir, backupID+".backup")
	writeTextFile(t, artifactPath, artifactContent)
	spec := map[string]any{
		"format": RecoveryPointFormat, "env": env, "targetId": targetID,
		"createdAt": "2026-12-18T07:00:00Z", "backupId": backupID,
		"artifact": filepath.Base(artifactPath), "sha256": sha256String([]byte(artifactContent)),
	}
	specPath := filepath.Join(dir, backupID+".json")
	writeTextFile(t, specPath, mustJSON(t, spec))
	return specPath
}

func TestLoadPackageCompleteAndInspect(t *testing.T) {
	root := t.TempDir()
	pkgDir := writeTestPackage(t, filepath.Join(root, "incoming"), testPackageSpec{
		Batch: "batch-001",
		// 按 #841 的 localeCompare 顺序（不是 Go 字节序）记录含大小写/标点差异的文件，验证摘要重算兼容。
		FileOrder: []string{
			"demos/alpha/files/a_b.txt", "demos/alpha/files/a-b.txt", "demos/alpha/files/index.html",
			"demos/alpha/files/README.md", "demos/alpha/files/Z.txt", "demos/beta/files/index.html",
		},
		Demos: []testDemoSpec{
			{ID: 1, Slug: "alpha", Title: "Alpha", ViewCount: 10, DownloadCount: 2, AuthorID: 7,
				VideoURL: "https://video.example/alpha.mp4", ModelHint: "demo-model", GenRounds: 12, GenMinutes: 3,
				Files: []testFileSpec{
					{Path: "files/index.html", Content: "<h1>alpha</h1>"},
					{Path: "files/README.md", Content: "readme"},
					{Path: "files/a-b.txt", Content: "dash"},
					{Path: "files/a_b.txt", Content: "underscore"},
					{Path: "files/Z.txt", Content: "upper"},
				}},
			{ID: 2, Slug: "beta", Title: "Beta", Files: []testFileSpec{{Path: "files/index.html", Content: "<h1>beta</h1>"}}},
		},
		Excluded:       []testExcludedSpec{{ID: 9, Slug: "private", Reason: "status-pending"}},
		RecheckChanges: []testRecheckSpec{{WorkID: 1, Slug: "alpha", Change: "edited", Action: "re-exported"}},
		MissingFiles:   []ManifestMissing{{Path: "media/missing.png", Role: "cover", Reason: "missing-file", WorkID: "2", Slug: "beta"}},
	})
	pkg, err := LoadPackage(pkgDir)
	if err != nil {
		t.Fatalf("LoadPackage: %v", err)
	}
	if !pkg.Complete {
		t.Fatalf("expected complete package, reasons=%v", pkg.CompletenessReasons)
	}
	if len(pkg.Demos()) != 2 || pkg.Demos()[0].Slug != "alpha" {
		t.Fatalf("demos mismatch: %+v", pkg.Demos())
	}
	if len(pkg.FilesForWork("1")) != 5 {
		t.Fatalf("files for work 1: %+v", pkg.FilesForWork("1"))
	}
	reason, ok := pkg.ExcludedReason("9")
	if !ok || reason != "status-pending" {
		t.Fatalf("excluded reason=%q ok=%v", reason, ok)
	}
	rows, err := pkg.ReadTableRows("demos")
	if err != nil || len(rows) != 2 {
		t.Fatalf("ReadTableRows: rows=%d err=%v", len(rows), err)
	}
	insp := Inspect(pkg)
	if insp.Status != StatusPlanned || !insp.Complete || insp.EntityCount != 2 {
		t.Fatalf("inspect unexpected: %+v", insp)
	}
	if len(insp.MissingFiles) != 1 || insp.RecheckChanges != 1 || insp.ExcludedDemos != 1 {
		t.Fatalf("inspect counts unexpected: %+v", insp)
	}
	if insp.Files.Count != 6 || insp.Files.Bytes == 0 {
		t.Fatalf("inspect files unexpected: %+v", insp.Files)
	}
	// 按 #868 manifest.mjs 的 localeCompare 顺序 + `path\tsize\tsha256\n` 拼接，用 Node 独立算出的期望摘要。
	const expectedLocaleDigest = "0ab5b0a49fa669af770ce7d21be034e4e434f0cb81645ccc8c12f0626d3c1415"
	if insp.Files.Digest != expectedLocaleDigest {
		t.Fatalf("files digest must follow #841 localeCompare entry order: got %s want %s", insp.Files.Digest, expectedLocaleDigest)
	}
	entities, err := BuildFixtureEntities(pkg, "pre", "legacy")
	if err != nil || len(entities) != 2 {
		t.Fatalf("BuildFixtureEntities: n=%d err=%v", len(entities), err)
	}
	if entities[0].OldID != "1" || !strings.HasPrefix(entities[0].NewID, "fx-") || entities[0].ContentDigest == "" || entities[0].DesiredDigest == "" {
		t.Fatalf("entity unexpected: %+v", entities[0])
	}
	if len(entities[0].Files) != 5 || len(entities[0].TargetFiles) != 5 {
		t.Fatalf("entity files unexpected: %+v", entities[0])
	}
	var fixtureObj FixtureObject
	if err := json.Unmarshal(entities[0].Desired, &fixtureObj); err != nil || fixtureObj.VideoURL != "https://video.example/alpha.mp4" ||
		fixtureObj.ModelHint != "demo-model" || fixtureObj.GenRounds != 12 || fixtureObj.GenMinutes != 3 {
		t.Fatalf("v3 runtime metadata must be preserved: %+v err=%v", fixtureObj, err)
	}
}

func TestLoadPackageIncompleteVariants(t *testing.T) {
	baseDemos := []testDemoSpec{{ID: 1, Slug: "alpha", Title: "Alpha", Files: []testFileSpec{{Path: "files/index.html", Content: "hi"}}}}
	cases := []struct {
		name   string
		mutate testPackageSpec
		needle string
	}{
		{"missing second snapshot", testPackageSpec{Demos: baseDemos, OmitSecond: true}, "missing-second-snapshot"},
		{"table digest mismatch", testPackageSpec{Demos: baseDemos, TamperDemosSHA: true}, "sha256"},
		{"missing data file", testPackageSpec{Demos: baseDemos, MissingDemosFile: true}, "数据文件缺失"},
		{"tampered package file", testPackageSpec{Demos: baseDemos, TamperFirstFile: true}, "digest-mismatch"},
		{"missing table entry", testPackageSpec{Demos: baseDemos, OmitTable: "tags"}, "missing-table:tags"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			root := t.TempDir()
			pkgDir := writeTestPackage(t, filepath.Join(root, "incoming"), tc.mutate)
			pkg, err := LoadPackage(pkgDir)
			if err != nil {
				t.Fatalf("LoadPackage unexpectedly errored: %v", err)
			}
			if pkg.Complete {
				t.Fatalf("expected incomplete package")
			}
			joined := strings.Join(pkg.CompletenessReasons, " | ")
			if !strings.Contains(joined, tc.needle) {
				t.Fatalf("reasons %q do not contain %q", joined, tc.needle)
			}
			insp := Inspect(pkg)
			if insp.Status != StatusIncompleteExport || insp.Complete {
				t.Fatalf("inspect status=%s complete=%v", insp.Status, insp.Complete)
			}
		})
	}
}

func TestLoadPackageAcceptsLegacyExportSkippedArrays(t *testing.T) {
	t.Run("empty skipped arrays remain complete", func(t *testing.T) {
		pkgDir := writeTestPackage(t, filepath.Join(t.TempDir(), "incoming"), testPackageSpec{
			Demos: []testDemoSpec{{ID: 1, Slug: "alpha", Title: "Alpha"}},
		})
		pkg, err := LoadPackage(pkgDir)
		if err != nil || !pkg.Complete {
			t.Fatalf("empty skipped arrays must load complete: err=%v reasons=%v", err, pkg.CompletenessReasons)
		}
		if pkg.Manifest.Skipped.Filesystem == nil || len(pkg.Manifest.Skipped.Filesystem) != 0 ||
			pkg.Manifest.Skipped.Tables == nil || len(pkg.Manifest.Skipped.Tables) != 0 {
			t.Fatalf("empty skipped arrays must decode as non-nil empty slices: %+v", pkg.Manifest.Skipped)
		}
	})
	t.Run("non-empty skipped arrays and demos load complete", func(t *testing.T) {
		pkgDir := writeTestPackage(t, filepath.Join(t.TempDir(), "incoming"), testPackageSpec{
			Demos:    []testDemoSpec{{ID: 1, Slug: "alpha", Title: "Alpha"}},
			Excluded: []testExcludedSpec{{ID: 9, Slug: "private", Reason: "status-pending"}},
			SkippedFilesystem: []SkippedFileEntry{
				{Path: "downloads", Reason: "temp-download", Kind: "dir", Scope: "top-level"},
				{Path: "demos/alpha/files/tmp", Reason: "temp-download", Kind: "dir", Scope: "work"},
			},
			SkippedTables: []SkippedTableEntry{{Table: "session_logs", Reason: "session-trail", Scope: "table"}},
		})
		pkg, err := LoadPackage(pkgDir)
		if err != nil || !pkg.Complete {
			t.Fatalf("non-empty skipped arrays must load complete: err=%v reasons=%v", err, pkg.CompletenessReasons)
		}
		if len(pkg.Manifest.Skipped.Filesystem) != 2 || len(pkg.Manifest.Skipped.Tables) != 1 ||
			pkg.Manifest.Skipped.Items != 4 || pkg.Manifest.Skipped.ByReason["temp-download"] != 2 {
			t.Fatalf("skipped arrays not preserved: %+v", pkg.Manifest.Skipped)
		}
	})
	t.Run("missing skipped arrays make package incomplete", func(t *testing.T) {
		pkgDir := writeTestPackage(t, filepath.Join(t.TempDir(), "incoming"), testPackageSpec{
			Demos: []testDemoSpec{{ID: 1, Slug: "alpha", Title: "Alpha"}},
			PatchManifest: func(m map[string]any) {
				skipped := m["skipped"].(map[string]any)
				delete(skipped, "filesystem")
				delete(skipped, "tables")
			},
		})
		pkg, err := LoadPackage(pkgDir)
		if err != nil {
			t.Fatalf("missing skipped arrays should report incomplete, not parse error: %v", err)
		}
		joined := strings.Join(pkg.CompletenessReasons, "|")
		if pkg.Complete || !strings.Contains(joined, "missing-skipped-filesystem") || !strings.Contains(joined, "missing-skipped-tables") {
			t.Fatalf("missing skipped arrays reasons unexpected: complete=%v reasons=%v", pkg.Complete, pkg.CompletenessReasons)
		}
		if insp := Inspect(pkg); insp.Status != StatusIncompleteExport {
			t.Fatalf("inspect status expected incomplete-export, got %s", insp.Status)
		}
	})
	t.Run("old integer skipped fields are rejected by parser", func(t *testing.T) {
		pkgDir := writeTestPackage(t, filepath.Join(t.TempDir(), "incoming"), testPackageSpec{
			Demos: []testDemoSpec{{ID: 1, Slug: "alpha", Title: "Alpha"}},
			PatchManifest: func(m map[string]any) {
				skipped := m["skipped"].(map[string]any)
				skipped["filesystem"] = 0
				skipped["tables"] = 0
			},
		})
		if _, err := LoadPackage(pkgDir); err == nil {
			t.Fatal("integer skipped.filesystem/tables must fail JSON decode")
		}
	})
}

func TestLoadPackageRejectsBadManifestAndUnsafeFilePaths(t *testing.T) {
	root := t.TempDir()
	badDir := filepath.Join(root, "bad")
	if err := os.MkdirAll(badDir, 0o755); err != nil {
		t.Fatal(err)
	}
	writeTextFile(t, filepath.Join(badDir, "manifest.json"), "{not json")
	if _, err := LoadPackage(badDir); err == nil {
		t.Fatal("expected error for malformed manifest")
	}
	unsafeRoot := t.TempDir()
	pkgDir := writeTestPackage(t, filepath.Join(unsafeRoot, "incoming"), testPackageSpec{
		Demos: []testDemoSpec{{ID: 1, Slug: "alpha", Title: "Alpha"}},
		PatchManifest: func(m map[string]any) {
			files := m["files"].(map[string]any)
			// 直接替换 entries 为包含越界路径的 map，验证路径守卫。
			files["entries"] = []map[string]any{{
				"path": "../escape.txt", "role": "work", "size": 1, "sha256": emptySHA256,
				"workId": 1, "slug": "alpha", "archivePath": "files/../escape.txt",
			}}
			files["count"] = 1
			files["bytes"] = 1
		},
	})
	pkg, err := LoadPackage(pkgDir)
	if err != nil {
		t.Fatalf("LoadPackage: %v", err)
	}
	if pkg.Complete {
		t.Fatal("unsafe path package must be incomplete")
	}
	if !strings.Contains(strings.Join(pkg.CompletenessReasons, "|"), "file-path-invalid") {
		t.Fatalf("reasons=%v", pkg.CompletenessReasons)
	}
	if _, err := safePackagePath(pkgDir, "../outside"); err == nil {
		t.Fatal("safePackagePath must reject traversal")
	}
}

func makeDirLink(target, link string) error {
	if err := os.Symlink(target, link); err == nil {
		return nil
	} else if runtime.GOOS != "windows" {
		return err
	}
	// Windows 无创建符号链接权限时退回到不需要管理员权限的目录 junction。
	return exec.Command("cmd", "/c", "mklink", "/J", link, target).Run()
}

func TestLoadPackageRejectsSymlinkedIntermediateDirectories(t *testing.T) {
	for _, dirName := range []string{"files", "data"} {
		t.Run(dirName, func(t *testing.T) {
			root := t.TempDir()
			pkgDir := writeTestPackage(t, filepath.Join(root, "incoming"), testPackageSpec{
				Demos: []testDemoSpec{{ID: 1, Slug: "alpha", Title: "Alpha", Files: []testFileSpec{{Path: "files/index.html", Content: "OUTSIDE"}}}},
			})
			outside := filepath.Join(root, "outside-"+dirName)
			if err := os.Rename(filepath.Join(pkgDir, dirName), outside); err != nil {
				t.Fatal(err)
			}
			if err := makeDirLink(outside, filepath.Join(pkgDir, dirName)); err != nil {
				t.Skipf("无法创建目录符号链接/junction: %v", err)
			}
			pkg, err := LoadPackage(pkgDir)
			if err != nil {
				t.Fatalf("LoadPackage: %v", err)
			}
			if pkg.Complete {
				t.Fatalf("symlinked %s intermediate directory must make package incomplete", dirName)
			}
			joined := strings.Join(pkg.CompletenessReasons, "|")
			if !strings.Contains(joined, "符号链接") && !strings.Contains(joined, "file-path-invalid") && !strings.Contains(joined, "不是目录") {
				t.Fatalf("reasons=%v", pkg.CompletenessReasons)
			}
			if _, err := safePackagePath(pkgDir, dirName+"/demo/file.txt"); err == nil {
				t.Fatalf("safePackagePath must reject symlinked intermediate directory %s", dirName)
			}
		})
	}
}

func TestRecoveryPointAndEstimateUsage(t *testing.T) {
	root := t.TempDir()
	specPath := writeRecoveryPoint(t, root, "pre", "pre-01", "rp-1", "BACKUP_BYTES")
	info, err := ValidateRecoveryPoint(specPath, "pre", "pre-01")
	if err != nil {
		t.Fatalf("ValidateRecoveryPoint: %v", err)
	}
	if info.BackupID != "rp-1" || len(info.ArtifactSHA256) != 64 || len(info.DescriptorSHA256) != 64 {
		t.Fatalf("info unexpected: %+v", info)
	}
	if _, err := ValidateRecoveryPoint(specPath, "prod", "pre-01"); err == nil {
		t.Fatal("env mismatch must fail")
	}
	if _, err := ValidateRecoveryPoint(specPath, "pre", "other"); err == nil {
		t.Fatal("target mismatch must fail")
	}
	// 篡改恢复点产物摘要
	writeTextFile(t, filepath.Join(root, "rp-1.backup"), "CHANGED")
	if _, err := ValidateRecoveryPoint(specPath, "pre", "pre-01"); err == nil {
		t.Fatal("artifact digest mismatch must fail")
	}

	pkgDir := writeTestPackage(t, filepath.Join(root, "incoming"), testPackageSpec{
		Demos: []testDemoSpec{
			{ID: 1, Slug: "alpha", Title: "A", Files: []testFileSpec{{Path: "files/a.txt", Content: "AAAA"}}},
			{ID: 2, Slug: "beta", Title: "B", Files: []testFileSpec{{Path: "files/a.txt", Content: "AAAA"}}},
		},
	})
	pkg, err := LoadPackage(pkgDir)
	if err != nil || !pkg.Complete {
		t.Fatalf("pkg err=%v reasons=%v", err, pkg.CompletenessReasons)
	}
	est := EstimateUsage(pkg, 2, 256)
	if est.FileBytes != 4 {
		t.Fatalf("dedupe file bytes expected 4, got %d", est.FileBytes)
	}
	if est.MarginBytes != 256*Mebibyte || est.RequiredBytes != est.EstimatedBytes+est.MarginBytes {
		t.Fatalf("estimate unexpected: %+v", est)
	}
	small := EstimateUsage(pkg, 2, 1)
	if small.MarginBytes != Mebibyte {
		t.Fatalf("min-free floor expected, got: %+v", small)
	}
	pct := EstimateUsage(pkg, 2, 0)
	if pct.MarginBytes != pct.EstimatedBytes/10 {
		t.Fatalf("10%% margin expected: %+v", pct)
	}
}

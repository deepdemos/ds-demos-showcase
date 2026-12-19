package migration

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path"
	"path/filepath"
	"strings"
)

// #841 批次包（incoming/）的清单与数据格式。只读取清单声明的文件，路径都做越界校验。
var expectedTables = []string{
	"demos", "prompts", "users", "models", "model_aliases", "demo_models", "tags", "demo_tags", "tasks", "demo_tasks",
}

const emptySHA256 = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"

type SnapshotMeta struct {
	Label      string `json:"label"`
	CapturedAt string `json:"capturedAt"`
	Size       int64  `json:"size"`
	SHA256     string `json:"sha256"`
}

type ManifestSource struct {
	CapturedAt       string        `json:"capturedAt"`
	JournalMode      string        `json:"journalMode"`
	WalPresent       bool          `json:"walPresent"`
	WalSizeAtCapture int64         `json:"walSizeAtCapture"`
	First            *SnapshotMeta `json:"first"`
	Second           *SnapshotMeta `json:"second"`
}

type ManifestTable struct {
	Name        string   `json:"name"`
	Columns     []string `json:"columns"`
	Rows        int64    `json:"rows"`
	Bytes       int64    `json:"bytes"`
	SHA256      string   `json:"sha256"`
	ArchivePath string   `json:"archivePath"`
}

type FileEntry struct {
	Path        string   `json:"path"`
	Role        string   `json:"role"`
	Size        int64    `json:"size"`
	SHA256      string   `json:"sha256"`
	WorkID      IDString `json:"workId"`
	Slug        string   `json:"slug"`
	ArchivePath string   `json:"archivePath"`
	Retries     int      `json:"retries"`
}

type ManifestFiles struct {
	Count   int64       `json:"count"`
	Bytes   int64       `json:"bytes"`
	Digest  string      `json:"digest"`
	Entries []FileEntry `json:"entries"`
}

type ExcludedDemo struct {
	ID     IDString `json:"id"`
	Slug   string   `json:"slug"`
	Reason string   `json:"reason"`
	Scope  string   `json:"scope"`
}

type SkippedFileEntry struct {
	Path   string `json:"path"`
	Reason string `json:"reason"`
	Kind   string `json:"kind"`
	Scope  string `json:"scope"`
}

type SkippedTableEntry struct {
	Table  string `json:"table"`
	Reason string `json:"reason"`
	Scope  string `json:"scope"`
}

// ManifestSkipped 对齐 #868 manifest.mjs：filesystem/tables 是跳过项数组（不是数量）；
// 数量只在 summary.skipped 里。空数组也必须是 []，解析失败或缺失按不完整导出拒绝。
type ManifestSkipped struct {
	Items      int                 `json:"items"`
	ByReason   map[string]int      `json:"byReason"`
	Filesystem []SkippedFileEntry  `json:"filesystem"`
	Demos      []ExcludedDemo      `json:"demos"`
	Tables     []SkippedTableEntry `json:"tables"`
}

type RecheckChange struct {
	WorkID          IDString `json:"workId"`
	Slug            string   `json:"slug"`
	Change          string   `json:"change"`
	Action          string   `json:"action"`
	Reason          string   `json:"reason"`
	PreviousSlug    string   `json:"previousSlug"`
	FileChangeCount int      `json:"fileChangeCount"`
}

type ManifestAppeared struct {
	WorkID IDString `json:"workId"`
	Slug   string   `json:"slug"`
}

type RecheckBlock struct {
	Changes  []RecheckChange    `json:"changes"`
	Appeared []ManifestAppeared `json:"appeared"`
	Summary  map[string]any     `json:"summary"`
}

type ManifestSummary struct {
	CandidateWorks   int   `json:"candidateWorks"`
	ExportedWorks    int64 `json:"exportedWorks"`
	QuarantinedWorks int   `json:"quarantinedWorks"`
	ExcludedDemos    int   `json:"excludedDemos"`
	Tables           struct {
		Count   int              `json:"count"`
		Rows    int64            `json:"rows"`
		ByTable map[string]int64 `json:"byTable"`
	} `json:"tables"`
	Files struct {
		Count  int64  `json:"count"`
		Bytes  int64  `json:"bytes"`
		Digest string `json:"digest"`
	} `json:"files"`
}

type Manifest struct {
	Format           string          `json:"format"`
	Batch            string          `json:"batch"`
	CreatedAt        string          `json:"createdAt"`
	AllowlistVersion string          `json:"allowlistVersion"`
	Source           ManifestSource  `json:"source"`
	Tables           []ManifestTable `json:"tables"`
	Files            ManifestFiles   `json:"files"`
	Quarantine       struct {
		Count     int   `json:"count"`
		BlobCount int   `json:"blobCount"`
		BlobBytes int64 `json:"blobBytes"`
	} `json:"quarantine"`
	MissingFiles []ManifestMissing `json:"missingFiles"`
	Skipped      *ManifestSkipped  `json:"skipped"`
	Recheck      *RecheckBlock     `json:"recheck"`
	Summary      *ManifestSummary  `json:"summary"`
}

// DemoRow 是 data/demos.jsonl 的一行（#841 旧栈公开范围字段）。Raw 保存原始行字节用于稳定摘要。
type DemoRow struct {
	ID            IDString `json:"id"`
	Slug          string   `json:"slug"`
	Title         string   `json:"title"`
	Description   string   `json:"description"`
	CoverURL      string   `json:"cover_url"`
	CoverThumbURL string   `json:"cover_thumb_url"`
	DemoType      string   `json:"demo_type"`
	ExternalURL   string   `json:"external_url"`
	Prompt        string   `json:"prompt"`
	PromptID      IDString `json:"prompt_id"`
	VideoURL      string   `json:"video_url"`
	ModelHint     string   `json:"model_hint"`
	GenRounds     int64    `json:"gen_rounds"`
	GenMinutes    int64    `json:"gen_minutes"`
	Status        string   `json:"status"`
	Sites         string   `json:"sites"`
	SingleFile    string   `json:"single_file"`
	ViewCount     int64    `json:"view_count"`
	DownloadCount int64    `json:"download_count"`
	AuthorID      IDString `json:"author_id"`
	GuestName     string   `json:"guest_name"`
	CreatedAt     string   `json:"created_at"`
	UpdatedAt     string   `json:"updated_at"`

	Raw string `json:"-"`
}

// Package 是校验过、可供引擎/处理器读取的批次包。
type Package struct {
	Dir                 string
	ManifestPath        string
	ManifestBytes       int64
	ManifestSHA256      string
	Manifest            Manifest
	Complete            bool
	CompletenessReasons []string

	tableSummaries []TableSummary
	demos          []DemoRow
	demoByID       map[string]DemoRow
	filesByWork    map[string][]FileEntry
	excludedByID   map[string]string
	excludedCounts map[string]int
	recheckByID    map[string][]RecheckChange
}

func sha256Hex(data []byte) string {
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}

func isValidSHA256(s string) bool {
	if len(s) != 64 {
		return false
	}
	_, err := hex.DecodeString(s)
	return err == nil
}

func isValidBatchID(batch string) bool {
	if len(batch) < 1 || len(batch) > 128 {
		return false
	}
	for i, r := range batch {
		allowed := (r >= 'A' && r <= 'Z') || (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') || r == '.' || r == '_' || r == '-'
		if !allowed {
			return false
		}
		if i == 0 && !((r >= 'A' && r <= 'Z') || (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9')) {
			return false
		}
	}
	return true
}

// safePackagePath 把包内相对路径解析到包根下，拒绝绝对路径、..、反斜杠与 NUL。
func safePackagePath(root, rel string) (string, error) {
	if rel == "" || strings.ContainsAny(rel, "\\\x00") || strings.HasPrefix(rel, "/") || path.IsAbs(rel) {
		return "", fmt.Errorf("非法包内路径 %q", rel)
	}
	for _, seg := range strings.Split(rel, "/") {
		if seg == "" || seg == "." || seg == ".." {
			return "", fmt.Errorf("非法包内路径段 %q", rel)
		}
	}
	cleanRoot := filepath.Clean(root)
	full := filepath.Join(cleanRoot, filepath.FromSlash(rel))
	relBack, err := filepath.Rel(cleanRoot, full)
	if err != nil || relBack == ".." || strings.HasPrefix(relBack, ".."+string(os.PathSeparator)) {
		return "", fmt.Errorf("路径逃出批次包 %q", rel)
	}
	// 批次包属于外部输入：逐段确认所有中间目录都是真实目录，拒绝符号链接/junction
	// （只检查最终节点会被中间目录链接绕过），并核对解析后的真实路径仍在包根内。
	cur := cleanRoot
	parts := strings.Split(rel, "/")
	for i, seg := range parts {
		cur = filepath.Join(cur, seg)
		info, statErr := os.Lstat(cur)
		if statErr != nil {
			if errors.Is(statErr, os.ErrNotExist) {
				return full, nil
			}
			return "", fmt.Errorf("检查包内路径失败 %q: %w", rel, statErr)
		}
		if info.Mode()&os.ModeSymlink != 0 {
			return "", fmt.Errorf("包内路径包含符号链接 %q", rel)
		}
		if i < len(parts)-1 && !info.IsDir() {
			return "", fmt.Errorf("包内祖先不是目录 %q", rel)
		}
		if i == len(parts)-1 && !info.Mode().IsRegular() {
			return "", fmt.Errorf("包内路径不是普通文件 %q", rel)
		}
	}
	realRoot, err := filepath.EvalSymlinks(cleanRoot)
	if err != nil {
		return "", fmt.Errorf("解析批次包真实路径失败: %w", err)
	}
	realFull, err := filepath.EvalSymlinks(full)
	if err != nil {
		return "", fmt.Errorf("解析包内文件真实路径失败: %w", err)
	}
	realRel, err := filepath.Rel(realRoot, realFull)
	if err != nil || realRel == ".." || strings.HasPrefix(realRel, ".."+string(os.PathSeparator)) || filepath.IsAbs(realRel) {
		return "", fmt.Errorf("路径逃出批次根 %q", rel)
	}
	return full, nil
}

func readRegularFileNoSymlink(full string, maxBytes int64) ([]byte, error) {
	info, err := os.Lstat(full)
	if err != nil {
		return nil, err
	}
	if !info.Mode().IsRegular() {
		return nil, fmt.Errorf("不是普通文件（拒绝符号链接/目录）：%s", filepath.Base(full))
	}
	if maxBytes > 0 && info.Size() > maxBytes {
		return nil, fmt.Errorf("文件超过大小上限 %d 字节", maxBytes)
	}
	return os.ReadFile(full)
}

func streamFileSHA256(full string) (int64, string, error) {
	f, err := os.Open(full)
	if err != nil {
		return 0, "", err
	}
	defer f.Close()
	h := sha256.New()
	n, err := io.Copy(h, f)
	if err != nil {
		return 0, "", err
	}
	return n, hex.EncodeToString(h.Sum(nil)), nil
}

// LoadPackage 读取并校验 #841 解包后的 incoming/ 目录。校验失败不会 panic，而是把原因收集到
// CompletenessReasons 并把 Complete 置 false（fail-closed）；manifest 本身读不出来才返回 error。
func LoadPackage(dir string) (*Package, error) {
	absDir, err := filepath.Abs(dir)
	if err != nil {
		return nil, fmt.Errorf("解析批次包目录失败: %w", err)
	}
	info, err := os.Stat(absDir)
	if err != nil {
		return nil, fmt.Errorf("批次包目录不可读: %w", err)
	}
	if !info.IsDir() {
		return nil, fmt.Errorf("批次包路径不是目录: %s", absDir)
	}
	manifestPath, err := safePackagePath(absDir, "manifest.json")
	if err != nil {
		return nil, err
	}
	manifestBytes, err := readRegularFileNoSymlink(manifestPath, MaxManifestBytes)
	if err != nil {
		return nil, fmt.Errorf("读取 manifest.json 失败: %w", err)
	}
	var manifest Manifest
	if err := json.Unmarshal(manifestBytes, &manifest); err != nil {
		return nil, fmt.Errorf("%w: manifest.json 不是合法 JSON: %v", ErrInvalidPackage, err)
	}
	pkg := &Package{
		Dir:            absDir,
		ManifestPath:   manifestPath,
		ManifestBytes:  int64(len(manifestBytes)),
		ManifestSHA256: sha256Hex(manifestBytes),
		Manifest:       manifest,
		tableSummaries: []TableSummary{},
		filesByWork:    map[string][]FileEntry{},
		demoByID:       map[string]DemoRow{},
		excludedByID:   map[string]string{},
		excludedCounts: map[string]int{},
		recheckByID:    map[string][]RecheckChange{},
	}
	pkg.validate()
	return pkg, nil
}

func (p *Package) addReason(format string, args ...any) {
	if len(p.CompletenessReasons) >= 50 {
		return
	}
	p.CompletenessReasons = append(p.CompletenessReasons, fmt.Sprintf(format, args...))
}

func (p *Package) validate() {
	m := &p.Manifest
	if m.Format != ManifestFormat {
		p.addReason("manifest-format:%s", m.Format)
	}
	if !isValidBatchID(m.Batch) {
		p.addReason("invalid-batch:%s", m.Batch)
	}
	if strings.TrimSpace(m.CreatedAt) == "" {
		p.addReason("missing-created-at")
	}
	if strings.TrimSpace(m.AllowlistVersion) == "" {
		p.addReason("missing-allowlist-version")
	}
	if m.Source.First == nil {
		p.addReason("missing-first-snapshot")
	} else {
		if !isValidSHA256(m.Source.First.SHA256) {
			p.addReason("invalid-first-snapshot-sha256")
		}
		if strings.TrimSpace(m.Source.First.CapturedAt) == "" {
			p.addReason("missing-first-snapshot-captured-at")
		}
	}
	if m.Source.Second == nil {
		p.addReason("missing-second-snapshot")
	} else {
		if !isValidSHA256(m.Source.Second.SHA256) {
			p.addReason("invalid-second-snapshot-sha256")
		}
		if strings.TrimSpace(m.Source.Second.CapturedAt) == "" {
			p.addReason("missing-second-snapshot-captured-at")
		}
	}

	// ---- 表与 JSONL：行数 / 字节 / SHA-256 都必须与 manifest 一致 ----
	tableByName := map[string]ManifestTable{}
	for _, spec := range m.Tables {
		if _, dup := tableByName[spec.Name]; dup {
			p.addReason("duplicate-table:%s", spec.Name)
			continue
		}
		tableByName[spec.Name] = spec
	}
	expectedSet := map[string]bool{}
	for _, name := range expectedTables {
		expectedSet[name] = true
		if _, ok := tableByName[name]; !ok {
			p.addReason("missing-table:%s", name)
		}
	}
	for _, spec := range m.Tables {
		if !expectedSet[spec.Name] {
			p.addReason("unexpected-table:%s", spec.Name)
		}
	}
	for _, name := range expectedTables {
		spec, ok := tableByName[name]
		if !ok {
			continue
		}
		rows, err := p.validateTable(spec)
		if err != nil {
			p.addReason("table-%s:%v", spec.Name, err)
			continue
		}
		p.tableSummaries = append(p.tableSummaries, TableSummary{Name: spec.Name, Rows: spec.Rows, Bytes: spec.Bytes})
		if name == "demos" {
			p.demos, p.demoByID = rows.demos, rows.demoByID
		}
	}

	// ---- 文件清单：数量 / 字节 / 摘要与包内实物逐项一致 ----
	p.validateFiles()

	p.validateSkipped()
	if m.Recheck == nil {
		p.addReason("missing-recheck-block")
	} else {
		if m.Recheck.Changes == nil {
			p.addReason("missing-recheck-changes")
		}
		if m.Recheck.Appeared == nil {
			p.addReason("missing-recheck-appeared")
		}
		for _, change := range m.Recheck.Changes {
			if change.WorkID != "" {
				p.recheckByID[string(change.WorkID)] = append(p.recheckByID[string(change.WorkID)], change)
			}
		}
	}
	if m.Summary == nil {
		p.addReason("missing-summary-block")
	} else {
		var demosRows int64
		for _, t := range m.Tables {
			if t.Name == "demos" {
				demosRows = t.Rows
			}
		}
		if m.Summary.ExportedWorks != demosRows {
			p.addReason("summary-exported-works-mismatch:%d!=%d", m.Summary.ExportedWorks, demosRows)
		}
		if m.Summary.Tables.ByTable != nil {
			if got, ok := m.Summary.Tables.ByTable["demos"]; ok && got != demosRows {
				p.addReason("summary-demos-rows-mismatch:%d!=%d", got, demosRows)
			}
		}
		if m.Summary.Files.Count != m.Files.Count || m.Summary.Files.Bytes != m.Files.Bytes || m.Summary.Files.Digest != m.Files.Digest {
			p.addReason("summary-files-mismatch")
		}
	}
	p.Complete = len(p.CompletenessReasons) == 0
}

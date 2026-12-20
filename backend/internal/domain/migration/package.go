package migration

import (
	"bufio"
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
)

type validatedTable struct {
	demos    []DemoRow
	demoByID map[string]DemoRow
}

func (p *Package) validateTable(spec ManifestTable) (validatedTable, error) {
	out := validatedTable{demoByID: map[string]DemoRow{}}
	if !isValidSHA256(spec.SHA256) {
		return out, errors.New("sha256 非法")
	}
	if spec.Rows < 0 || spec.Bytes < 0 {
		return out, errors.New("行数或字节为负")
	}
	if spec.Rows == 0 {
		if spec.Bytes != 0 || spec.SHA256 != emptySHA256 {
			return out, errors.New("空表摘要/字节不为空")
		}
		if spec.ArchivePath != "" && spec.ArchivePath != "data/"+spec.Name+".jsonl" {
			return out, fmt.Errorf("archivePath 非法:%s", spec.ArchivePath)
		}
		if spec.ArchivePath != "" {
			if _, err := os.Lstat(filepath.Join(p.Dir, "data", spec.Name+".jsonl")); err == nil {
				return out, errors.New("0 行表不应存在数据文件")
			}
		}
		return out, nil
	}
	wantArchive := "data/" + spec.Name + ".jsonl"
	if spec.ArchivePath != wantArchive {
		return out, fmt.Errorf("archivePath 应为 %s，实际 %q", wantArchive, spec.ArchivePath)
	}
	full, err := safePackagePath(p.Dir, spec.ArchivePath)
	if err != nil {
		return out, err
	}
	info, err := os.Lstat(full)
	if err != nil {
		return out, fmt.Errorf("数据文件缺失: %v", err)
	}
	if !info.Mode().IsRegular() {
		return out, errors.New("数据文件不是普通文件")
	}
	if info.Size() != spec.Bytes {
		return out, fmt.Errorf("字节数不一致(manifest=%d,实际=%d)", spec.Bytes, info.Size())
	}
	f, err := os.Open(full)
	if err != nil {
		return out, err
	}
	defer f.Close()
	reader := bufio.NewReaderSize(f, 64*1024)
	hasher := sha256.New()
	var rowCount int64
	for {
		line, readErr := reader.ReadBytes('\n')
		if len(line) > 0 {
			hasher.Write(line)
			trimmed := bytes.TrimRight(line, "\r\n")
			if len(trimmed) == 0 {
				if readErr == io.EOF {
					break
				}
				continue
			}
			rowCount++
			trimmedCopy := string(trimmed)
			if !json.Valid(trimmed) || (len(trimmed) > 0 && trimmed[0] != '{') {
				return out, fmt.Errorf("第 %d 行不是合法 JSON 对象", rowCount)
			}
			if spec.Name == "demos" {
				var row DemoRow
				if err := json.Unmarshal(trimmed, &row); err != nil {
					return out, fmt.Errorf("demos 第 %d 行解码失败: %v", rowCount, err)
				}
				row.Raw = trimmedCopy
				if row.ID == "" {
					return out, fmt.Errorf("demos 第 %d 行缺少 id", rowCount)
				}
				id := string(row.ID)
				if _, dup := out.demoByID[id]; dup {
					return out, fmt.Errorf("demos 旧 ID 重复: %s", id)
				}
				out.demos = append(out.demos, row)
				out.demoByID[id] = row
			}
		}
		if readErr != nil {
			if errors.Is(readErr, io.EOF) {
				break
			}
			return out, readErr
		}
	}
	if rowCount != spec.Rows {
		return out, fmt.Errorf("行数不一致(manifest=%d,实际=%d)", spec.Rows, rowCount)
	}
	gotSHA := hex.EncodeToString(hasher.Sum(nil))
	if gotSHA != spec.SHA256 {
		return out, fmt.Errorf("sha256 不一致(manifest=%s,实际=%s)", spec.SHA256, gotSHA)
	}
	return out, nil
}

func (p *Package) validateFiles() {
	files := p.Manifest.Files
	if files.Entries == nil {
		p.addReason("missing-file-entries")
		return
	}
	if int64(len(files.Entries)) != files.Count {
		p.addReason("files-count-mismatch:%d!=%d", len(files.Entries), files.Count)
	}
	var totalBytes int64
	seen := map[string]bool{}
	for i, entry := range files.Entries {
		if _, err := safePackagePath(p.Dir, entry.Path); err != nil {
			p.addReason("file-path-invalid:%s", entry.Path)
			continue
		}
		if seen[entry.Path] {
			p.addReason("duplicate-file-path:%s", entry.Path)
			continue
		}
		seen[entry.Path] = true
		if !isValidSHA256(entry.SHA256) {
			p.addReason("file-sha-invalid:%s", entry.Path)
			continue
		}
		wantArchive := "files/" + entry.Path
		if entry.ArchivePath != wantArchive {
			p.addReason("file-archive-path-invalid:%s", entry.Path)
			continue
		}
		full, err := safePackagePath(p.Dir, entry.ArchivePath)
		if err != nil {
			p.addReason("file-path-invalid:%s", entry.Path)
			continue
		}
		info, err := os.Lstat(full)
		if err != nil || !info.Mode().IsRegular() {
			p.addReason("file-missing:%s", entry.Path)
			continue
		}
		if info.Size() != entry.Size {
			p.addReason("file-size-mismatch:%s", entry.Path)
			continue
		}
		size, sha, err := streamFileSHA256(full)
		if err != nil {
			p.addReason("file-unreadable:%s", entry.Path)
			continue
		}
		if size != entry.Size || sha != entry.SHA256 {
			p.addReason("file-digest-mismatch:%s", entry.Path)
			continue
		}
		totalBytes += entry.Size
		_ = i
		if entry.WorkID != "" {
			key := string(entry.WorkID)
			p.filesByWork[key] = append(p.filesByWork[key], entry)
		}
	}
	if totalBytes != files.Bytes {
		p.addReason("files-bytes-mismatch:%d!=%d", totalBytes, files.Bytes)
	}
	// 重算清单摘要：保持清单 entries 已记录的生成顺序（#841 用 localeCompare 排序），
	// 不能按 Go 字节序重排，否则大小写/标点路径会被误判为不完整导出。
	h := sha256.New()
	for _, entry := range files.Entries {
		fmt.Fprintf(h, "%s\t%d\t%s\n", entry.Path, entry.Size, entry.SHA256)
	}
	if hex.EncodeToString(h.Sum(nil)) != files.Digest {
		p.addReason("files-digest-mismatch")
	}
	for key := range p.filesByWork {
		sort.Slice(p.filesByWork[key], func(i, j int) bool { return p.filesByWork[key][i].Path < p.filesByWork[key][j].Path })
	}
}

// Demos 返回按旧 ID 稳定排序的公开作品行。
func (p *Package) Demos() []DemoRow {
	out := append([]DemoRow(nil), p.demos...)
	sort.Slice(out, func(i, j int) bool { return compareOldID(string(out[i].ID), string(out[j].ID)) < 0 })
	return out
}

func compareOldID(a, b string) int {
	ai, aerr := strconv.ParseInt(a, 10, 64)
	bi, berr := strconv.ParseInt(b, 10, 64)
	switch {
	case aerr == nil && berr == nil:
		if ai < bi {
			return -1
		}
		if ai > bi {
			return 1
		}
		return 0
	case aerr == nil:
		return -1
	case berr == nil:
		return 1
	default:
		return strings.Compare(a, b)
	}
}

// FilesForWork 返回某旧作品 ID 关联的公开文件条目（已按 path 排序）。
func (p *Package) FilesForWork(oldID string) []FileEntry {
	return append([]FileEntry(nil), p.filesByWork[oldID]...)
}

// SourceFilePath 返回已校验文件条目在批次包里的绝对路径。
func (p *Package) SourceFilePath(entry FileEntry) (string, error) {
	return safePackagePath(p.Dir, entry.ArchivePath)
}

// ExcludedReason 返回旧 ID 在 skipped.demos（非公开/排除）里的原因。
func (p *Package) ExcludedReason(oldID string) (string, bool) {
	r, ok := p.excludedByID[oldID]
	return r, ok
}

// RecheckChanges 返回该旧 ID 在导出窗口重核里的变化列表。
func (p *Package) RecheckChanges(oldID string) []RecheckChange {
	return append([]RecheckChange(nil), p.recheckByID[oldID]...)
}

// ReadTableRows 供后续 #843 等处理器读取任意表原始 JSON 行（校验已由 LoadPackage 完成）。
func (p *Package) ReadTableRows(table string) ([][]byte, error) {
	for _, spec := range p.Manifest.Tables {
		if spec.Name != table {
			continue
		}
		if spec.Rows == 0 {
			return nil, nil
		}
		full, err := safePackagePath(p.Dir, spec.ArchivePath)
		if err != nil {
			return nil, err
		}
		f, err := os.Open(full)
		if err != nil {
			return nil, err
		}
		defer f.Close()
		reader := bufio.NewReaderSize(f, 64*1024)
		var rows [][]byte
		for {
			line, readErr := reader.ReadBytes('\n')
			trimmed := bytes.TrimRight(line, "\r\n")
			if len(trimmed) > 0 {
				rows = append(rows, append([]byte(nil), trimmed...))
			}
			if readErr != nil {
				if errors.Is(readErr, io.EOF) {
					break
				}
				return nil, readErr
			}
		}
		return rows, nil
	}
	return nil, fmt.Errorf("清单里没有表 %s", table)
}

// Inspect 汇总批次包的只读盘点信息（不连接目标、不写任何东西）。
func Inspect(pkg *Package) *InspectResult {
	res := &InspectResult{
		Status:              StatusPlanned,
		Batch:               pkg.Manifest.Batch,
		CreatedAt:           pkg.Manifest.CreatedAt,
		AllowlistVersion:    pkg.Manifest.AllowlistVersion,
		SourceCapturedAt:    pkg.Manifest.Source.CapturedAt,
		Complete:            pkg.Complete,
		CompletenessReasons: append([]string(nil), pkg.CompletenessReasons...),
		ManifestSHA256:      pkg.ManifestSHA256,
		Tables:              append([]TableSummary(nil), pkg.tableSummaries...),
		Files:               FilesSummary{Count: pkg.Manifest.Files.Count, Bytes: pkg.Manifest.Files.Bytes, Digest: pkg.Manifest.Files.Digest},
		QuarantineCount:     pkg.Manifest.Quarantine.Count,
		MissingFiles:        append([]ManifestMissing(nil), pkg.Manifest.MissingFiles...),
		ExcludedDemos:       len(pkg.excludedByID),
		ExcludedReasons:     map[string]int{},
		RecheckSummary:      map[string]int{},
		EntityCount:         len(pkg.demos),
	}
	if res.MissingFiles == nil {
		res.MissingFiles = []ManifestMissing{}
	}
	if !pkg.Complete {
		res.Status = StatusIncompleteExport
	}
	for k, v := range pkg.excludedCounts {
		res.ExcludedReasons[k] = v
	}
	if pkg.Manifest.Recheck != nil {
		res.RecheckChanges = len(pkg.Manifest.Recheck.Changes)
		res.Appeared = len(pkg.Manifest.Recheck.Appeared)
		for k, v := range pkg.Manifest.Recheck.Summary {
			if f, ok := v.(float64); ok {
				res.RecheckSummary[k] = int(f)
			}
		}
	}
	return res
}

// EstimateUsage 计算预计占用与安全余量。预计占用 = 去重后公开文件字节 + 账本/对象开销；
// 安全余量 = max(预计占用的 10%, minFreeMiB)。
func EstimateUsage(pkg *Package, entityCount int, minFreeMiB int64) EstimatedUsage {
	unique := map[string]int64{}
	for _, entry := range pkg.Manifest.Files.Entries {
		if _, ok := unique[entry.SHA256]; !ok {
			unique[entry.SHA256] = entry.Size
		}
	}
	var fileBytes int64
	for _, size := range unique {
		fileBytes += size
	}
	overhead := int64(entityCount)*4096 + 64*1024
	estimated := fileBytes + overhead
	margin := estimated / 10
	minMargin := minFreeMiB * Mebibyte
	if minMargin > margin {
		margin = minMargin
	}
	return EstimatedUsage{
		FileBytes:      fileBytes,
		OverheadBytes:  overhead,
		EstimatedBytes: estimated,
		MarginBytes:    margin,
		RequiredBytes:  estimated + margin,
		MinFreeMiB:     minFreeMiB,
	}
}

// NewFixtureID 生成确定性 fixture 目标 ID：同一环境/来源/实体/旧 ID 重跑得到同一个 ID。
func NewFixtureID(env, source, oldID string) string {
	sum := sha256.Sum256([]byte(env + "\x00" + source + "\x00" + FixtureEntityType + "\x00" + oldID))
	return "fx-" + hex.EncodeToString(sum[:])[:16]
}

// BuildFixtureEntities 从批次包公开 demos 行生成 fixture 合成实体（含共享文件引用与互动基线）。
func BuildFixtureEntities(pkg *Package, env, source string) ([]SourceEntity, error) {
	entities := make([]SourceEntity, 0, len(pkg.demos))
	for _, row := range pkg.Demos() {
		oldID := string(row.ID)
		files := pkg.FilesForWork(oldID)
		contentHasher := sha256.New()
		contentHasher.Write([]byte(row.Raw))
		contentHasher.Write([]byte("\n"))
		putFiles := make([]PutFile, 0, len(files))
		targetFiles := make([]TargetFile, 0, len(files))
		for _, f := range files {
			fmt.Fprintf(contentHasher, "%s\t%s\t%d\t%s\n", f.Path, f.Role, f.Size, f.SHA256)
			srcPath, err := pkg.SourceFilePath(f)
			if err != nil {
				return nil, err
			}
			storagePath := path.Join(FixtureRootPrefix, "files", f.SHA256)
			putFiles = append(putFiles, PutFile{
				StoragePath: storagePath, Path: f.Path, Role: f.Role,
				SourcePath: srcPath, SHA256: f.SHA256, Size: f.Size,
			})
			targetFiles = append(targetFiles, TargetFile{
				Path: f.Path, Role: f.Role, SHA256: f.SHA256, Size: f.Size, StoragePath: storagePath,
			})
		}
		newID := NewFixtureID(env, source, oldID)
		obj := FixtureObject{
			ID: newID, Slug: row.Slug, Title: row.Title, Description: row.Description,
			DemoType: row.DemoType, ExternalURL: row.ExternalURL, SingleFile: row.SingleFile,
			Prompt: row.Prompt, VideoURL: row.VideoURL, ModelHint: row.ModelHint,
			GenRounds: row.GenRounds, GenMinutes: row.GenMinutes,
			AuthorOldID: string(row.AuthorID), GuestName: row.GuestName,
			SourceCreatedAt: row.CreatedAt, SourceUpdatedAt: row.UpdatedAt,
			Visible: true, Withdrawn: false,
			Interactions: FixtureInteractions{Views: row.ViewCount, Downloads: row.DownloadCount},
			Files:        targetFiles,
		}
		raw, digest, err := fixtureCanonical(&obj)
		if err != nil {
			return nil, err
		}
		entities = append(entities, SourceEntity{
			EntityType: FixtureEntityType, OldID: oldID, NewID: newID, Slug: row.Slug,
			ContentDigest: hex.EncodeToString(contentHasher.Sum(nil)),
			Desired:       raw, DesiredDigest: digest, Files: putFiles, TargetFiles: targetFiles,
			Metadata: map[string]any{"slug": row.Slug, "title": row.Title},
		})
	}
	return entities, nil
}

func (p *Package) validateSkipped() {
	m := &p.Manifest
	if m.Skipped == nil {
		p.addReason("missing-skipped-block")
	} else {
		if m.Skipped.Demos == nil {
			p.addReason("missing-skipped-demos")
		}
		if m.Skipped.Filesystem == nil {
			p.addReason("missing-skipped-filesystem")
		}
		if m.Skipped.Tables == nil {
			p.addReason("missing-skipped-tables")
		}
		if m.Skipped.ByReason == nil {
			p.addReason("missing-skipped-by-reason")
		}
		for _, item := range m.Skipped.Filesystem {
			if strings.TrimSpace(item.Path) == "" || strings.TrimSpace(item.Reason) == "" {
				p.addReason("invalid-skipped-filesystem-entry")
				break
			}
		}
		for _, item := range m.Skipped.Tables {
			if strings.TrimSpace(item.Table) == "" || strings.TrimSpace(item.Reason) == "" {
				p.addReason("invalid-skipped-table-entry")
				break
			}
		}
		totalSkipped := len(m.Skipped.Filesystem) + len(m.Skipped.Demos) + len(m.Skipped.Tables)
		if m.Skipped.Items != totalSkipped {
			p.addReason("skipped-items-mismatch:%d!=%d", m.Skipped.Items, totalSkipped)
		}
		expectedByReason := map[string]int{}
		for _, item := range m.Skipped.Filesystem {
			expectedByReason[item.Reason]++
		}
		for _, item := range m.Skipped.Tables {
			expectedByReason[item.Reason]++
		}
		for _, item := range m.Skipped.Demos {
			reason := item.Reason
			if reason == "" {
				reason = "excluded"
			}
			expectedByReason[reason]++
			p.excludedCounts[reason]++
			if item.ID != "" {
				if _, exists := p.excludedByID[string(item.ID)]; !exists {
					p.excludedByID[string(item.ID)] = reason
				}
			}
		}
		if m.Skipped.ByReason != nil {
			for reason, want := range expectedByReason {
				if m.Skipped.ByReason[reason] != want {
					p.addReason("skipped-by-reason-mismatch:%s", reason)
					break
				}
			}
			if len(m.Skipped.ByReason) != len(expectedByReason) {
				p.addReason("skipped-by-reason-keys-mismatch")
			}
		}
	}
}

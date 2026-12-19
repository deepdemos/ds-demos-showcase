package migration

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path"
	"path/filepath"
	"strings"
)

const legacyManifestFormat = "legacy-export-manifest/v1"

const legacyEmptySHA256 = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"

var legacyRequiredTables = []string{
	"demos", "prompts", "users", "models", "model_aliases", "demo_models",
	"tags", "demo_tags", "tasks", "demo_tasks",
}

type legacyManifest struct {
	Format           string                `json:"format"`
	Batch            string                `json:"batch"`
	CreatedAt        string                `json:"createdAt"`
	AllowlistVersion string                `json:"allowlistVersion"`
	Tables           []legacyManifestTable `json:"tables"`
}

type legacyManifestTable struct {
	Name        string `json:"name"`
	Rows        int64  `json:"rows"`
	Bytes       int64  `json:"bytes"`
	SHA256      string `json:"sha256"`
	ArchivePath string `json:"archivePath"`
}

// LoadLegacyPackage 只读加载 #841/#868 的 incoming/ 目录，校验清单声明的表摘要与
// 路径边界后解析 #843 需要的各表行。批次包属于外部输入：任一路径逃逸、符号链接/
// junction、摘要或行数不一致都拒绝，不做部分导入。
func LoadLegacyPackage(dir string) (*LegacyPackage, error) {
	if strings.TrimSpace(dir) == "" {
		return nil, errors.New("批次包目录不能为空")
	}
	abs, err := filepath.Abs(dir)
	if err != nil {
		return nil, fmt.Errorf("解析批次包目录失败: %w", err)
	}
	manifestPath, err := legacySafePath(abs, "manifest.json", false)
	if err != nil {
		return nil, fmt.Errorf("批次清单不可读: %w", err)
	}
	manifestRaw, err := os.ReadFile(manifestPath)
	if err != nil {
		return nil, fmt.Errorf("读取批次清单失败: %w", err)
	}
	var manifest legacyManifest
	if err := json.Unmarshal(manifestRaw, &manifest); err != nil {
		return nil, fmt.Errorf("批次清单不是合法 JSON: %w", err)
	}
	if manifest.Format != legacyManifestFormat {
		return nil, fmt.Errorf("不支持的清单格式 %q（需要 %s）", manifest.Format, legacyManifestFormat)
	}
	if strings.TrimSpace(manifest.Batch) == "" || strings.TrimSpace(manifest.AllowlistVersion) == "" {
		return nil, errors.New("批次清单缺少 batch 或 allowlistVersion")
	}
	byName := make(map[string]legacyManifestTable, len(manifest.Tables))
	for _, spec := range manifest.Tables {
		if _, dup := byName[spec.Name]; dup {
			return nil, fmt.Errorf("批次清单表 %s 重复", spec.Name)
		}
		byName[spec.Name] = spec
	}
	for _, name := range legacyRequiredTables {
		if _, ok := byName[name]; !ok {
			return nil, fmt.Errorf("批次清单缺少表 %s", name)
		}
	}

	pkg := &LegacyPackage{
		Dir:              abs,
		Batch:            manifest.Batch,
		AllowlistVersion: manifest.AllowlistVersion,
		ManifestSHA256:   legacyDigestBytes(manifestRaw),
	}
	if err := legacyDecodeTable(abs, byName["demos"], func(raw []byte) error {
		var r LegacyDemoRow
		if err := json.Unmarshal(raw, &r); err != nil {
			return err
		}
		pkg.Demos = append(pkg.Demos, r)
		return nil
	}); err != nil {
		return nil, fmt.Errorf("表 demos 解码失败: %w", err)
	}
	if err := legacyDecodeTable(abs, byName["models"], func(raw []byte) error {
		var r LegacyModelRow
		if err := json.Unmarshal(raw, &r); err != nil {
			return err
		}
		pkg.Models = append(pkg.Models, r)
		return nil
	}); err != nil {
		return nil, fmt.Errorf("表 models 解码失败: %w", err)
	}
	if err := legacyDecodeTable(abs, byName["model_aliases"], func(raw []byte) error {
		var r LegacyModelAliasRow
		if err := json.Unmarshal(raw, &r); err != nil {
			return err
		}
		pkg.ModelAliases = append(pkg.ModelAliases, r)
		return nil
	}); err != nil {
		return nil, fmt.Errorf("表 model_aliases 解码失败: %w", err)
	}
	if err := legacyDecodeTable(abs, byName["demo_models"], func(raw []byte) error {
		var r LegacyDemoModelRow
		if err := json.Unmarshal(raw, &r); err != nil {
			return err
		}
		pkg.DemoModels = append(pkg.DemoModels, r)
		return nil
	}); err != nil {
		return nil, fmt.Errorf("表 demo_models 解码失败: %w", err)
	}
	if err := legacyDecodeTable(abs, byName["tags"], func(raw []byte) error {
		var r LegacyTagRow
		if err := json.Unmarshal(raw, &r); err != nil {
			return err
		}
		pkg.Tags = append(pkg.Tags, r)
		return nil
	}); err != nil {
		return nil, fmt.Errorf("表 tags 解码失败: %w", err)
	}
	if err := legacyDecodeTable(abs, byName["demo_tags"], func(raw []byte) error {
		var r LegacyDemoTagRow
		if err := json.Unmarshal(raw, &r); err != nil {
			return err
		}
		pkg.DemoTags = append(pkg.DemoTags, r)
		return nil
	}); err != nil {
		return nil, fmt.Errorf("表 demo_tags 解码失败: %w", err)
	}
	if err := legacyDecodeTable(abs, byName["tasks"], func(raw []byte) error {
		var r LegacyTaskRow
		if err := json.Unmarshal(raw, &r); err != nil {
			return err
		}
		pkg.Tasks = append(pkg.Tasks, r)
		return nil
	}); err != nil {
		return nil, fmt.Errorf("表 tasks 解码失败: %w", err)
	}
	if err := legacyDecodeTable(abs, byName["demo_tasks"], func(raw []byte) error {
		var r LegacyDemoTaskRow
		if err := json.Unmarshal(raw, &r); err != nil {
			return err
		}
		pkg.DemoTasks = append(pkg.DemoTasks, r)
		return nil
	}); err != nil {
		return nil, fmt.Errorf("表 demo_tasks 解码失败: %w", err)
	}
	// prompts / users 在 #843 不做映射，仍完成清单摘要校验以免绕过完整性检查。
	for _, name := range []string{"prompts", "users"} {
		if err := legacyVerifyTable(abs, byName[name]); err != nil {
			return nil, fmt.Errorf("表 %s 校验失败: %w", name, err)
		}
	}
	return pkg, nil
}

func legacyDecodeTable(root string, spec legacyManifestTable, fn func([]byte) error) error {
	rows, err := legacyReadRows(root, spec)
	if err != nil {
		return err
	}
	for i, raw := range rows {
		if err := fn(raw); err != nil {
			return fmt.Errorf("第 %d 行解码失败: %w", i+1, err)
		}
	}
	return nil
}

func legacyVerifyTable(root string, spec legacyManifestTable) error {
	_, err := legacyReadRows(root, spec)
	return err
}

func legacyReadRows(root string, spec legacyManifestTable) ([][]byte, error) {
	if spec.Rows < 0 || spec.Bytes < 0 {
		return nil, errors.New("rows/bytes 为负")
	}
	wantPath := path.Join("data", spec.Name+".jsonl")
	if spec.Rows == 0 {
		if spec.Bytes != 0 {
			return nil, errors.New("0 行表 bytes 必须为 0")
		}
		if spec.ArchivePath != "" && spec.ArchivePath != wantPath {
			return nil, fmt.Errorf("archivePath 非法: %q", spec.ArchivePath)
		}
		if spec.SHA256 != "" && spec.SHA256 != legacyEmptySHA256 {
			return nil, errors.New("0 行表 sha256 应为空文件摘要")
		}
		return nil, nil
	}
	if spec.ArchivePath != wantPath {
		return nil, fmt.Errorf("archivePath 应为 %s，实际 %q", wantPath, spec.ArchivePath)
	}
	full, err := legacySafePath(root, spec.ArchivePath, true)
	if err != nil {
		return nil, err
	}
	info, err := os.Lstat(full)
	if err != nil {
		return nil, fmt.Errorf("数据文件缺失: %w", err)
	}
	if !info.Mode().IsRegular() || info.Size() != spec.Bytes {
		return nil, fmt.Errorf("数据文件不是普通文件或大小不一致（manifest=%d，实际=%d）", spec.Bytes, info.Size())
	}
	raw, err := os.ReadFile(full)
	if err != nil {
		return nil, err
	}
	if legacyDigestBytes(raw) != spec.SHA256 {
		return nil, errors.New("数据文件 sha256 与清单不一致")
	}
	lines := strings.Split(strings.ReplaceAll(string(raw), "\r\n", "\n"), "\n")
	rows := make([][]byte, 0, spec.Rows)
	for _, line := range lines {
		trimmed := strings.TrimSpace(line)
		if trimmed == "" {
			continue
		}
		if !json.Valid([]byte(trimmed)) || strings.TrimSpace(trimmed)[0] != '{' {
			return nil, errors.New("数据行不是合法 JSON 对象")
		}
		rows = append(rows, []byte(trimmed))
	}
	if hex.EncodeToString(legacySHA256(raw)) != spec.SHA256 {
		return nil, errors.New("数据文件摘要不一致")
	}
	if int64(len(rows)) != spec.Rows {
		return nil, fmt.Errorf("行数不一致（manifest=%d，实际=%d）", spec.Rows, len(rows))
	}
	return rows, nil
}

func legacySHA256(data []byte) []byte {
	sum := sha256.Sum256(data)
	return sum[:]
}

// legacySafePath 解析包内相对路径：拒绝绝对路径、反斜杠、NUL、空段与 ..，
// 逐段 Lstat 拒绝符号链接/junction，并核对真实路径仍在包根内。
func legacySafePath(root, rel string, wantFile bool) (string, error) {
	if rel == "" || strings.ContainsAny(rel, "\\\x00") || strings.HasPrefix(rel, "/") || path.IsAbs(rel) {
		return "", fmt.Errorf("非法包内路径 %q", rel)
	}
	for _, seg := range strings.Split(rel, "/") {
		if seg == "" || seg == "." || seg == ".." {
			return "", fmt.Errorf("非法包内路径段 %q", rel)
		}
	}
	rootAbs, err := filepath.Abs(root)
	if err != nil {
		return "", err
	}
	rootReal, err := filepath.EvalSymlinks(rootAbs)
	if err != nil {
		return "", fmt.Errorf("批次包根不可解析: %w", err)
	}
	cur := rootAbs
	parts := strings.Split(rel, "/")
	for i, seg := range parts {
		cur = filepath.Join(cur, seg)
		info, statErr := os.Lstat(cur)
		if statErr != nil {
			if errors.Is(statErr, os.ErrNotExist) {
				return "", fmt.Errorf("包内文件不存在: %s", rel)
			}
			return "", fmt.Errorf("检查包内路径失败: %w", statErr)
		}
		if info.Mode()&os.ModeSymlink != 0 {
			return "", fmt.Errorf("包内路径包含符号链接/junction: %s", rel)
		}
		if i < len(parts)-1 && !info.IsDir() {
			return "", fmt.Errorf("包内路径中间段不是目录: %s", rel)
		}
		real, evalErr := filepath.EvalSymlinks(cur)
		if evalErr != nil {
			return "", evalErr
		}
		back, relErr := filepath.Rel(rootReal, real)
		if relErr != nil || back == ".." || strings.HasPrefix(back, ".."+string(os.PathSeparator)) {
			return "", fmt.Errorf("包内路径越过包根: %s", rel)
		}
	}
	info, err := os.Lstat(cur)
	if err != nil {
		return "", err
	}
	if wantFile && !info.Mode().IsRegular() {
		return "", fmt.Errorf("包内目标不是普通文件: %s", rel)
	}
	return cur, nil
}

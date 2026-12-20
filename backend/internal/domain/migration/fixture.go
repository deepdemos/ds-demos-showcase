package migration

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"hash"
	"io"
	"os"
	"path"
	"path/filepath"
	"sort"
	"strings"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/platform/storage"
)

// FixtureInteractions 模拟目标互动基线（浏览量/下载量）。导入/重试是「替换为源基线」而不是累加，
// 用于验收「同一输入不重复累计互动数据」；真实互动迁移由 #846 适配器复用账本。
type FixtureInteractions struct {
	Views     int64 `json:"views"`
	Downloads int64 `json:"downloads"`
}

// FixtureObject 是 fixture 适配器写的合成目标对象；只落在 STORAGE_ROOT/migration-fixture/ 下，
// 不写 demos/accounts 等真实业务表。
type FixtureObject struct {
	ID              string              `json:"id"`
	Slug            string              `json:"slug"`
	Title           string              `json:"title"`
	Description     string              `json:"description,omitempty"`
	DemoType        string              `json:"demoType,omitempty"`
	ExternalURL     string              `json:"externalUrl,omitempty"`
	SingleFile      string              `json:"singleFile,omitempty"`
	Prompt          string              `json:"prompt,omitempty"`
	VideoURL        string              `json:"videoUrl,omitempty"`
	ModelHint       string              `json:"modelHint,omitempty"`
	GenRounds       int64               `json:"genRounds,omitempty"`
	GenMinutes      int64               `json:"genMinutes,omitempty"`
	AuthorOldID     string              `json:"authorOldId,omitempty"`
	GuestName       string              `json:"guestName,omitempty"`
	SourceCreatedAt string              `json:"sourceCreatedAt,omitempty"`
	SourceUpdatedAt string              `json:"sourceUpdatedAt,omitempty"`
	Visible         bool                `json:"visible"`
	Withdrawn       bool                `json:"withdrawn"`
	WithdrawReason  string              `json:"withdrawReason,omitempty"`
	Interactions    FixtureInteractions `json:"interactions"`
	Files           []TargetFile        `json:"files"`
}

func isSafeSegment(s string) bool {
	if s == "" || s == "." || s == ".." {
		return false
	}
	for _, r := range s {
		if !((r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') || r == '_' || r == '-' || r == '.') {
			return false
		}
	}
	return true
}

func normalizeFixtureObject(obj *FixtureObject) {
	if obj.Files == nil {
		obj.Files = []TargetFile{}
	}
	sort.Slice(obj.Files, func(i, j int) bool {
		if obj.Files[i].Path != obj.Files[j].Path {
			return obj.Files[i].Path < obj.Files[j].Path
		}
		return obj.Files[i].StoragePath < obj.Files[j].StoragePath
	})
}

func fixtureCanonical(obj *FixtureObject) ([]byte, string, error) {
	copyObj := *obj
	normalizeFixtureObject(&copyObj)
	raw, err := json.Marshal(copyObj)
	if err != nil {
		return nil, "", err
	}
	return raw, sha256Hex(raw), nil
}

// FixtureAdapter 实现 Adapter：对象存 STORAGE_ROOT/migration-fixture/<entityType>/objects/<id>.json，
// 共享文件按内容寻址存 STORAGE_ROOT/migration-fixture/files/<sha256>（经 storage.Local 原子写入）。
type FixtureAdapter struct {
	root    string
	storage *storage.Local
}

// NewFixtureAdapter 创建只读/写入均可的 fixture 适配器；写入时才会创建存储根目录。
func NewFixtureAdapter(storageRoot string) (*FixtureAdapter, error) {
	if strings.TrimSpace(storageRoot) == "" {
		return nil, errors.New("fixture 适配器需要 STORAGE_ROOT")
	}
	abs, err := filepath.Abs(storageRoot)
	if err != nil {
		return nil, fmt.Errorf("解析存储根失败: %w", err)
	}
	return &FixtureAdapter{root: abs}, nil
}

func (a *FixtureAdapter) Name() string { return FixtureAdapterName }

func (a *FixtureAdapter) Handles(entityType string) bool { return entityType == FixtureEntityType }

func (a *FixtureAdapter) localForWrite() (*storage.Local, error) {
	if a.storage != nil {
		return a.storage, nil
	}
	local, err := storage.NewLocal(a.root)
	if err != nil {
		return nil, err
	}
	a.storage = local
	return local, nil
}

func (a *FixtureAdapter) objectKey(entityType, newID string) (string, error) {
	if !isSafeSegment(entityType) || !isSafeSegment(newID) {
		return "", fmt.Errorf("非法 fixture 对象标识 %q/%q", entityType, newID)
	}
	return path.Join(FixtureRootPrefix, entityType, "objects", newID+".json"), nil
}

func (a *FixtureAdapter) objectFullPath(entityType, newID string) (string, error) {
	if !isSafeSegment(entityType) || !isSafeSegment(newID) {
		return "", fmt.Errorf("非法 fixture 对象标识 %q/%q", entityType, newID)
	}
	return filepath.Join(a.root, FixtureRootPrefix, entityType, "objects", newID+".json"), nil
}

func (a *FixtureAdapter) objectFromRaw(entityType, newID string, raw []byte) (TargetObject, error) {
	var obj FixtureObject
	if err := json.Unmarshal(raw, &obj); err != nil {
		return TargetObject{}, fmt.Errorf("fixture 对象 %s 不是合法 JSON: %w", newID, err)
	}
	if obj.ID != "" && obj.ID != newID {
		return TargetObject{}, fmt.Errorf("fixture 对象 ID 与文件不一致: %s != %s", obj.ID, newID)
	}
	canonical, digest, err := fixtureCanonical(&obj)
	if err != nil {
		return TargetObject{}, err
	}
	return TargetObject{
		EntityType: entityType,
		NewID:      newID,
		Slug:       obj.Slug,
		Digest:     digest,
		Visible:    obj.Visible && !obj.Withdrawn,
		Raw:        canonical,
		Files:      append([]TargetFile(nil), obj.Files...),
	}, nil
}

func (a *FixtureAdapter) Read(_ context.Context, entityType, newID string) (TargetObject, error) {
	full, err := a.objectFullPath(entityType, newID)
	if err != nil {
		return TargetObject{}, err
	}
	raw, err := os.ReadFile(full)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return TargetObject{}, ErrTargetObjectNotFound
		}
		return TargetObject{}, err
	}
	return a.objectFromRaw(entityType, newID, raw)
}

func (a *FixtureAdapter) FindBySlug(_ context.Context, entityType, slug string) (string, bool, error) {
	if !isSafeSegment(entityType) {
		return "", false, fmt.Errorf("非法实体类型 %q", entityType)
	}
	dir := filepath.Join(a.root, FixtureRootPrefix, entityType, "objects")
	entries, err := os.ReadDir(dir)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return "", false, nil
		}
		return "", false, err
	}
	for _, entry := range entries {
		if entry.IsDir() || !strings.HasSuffix(entry.Name(), ".json") {
			continue
		}
		newID := strings.TrimSuffix(entry.Name(), ".json")
		obj, err := a.Read(context.Background(), entityType, newID)
		if err != nil {
			return "", false, fmt.Errorf("读取既有 fixture 对象 %s 失败: %w", newID, err)
		}
		if obj.Slug == slug && slug != "" {
			return newID, true, nil
		}
	}
	return "", false, nil
}

func fixtureFileKey(sha256 string) (string, error) {
	if !isValidSHA256(sha256) {
		return "", fmt.Errorf("非法文件摘要 %q", sha256)
	}
	return path.Join(FixtureRootPrefix, "files", sha256), nil
}

func (a *FixtureAdapter) fileFullPath(storagePath string) (string, error) {
	if !strings.HasPrefix(storagePath, FixtureRootPrefix+"/") || strings.ContainsAny(storagePath, "\\:\x00") || strings.HasPrefix(storagePath, "/") {
		return "", fmt.Errorf("非法 fixture 存储路径 %q", storagePath)
	}
	for _, seg := range strings.Split(storagePath, "/") {
		if seg == "" || seg == "." || seg == ".." {
			return "", fmt.Errorf("非法 fixture 存储路径 %q", storagePath)
		}
	}
	full := filepath.Join(a.root, filepath.FromSlash(storagePath))
	rel, err := filepath.Rel(a.root, full)
	if err != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(os.PathSeparator)) {
		return "", fmt.Errorf("fixture 存储路径越界 %q", storagePath)
	}
	return full, nil
}

func (a *FixtureAdapter) copyFile(ctx context.Context, pf PutFile) error {
	if pf.StoragePath == "" {
		key, err := fixtureFileKey(pf.SHA256)
		if err != nil {
			return err
		}
		pf.StoragePath = key
	}
	full, err := a.fileFullPath(pf.StoragePath)
	if err != nil {
		return err
	}
	if info, err := os.Stat(full); err == nil {
		if info.Mode().IsRegular() && info.Size() == pf.Size {
			size, sha, err := streamFileSHA256(full)
			if err == nil && size == pf.Size && sha == pf.SHA256 {
				return nil
			}
		}
		return fmt.Errorf("共享文件已存在但内容不符: %s", pf.StoragePath)
	} else if !errors.Is(err, os.ErrNotExist) {
		return err
	}
	local, err := a.localForWrite()
	if err != nil {
		return err
	}
	src, err := os.Open(pf.SourcePath)
	if err != nil {
		return fmt.Errorf("打开来源文件失败: %w", err)
	}
	defer src.Close()
	// 摘要与长度在流式读取到 EOF 时先校验；不一致时返回错误让 Local.Put 放弃 rename 并清理临时文件，
	// 避免坏内容以「期望 sha256」的路径落进内容寻址存储并阻断后续重试。
	reader := &verifyingFileReader{r: src, h: sha256.New(), expectedSize: pf.Size, expectedSHA: pf.SHA256, path: pf.Path}
	if err := local.Put(ctx, pf.StoragePath, reader, pf.Size, "application/octet-stream"); err != nil {
		return err
	}
	return nil
}

type verifyingFileReader struct {
	r            io.Reader
	h            hash.Hash
	read         int64
	expectedSize int64
	expectedSHA  string
	path         string
	checked      bool
}

func (v *verifyingFileReader) Read(p []byte) (int, error) {
	n, err := v.r.Read(p)
	if n > 0 {
		v.read += int64(n)
		_, _ = v.h.Write(p[:n])
	}
	if errors.Is(err, io.EOF) && !v.checked {
		v.checked = true
		if v.read != v.expectedSize || hex.EncodeToString(v.h.Sum(nil)) != v.expectedSHA {
			return n, fmt.Errorf("来源文件在复制期间变化或摘要不一致: %s", v.path)
		}
	}
	return n, err
}

func (a *FixtureAdapter) Write(ctx context.Context, req TargetWrite) (TargetObject, error) {
	key, err := a.objectKey(req.EntityType, req.NewID)
	if err != nil {
		return TargetObject{}, err
	}
	raw, digest, err := fixtureCanonicalFromRaw(req.Desired)
	if err != nil {
		return TargetObject{}, err
	}
	if req.DesiredDigest != "" && digest != req.DesiredDigest {
		return TargetObject{}, fmt.Errorf("期望目标摘要不一致: %s != %s", req.DesiredDigest, digest)
	}
	var obj FixtureObject
	if err := json.Unmarshal(raw, &obj); err != nil {
		return TargetObject{}, err
	}
	if obj.ID != req.NewID || obj.Slug != req.Slug {
		return TargetObject{}, fmt.Errorf("fixture 对象 ID/slug 与请求不一致: %s/%s", obj.ID, obj.Slug)
	}
	for _, pf := range req.Files {
		if err := a.copyFile(ctx, pf); err != nil {
			return TargetObject{}, err
		}
	}
	local, err := a.localForWrite()
	if err != nil {
		return TargetObject{}, err
	}
	if err := local.Put(ctx, key, bytes.NewReader(raw), int64(len(raw)), "application/json"); err != nil {
		return TargetObject{}, err
	}
	return TargetObject{
		EntityType: req.EntityType,
		NewID:      req.NewID,
		Slug:       obj.Slug,
		Digest:     digest,
		Visible:    obj.Visible && !obj.Withdrawn,
		Raw:        raw,
		Files:      append([]TargetFile(nil), obj.Files...),
	}, nil
}

func fixtureCanonicalFromRaw(raw []byte) ([]byte, string, error) {
	var obj FixtureObject
	if err := json.Unmarshal(raw, &obj); err != nil {
		return nil, "", fmt.Errorf("fixture 目标负载不是合法 JSON: %w", err)
	}
	return fixtureCanonical(&obj)
}

func (a *FixtureAdapter) Withdraw(ctx context.Context, req TargetWithdraw) (TargetObject, error) {
	current, err := a.Read(ctx, req.EntityType, req.NewID)
	if err != nil {
		return TargetObject{}, err
	}
	var obj FixtureObject
	if err := json.Unmarshal(current.Raw, &obj); err != nil {
		return TargetObject{}, err
	}
	obj.Visible = false
	obj.Withdrawn = true
	obj.WithdrawReason = req.Reason
	raw, digest, err := fixtureCanonical(&obj)
	if err != nil {
		return TargetObject{}, err
	}
	key, err := a.objectKey(req.EntityType, req.NewID)
	if err != nil {
		return TargetObject{}, err
	}
	local, err := a.localForWrite()
	if err != nil {
		return TargetObject{}, err
	}
	if err := local.Put(ctx, key, bytes.NewReader(raw), int64(len(raw)), "application/json"); err != nil {
		return TargetObject{}, err
	}
	return TargetObject{
		EntityType: req.EntityType,
		NewID:      req.NewID,
		Slug:       obj.Slug,
		Digest:     digest,
		Visible:    false,
		Raw:        raw,
		Files:      append([]TargetFile(nil), obj.Files...),
	}, nil
}

func (a *FixtureAdapter) Restore(ctx context.Context, req TargetRestore) (TargetObject, error) {
	raw, digest, err := fixtureCanonicalFromRaw(req.Before)
	if err != nil {
		return TargetObject{}, err
	}
	if req.ExpectedDigest != "" && digest != req.ExpectedDigest {
		return TargetObject{}, fmt.Errorf("恢复目标摘要不一致: %s != %s", req.ExpectedDigest, digest)
	}
	var obj FixtureObject
	if err := json.Unmarshal(raw, &obj); err != nil {
		return TargetObject{}, err
	}
	if obj.ID != req.NewID {
		return TargetObject{}, fmt.Errorf("恢复对象 ID 不一致: %s != %s", obj.ID, req.NewID)
	}
	for _, f := range obj.Files {
		if err := a.VerifyFile(ctx, f.StoragePath, f.SHA256, f.Size); err != nil {
			return TargetObject{}, fmt.Errorf("恢复所需共享文件缺失或损坏 %s: %w", f.StoragePath, err)
		}
	}
	key, err := a.objectKey(req.EntityType, req.NewID)
	if err != nil {
		return TargetObject{}, err
	}
	local, err := a.localForWrite()
	if err != nil {
		return TargetObject{}, err
	}
	if err := local.Put(ctx, key, bytes.NewReader(raw), int64(len(raw)), "application/json"); err != nil {
		return TargetObject{}, err
	}
	return TargetObject{
		EntityType: req.EntityType,
		NewID:      req.NewID,
		Slug:       obj.Slug,
		Digest:     digest,
		Visible:    obj.Visible && !obj.Withdrawn,
		Raw:        raw,
		Files:      append([]TargetFile(nil), obj.Files...),
	}, nil
}

func (a *FixtureAdapter) Remove(ctx context.Context, entityType, newID string) error {
	key, err := a.objectKey(entityType, newID)
	if err != nil {
		return err
	}
	local, err := a.localForWrite()
	if err != nil {
		return err
	}
	return local.Delete(ctx, key)
}

func (a *FixtureAdapter) VerifyFile(_ context.Context, storagePath, sha256 string, size int64) error {
	full, err := a.fileFullPath(storagePath)
	if err != nil {
		return err
	}
	info, err := os.Lstat(full)
	if err != nil || !info.Mode().IsRegular() {
		return fmt.Errorf("共享文件不存在或不是普通文件: %s", storagePath)
	}
	gotSize, gotSHA, err := streamFileSHA256(full)
	if err != nil {
		return err
	}
	if gotSize != size || gotSHA != sha256 {
		return fmt.Errorf("共享文件摘要不一致: %s", storagePath)
	}
	return nil
}

func (a *FixtureAdapter) DeleteFile(_ context.Context, storagePath, sha256 string) error {
	wantKey, err := fixtureFileKey(sha256)
	if err != nil {
		return err
	}
	if storagePath != wantKey {
		return fmt.Errorf("拒绝删除非 fixture 文件路径: %s", storagePath)
	}
	full, err := a.fileFullPath(storagePath)
	if err != nil {
		return err
	}
	if err := os.Remove(full); err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	return nil
}

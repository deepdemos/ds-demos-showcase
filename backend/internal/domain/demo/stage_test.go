package demo

import (
	"archive/zip"
	"bytes"
	"context"
	"errors"
	"io"
	"io/fs"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/platform/storage"
)

// 单文件（html / svg）的类型只能从**客户端文件名**判断，不能从落盘路径判断。
//
// 线上落盘走 os.CreateTemp("", "demo-upload-*")，路径长这样：
//
//	C:\Users\…\Temp\demo-upload-3141592653
//
// 没有扩展名。曾经这里读的是 PackagePath，于是 filepath.Ext 恒为空串，
// 所有单文件投稿都撞到 default 分支返回「不支持的作品包类型」（HTTP 415）——
// 而 zip 走的是魔数嗅探，不受影响，所以集成测试一路绿。
func TestStageSingleFileTakesExtensionFromPackageName(t *testing.T) {
	dir := t.TempDir()
	pkgPath := filepath.Join(dir, "demo-upload-3141592653") // 故意不带扩展名
	if err := os.WriteFile(pkgPath, []byte(`<svg xmlns="http://www.w3.org/2000/svg"/>`), 0o600); err != nil {
		t.Fatal(err)
	}

	// 单文件分支不碰数据库与对象存储，传 nil 是安全的；只有 zip 分支会用到 limits。
	s := New(nil, nil, nil, storage.Limits{}, 1<<20, slog.New(slog.NewTextHandler(io.Discard, nil)))

	st, cleanup, err := s.stage(context.Background(), SubmitInput{
		PackagePath: pkgPath,
		PackageName: "作品.svg",
	})
	defer cleanup()
	if err != nil {
		t.Fatalf("stage 返回错误：%v（落盘路径没有扩展名不该影响类型判断）", err)
	}
	if st.singleFile != "svg" {
		t.Fatalf("singleFile = %q，想要 svg", st.singleFile)
	}
	if st.entryPath != "index.svg" {
		t.Fatalf("entryPath = %q，想要 index.svg", st.entryPath)
	}
	if len(st.files) != 1 || st.files[0] != "index.svg" {
		t.Fatalf("files = %v，想要 [index.svg]", st.files)
	}
}

// 拿不到扩展名时仍要拒绝，且是 ErrUnsupportedPackage（不是 500）。
func TestStageRejectsUnknownExtension(t *testing.T) {
	dir := t.TempDir()
	pkgPath := filepath.Join(dir, "demo-upload-2718281828")
	if err := os.WriteFile(pkgPath, []byte("#!/bin/sh\necho hi\n"), 0o600); err != nil {
		t.Fatal(err)
	}

	s := New(nil, nil, nil, storage.Limits{}, 1<<20, slog.New(slog.NewTextHandler(io.Discard, nil)))

	_, cleanup, err := s.stage(context.Background(), SubmitInput{
		PackagePath: pkgPath,
		PackageName: "run.sh",
	})
	defer cleanup()
	if !errors.Is(err, ErrUnsupportedPackage) {
		t.Fatalf("err = %v，想要 ErrUnsupportedPackage", err)
	}
}

// .htm 统一重命名成 .html，避免预览时 MIME 判断分叉。
func TestStageNormalizesHtmToHTML(t *testing.T) {
	dir := t.TempDir()
	pkgPath := filepath.Join(dir, "demo-upload-1618033988")
	if err := os.WriteFile(pkgPath, []byte("<!doctype html><p>hi</p>"), 0o600); err != nil {
		t.Fatal(err)
	}

	s := New(nil, nil, nil, storage.Limits{}, 1<<20, slog.New(slog.NewTextHandler(io.Discard, nil)))

	st, cleanup, err := s.stage(context.Background(), SubmitInput{
		PackagePath: pkgPath,
		PackageName: "page.htm",
	})
	defer cleanup()
	if err != nil {
		t.Fatalf("stage 返回错误：%v", err)
	}
	if st.singleFile != "html" || st.entryPath != "index.html" {
		t.Fatalf("singleFile=%q entryPath=%q，想要 html / index.html", st.singleFile, st.entryPath)
	}
}

type stageZipMember struct {
	name   string
	body   []byte
	dir    bool
	method uint16
}

func writeStageZip(t *testing.T, members []stageZipMember) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "bundle.zip")
	f, err := os.Create(path)
	if err != nil {
		t.Fatalf("创建 zip 文件: %v", err)
	}
	zw := zip.NewWriter(f)
	for _, m := range members {
		method := m.method
		if method == 0 {
			if m.dir {
				method = zip.Store
			} else {
				method = zip.Deflate
			}
		}
		h := &zip.FileHeader{Name: m.name, Method: method}
		if m.dir {
			h.SetMode(fs.ModeDir | 0o755)
		} else {
			h.SetMode(0o644)
		}
		w, err := zw.CreateHeader(h)
		if err != nil {
			t.Fatalf("创建成员 %q: %v", m.name, err)
		}
		if !m.dir && len(m.body) > 0 {
			if _, err := w.Write(m.body); err != nil {
				t.Fatalf("写入成员 %q: %v", m.name, err)
			}
		}
	}
	if err := zw.Close(); err != nil {
		t.Fatalf("关闭 zip: %v", err)
	}
	if err := f.Close(); err != nil {
		t.Fatalf("关闭 zip 文件: %v", err)
	}
	return path
}

// 用注入的小上限验证 stage 对成员数的判定（含目录项）、动态上限文案与清理。
// 10,000 条目的真实边界 ZIP 由 storage 包用默认上限覆盖，这里不重复解压万级文件。
func TestStageZipMemberLimitUsesInjectedLimit(t *testing.T) {
	lim := storage.DefaultLimits()
	lim.MaxMembers = 5
	s := New(nil, nil, nil, lim, 200<<20, slog.New(slog.NewTextHandler(io.Discard, nil)))

	// 5 个条目：入口 + 2 个文件 + 2 个目录项（其中 1 个目录下有嵌套文件）。
	okPath := writeStageZip(t, []stageZipMember{
		{name: "index.html", body: []byte("<!doctype html><p>ok</p>"), method: zip.Deflate},
		{name: "a.txt", body: []byte("a"), method: zip.Deflate},
		{name: "assets/", dir: true},
		{name: "assets/b.txt", body: []byte("b"), method: zip.Deflate},
		{name: "empty/", dir: true},
	})
	st, cleanup, err := s.stage(context.Background(), SubmitInput{
		PackagePath: okPath,
		PackageName: "bundle.zip",
	})
	if err != nil {
		cleanup()
		t.Fatalf("5 个条目正好等于上限 5 应通过暂存：%v", err)
	}
	if len(st.files) != 3 {
		cleanup()
		t.Fatalf("staged files = %d，想要 3（目录项跳过）", len(st.files))
	}
	if st.entryPath != "index.html" || st.manifest == "" || st.totalBytes == 0 {
		cleanup()
		t.Fatalf("暂存结果不完整：entry=%q manifest=%q totalBytes=%d", st.entryPath, st.manifest, st.totalBytes)
	}
	cleanup()
	if _, statErr := os.Stat(st.dir); !os.IsNotExist(statErr) {
		t.Fatalf("cleanup 后暂存目录应删除，stat=%v", statErr)
	}

	// 6 个条目（仍只有 4 个文件）必须按目录项计入后拒绝，提示用注入的上限。
	overPath := writeStageZip(t, []stageZipMember{
		{name: "index.html", body: []byte("<!doctype html><p>ok</p>"), method: zip.Deflate},
		{name: "a.txt", body: []byte("a"), method: zip.Deflate},
		{name: "assets/", dir: true},
		{name: "assets/b.txt", body: []byte("b"), method: zip.Deflate},
		{name: "empty/", dir: true},
		{name: "c.txt", body: []byte("c"), method: zip.Deflate},
	})
	st, cleanup, err = s.stage(context.Background(), SubmitInput{
		PackagePath: overPath,
		PackageName: "bundle.zip",
	})
	if !errors.Is(err, ErrBadPackage) {
		cleanup()
		t.Fatalf("6 个条目超过上限 5 应返回 ErrBadPackage，实际 %v", err)
	}
	if strings.Contains(err.Error(), "storage:") {
		cleanup()
		t.Fatalf("作者提示不应泄露 storage 前缀：%q", err.Error())
	}
	for _, want := range []string{"压缩包成员数超过上限", "最多 5 个", "目录项也计入"} {
		if !strings.Contains(err.Error(), want) {
			cleanup()
			t.Fatalf("作者提示应包含 %q，实际 %q", want, err.Error())
		}
	}
	cleanup()
	if _, statErr := os.Stat(st.dir); !os.IsNotExist(statErr) {
		t.Fatalf("超限拒绝后暂存目录应删除，stat=%v", statErr)
	}
}

// 损坏成员导致解压失败时，暂存目录（含已解出的文件）必须被清理，不留半成品。
func TestStageCorruptMemberCleansUp(t *testing.T) {
	marker := []byte("corrupt-stage-member-0123456789")
	path := writeStageZip(t, []stageZipMember{
		{name: "index.html", body: []byte("ok")},
		{name: "assets/keep.txt", body: []byte("already-written")},
		{name: "broken.bin", body: marker, method: zip.Store},
	})
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("读 zip: %v", err)
	}
	idx := bytes.Index(raw, marker)
	if idx < 0 || bytes.Count(raw, marker) != 1 {
		t.Fatal("测试标记在 zip 中应只出现一次")
	}
	raw[idx+len(marker)-1] ^= 0xff
	if err := os.WriteFile(path, raw, 0o600); err != nil {
		t.Fatalf("回写损坏 zip: %v", err)
	}

	s := New(nil, nil, nil, storage.DefaultLimits(), 200<<20, slog.New(slog.NewTextHandler(io.Discard, nil)))
	st, cleanup, err := s.stage(context.Background(), SubmitInput{
		PackagePath: path,
		PackageName: "bundle.zip",
	})
	if err == nil {
		cleanup()
		t.Fatal("损坏成员应导致暂存失败")
	}
	cleanup()
	if _, statErr := os.Stat(st.dir); !os.IsNotExist(statErr) {
		t.Fatalf("解压失败后暂存目录应删除，stat=%v", statErr)
	}
}

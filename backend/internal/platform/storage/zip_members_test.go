package storage

import (
	"archive/zip"
	"bytes"
	"context"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

// realMember 是写到真实磁盘 ZIP 里的一个条目（不是内存里拼的假 zip.Reader）。
// 旧站迁移的边界用例必须用真实包，才覆盖得到中央目录、目录项与损坏成员的读取路径。
type realMember struct {
	name   string
	body   []byte
	dir    bool
	method uint16
}

func writeRealZip(t testing.TB, members []realMember) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "archive.zip")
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

// boundaryMembers 造 total 个中央目录条目：根 index.html、每 5 个条目一个目录项、
// 其余是嵌套路径下的多份小文件。返回条目总数、普通文件数与目录项数。
func boundaryMembers(total int) (members []realMember, files, dirs int) {
	if total < 1 {
		return nil, 0, 0
	}
	members = make([]realMember, 0, total)
	members = append(members, realMember{name: "index.html", body: []byte("<!doctype html><p>ok</p>")})
	for i := 0; len(members) < total; i++ {
		if i%5 == 4 {
			name := fmt.Sprintf("assets/dir-%05d/", i)
			members = append(members, realMember{name: name, dir: true})
			dirs++
			continue
		}
		dir := i / 10
		name := fmt.Sprintf("assets/dir-%05d/nested/f-%05d.txt", dir, i)
		body := []byte(fmt.Sprintf("file-%06d-0123456789abcdef", i))
		members = append(members, realMember{name: name, body: body})
	}
	return members, total - dirs, dirs
}

func countExtracted(t *testing.T, root string) int {
	t.Helper()
	n := 0
	err := filepath.WalkDir(root, func(_ string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if !d.IsDir() {
			n++
		}
		return nil
	})
	if err != nil {
		t.Fatalf("遍历解压目录: %v", err)
	}
	return n
}

func TestDefaultLimitsMatchRunbook(t *testing.T) {
	lim := DefaultLimits()
	if lim.MaxMembers != 10000 {
		t.Fatalf("MaxMembers = %d，想要 10000（#834 迁移裁决）", lim.MaxMembers)
	}
	if lim.MaxUncompressed != 500<<20 {
		t.Fatalf("MaxUncompressed = %d，想要 500 MiB（不得随成员上限放宽）", lim.MaxUncompressed)
	}
	if lim.MaxRatio != 100 || lim.RatioMinBytes != 4<<20 {
		t.Fatalf("压缩比闸被改动：MaxRatio=%v RatioMinBytes=%d，想要 100 / 4 MiB", lim.MaxRatio, lim.RatioMinBytes)
	}
}

// 9,999 / 10,000 条目必须成功，10,001 必须按成员上限拒绝且不留目标目录。
// 每个包都是真实磁盘 ZIP，含目录项、嵌套路径与大量小文件。
func TestExtractZipDefaultMemberLimitBoundary(t *testing.T) {
	for _, total := range []int{9999, 10000, 10001} {
		t.Run(fmt.Sprintf("%d", total), func(t *testing.T) {
			members, wantFiles, wantDirs := boundaryMembers(total)
			if len(members) != total {
				t.Fatalf("构造条目数 = %d，想要 %d", len(members), total)
			}
			if wantDirs == 0 {
				t.Fatal("边界用例必须包含目录项")
			}
			path := writeRealZip(t, members)
			zr, err := zip.OpenReader(path)
			if err != nil {
				t.Fatalf("打开真实 zip: %v", err)
			}
			defer func() { _ = zr.Close() }()

			dst := filepath.Join(t.TempDir(), "out")
			stats, err := ExtractZip(context.Background(), &zr.Reader, dst, DefaultLimits())
			if total == 10001 {
				if !errors.Is(err, ErrTooManyMembers) {
					t.Fatalf("10,001 条目应返回 ErrTooManyMembers，实际 %v", err)
				}
				if _, statErr := os.Stat(dst); !os.IsNotExist(statErr) {
					t.Fatalf("超限拒绝后不应留下目标目录，stat=%v", statErr)
				}
				return
			}
			if err != nil {
				t.Fatalf("%d 条目不该被拒绝：%v", total, err)
			}
			if stats.Files != wantFiles {
				t.Fatalf("Files = %d，想要 %d（目录项 %d 个不算解压文件）", stats.Files, wantFiles, wantDirs)
			}
			if got := countExtracted(t, dst); got != wantFiles {
				t.Fatalf("解压目录里文件数 = %d，想要 %d", got, wantFiles)
			}
			got, err := os.ReadFile(filepath.Join(dst, "index.html"))
			if err != nil || string(got) != "<!doctype html><p>ok</p>" {
				t.Fatalf("入口文件内容不对：%q err=%v", got, err)
			}
			nested := filepath.Join(dst, "assets", "dir-00000", "nested", "f-00000.txt")
			if got, err := os.ReadFile(nested); err != nil || !strings.HasPrefix(string(got), "file-000000-") {
				t.Fatalf("嵌套小文件内容不对：%q err=%v", got, err)
			}
		})
	}
}

// 目录项计入成员上限：5 个条目里只有 3 个文件，上限 4 仍必须拒绝。
func TestExtractZipMemberLimitCountsDirectoryEntries(t *testing.T) {
	path := writeRealZip(t, []realMember{
		{name: "index.html", body: []byte("ok")},
		{name: "a.txt", body: []byte("a")},
		{name: "assets/", dir: true},
		{name: "assets/b.txt", body: []byte("b")},
		{name: "empty/", dir: true},
	})
	zr, err := zip.OpenReader(path)
	if err != nil {
		t.Fatalf("打开 zip: %v", err)
	}
	defer func() { _ = zr.Close() }()

	lim := DefaultLimits()
	lim.MaxMembers = 4
	dst := filepath.Join(t.TempDir(), "out")
	if _, err := ExtractZip(context.Background(), &zr.Reader, dst, lim); !errors.Is(err, ErrTooManyMembers) {
		t.Fatalf("5 个条目（含 2 个目录项）超过上限 4 应返回 ErrTooManyMembers，实际 %v", err)
	}
	if _, statErr := os.Stat(dst); !os.IsNotExist(statErr) {
		t.Fatalf("拒绝后目标目录应不存在，stat=%v", statErr)
	}

	lim.MaxMembers = 5
	dst = filepath.Join(t.TempDir(), "out")
	stats, err := ExtractZip(context.Background(), &zr.Reader, dst, lim)
	if err != nil {
		t.Fatalf("5 个条目正好等于上限 5 应成功：%v", err)
	}
	if stats.Files != 3 {
		t.Fatalf("Files = %d，想要 3（目录项跳过）", stats.Files)
	}
}

// 损坏成员在解出前面若干文件后失败，必须把半成品目录整个清掉。
func TestExtractZipCorruptMemberCleansUp(t *testing.T) {
	marker := []byte("corrupt-me-marker-0123456789")
	path := writeRealZip(t, []realMember{
		{name: "index.html", body: []byte("ok")},
		{name: "assets/keep.txt", body: []byte("already-written")},
		{name: "broken.bin", body: marker, method: zip.Store},
		{name: "after.txt", body: []byte("after")},
	})
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("读 zip: %v", err)
	}
	if bytes.Count(raw, marker) != 1 {
		t.Fatalf("测试标记应只出现一次，实际 %d 次", bytes.Count(raw, marker))
	}
	raw[bytes.Index(raw, marker)+len(marker)-1] ^= 0xff
	if err := os.WriteFile(path, raw, 0o600); err != nil {
		t.Fatalf("回写损坏 zip: %v", err)
	}
	zr, err := zip.OpenReader(path)
	if err != nil {
		t.Fatalf("中央目录应仍可读，实际 %v", err)
	}
	defer func() { _ = zr.Close() }()

	dst := filepath.Join(t.TempDir(), "out")
	if _, err := ExtractZip(context.Background(), &zr.Reader, dst, DefaultLimits()); err == nil {
		t.Fatal("损坏成员应导致解压失败")
	}
	if _, statErr := os.Stat(dst); !os.IsNotExist(statErr) {
		t.Fatalf("失败后必须清理已解出的半成品，stat=%v", statErr)
	}
}

func TestExtractZipCanceledBeforeStartCleansUp(t *testing.T) {
	members, _, _ := boundaryMembers(64)
	zr, err := zip.OpenReader(writeRealZip(t, members))
	if err != nil {
		t.Fatalf("打开 zip: %v", err)
	}
	defer func() { _ = zr.Close() }()

	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	dst := filepath.Join(t.TempDir(), "out")
	if _, err := ExtractZip(ctx, &zr.Reader, dst, DefaultLimits()); !errors.Is(err, context.Canceled) {
		t.Fatalf("已取消的 context 应返回 context.Canceled，实际 %v", err)
	}
	if _, statErr := os.Stat(dst); !os.IsNotExist(statErr) {
		t.Fatalf("取消后目标目录应被清理，stat=%v", statErr)
	}
}

// 解压一万条目途中取消：必须在条目之间尽快停下，并清理已解出的文件。
func TestExtractZipCancelMidwayCleansUp(t *testing.T) {
	members, _, _ := boundaryMembers(10000)
	members[len(members)-1] = realMember{name: "assets/tail.bin", body: bytes.Repeat([]byte("x"), 1<<20)}
	path := writeRealZip(t, members)
	zr, err := zip.OpenReader(path)
	if err != nil {
		t.Fatalf("打开 zip: %v", err)
	}
	defer func() { _ = zr.Close() }()

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	dst := filepath.Join(t.TempDir(), "out")
	done := make(chan error, 1)
	go func() {
		_, err := ExtractZip(ctx, &zr.Reader, dst, DefaultLimits())
		done <- err
	}()

	// 等第一个成员落盘再取消，模拟解压中途客户端断开。
	deadline := time.Now().Add(30 * time.Second)
	for {
		if _, err := os.Stat(filepath.Join(dst, "index.html")); err == nil {
			break
		}
		select {
		case err := <-done:
			t.Fatalf("解压在取消前就结束了：%v", err)
		default:
		}
		if time.Now().After(deadline) {
			t.Fatal("等待首个成员落盘超时")
		}
		time.Sleep(100 * time.Microsecond)
	}
	cancel()
	err = <-done
	if !errors.Is(err, context.Canceled) {
		t.Fatalf("中途取消应返回 context.Canceled，实际 %v", err)
	}
	if _, statErr := os.Stat(dst); !os.IsNotExist(statErr) {
		t.Fatalf("取消后必须清理半成品目录，stat=%v", statErr)
	}
}

// 并发解压各自独立判定上限：合法包成功、超限包拒绝，互不串账目且都清理干净。
func TestExtractZipConcurrentLimitsAreIsolated(t *testing.T) {
	validMembers, validFiles, _ := boundaryMembers(250)
	overMembers, _, _ := boundaryMembers(251)
	validPath := writeRealZip(t, validMembers)
	overPath := writeRealZip(t, overMembers)
	lim := DefaultLimits()
	lim.MaxMembers = 250

	base := t.TempDir()
	const workers = 6
	var wg sync.WaitGroup
	errs := make(chan error, workers)
	for i := 0; i < workers; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			path := validPath
			over := false
			if i%2 == 1 {
				path = overPath
				over = true
			}
			zr, err := zip.OpenReader(path)
			if err != nil {
				errs <- fmt.Errorf("worker %d 打开 zip: %w", i, err)
				return
			}
			defer func() { _ = zr.Close() }()
			dst := filepath.Join(base, fmt.Sprintf("out-%d", i))
			stats, err := ExtractZip(context.Background(), &zr.Reader, dst, lim)
			if over {
				if !errors.Is(err, ErrTooManyMembers) {
					errs <- fmt.Errorf("worker %d 超限包应被拒绝，实际 err=%v", i, err)
					return
				}
				if _, statErr := os.Stat(dst); !os.IsNotExist(statErr) {
					errs <- fmt.Errorf("worker %d 拒绝后仍有目标目录：%v", i, statErr)
				}
				return
			}
			if err != nil {
				errs <- fmt.Errorf("worker %d 合法包失败: %w", i, err)
				return
			}
			if stats.Files != validFiles {
				errs <- fmt.Errorf("worker %d Files=%d，想要 %d", i, stats.Files, validFiles)
			}
		}(i)
	}
	wg.Wait()
	close(errs)
	for err := range errs {
		t.Error(err)
	}
}

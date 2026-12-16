package demo

import (
	"archive/zip"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/platform/storage"
)

// submitMembersFixture 生成 total 个真实 ZIP 条目：根 index.html、每 5 条一个目录项、
// 其余为嵌套路径下的小文件。返回包路径与内容文件数（不含目录项与源包 source.zip）。
func submitMembersFixture(t *testing.T, total int) (path string, files int) {
	t.Helper()
	members := make([]stageZipMember, 0, total)
	members = append(members, stageZipMember{name: "index.html", body: []byte("<!doctype html><p>ok</p>"), method: zip.Deflate})
	for i := 0; len(members) < total; i++ {
		if i%5 == 4 {
			members = append(members, stageZipMember{name: fmt.Sprintf("assets/d-%05d/", i), dir: true})
			continue
		}
		members = append(members, stageZipMember{
			name:   fmt.Sprintf("assets/d-%05d/f-%05d.txt", i/10, i),
			body:   []byte(fmt.Sprintf("file-%06d-0123456789abcdef", i)),
			method: zip.Deflate,
		})
	}
	return writeStageZip(t, members), total - (total-1)/5
}

// 10,001 条目在真实投稿链路里按 ErrBadPackage 拒绝：沿用 422 映射，
// 提示不泄露 storage 内部文案，且不留下任何作品行。
func TestIntegrationSubmitZipOverMemberLimitLeavesNoRow(t *testing.T) {
	pool := testPool(t)
	s := testService(t, pool)
	author := mkAuthor(t, pool, "zip-over-limit")
	pkg, _ := submitMembersFixture(t, 10001)
	info, err := os.Stat(pkg)
	if err != nil {
		t.Fatalf("stat zip: %v", err)
	}

	_, err = s.Submit(context.Background(), SubmitInput{
		AuthorID:    author,
		Title:       "超过成员上限的包",
		DemoType:    "web",
		PackagePath: pkg,
		PackageName: "bundle.zip",
		PackageSize: info.Size(),
	})
	if !errors.Is(err, ErrBadPackage) {
		t.Fatalf("10,001 条目应返回 ErrBadPackage（→422），实际 %v", err)
	}
	if strings.Contains(err.Error(), "storage:") {
		t.Fatalf("作者提示不应泄露 storage 前缀：%q", err.Error())
	}
	for _, want := range []string{"压缩包成员数超过上限", "最多 10000 个", "目录项也计入"} {
		if !strings.Contains(err.Error(), want) {
			t.Fatalf("作者提示应包含 %q，实际 %q", want, err.Error())
		}
	}
	var n int
	if err := pool.QueryRow(context.Background(), `SELECT count(*) FROM demos WHERE author_id = $1`, author).Scan(&n); err != nil {
		t.Fatalf("查作品行失败: %v", err)
	}
	if n != 0 {
		t.Fatalf("超限提案不应留下作品行，实际 %d 条", n)
	}
}

// 完整投稿链路（解压 → 清单哈希 → 落库 → 8002 个 blob 上传 → 清单行）的隔离测量。
// 只在显式设置 ZIP_RESOURCE_EVIDENCE=1 且提供 TEST_DATABASE_URL 时运行，避免拖慢常规 CI：
//
//	ZIP_RESOURCE_EVIDENCE=1 go test ./internal/domain/demo -run TestIntegrationZipFullSubmitEvidence -v -count=1
func TestIntegrationZipFullSubmitEvidence(t *testing.T) {
	if os.Getenv("ZIP_RESOURCE_EVIDENCE") != "1" {
		t.Skip("设置 ZIP_RESOURCE_EVIDENCE=1 才运行完整投稿资源测量")
	}
	pool := testPool(t)
	s := testService(t, pool)
	author := mkAuthor(t, pool, "zip-full-evidence")
	pkg, wantFiles := submitMembersFixture(t, 10000)
	info, err := os.Stat(pkg)
	if err != nil {
		t.Fatalf("stat zip: %v", err)
	}

	runtime.GC()
	var before, after runtime.MemStats
	runtime.ReadMemStats(&before)
	start := time.Now()
	res, err := s.Submit(context.Background(), SubmitInput{
		AuthorID:    author,
		Title:       "一万条目投稿资源测量",
		DemoType:    "web",
		PackagePath: pkg,
		PackageName: "bundle.zip",
		PackageSize: info.Size(),
	})
	elapsed := time.Since(start)
	runtime.ReadMemStats(&after)
	if err != nil {
		t.Fatalf("10,000 条目投稿应成功：%v", err)
	}

	var manifestRows int
	if err := pool.QueryRow(context.Background(),
		`SELECT count(*) FROM demo_revision_files f
		   JOIN demo_revisions r ON r.id = f.revision_id
		   JOIN demos d ON d.id = r.demo_id
		  WHERE d.slug = $1`, res.Slug).Scan(&manifestRows); err != nil {
		t.Fatalf("查清单行数失败: %v", err)
	}
	if manifestRows != wantFiles+1 {
		t.Fatalf("清单行数 = %d，想要 %d（内容文件 + source.zip）", manifestRows, wantFiles+1)
	}

	local, ok := s.files.(*storage.Local)
	if !ok {
		t.Fatalf("测试存储应为 *storage.Local，实际 %T", s.files)
	}
	blobs := evidenceTree(t, filepath.Join(local.Root(), "blobs"))
	raw, err := json.Marshal(map[string]any{
		"members":            10000,
		"content_files":      wantFiles,
		"manifest_rows":      manifestRows,
		"zip_bytes":          info.Size(),
		"submit_ms":          roundEvidence(float64(elapsed) / float64(time.Millisecond)),
		"stored_blob_files":  blobs.Files,
		"stored_blob_dirs":   blobs.Dirs,
		"stored_blob_inodes": blobs.Files + blobs.Dirs,
		"stored_blob_bytes":  blobs.Bytes,
		"total_alloc_bytes":  after.TotalAlloc - before.TotalAlloc,
		"runtime_num_cpu":    runtime.NumCPU(),
	})
	if err != nil {
		t.Fatalf("序列化证据: %v", err)
	}
	t.Logf("ZIP_RESOURCE_EVIDENCE full_submit %s", raw)
}

type evidenceTreeStats struct {
	Files int
	Dirs  int
	Bytes int64
}

func evidenceTree(t *testing.T, root string) evidenceTreeStats {
	t.Helper()
	var out evidenceTreeStats
	err := filepath.WalkDir(root, func(_ string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() {
			out.Dirs++
			return nil
		}
		info, err := d.Info()
		if err != nil {
			return err
		}
		out.Files++
		out.Bytes += info.Size()
		return nil
	})
	if err != nil {
		t.Fatalf("遍历 %s: %v", root, err)
	}
	return out
}

func roundEvidence(v float64) float64 {
	return float64(int64(v*1000+0.5)) / 1000
}

package storage

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"runtime"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// 资源边界证据在隔离临时目录里一次性测量，不在常规 go test / CI 中执行
// （一万条目的磁盘写入在慢文件系统上很耗时）；命令：
//
//	ZIP_RESOURCE_EVIDENCE=1 go test ./internal/platform/storage -run TestZipResourceEvidence -v -count=1
//
// 测的是内存（Go 堆峰值与累计分配）、耗时、解压后磁盘字节与 inode（文件+目录数）、
// 取消之外的失败清理（损坏最后一个成员后整目录删除）以及 4 路并发解压的合计占用。
func TestZipResourceEvidence(t *testing.T) {
	if os.Getenv("ZIP_RESOURCE_EVIDENCE") != "1" {
		t.Skip("设置 ZIP_RESOURCE_EVIDENCE=1 才运行隔离环境资源测量")
	}

	// 1) 单个 10,000 条目包（含目录项、嵌套路径、多小文件）。
	members, wantFiles, wantDirs := boundaryMembers(10000)
	zipPath := writeRealZip(t, members)
	zipInfo, err := os.Stat(zipPath)
	if err != nil {
		t.Fatalf("stat zip: %v", err)
	}
	base := t.TempDir()
	dst := filepath.Join(base, "single")
	runtime.GC()
	var before, after runtime.MemStats
	runtime.ReadMemStats(&before)
	sampler := startHeapSampler()
	start := time.Now()
	zr, err := zip.OpenReader(zipPath)
	if err != nil {
		sampler.stop()
		t.Fatalf("open zip: %v", err)
	}
	openMs := float64(time.Since(start)) / float64(time.Millisecond)
	stats, err := ExtractZip(context.Background(), &zr.Reader, dst, DefaultLimits())
	_ = zr.Close()
	elapsed := time.Since(start)
	peak := sampler.stop()
	runtime.ReadMemStats(&after)
	if err != nil {
		t.Fatalf("extract: %v", err)
	}
	tree := statTree(t, dst)
	if tree.Files != wantFiles || tree.Dirs == 0 || stats.Files != wantFiles {
		t.Fatalf("解压结果不符：tree=%+v stats=%+v wantFiles=%d wantDirs=%d", tree, stats, wantFiles, wantDirs)
	}
	cleanupStart := time.Now()
	if err := os.RemoveAll(base); err != nil {
		t.Fatalf("清理单包目录: %v", err)
	}
	cleanupMs := float64(time.Since(cleanupStart)) / float64(time.Millisecond)
	logEvidence(t, "single", map[string]any{
		"members":              len(members),
		"files_extracted":      tree.Files,
		"dirs_extracted":       tree.Dirs,
		"inodes":               tree.Files + tree.Dirs,
		"extracted_bytes":      tree.Bytes,
		"zip_bytes":            zipInfo.Size(),
		"open_ms":              round3(openMs),
		"extract_ms":           round3(float64(elapsed) / float64(time.Millisecond)),
		"remove_all_ms":        round3(cleanupMs),
		"peak_go_heap_bytes":   peak,
		"total_alloc_bytes":    after.TotalAlloc - before.TotalAlloc,
		"heap_sys_bytes_after": after.HeapSys,
		"sys_bytes_after":      after.Sys,
	})

	// 2) 10,000 条目里最后一个成员损坏：失败后已解出的半成品目录必须不剩。
	corruptMembers, _, _ := boundaryMembers(9999)
	marker := []byte("corrupt-10k-member-0123456789")
	corruptMembers = append(corruptMembers, realMember{name: "zz-broken.bin", body: marker, method: zip.Store})
	corruptPath := writeRealZip(t, corruptMembers)
	raw, err := os.ReadFile(corruptPath)
	if err != nil {
		t.Fatalf("读损坏 zip: %v", err)
	}
	idx := bytes.Index(raw, marker)
	if idx < 0 || bytes.Count(raw, marker) != 1 {
		t.Fatal("测试标记在 zip 中应只出现一次")
	}
	raw[idx+len(marker)-1] ^= 0xff
	if err := os.WriteFile(corruptPath, raw, 0o600); err != nil {
		t.Fatalf("回写损坏 zip: %v", err)
	}
	zr2, err := zip.OpenReader(corruptPath)
	if err != nil {
		t.Fatalf("损坏包的中央目录应可读: %v", err)
	}
	failBase := t.TempDir()
	failDst := filepath.Join(failBase, "failed")
	runtime.GC()
	runtime.ReadMemStats(&before)
	sampler = startHeapSampler()
	start = time.Now()
	_, failErr := ExtractZip(context.Background(), &zr2.Reader, failDst, DefaultLimits())
	_ = zr2.Close()
	failElapsed := time.Since(start)
	failPeak := sampler.stop()
	runtime.ReadMemStats(&after)
	if failErr == nil {
		t.Fatalf("损坏成员应失败，实际 nil")
	}
	_, statErr := os.Stat(failDst)
	dstGone := errors.Is(statErr, fs.ErrNotExist)
	if !dstGone {
		t.Fatalf("失败后目标目录应被清理，stat=%v", statErr)
	}
	if err := os.RemoveAll(failBase); err != nil {
		t.Fatalf("清理失败场景目录: %v", err)
	}
	logEvidence(t, "corrupt_last_member_cleanup", map[string]any{
		"members":            len(corruptMembers),
		"failed_as_expected": true,
		"dst_removed":        dstGone,
		"elapsed_ms":         round3(float64(failElapsed) / float64(time.Millisecond)),
		"peak_go_heap_bytes": failPeak,
		"total_alloc_bytes":  after.TotalAlloc - before.TotalAlloc,
	})

	// 3) 4 路并发解压同一个 10,000 条目包（各自独立目标目录与 zip.Reader）。
	const workers = 4
	concBase := t.TempDir()
	runtime.GC()
	runtime.ReadMemStats(&before)
	sampler = startHeapSampler()
	start = time.Now()
	var wg sync.WaitGroup
	errs := make(chan error, workers)
	for i := 0; i < workers; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			zr, err := zip.OpenReader(zipPath)
			if err != nil {
				errs <- fmt.Errorf("worker %d open: %w", i, err)
				return
			}
			defer func() { _ = zr.Close() }()
			dst := filepath.Join(concBase, fmt.Sprintf("out-%d", i))
			if _, err := ExtractZip(context.Background(), &zr.Reader, dst, DefaultLimits()); err != nil {
				errs <- fmt.Errorf("worker %d extract: %w", i, err)
			}
		}(i)
	}
	wg.Wait()
	close(errs)
	concElapsed := time.Since(start)
	concPeak := sampler.stop()
	runtime.ReadMemStats(&after)
	for err := range errs {
		t.Fatalf("并发解压失败: %v", err)
	}
	var total treeStats
	for i := 0; i < workers; i++ {
		st := statTree(t, filepath.Join(concBase, fmt.Sprintf("out-%d", i)))
		total.Files += st.Files
		total.Dirs += st.Dirs
		total.Bytes += st.Bytes
	}
	cleanupStart = time.Now()
	if err := os.RemoveAll(concBase); err != nil {
		t.Fatalf("清理并发目录: %v", err)
	}
	concCleanupMs := float64(time.Since(cleanupStart)) / float64(time.Millisecond)
	logEvidence(t, "concurrent", map[string]any{
		"workers":             workers,
		"members_per_archive": len(members),
		"files_extracted":     total.Files,
		"dirs_extracted":      total.Dirs,
		"inodes":              total.Files + total.Dirs,
		"extracted_bytes":     total.Bytes,
		"wall_ms":             round3(float64(concElapsed) / float64(time.Millisecond)),
		"remove_all_ms":       round3(concCleanupMs),
		"peak_go_heap_bytes":  concPeak,
		"total_alloc_bytes":   after.TotalAlloc - before.TotalAlloc,
		"runtime_num_cpu":     runtime.NumCPU(),
	})
}

type treeStats struct {
	Files int
	Dirs  int
	Bytes int64
}

func statTree(t *testing.T, root string) treeStats {
	t.Helper()
	var out treeStats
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

type heapSampler struct {
	stopCh chan struct{}
	doneCh chan struct{}
	peak   atomic.Uint64
}

func startHeapSampler() *heapSampler {
	s := &heapSampler{stopCh: make(chan struct{}), doneCh: make(chan struct{})}
	go func() {
		defer close(s.doneCh)
		var ms runtime.MemStats
		ticker := time.NewTicker(2 * time.Millisecond)
		defer ticker.Stop()
		var peak uint64
		for {
			runtime.ReadMemStats(&ms)
			if ms.HeapAlloc > peak {
				peak = ms.HeapAlloc
				s.peak.Store(peak)
			}
			select {
			case <-s.stopCh:
				return
			case <-ticker.C:
			}
		}
	}()
	return s
}

func (s *heapSampler) stop() uint64 {
	close(s.stopCh)
	<-s.doneCh
	return s.peak.Load()
}

func round3(v float64) float64 {
	return float64(int64(v*1000+0.5)) / 1000
}

func logEvidence(t *testing.T, name string, fields map[string]any) {
	t.Helper()
	raw, err := json.Marshal(fields)
	if err != nil {
		t.Fatalf("序列化证据: %v", err)
	}
	t.Logf("ZIP_RESOURCE_EVIDENCE %s %s", name, raw)
}

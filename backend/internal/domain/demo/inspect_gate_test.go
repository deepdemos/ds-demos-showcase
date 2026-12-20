package demo

import (
	"archive/zip"
	"errors"
	"strings"
	"testing"
	"time"
)

func TestInspectGateFrequencyWindows(t *testing.T) {
	svc := &Service{inspectGate: newInspectGate()}
	now := time.Date(2026, 12, 19, 12, 0, 0, 0, time.UTC)
	svc.inspectGate.now = func() time.Time { return now }

	admit := func(t *testing.T) func() {
		t.Helper()
		release, retry, ok := svc.AcquireInspection(1)
		if !ok || retry != 0 || release == nil {
			t.Fatalf("应准入，实际 ok=%v retry=%v release非nil=%v", ok, retry, release != nil)
		}
		return release
	}
	reject := func(t *testing.T) time.Duration {
		t.Helper()
		release, retry, ok := svc.AcquireInspection(1)
		if ok || release != nil || retry <= 0 {
			t.Fatalf("应拒绝，实际 ok=%v retry=%v release非nil=%v", ok, retry, release != nil)
		}
		return retry
	}

	for i := 0; i < inspectRatePerMinute; i++ {
		release := admit(t)
		release()
		release() // release 幂等
	}
	if retry := reject(t); retry <= 0 || retry > time.Minute {
		t.Fatalf("分钟超限 retry=%v，想要 (0, 1m]", retry)
	}

	// 并发/频率拒绝不消耗配额：30s 时被拒不记账，61s 后旧 5 条过期即可再准入 5 条。
	now = now.Add(30 * time.Second)
	_ = reject(t)
	now = now.Add(31 * time.Second)
	for i := 0; i < inspectRatePerMinute; i++ {
		admit(t)()
	}
	now = now.Add(61 * time.Second)
	for i := 0; i < inspectRatePerMinute; i++ {
		admit(t)()
	}
	now = now.Add(61 * time.Second)
	for i := 0; i < inspectRatePerMinute; i++ {
		admit(t)()
	}
	// 等本分钟窗口过去，只剩小时窗口满（20 条）。
	now = now.Add(61 * time.Second)
	if retry := reject(t); retry <= time.Minute || retry > time.Hour {
		t.Fatalf("小时超限 retry=%v，想要 (1m, 1h]", retry)
	}

	// 超过一小时后旧记录被裁剪，可再次准入。
	now = now.Add(time.Hour)
	admit(t)()
}

func TestInspectGateConcurrencyIsolationAndRelease(t *testing.T) {
	svc := &Service{inspectGate: newInspectGate()}
	now := time.Date(2026, 12, 19, 12, 0, 0, 0, time.UTC)
	svc.inspectGate.now = func() time.Time { return now }

	releaseA, _, ok := svc.AcquireInspection(1)
	if !ok || releaseA == nil {
		t.Fatal("账号 1 首个检查应准入")
	}
	// 同账号并发名额 1：第二个立即忙（1 秒）且不占频率。
	if release, retry, ok := svc.AcquireInspection(1); ok || release != nil || retry != time.Second {
		t.Fatalf("同账号并发 = (release非nil=%v,retry=%v,ok=%v)，想要忙 1s", release != nil, retry, ok)
	}
	// 账号隔离：账号 1 占满时账号 2 照常准入。
	releaseB, retry, ok := svc.AcquireInspection(2)
	if !ok || releaseB == nil || retry != 0 {
		t.Fatalf("账号 2 应不受账号 1 影响，实际 ok=%v retry=%v", ok, retry)
	}
	releaseB()

	// 释放幂等；失败/取消后名额归还。
	releaseA()
	releaseA()
	releaseA2, _, ok := svc.AcquireInspection(1)
	if !ok || releaseA2 == nil {
		t.Fatal("释放后同账号应可再次准入")
	}

	// 全进程并发 4：已有账号 1 占 1 路，再占 3 个账号即满，第 5 个账号立即忙。
	held := []func(){releaseA2}
	for _, id := range []int64{10, 11, 12} {
		release, retry, ok := svc.AcquireInspection(id)
		if !ok || release == nil || retry != 0 {
			t.Fatalf("账号 %d 应准入（ok=%v retry=%v）", id, ok, retry)
		}
		held = append(held, release)
	}
	if release, retry, ok := svc.AcquireInspection(13); ok || release != nil || retry != time.Second {
		t.Fatalf("全进程并发满 = (release非nil=%v,retry=%v,ok=%v)，想要忙 1s", release != nil, retry, ok)
	}
	// 释放一路后账号 13 可准入；全部释放后收尾。
	held[0]()
	release13, _, ok := svc.AcquireInspection(13)
	if !ok || release13 == nil {
		t.Fatal("释放并发名额后账号 13 应准入")
	}
	for _, release := range append(held[1:], release13) {
		release()
	}
}

// ZIP 成员相对路径按归一化后的 Unicode 字符数计最长 500：500 字符放行，501 字符按
// ErrBadPackage（HTTP 422）拒绝且不截断；覆盖多字节字符，与契约 maxLength=500 对齐。
func TestInspectArchivePathLengthBoundary(t *testing.T) {
	seg := strings.Repeat("中", 80) // 80 字符 / 240 字节，单段不超文件系统上限
	rel500 := strings.Repeat(seg+"/", 6) + strings.Repeat("中", 14)
	if n := len([]rune(rel500)); n != 500 {
		t.Fatalf("构造的边界路径 = %d 字符，想要 500", n)
	}
	files := func(names ...string) []*zip.File {
		out := make([]*zip.File, 0, len(names))
		for _, name := range names {
			out = append(out, &zip.File{FileHeader: zip.FileHeader{Name: name}})
		}
		return out
	}
	if err := checkZipMemberPaths(files("./" + rel500)); err != nil {
		t.Fatalf("500 字符路径（含 ./ 前缀归一化后 500）应放行，实际 %v", err)
	}
	if err := checkZipMemberPaths(files(rel500 + "中")); !errors.Is(err, ErrBadPackage) {
		t.Fatalf("501 字符 Unicode 路径应返回 ErrBadPackage，实际 %v", err)
	}
	if err := checkZipMemberPaths(files(strings.Repeat("a", 501))); !errors.Is(err, ErrBadPackage) {
		t.Fatalf("501 字符单段路径应返回 ErrBadPackage，实际 %v", err)
	}
	if err := checkZipMemberPaths(files(".git/" + strings.Repeat("a", 600))); err != nil {
		t.Fatalf("隐藏文件仍按 storage 口径跳过，不应参与长度拒绝：%v", err)
	}
}

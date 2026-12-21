package httpapi

import (
	"archive/zip"
	"bytes"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"
)

// writeZipWithTotalSize 生成一个真实 ZIP，使整个 .zip 文件恰好为 target 字节（Store，无压缩）。
func writeZipWithTotalSize(t *testing.T, target int64) string {
	t.Helper()
	index := []byte("<!doctype html><p>package limit</p>")
	build := func(pad int) []byte {
		var buf bytes.Buffer
		zw := zip.NewWriter(&buf)
		h := &zip.FileHeader{Name: "index.html", Method: zip.Store}
		h.SetMode(0o644)
		w, err := zw.CreateHeader(h)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := w.Write(index); err != nil {
			t.Fatal(err)
		}
		h2 := &zip.FileHeader{Name: "assets/pad.bin", Method: zip.Store}
		h2.SetMode(0o644)
		w2, err := zw.CreateHeader(h2)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := w2.Write(bytes.Repeat([]byte{'p'}, pad)); err != nil {
			t.Fatal(err)
		}
		if err := zw.Close(); err != nil {
			t.Fatal(err)
		}
		return buf.Bytes()
	}
	one := int64(len(build(1)))
	pad := target - (one - 1)
	if pad < 1 {
		t.Fatalf("目标大小 %d 太小，无法构造 ZIP（基础开销 %d）", target, one-1)
	}
	raw := build(int(pad))
	if int64(len(raw)) != target {
		t.Fatalf("构造 ZIP 大小 = %d，想要 %d", len(raw), target)
	}
	path := filepath.Join(t.TempDir(), "bundle.zip")
	if err := os.WriteFile(path, raw, 0o600); err != nil {
		t.Fatalf("写测试 ZIP 失败: %v", err)
	}
	return path
}

// writeZipWithUncompressedSize 生成一个真实 ZIP，使累计解压字节恰好为 target（Deflate 重复内容，
// 包本身很小；target 低于 4 MiB 比值门槛，不会触发压缩比闸）。
func writeZipWithUncompressedSize(t *testing.T, target int64) string {
	t.Helper()
	index := []byte("<!doctype html><p>extract limit</p>")
	payload := target - int64(len(index))
	if payload < 0 {
		t.Fatalf("目标解压大小 %d 小于入口文件", target)
	}
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	h := &zip.FileHeader{Name: "index.html", Method: zip.Deflate}
	h.SetMode(0o644)
	w, err := zw.CreateHeader(h)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := w.Write(index); err != nil {
		t.Fatal(err)
	}
	h2 := &zip.FileHeader{Name: "assets/payload.bin", Method: zip.Deflate}
	h2.SetMode(0o644)
	w2, err := zw.CreateHeader(h2)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := w2.Write(bytes.Repeat([]byte{'a'}, int(payload))); err != nil {
		t.Fatal(err)
	}
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(t.TempDir(), "bundle.zip")
	if err := os.WriteFile(path, buf.Bytes(), 0o600); err != nil {
		t.Fatalf("写测试 ZIP 失败: %v", err)
	}
	return path
}

// pausableBody 先放行 pauseAt 字节，下一次 Read 时在 paused 上放行并等待 resume，
// 用来在请求已被处理器接手、但尚未读完请求体时确定性地暂停请求。
type pausableBody struct {
	data      []byte
	pos       int
	pauseAt   int
	paused    chan struct{}
	resume    chan struct{}
	pauseOnce sync.Once
}

func (r *pausableBody) Read(p []byte) (int, error) {
	if r.pos >= len(r.data) {
		return 0, io.EOF
	}
	if r.pos >= r.pauseAt {
		r.pauseOnce.Do(func() {
			close(r.paused)
			<-r.resume
		})
	}
	end := len(r.data)
	if r.pos < r.pauseAt && end > r.pauseAt {
		end = r.pauseAt
	}
	n := copy(p, r.data[r.pos:end])
	r.pos += n
	return n, nil
}

func (r *pausableBody) Close() error { return nil }

func newPausedMultipartZipRequest(t *testing.T, method, target, sid, title, pkgPath string) (*http.Request, *pausableBody) {
	t.Helper()
	raw, contentType := multipartZipBody(t, title, pkgPath)
	body := &pausableBody{
		data:    raw,
		pauseAt: 1,
		paused:  make(chan struct{}),
		resume:  make(chan struct{}),
	}
	req := httptest.NewRequest(method, target, body)
	req.Header.Set("Content-Type", contentType)
	req.AddCookie(&http.Cookie{Name: sessionCookie, Value: sid})
	return req, body
}

type pausedHTTPRequest struct {
	body *pausableBody
	done chan *httptest.ResponseRecorder
}

func startPausedRequest(t *testing.T, body *pausableBody, call func(*httptest.ResponseRecorder)) *pausedHTTPRequest {
	t.Helper()
	done := make(chan *httptest.ResponseRecorder, 1)
	go func() {
		rec := httptest.NewRecorder()
		call(rec)
		done <- rec
	}()
	select {
	case <-body.paused:
	case <-time.After(10 * time.Second):
		close(body.resume)
		t.Fatal("请求在暂停点前没有阻塞（处理器未按预期读取请求体）")
	}
	return &pausedHTTPRequest{body: body, done: done}
}

func (p *pausedHTTPRequest) resume(t *testing.T) *httptest.ResponseRecorder {
	t.Helper()
	close(p.body.resume)
	select {
	case rec := <-p.done:
		return rec
	case <-time.After(30 * time.Second):
		t.Fatal("恢复请求体后处理未完成")
		return nil
	}
}

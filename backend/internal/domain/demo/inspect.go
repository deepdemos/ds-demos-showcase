package demo

import (
	"archive/zip"
	"context"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
)

// MaxListedFiles 是提交前检查与作品详情返回安全文件清单时的展示上限。
//
// 完整成员数由 FileCount 另外给出，不因这个上限丢失；500 条足以覆盖绝大多数
// 作品包，又避免把上万条成员塞进单次详情响应。改它要同步契约里的 maxItems 与
// 运行手册 §7.12「作品文件清单陈列上限」。
const MaxListedFiles = 500

// InspectInput 是一次提交前包检查的输入（只需要上传包本身，不创建作品）。
type InspectInput struct {
	PackagePath string
	PackageName string
	PackageSize int64
}

// PackageFile 是安全文件清单的一项：只有路径 / 字节数 / MIME，不含哈希与存储 key。
type PackageFile struct {
	Path string
	Size int64
	Mime string
}

// PackageInspection 是提交前检查的结果；不创建草稿、不执行包内代码。
type PackageInspection struct {
	// Format 按包内容分类（zip:html / zip:godot / zip:download），与 classifyZip 同源。
	Format string
	// EntryPath 只在唯一且位于根目录的候选存在时非空；其余情况保持空串（响应里为 null）。
	EntryPath string
	// Candidates 是全部 index.html / index.htm 相对路径（排序、非 nil）。
	Candidates []string
	FileCount  int
	TotalBytes int64
	Files      []PackageFile
}

// InspectPackage 检查一个 ZIP 包：复用投稿同一套上传上限、解压安全校验与候选入口规则。
//
// 它只做与 stageWithLimits 相同的解压和成员收集，不落库、不写存储、不计算清单哈希、
// 不保留原始包；子目录或多候选只列出候选，不替作者确认，没有候选时也不生成入口路径。
func (s *Service) InspectPackage(ctx context.Context, in InspectInput, uploadLimits UploadLimits) (PackageInspection, error) {
	var out PackageInspection
	if strings.TrimSpace(in.PackagePath) == "" {
		return out, fmt.Errorf("%w: 缺少作品文件 package", ErrInvalidInput)
	}
	if uploadLimits.MaxPackageBytes > 0 && in.PackageSize > uploadLimits.MaxPackageBytes {
		return out, fmt.Errorf("%w（%d > %d 字节）", ErrPackageTooLarge, in.PackageSize, uploadLimits.MaxPackageBytes)
	}

	ctx, cancel := context.WithTimeout(ctx, submitTimeout)
	defer cancel()

	zr, zipErr := zip.OpenReader(in.PackagePath)
	if zipErr != nil {
		// 名为 .zip 的损坏包是 422；其他形态（单 HTML / 图片 / 非 ZIP 文件）是 415。
		if strings.EqualFold(filepath.Ext(in.PackageName), ".zip") {
			return out, fmt.Errorf("%w: 无法读取 ZIP 文件", ErrBadPackage)
		}
		return out, fmt.Errorf("%w: 只接受 ZIP 压缩包", ErrUnsupportedPackage)
	}
	defer func() { _ = zr.Close() }()

	dir, err := os.MkdirTemp("", "demo-inspect-*")
	if err != nil {
		return out, fmt.Errorf("demo: 创建暂存目录失败: %w", err)
	}
	defer func() { _ = os.RemoveAll(dir) }()

	st, err := s.extractZipInto(ctx, uploadLimits.Extract, dir, &zr.Reader)
	if err != nil {
		return out, err
	}
	analysis := analyzeZip(st.files)
	files, err := stagedFileList(st.contentDir, st.files)
	if err != nil {
		return out, err
	}
	return PackageInspection{
		Format:     analysis.contentFormat(),
		EntryPath:  analysis.autoEntry,
		Candidates: analysis.candidates,
		FileCount:  len(st.files),
		TotalBytes: st.totalBytes,
		Files:      files,
	}, nil
}

// stagedFileList 把暂存成员整理成安全文件清单：按路径排序、最多 MaxListedFiles 条。
func stagedFileList(contentDir string, rels []string) ([]PackageFile, error) {
	paths := append([]string(nil), rels...)
	slices.Sort(paths)
	if len(paths) > MaxListedFiles {
		paths = paths[:MaxListedFiles]
	}
	out := make([]PackageFile, 0, len(paths))
	for _, rel := range paths {
		info, err := os.Stat(filepath.Join(contentDir, filepath.FromSlash(rel)))
		if err != nil {
			return nil, fmt.Errorf("demo: 读取暂存文件信息失败: %w", err)
		}
		out = append(out, PackageFile{
			Path: rel,
			Size: info.Size(),
			Mime: mimeOfPath(rel),
		})
	}
	return out, nil
}

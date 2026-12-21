package demo

import (
	"fmt"
	"path"
	"path/filepath"
	"slices"
	"sort"
	"strings"
)

// # 投稿形态：一个事实，一个出处
//
// 一次投稿会落成什么形状（单文件还是 zip、入口文件叫什么），**只由这里的
// `singleFileKinds`、`stagedName` 与 `classifyZip` 决定**。别的任何地方都不许再推导一遍。
//
// 这条规矩是拿事故换来的：预览曾经在没有文件名时把入口写死成 index.html，
// 而单文件 SVG 的入口叫 index.svg —— 于是「投稿成功、预览页 404」。
// 写侧与读侧各推了一次同一个事实，推岔了。
//
// 现在的补偿手段有三层，缺一层这个洞就会再开：
//
//  1. 读侧不再推：预览从 `demo_revisions.entry_path` 取值（302 到带文件名的地址）；
//  2. 门禁：`check-single-source` 把入口文件名的字面量登记成一类判定，
//     除本文件之外出现即红；
//  3. 测试：`SubmitShapes()` 是形态矩阵用例的数据源——**加一种格式只改这里**，
//     矩阵会自动多一行，于是「新增格式的预览能不能打开」这件事不可能没人测。
//
// 新增格式时只改 `singleFileKinds`：投稿校验、入口文件名、落库的 `single_file`
// 与形态矩阵用例全部从它派生。

// singleFileKinds 是「单文件作品」接受的扩展名 → `demo_revisions.single_file` 取值。
//
// 键是小写扩展名（含点）。`html` 与 `htm` 落同一个 single_file 值：
// 对下游（预览、下载）它们就是一回事，区分只发生在暂存阶段。
var singleFileKinds = map[string]string{
	".html": "html",
	".htm":  "html",
	".svg":  "svg",
	".glb":  "glb",
	".png":  "png",
	".jpg":  "jpg",
	".jpeg": "jpg",
	".webp": "webp",
}

// zipEntry 是网页包的标准入口名，短扩展名同样有效。
const zipEntry = "index.html"

// maxArchivePathLen 是 ZIP 成员相对路径（归一化后）与作者指定入口路径的字符数上限
// （按 Unicode 码点计）。它与 OpenAPI 的 maxLength=500 及库表
// demo_revisions.entry_path / demo_revision_files.path 的 CHECK 对齐；超长按
// ErrBadPackage（422）拒绝，不截断路径。
const maxArchivePathLen = 500

// SubmitShape 描述一种**能被投稿的输入形态**，以及它落库之后的样子。
//
// 它有两个用途：测试的形态矩阵数据源，以及人读的「我们现在支持哪些投稿」清单。
type SubmitShape struct {
	// Kind 是人话里的形态名：`zip` / `html` / `htm` / `svg`。
	Kind string
	// FileName 是提交时用的文件名（改扩展名会改形态，所以它属于契约的一部分）。
	FileName string
	// SingleFile 是 `demo_revisions.single_file` 的取值；空串表示多文件（zip）。
	SingleFile string
	// EntryPath 是落库的 `demo_revisions.entry_path`。
	EntryPath string
}

// SubmitShapes 列出当前支持的**全部**投稿形态，按入口文件名与形态名排序。
//
// 顺序固定是为了让测试报错稳定：形态矩阵的失败信息里会带下标，
// 顺序一乱，两次跑出来的「第 3 行」指的就不是同一件事。
func SubmitShapes() []SubmitShape {
	out := []SubmitShape{{
		Kind:       "zip",
		FileName:   "bundle.zip",
		SingleFile: "",
		EntryPath:  zipEntry,
	}}

	exts := make([]string, 0, len(singleFileKinds))
	for ext := range singleFileKinds {
		exts = append(exts, ext)
	}
	sort.Strings(exts)

	for _, ext := range exts {
		out = append(out, SubmitShape{
			Kind:       strings.TrimPrefix(ext, "."),
			FileName:   "upload" + ext,
			SingleFile: singleFileKinds[ext],
			EntryPath:  stagedName("upload" + ext),
		})
	}
	return out
}

// singleFileKind 返回扩展名对应的 `single_file` 取值；ok 为 false 表示不接受。
func singleFileKind(ext string) (string, bool) {
	kind, ok := singleFileKinds[strings.ToLower(ext)]
	return kind, ok
}

// stagedName 是单文件作品在暂存目录里的文件名，也就是最终的 `entry_path`。
//
// `.htm` 归一成 `.html`：预览按扩展名给 Content-Type，两种写法归一到一个出口，
// MIME 判断就不会在两条路径上分叉。
func stagedName(fileName string) string {
	ext := strings.ToLower(filepath.Ext(fileName))
	if ext == ".htm" {
		ext = ".html"
	}
	return "index" + ext
}

// isRootIndex 只匹配文件名本身，子目录路径须由作者明确选择。
func isRootIndex(rel string) bool {
	switch rel {
	case zipEntry, "index.htm":
		return true
	}
	return false
}

// zipAnalysis 是 classifyZip 与提交前检查共用的唯一候选识别结果。
type zipAnalysis struct {
	// candidates 是全部 basename 为 index.html / index.htm 的相对路径（已排序、非 nil）。
	candidates []string
	// autoEntry 只在唯一候选位于根目录时非空；子目录或多候选必须由作者确认。
	autoEntry string
	engine    bool
	pack      bool
}

// analyzeZip 只从已通过解压安全校验的成员里识别候选入口与 Godot 特征。
// 提交校验与 package-inspection 共用它，避免两处对「什么是候选入口」各写一遍。
func analyzeZip(files []string) zipAnalysis {
	a := zipAnalysis{candidates: []string{}}
	for _, name := range files {
		if isRootIndex(path.Base(name)) {
			a.candidates = append(a.candidates, name)
		}
		lower := strings.ToLower(name)
		switch {
		case strings.HasSuffix(lower, ".wasm"), strings.HasSuffix(lower, ".asm.js"):
			a.engine = true
		case strings.HasSuffix(lower, ".pck"):
			a.pack = true
		}
	}
	sort.Strings(a.candidates)
	if len(a.candidates) == 1 && isRootIndex(a.candidates[0]) {
		a.autoEntry = a.candidates[0]
	}
	return a
}

// contentFormat 按包内容判断可运行网页 / Godot / 仅下载，不因作者尚未确认入口而误报。
func (a zipAnalysis) contentFormat() string {
	switch {
	case a.engine && a.pack:
		return formatZip + "godot"
	case len(a.candidates) > 0:
		return formatZip + "html"
	default:
		return formatZipDownload
	}
}

// 格式串是「类型允许什么」与「这份上传到底是什么」之间的对接词汇。
//
// 真相只在这个文件里：`demo_type_formats.format` 存的是这些字符串（那是数据），
// 词汇本身是代码。加一种形态要改这里；加「某个类型收哪些格式」只加一行数据。
const (
	// FormatURL 表示没有上传文件，作者给一个外部地址。
	FormatURL = "url"

	formatSingle      = "single:"
	formatZip         = "zip:"
	formatZipDownload = formatZip + "download"
)

// FormatOfSingleFile 把 `demo_revisions.single_file` 的取值转成格式串。
func FormatOfSingleFile(kind string) string { return formatSingle + kind }

// IsDownloadOnly 按版本的类型与已确认入口判断，外链与缺失入口的旧网页另行处理。
func IsDownloadOnly(demoType, entry string) bool {
	return demoType == "zip" && entry == ""
}

// classifyZip 只从解压校验通过的普通文件中选入口，不能靠遍历顺序决定运行哪个页面。
func classifyZip(files []string, choice string) (format, entry string, err error) {
	a := analyzeZip(files)
	switch {
	case choice != "":
		if len([]rune(choice)) > maxArchivePathLen || !slices.Contains(a.candidates, choice) {
			return "", "", fmt.Errorf("%w: 请选择包内实际存在的 index.html 或 index.htm 路径（最长 %d 字符）", ErrBadPackage, maxArchivePathLen)
		}
		entry = choice
	case a.autoEntry != "":
		entry = a.autoEntry
	}
	switch {
	case a.engine && a.pack:
		format = formatZip + "godot"
	case entry != "":
		format = formatZip + "html"
	default:
		format = formatZipDownload
	}
	return format, entry, nil
}

// ZipFormatOf 返回作者尚未指定入口时的包形态。
func ZipFormatOf(files []string) string {
	format, _, _ := classifyZip(files, "")
	return format
}

// KnownFormats 列出代码认识的格式串。
//
// `demo_type_formats` 里出现别的值说明代码与数据漂了：集成测试会拿这份清单
// 与库里的行做差集，漂了就红。
func KnownFormats() []string {
	out := []string{
		FormatURL,
		ZipFormatOf([]string{zipEntry, "a.wasm", "a.pck"}),
		ZipFormatOf([]string{zipEntry}),
		formatZipDownload,
	}
	kinds := make([]string, 0, len(singleFileKinds))
	seen := map[string]bool{}
	for _, kind := range singleFileKinds {
		if !seen[kind] {
			seen[kind] = true
			kinds = append(kinds, kind)
		}
	}
	sort.Strings(kinds)
	for _, kind := range kinds {
		out = append(out, FormatOfSingleFile(kind))
	}
	return out
}

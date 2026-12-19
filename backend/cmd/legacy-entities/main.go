// legacy-entities 是 #843 旧站模型 / 分类标签 / 题目映射的 CLI。
//
// 在 backend/ 目录下运行（连接串只从环境变量 DATABASE_URL 读取）：
//
//	go run ./cmd/legacy-entities plan   --package <incoming> --env pre [--source legacy]
//	go run ./cmd/legacy-entities import --package <incoming> --env pre [--source legacy]
//
// stdout 输出 JSON 报告（各类映射成功数、待核清单与原因）；错误只写 stderr。
// 退出码：0 成功且 imported 无待核项；1 参数/校验/致命错误；2 import 完成但有待核项。
// 仅用于合成数据演练与测试；不访问生产数据、不触发外发。
package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"strings"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/domain/migration"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/platform/database"
)

const legacyEntitiesUsage = `legacy-entities 子命令：
  plan    --package <incoming> --env <e> [--source legacy]   只读预演（事务回滚，不落数据）
  import  --package <incoming> --env <e> [--source legacy]   写入映射、目标实体、关系与待核清单

环境变量：DATABASE_URL（目标 PostgreSQL）。
退出码：0 成功/预演完成；1 参数或致命错误；2 import 完成但存在待核项。`

type legacyCLIOptions struct {
	command string
	pkgDir  string
	env     string
	source  string
	help    bool
}

func parseLegacyCLI(args []string, stderr io.Writer) (legacyCLIOptions, error) {
	if len(args) == 0 {
		fmt.Fprintln(stderr, legacyEntitiesUsage)
		return legacyCLIOptions{}, errors.New("缺少子命令")
	}
	if args[0] == "-h" || args[0] == "--help" || args[0] == "help" {
		return legacyCLIOptions{help: true}, nil
	}
	opts := legacyCLIOptions{command: args[0], source: "legacy"}
	if opts.command != "plan" && opts.command != "import" {
		return opts, fmt.Errorf("未知子命令：%s", opts.command)
	}
	fs := flag.NewFlagSet("legacy-entities "+opts.command, flag.ContinueOnError)
	fs.SetOutput(stderr)
	fs.StringVar(&opts.pkgDir, "package", "", "已解包的 #841 incoming 目录")
	fs.StringVar(&opts.env, "env", "", "目标环境标识")
	fs.StringVar(&opts.source, "source", "legacy", "来源标识（默认 legacy）")
	help := false
	fs.BoolVar(&help, "h", false, "显示用法")
	fs.BoolVar(&help, "help", false, "显示用法")
	if err := fs.Parse(args[1:]); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			fmt.Fprintln(stderr, legacyEntitiesUsage)
			return opts, flag.ErrHelp
		}
		return opts, err
	}
	if fs.NArg() > 0 {
		return opts, fmt.Errorf("多余的参数：%s", strings.Join(fs.Args(), " "))
	}
	opts.help = help
	if help {
		return opts, nil
	}
	if strings.TrimSpace(opts.pkgDir) == "" {
		return opts, fmt.Errorf("%s 需要 --package <incoming>", opts.command)
	}
	if strings.TrimSpace(opts.env) == "" {
		return opts, fmt.Errorf("%s 需要 --env", opts.command)
	}
	if strings.TrimSpace(opts.source) == "" {
		opts.source = "legacy"
	}
	return opts, nil
}

func writeLegacyJSON(w io.Writer, value any) {
	enc := json.NewEncoder(w)
	enc.SetIndent("", "  ")
	enc.SetEscapeHTML(false)
	_ = enc.Encode(value)
}

func runLegacyCLI(ctx context.Context, args []string, stdout, stderr io.Writer, getenv func(string) string) int {
	opts, err := parseLegacyCLI(args, stderr)
	if err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return 0
		}
		fmt.Fprintf(stderr, "legacy-entities 失败：%v\n", err)
		return 1
	}
	if opts.help {
		fmt.Fprintln(stdout, legacyEntitiesUsage)
		return 0
	}
	pkg, err := migration.LoadLegacyPackage(opts.pkgDir)
	if err != nil {
		fmt.Fprintf(stderr, "legacy-entities 失败：%v\n", err)
		return 1
	}
	databaseURL := strings.TrimSpace(getenv("DATABASE_URL"))
	if databaseURL == "" {
		fmt.Fprintln(stderr, "legacy-entities 失败：缺少环境变量 DATABASE_URL")
		return 1
	}
	pool, err := database.Open(ctx, databaseURL)
	if err != nil {
		fmt.Fprintf(stderr, "legacy-entities 失败：%v\n", err)
		return 1
	}
	defer pool.Close()
	if err := pool.Ping(ctx); err != nil {
		fmt.Fprintf(stderr, "legacy-entities 失败：连接目标数据库失败：%v\n", err)
		return 1
	}
	importOpts := migration.LegacyImportOptions{Env: opts.env, Source: opts.source}
	var res *migration.LegacyImportResult
	if opts.command == "plan" {
		res, err = migration.LegacyPlan(ctx, pool, importOpts, pkg)
	} else {
		res, err = migration.LegacyImport(ctx, pool, importOpts, pkg)
	}
	if err != nil {
		if res != nil {
			writeLegacyJSON(stdout, res)
		}
		fmt.Fprintf(stderr, "legacy-entities 失败：%v\n", err)
		return 1
	}
	writeLegacyJSON(stdout, res)
	if opts.command == "import" && res.Counts.Pending > 0 {
		return 2
	}
	return 0
}

func main() {
	os.Exit(runLegacyCLI(context.Background(), os.Args[1:], os.Stdout, os.Stderr, os.Getenv))
}

// legacy-migrate 是旧站迁移工具的目标侧 CLI（#842）。
//
// 用法（在 backend/ 目录下，连接串与存储根只从环境变量读取，不进命令行历史）：
//
//	DATABASE_URL=... STORAGE_ROOT=/var/storage go run ./cmd/legacy-migrate inspect --package <incoming>
//	DATABASE_URL=... STORAGE_ROOT=/var/storage go run ./cmd/legacy-migrate plan --package <incoming> \
//	  --env pre --target-id pre-01 --recovery-point <恢复点清单.json> --adapter fixture
//	... import / verify（参数同 plan）
//	... rollback --batch <批次名> --env pre --target-id pre-01 --recovery-point <恢复点清单.json> --adapter fixture
//
// 只允许合成数据演练与测试；工具不访问 OSS、不写 audit_log、不新增权限键。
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

const usage = `legacy-migrate 子命令：
  inspect   --package <incoming>                                            只读盘点批次包
  plan      --package <incoming> --env <e> --target-id <id> --recovery-point <file> [--adapter fixture|legacy-entities] [--source legacy] [--min-free-mib 256]
  import    （参数同 plan）                                                 手动增量导入/续跑（写账本与目标）
  verify    （参数同 plan）                                                 只读校验账本、目标对象与文件摘要
  rollback  --batch <批次> --env <e> --target-id <id> --recovery-point <file> [--adapter fixture] [--source legacy] [--min-free-mib 256]

适配器：fixture 仅合成演练/测试；legacy-entities 映射模型、分类标签、题目与作品声明（待核项只写账本）。
注意：rollback 只支持 fixture 批次；legacy-entities 映射批次拒绝回滚（返回 rollback_partial + skipped，退出码 2，不改写批次报告）。
环境变量：DATABASE_URL（目标 PostgreSQL）、STORAGE_ROOT（目标本地存储根）。
退出码：0 成功；1 参数/启动前校验/不完整导出/致命错误；2 完成但存在冲突、待核项、部分失败、校验未通过或回滚不完整。`

type cliOptions struct {
	command    string
	pkgDir     string
	env        string
	targetID   string
	recovery   string
	source     string
	adapter    string
	batch      string
	minFreeMiB int64
	showHelp   bool
}

func parseCLI(args []string, stderr io.Writer) (cliOptions, error) {
	if len(args) == 0 {
		fmt.Fprintln(stderr, usage)
		return cliOptions{}, errors.New("缺少子命令")
	}
	if args[0] == "-h" || args[0] == "--help" || args[0] == "help" {
		return cliOptions{showHelp: true}, nil
	}
	opts := cliOptions{command: args[0], source: migration.DefaultSource, minFreeMiB: migration.DefaultMinFreeMiB}
	switch opts.command {
	case "inspect", "plan", "import", "verify", "rollback":
	default:
		return opts, fmt.Errorf("未知子命令：%s", opts.command)
	}
	fs := flag.NewFlagSet("legacy-migrate "+opts.command, flag.ContinueOnError)
	fs.SetOutput(stderr)
	fs.StringVar(&opts.pkgDir, "package", "", "已解包的 #841 incoming 目录（manifest.json + data/ + files/）")
	fs.StringVar(&opts.env, "env", "", "目标环境标识（与 migration_target_identity.env 一致）")
	fs.StringVar(&opts.targetID, "target-id", "", "目标标识（与 migration_target_identity.target_id 一致）")
	fs.StringVar(&opts.recovery, "recovery-point", "", "恢复点清单 JSON 文件路径")
	fs.StringVar(&opts.source, "source", migration.DefaultSource, "来源标识（默认 legacy）")
	fs.StringVar(&opts.adapter, "adapter", "", "实体适配器（fixture 仅合成演练/测试；legacy-entities 映射模型/分类/题目）")
	fs.StringVar(&opts.batch, "batch", "", "回滚的批次名（rollback 必填）")
	fs.Int64Var(&opts.minFreeMiB, "min-free-mib", migration.DefaultMinFreeMiB, "可用空间安全余量下限（MiB，默认 256，另加预计占用 10%）")
	help := false
	fs.BoolVar(&help, "h", false, "显示用法")
	fs.BoolVar(&help, "help", false, "显示用法")
	if err := fs.Parse(args[1:]); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			fmt.Fprintln(stderr, usage)
			return opts, flag.ErrHelp
		}
		return opts, err
	}
	if fs.NArg() > 0 {
		return opts, fmt.Errorf("多余的参数：%s", strings.Join(fs.Args(), " "))
	}
	opts.showHelp = help
	if help {
		return opts, nil
	}
	if opts.command == "inspect" {
		if strings.TrimSpace(opts.pkgDir) == "" {
			return opts, errors.New("inspect 需要 --package <incoming>")
		}
		return opts, nil
	}
	if opts.command == "rollback" {
		if strings.TrimSpace(opts.batch) == "" {
			return opts, errors.New("rollback 需要 --batch <批次名>")
		}
	} else if strings.TrimSpace(opts.pkgDir) == "" {
		return opts, fmt.Errorf("%s 需要 --package <incoming>", opts.command)
	}
	if strings.TrimSpace(opts.env) == "" {
		return opts, fmt.Errorf("%s 需要 --env", opts.command)
	}
	if strings.TrimSpace(opts.targetID) == "" {
		return opts, fmt.Errorf("%s 需要 --target-id", opts.command)
	}
	if strings.TrimSpace(opts.recovery) == "" {
		return opts, fmt.Errorf("%s 需要 --recovery-point", opts.command)
	}
	if opts.adapter != "" && opts.adapter != migration.FixtureAdapterName && opts.adapter != migration.LegacyAdapterName {
		return opts, fmt.Errorf("不支持的适配器 %q（支持 fixture、%s）", opts.adapter, migration.LegacyAdapterName)
	}
	return opts, nil
}

func writeJSON(w io.Writer, value any) {
	enc := json.NewEncoder(w)
	enc.SetIndent("", "  ")
	enc.SetEscapeHTML(false)
	_ = enc.Encode(value)
}

func writeError(w io.Writer, err error) {
	fmt.Fprintf(w, "legacy-migrate 失败：%v\n", err)
}

// runCLI 把退出码交给调用方，便于 main_test 在不启动进程的情况下断言。
func runCLI(ctx context.Context, args []string, stdout, stderr io.Writer, getenv func(string) string) int {
	opts, err := parseCLI(args, stderr)
	if err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return 0
		}
		writeError(stderr, err)
		return 1
	}
	if opts.showHelp {
		fmt.Fprintln(stdout, usage)
		return 0
	}
	targetOpts := migration.TargetOptions{
		Env:           opts.env,
		TargetID:      opts.targetID,
		Source:        opts.source,
		RecoveryPoint: opts.recovery,
		MinFreeMiB:    opts.minFreeMiB,
		AdapterName:   opts.adapter,
		Batch:         opts.batch,
	}
	if opts.command == "inspect" {
		pkg, err := migration.LoadPackage(opts.pkgDir)
		if err != nil {
			writeError(stderr, err)
			return 1
		}
		res := migration.Inspect(pkg)
		writeJSON(stdout, res)
		if !res.Complete {
			return 2
		}
		return 0
	}
	databaseURL := strings.TrimSpace(getenv("DATABASE_URL"))
	storageRoot := strings.TrimSpace(getenv("STORAGE_ROOT"))
	if databaseURL == "" {
		writeError(stderr, errors.New("缺少环境变量 DATABASE_URL"))
		return 1
	}
	if storageRoot == "" {
		writeError(stderr, errors.New("缺少环境变量 STORAGE_ROOT"))
		return 1
	}
	var adapters []migration.Adapter
	if opts.adapter == migration.FixtureAdapterName {
		fa, err := migration.NewFixtureAdapter(storageRoot)
		if err != nil {
			writeError(stderr, err)
			return 1
		}
		adapters = append(adapters, fa)
	}
	pool, err := database.Open(ctx, databaseURL)
	if err != nil {
		writeError(stderr, err)
		return 1
	}
	defer pool.Close()
	if err := pool.Ping(ctx); err != nil {
		writeError(stderr, fmt.Errorf("连接目标数据库失败: %w", err))
		return 1
	}
	if opts.adapter == migration.LegacyAdapterName {
		la, err := migration.NewLegacyAdapter(storageRoot, pool)
		if err != nil {
			writeError(stderr, err)
			return 1
		}
		adapters = append(adapters, la)
	}
	engine := migration.NewEngine(pool, storageRoot, adapters, migration.Hooks{})

	switch opts.command {
	case "plan", "import", "verify":
		pkg, err := migration.LoadPackage(opts.pkgDir)
		if err != nil {
			writeError(stderr, err)
			return 1
		}
		switch opts.command {
		case "plan":
			res, err := engine.Plan(ctx, targetOpts, pkg)
			writeJSON(stdout, res)
			if err != nil {
				writeError(stderr, err)
				return 1
			}
			return 0
		case "import":
			res, err := engine.Import(ctx, targetOpts, pkg)
			writeJSON(stdout, res)
			if err != nil {
				writeError(stderr, err)
				return 1
			}
			if res.Status == migration.StatusPartial || res.Counts.Conflicts > 0 || res.Counts.Failed > 0 ||
				(res.Legacy != nil && res.Legacy.Counts.Pending > 0) {
				return 2
			}
			return 0
		default:
			res, err := engine.Verify(ctx, targetOpts, pkg)
			writeJSON(stdout, res)
			if err != nil {
				writeError(stderr, err)
				return 1
			}
			if !res.OK {
				return 2
			}
			return 0
		}
	case "rollback":
		res, err := engine.Rollback(ctx, targetOpts)
		writeJSON(stdout, res)
		if err != nil {
			writeError(stderr, err)
			return 1
		}
		return rollbackExitCode(res)
	default:
		writeError(stderr, fmt.Errorf("未知子命令：%s", opts.command))
		return 1
	}
}

// rollbackExitCode 把回滚结果映射为退出码：完整回滚（rolled_back 且无任何跳过/冲突/失败）为 0，
// 只要存在受保护项、墓碑或其他跳过/冲突/失败即为部分完成并返回 2。
func rollbackExitCode(res *migration.RollbackResult) int {
	if res == nil {
		return 1
	}
	if res.Status != migration.StatusRolledBack ||
		res.Counts.Protected > 0 || res.Counts.Skipped > 0 || res.Counts.TombstonesHidden > 0 ||
		res.Counts.Conflicts > 0 || res.Counts.Failed > 0 {
		return 2
	}
	return 0
}

func main() {
	os.Exit(runCLI(context.Background(), os.Args[1:], os.Stdout, os.Stderr, os.Getenv))
}

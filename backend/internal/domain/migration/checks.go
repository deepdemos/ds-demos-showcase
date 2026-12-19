package migration

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/store"
)

// RecoveryPointInfo 是校验通过的恢复点清单摘要。当前格式为 #842 临时契约，
// 待 #840 的备份/恢复清单落地后对齐字段（保留 format 版本号并更新本文件）。
type RecoveryPointInfo struct {
	Format           string
	Env              string
	TargetID         string
	BackupID         string
	CreatedAt        string
	ArtifactPath     string
	ArtifactSHA256   string
	DescriptorPath   string
	DescriptorSHA256 string
}

type recoveryPointSpec struct {
	Format    string `json:"format"`
	Env       string `json:"env"`
	TargetID  string `json:"targetId"`
	CreatedAt string `json:"createdAt"`
	BackupID  string `json:"backupId"`
	Artifact  string `json:"artifact"`
	SHA256    string `json:"sha256"`
}

// ValidateRecoveryPoint 读取并校验恢复点清单：格式、环境、目标标识、引用产物存在且摘要匹配。
func ValidateRecoveryPoint(specPath, env, targetID string) (*RecoveryPointInfo, error) {
	absSpec, err := filepath.Abs(specPath)
	if err != nil {
		return nil, fmt.Errorf("%w: 解析恢复点路径失败: %v", ErrRecoveryPointInvalid, err)
	}
	info, err := os.Lstat(absSpec)
	if err != nil {
		return nil, fmt.Errorf("%w: 恢复点清单不存在: %v", ErrRecoveryPointInvalid, err)
	}
	if !info.Mode().IsRegular() {
		return nil, fmt.Errorf("%w: 恢复点清单不是普通文件", ErrRecoveryPointInvalid)
	}
	if info.Size() > MaxRecoverySpecSize {
		return nil, fmt.Errorf("%w: 恢复点清单过大", ErrRecoveryPointInvalid)
	}
	raw, err := os.ReadFile(absSpec)
	if err != nil {
		return nil, fmt.Errorf("%w: 读取恢复点清单失败: %v", ErrRecoveryPointInvalid, err)
	}
	var spec recoveryPointSpec
	if err := json.Unmarshal(raw, &spec); err != nil {
		return nil, fmt.Errorf("%w: 恢复点清单不是合法 JSON: %v", ErrRecoveryPointInvalid, err)
	}
	if spec.Format != RecoveryPointFormat {
		return nil, fmt.Errorf("%w: 不支持的恢复点格式 %q", ErrRecoveryPointInvalid, spec.Format)
	}
	if spec.Env != env {
		return nil, fmt.Errorf("%w: 恢复点环境 %q 与 --env %q 不一致", ErrRecoveryPointInvalid, spec.Env, env)
	}
	if spec.TargetID != targetID {
		return nil, fmt.Errorf("%w: 恢复点目标标识 %q 与 --target-id %q 不一致", ErrRecoveryPointInvalid, spec.TargetID, targetID)
	}
	if strings.TrimSpace(spec.BackupID) == "" {
		return nil, fmt.Errorf("%w: 缺少 backupId", ErrRecoveryPointInvalid)
	}
	if _, err := time.Parse(time.RFC3339, spec.CreatedAt); err != nil {
		return nil, fmt.Errorf("%w: createdAt 不是 RFC3339 时间: %v", ErrRecoveryPointInvalid, err)
	}
	if strings.TrimSpace(spec.Artifact) == "" || !isValidSHA256(spec.SHA256) {
		return nil, fmt.Errorf("%w: 缺少 artifact 或 sha256 非法", ErrRecoveryPointInvalid)
	}
	artifactPath := spec.Artifact
	if !filepath.IsAbs(artifactPath) {
		artifactPath = filepath.Join(filepath.Dir(absSpec), filepath.FromSlash(artifactPath))
	}
	artifactAbs, err := filepath.Abs(artifactPath)
	if err != nil {
		return nil, fmt.Errorf("%w: 解析恢复点产物路径失败: %v", ErrRecoveryPointInvalid, err)
	}
	artInfo, err := os.Lstat(artifactAbs)
	if err != nil || !artInfo.Mode().IsRegular() {
		return nil, fmt.Errorf("%w: 恢复点产物不存在或不是普通文件", ErrRecoveryPointInvalid)
	}
	size, sha, err := streamFileSHA256(artifactAbs)
	if err != nil {
		return nil, fmt.Errorf("%w: 读取恢复点产物失败: %v", ErrRecoveryPointInvalid, err)
	}
	if size != artInfo.Size() || sha != spec.SHA256 {
		return nil, fmt.Errorf("%w: 恢复点产物摘要不一致", ErrRecoveryPointInvalid)
	}
	return &RecoveryPointInfo{
		Format:           spec.Format,
		Env:              spec.Env,
		TargetID:         spec.TargetID,
		BackupID:         spec.BackupID,
		CreatedAt:        spec.CreatedAt,
		ArtifactPath:     artifactAbs,
		ArtifactSHA256:   sha,
		DescriptorPath:   absSpec,
		DescriptorSHA256: sha256Hex(raw),
	}, nil
}

// existingAncestor 找到路径（或其最近已存在的祖先目录）用于查询可用空间；不创建目录。
func existingAncestor(target string) (string, error) {
	abs, err := filepath.Abs(target)
	if err != nil {
		return "", err
	}
	cur := abs
	for {
		if _, err := os.Stat(cur); err == nil {
			return cur, nil
		} else if !errors.Is(err, os.ErrNotExist) {
			return "", err
		}
		parent := filepath.Dir(cur)
		if parent == cur {
			return cur, nil
		}
		cur = parent
	}
}

func normalizeMinFreeMiB(v int64) int64 {
	if v <= 0 {
		return DefaultMinFreeMiB
	}
	return v
}

// CheckPreflight 执行启动前校验：目标身份、恢复点、可用空间。读取类校验不修改任何数据。
func CheckPreflight(ctx context.Context, q *store.Queries, opts TargetOptions, storageRoot string, estimate EstimatedUsage) (PreflightReport, *RecoveryPointInfo, error) {
	report := PreflightReport{
		OK:       true,
		Reasons:  []string{},
		Env:      opts.Env,
		TargetID: opts.TargetID,
		Space:    estimate,
	}
	add := func(format string, args ...any) {
		report.OK = false
		report.Reasons = append(report.Reasons, fmt.Sprintf(format, args...))
	}
	if strings.TrimSpace(opts.Env) == "" || strings.TrimSpace(opts.TargetID) == "" {
		add("target-args-missing: 必须提供 --env 与 --target-id")
	}
	if strings.TrimSpace(storageRoot) == "" {
		add("storage-root-missing: 必须设置 STORAGE_ROOT")
	} else {
		ancestor, err := existingAncestor(storageRoot)
		if err != nil {
			add("space-check-failed: %v", err)
		} else if free, err := diskFreeBytes(ancestor); err != nil {
			add("space-check-failed: %v", err)
		} else {
			report.Space.AvailableBytes = free
			if !opts.SkipSpaceCheck && free < report.Space.RequiredBytes {
				add("insufficient-space: 可用 %d 字节 < 需要 %d 字节（预计占用 %d + 安全余量 %d）",
					free, report.Space.RequiredBytes, report.Space.EstimatedBytes, report.Space.MarginBytes)
			}
		}
	}
	if q != nil && strings.TrimSpace(opts.Env) != "" && strings.TrimSpace(opts.TargetID) != "" {
		identity, err := q.GetMigrationTargetIdentity(ctx)
		if err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				add("target-identity-missing: 目标库 migration_target_identity 未初始化")
			} else {
				add("target-identity-read-failed: %v", err)
			}
		} else {
			if identity.Env != opts.Env {
				add("target-env-mismatch: 目标库环境 %q 与 --env %q 不一致", identity.Env, opts.Env)
			}
			if identity.TargetID != opts.TargetID {
				add("target-id-mismatch: 目标库标识 %q 与 --target-id %q 不一致", identity.TargetID, opts.TargetID)
			}
		}
	}
	var recovery *RecoveryPointInfo
	if strings.TrimSpace(opts.RecoveryPoint) == "" {
		add("recovery-point-missing: 必须提供 --recovery-point <file>")
	} else {
		info, err := ValidateRecoveryPoint(opts.RecoveryPoint, opts.Env, opts.TargetID)
		if err != nil {
			add("%v", err)
		} else {
			recovery = info
			report.RecoveryPoint = info.BackupID
			report.RecoverySHA = info.ArtifactSHA256
		}
	}
	if !report.OK {
		return report, recovery, &PreflightError{Reasons: report.Reasons}
	}
	return report, recovery, nil
}

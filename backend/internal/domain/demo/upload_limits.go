package demo

import (
	"context"
	"errors"
	"fmt"
	"math"
	"strconv"
	"strings"

	"github.com/jackc/pgx/v5"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/platform/storage"
)

const (
	// UploadPackageSettingKey 是单包大小上限的站点参数键（单位 MiB）。
	UploadPackageSettingKey = "demo.upload_package_mib"
	// UploadExtractedSettingKey 是累计解压大小上限的站点参数键（单位 MiB）。
	UploadExtractedSettingKey = "demo.upload_extracted_mib"

	mib                 int64 = 1 << 20
	maxUploadSettingMiB int64 = (1<<63 - 1) / mib
)

// UploadLimits 是一次投稿/换包实际生效的上传限制。
//
// 优先级固定为：安全硬上限/部署上限是天花板，站点值只能在其内收紧：
//   - MaxPackageBytes = min(合法站点值, 部署上限 UPLOAD_MAX_PACKAGE_MIB)
//   - Extract.MaxUncompressed = min(合法站点值, storage.DefaultLimits().MaxUncompressed)
//
// 解压的其余三道闸（成员数、压缩比、比值门槛）不开放给运营改。
type UploadLimits struct {
	MaxPackageBytes int64
	Extract         storage.Limits
}

// EffectiveUploadLimits 解析本次请求生效的上传限制。
//
// 每次调用都读设置域，保证后台保存后对后续新请求生效；设置缺行时
// GetSiteSettingNumber 会返回注册表默认值，再与部署/安全上限取小。
// 设置读不到或存量值非法时回退到部署/安全上限，保持保护不失效。
func (s *Service) EffectiveUploadLimits(ctx context.Context) UploadLimits {
	base := UploadLimits{MaxPackageBytes: s.maxPackageBytes, Extract: s.limits}
	var pkgMiB, extractedMiB *int64
	if n, ok := s.uploadSettingMiB(ctx, UploadPackageSettingKey); ok {
		pkgMiB = &n
	}
	if n, ok := s.uploadSettingMiB(ctx, UploadExtractedSettingKey); ok {
		extractedMiB = &n
	}
	return resolveUploadLimits(base, pkgMiB, extractedMiB)
}

// EffectivePackageBytes 返回本次请求生效的单包大小上限（字节）。
func (s *Service) EffectivePackageBytes(ctx context.Context) int64 {
	base := UploadLimits{MaxPackageBytes: s.maxPackageBytes, Extract: s.limits}
	var pkgMiB *int64
	if n, ok := s.uploadSettingMiB(ctx, UploadPackageSettingKey); ok {
		pkgMiB = &n
	}
	return resolveUploadLimits(base, pkgMiB, nil).MaxPackageBytes
}

func resolveUploadLimits(base UploadLimits, pkgMiB, extractedMiB *int64) UploadLimits {
	out := base
	if pkgMiB != nil {
		bytes := *pkgMiB * mib
		if out.MaxPackageBytes <= 0 || bytes < out.MaxPackageBytes {
			out.MaxPackageBytes = bytes
		}
	}
	if extractedMiB != nil {
		bytes := *extractedMiB * mib
		if out.Extract.MaxUncompressed <= 0 || bytes < out.Extract.MaxUncompressed {
			out.Extract.MaxUncompressed = bytes
		}
	}
	return out
}

func (s *Service) uploadSettingMiB(ctx context.Context, key string) (int64, bool) {
	if s.q == nil {
		return 0, false
	}
	raw, err := s.q.GetSiteSettingNumber(ctx, key)
	if err != nil {
		if !errors.Is(err, pgx.ErrNoRows) {
			s.log.Warn("读取上传限制设置失败，回退到部署/安全上限", "key", key, "err", err)
		}
		return 0, false
	}
	n, err := parseUploadSettingMiB(raw)
	if err != nil {
		s.log.Warn("上传限制设置非法，回退到部署/安全上限", "key", key, "value", raw, "err", err)
		return 0, false
	}
	return n, true
}

// parseUploadSettingMiB 解析设置域 number 的文本表示。
//
// 站点值必须是正整数 MiB：0、负数、小数、NaN/Inf 与超出 int64 字节范围的
// 值都视为非法。Postgres numeric 可能输出 "200.0" 或科学计数法，按浮点
// 解析后再判整数值；上界小于 2^53，这个范围内的整数可被 float64 精确表示。
func parseUploadSettingMiB(raw string) (int64, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return 0, errors.New("值为空")
	}
	v, err := strconv.ParseFloat(trimmed, 64)
	if err != nil || math.IsNaN(v) || math.IsInf(v, 0) {
		return 0, fmt.Errorf("不是合法数字: %q", raw)
	}
	if v <= 0 || math.Trunc(v) != v {
		return 0, fmt.Errorf("必须是正整数: %q", raw)
	}
	if v > float64(maxUploadSettingMiB) {
		return 0, fmt.Errorf("超出可表示范围: %q", raw)
	}
	return int64(v), nil
}

// ValidateUploadSettingValue 校验上传上限站点值的业务约束，供管理端保存前拦截。
//
// 通用设置域只校验 JSON 类型是 number（12.5、0、负数都合法地是 number），
// 但这两个上传上限必须是正整数 MiB，否则按非法配置回退会掩盖管理员填错。
func ValidateUploadSettingValue(key string, value any) error {
	if key != UploadPackageSettingKey && key != UploadExtractedSettingKey {
		return nil
	}
	n, ok := value.(float64)
	if !ok || math.IsNaN(n) || math.IsInf(n, 0) || n <= 0 || math.Trunc(n) != n {
		return fmt.Errorf("%s 必须是正整数（单位 MiB）", key)
	}
	if n > float64(maxUploadSettingMiB) {
		return fmt.Errorf("%s 超出可表示范围（最大 %d MiB）", key, maxUploadSettingMiB)
	}
	return nil
}

package demo

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math/big"
	"strings"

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

// UploadLimits 是一次投稿/换包实际生效的上传限制快照。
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

// EffectiveUploadLimits 一次性读取设置域快照并解析本次请求生效的上传限制。
//
// 两个上传键来自同一条查询（同一语句快照），调用方在请求开始时调用一次并冻结，
// 之后贯穿请求体大小闸、域层包大小校验与解压；后续设置变更只影响新请求。
// 设置缺行时 ListActiveSiteSettings 返回注册表默认值，再与部署/安全上限取小。
// 设置读不到或存量值非法时回退到部署/安全上限，保持保护不失效。
func (s *Service) EffectiveUploadLimits(ctx context.Context) UploadLimits {
	base := UploadLimits{MaxPackageBytes: s.maxPackageBytes, Extract: s.limits}
	pkgMiB, extractedMiB := s.readUploadSettingMiB(ctx)
	return resolveUploadLimits(base, pkgMiB, extractedMiB)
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

func (s *Service) readUploadSettingMiB(ctx context.Context) (pkgMiB, extractedMiB *int64) {
	if s.q == nil {
		return nil, nil
	}
	rows, err := s.q.ListActiveSiteSettings(ctx)
	if err != nil {
		s.log.Warn("读取上传限制设置失败，回退到部署/安全上限", "err", err)
		return nil, nil
	}
	for _, row := range rows {
		if row.Key != UploadPackageSettingKey && row.Key != UploadExtractedSettingKey {
			continue
		}
		raw := strings.TrimSpace(string(row.Value))
		n, err := parseUploadSettingMiB(raw)
		if err != nil {
			s.log.Warn("上传限制设置非法，回退到部署/安全上限", "key", row.Key, "value", raw, "err", err)
			continue
		}
		value := n
		if row.Key == UploadPackageSettingKey {
			pkgMiB = &value
		} else {
			extractedMiB = &value
		}
	}
	return pkgMiB, extractedMiB
}

// parseUploadSettingMiB 解析设置域 number 的原始 JSON 数值字面量。
//
// 站点值必须是正整数 MiB：0、负数、小数、NaN/Inf 与超出 int64 字节范围的
// 值都视为非法。不能用 float64 先转再判整数——`1.0000000000000000001`
// 这类贴近整数的字面量会被舍入成 1 而绕过校验；这里先校验十进制语法，再用
// math/big.Rat 精确判定是否为整数值，避免舍入。
func parseUploadSettingMiB(raw string) (int64, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return 0, errors.New("值为空")
	}
	if !isDecimalNumberLiteral(trimmed) {
		return 0, fmt.Errorf("不是合法数字: %q", raw)
	}
	r, ok := new(big.Rat).SetString(trimmed)
	if !ok {
		return 0, fmt.Errorf("不是合法数字: %q", raw)
	}
	if r.Sign() <= 0 || !r.IsInt() {
		return 0, fmt.Errorf("必须是正整数: %q", raw)
	}
	num := r.Num()
	if !num.IsInt64() || num.Int64() > maxUploadSettingMiB {
		return 0, fmt.Errorf("超出可表示范围: %q", raw)
	}
	return num.Int64(), nil
}

// isDecimalNumberLiteral 只接受十进制数字、小数与 e/E 指数（不允许分数、十六进制等
// big.Rat 也接受但 JSON number / Postgres numeric 不会出现的写法）。
func isDecimalNumberLiteral(s string) bool {
	i := 0
	if i < len(s) && (s[i] == '+' || s[i] == '-') {
		i++
	}
	digits := 0
	for i < len(s) && s[i] >= '0' && s[i] <= '9' {
		i++
		digits++
	}
	if digits == 0 {
		return false
	}
	if i < len(s) && s[i] == '.' {
		i++
		frac := 0
		for i < len(s) && s[i] >= '0' && s[i] <= '9' {
			i++
			frac++
		}
		if frac == 0 {
			return false
		}
	}
	if i < len(s) && (s[i] == 'e' || s[i] == 'E') {
		i++
		if i < len(s) && (s[i] == '+' || s[i] == '-') {
			i++
		}
		exp := 0
		for i < len(s) && s[i] >= '0' && s[i] <= '9' {
			i++
			exp++
		}
		if exp == 0 {
			return false
		}
	}
	return i == len(s)
}

// ValidateUploadSettingValue 校验上传上限站点值的业务约束，供管理端保存前拦截。
//
// 通用设置域只校验 JSON 类型是 number（12.5、0、负数都合法地是 number），
// 但这两个上传上限必须是正整数 MiB。这里直接看原始 JSON 字面量，避免
// encoding/json 先解成 float64 时的舍入把非整数放过。
func ValidateUploadSettingValue(key string, raw json.RawMessage) error {
	if key != UploadPackageSettingKey && key != UploadExtractedSettingKey {
		return nil
	}
	if _, err := parseUploadSettingMiB(string(raw)); err != nil {
		return fmt.Errorf("%s %v", key, err)
	}
	return nil
}

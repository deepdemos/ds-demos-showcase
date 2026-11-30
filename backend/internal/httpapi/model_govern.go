package httpapi

import (
	"context"
	"net/http"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/api"
)

// 模型治理写路径（model.govern）共用的失败态与出口。
//
// # 为什么单独一个类型
//
// 确认（#597）、合并 / 撤销合并（#598）、驳回候选 / 下架（#599）在自己那一侧的形状是
// 同一个：读当前状态 → 判定跃迁合不合法 → 条件写回，失败时回一个「HTTP 状态 + 机器码 +
// 给人看的文案」，而且其中一类失败必须**指出它现在的归宿**（existingSlug）——界面据此
// 给链接，让人从文案里抠 slug 是不允许的（那等于把展示文案变成协议）。
//
// 不并进提案裁决的 proposalFailure：那个类型不带 existingSlug，而给它加一个提案侧永远
// 用不到的字段，会让一个跨域共用的类型里出现只为某个调用方存在的空位。
//
// 不与确认的出口合并（writeCandidateConfirmationError）：确认的失败面是「这条不是候选 /
// 上游条目找不到 / 上游已被别人认领」，与治理动作的「已退役 / 链有问题 / 状态与指针不一致」
// 是两组不相交的判据；共用一个 mapper 的结果是两边都在猜对方的错误值。
type modelGovernFailure struct {
	status       int
	code         api.ErrorCode
	message      string
	existingSlug string
}

func (f *modelGovernFailure) Error() string { return f.message }

func governFail(status int, code api.ErrorCode, message string) *modelGovernFailure {
	return &modelGovernFailure{status: status, code: code, message: message}
}

// writeModelGovernFailure 把失败态摊成响应：带 existingSlug 的那种走 409 的错误体。
func writeModelGovernFailure(w http.ResponseWriter, f *modelGovernFailure) {
	if f.existingSlug != "" {
		slug := f.existingSlug
		writeJSON(w, f.status, api.Error{Code: f.code, Message: f.message, ExistingSlug: &slug})
		return
	}
	writeError(w, f.status, f.code, f.message)
}

// modelIDBySlug 把管理端路径里的 slug 折成 models.id。
//
// 管理端模型动作用**公开地址**（slug）寻址——与候选确认同一个口径——而事务内部仍按
// models.id 锁行：slug 不可变，但「谁是哪一行」在 SQL 里只能靠 id 说清。slug 创建后
// 不可变，所以这层换算不会引入竞态；真正的并发检查在事务里（锁行之后再判一次状态）。
func (h *Handler) modelIDBySlug(ctx context.Context, slug string) (int64, error) {
	row, err := h.queries.GetModelBySlug(ctx, slug)
	if err != nil {
		return 0, err
	}
	return row.ID, nil
}

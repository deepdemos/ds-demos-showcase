import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router';
import { Button, Skeleton, Textarea } from '@/components/ui';
import { submitFeedback } from '@/api';
import { useAuth } from '@/features/auth/AuthContext';
import shared from '@/routes/detail-pages.module.css';
import ws from '@/routes/workspace-pages.module.css';

/** 正文边界：与后端 `SubmitFeedback` 同一组数字（按 rune 计，见 `feedback.go`）。 */
const MIN_CHARS = 10;
const MAX_CHARS = 2000;
/** 登录后回到这张表，而不是回到规范页顶部。 */
const RETURN_TO = '/community-guidelines#feedback';

/**
 * 按 Unicode 码点计长——中文、日文与 emoji 都算一个字，与后端 `len([]rune(...))` 同口径。
 *
 * 不用 `string.length`：那是 UTF-16 码元数，一个 emoji 会被算成两个字，
 * 前端说的「10–2000 字」就和后端接受的区间对不上。
 */
export function countFeedbackChars(text: string): number {
  return Array.from(text).length;
}

function formatAt(iso: string): string {
  const at = new Date(iso);
  return Number.isNaN(at.getTime()) ? '时间未知' : at.toLocaleString('zh-CN', { hour12: false });
}

/**
 * 站内反馈表（#522）。
 *
 * 只要求登录，不设权限键。未登录时这里不给输入框、也不发任何请求——只留登录引导；
 * 提交成功后没有回执详情页，处理结果由站内通知送达（`feedback.resolved` / `feedback.dismissed`）。
 */
export function FeedbackForm() {
  const { me, isLoading } = useAuth();
  const [body, setBody] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<{ id: number; createdAt: string } | null>(null);

  const submit = useMutation({
    mutationFn: async () => {
      const response = await submitFeedback({ body: body.trim() });
      if (response.status !== 201) {
        throw new Error(response.data.message || '提交失败（' + response.status + '）');
      }
      return response.data;
    },
    onSuccess: (data) => {
      setReceipt({ id: data.id, createdAt: data.createdAt });
      setBody('');
      setError(null);
    },
    onError: (err) => setError(err instanceof Error ? err.message : '提交失败'),
  });

  if (isLoading) return <Skeleton lines={2} />;

  if (me === null) {
    return (
      <p className="m-0 text-sm text-[var(--ink-3)]">
        站内反馈需要登录后提交。
        <Link
          className={'ml-2 ' + shared.textLink}
          to={'/login?return_to=' + encodeURIComponent(RETURN_TO)}
        >
          去登录
        </Link>
      </p>
    );
  }

  const length = countFeedbackChars(body.trim());
  const tooShort = length < MIN_CHARS;
  const tooLong = length > MAX_CHARS;
  const blocked = tooShort || tooLong;
  const hint =
    length === 0
      ? '请至少写 ' + MIN_CHARS + ' 个字。'
      : tooLong
        ? '超出 ' + (length - MAX_CHARS) + ' 字，最多 ' + MAX_CHARS + ' 字。'
        : tooShort
          ? '还需 ' + (MIN_CHARS - length) + ' 个字。'
          : '';

  return (
    <form
      className="m-0 space-y-3"
      onSubmit={(event) => {
        event.preventDefault();
        // 回车提交也走同一道闸：不许把越界正文发给服务端再换一个 400 回来。
        if (blocked || submit.isPending) return;
        submit.mutate();
      }}
    >
      {receipt ? (
        <p role="status" className={`${ws.banner} ${ws.bannerSuccess} m-0`}>
          已收到反馈 #{receipt.id}（{formatAt(receipt.createdAt)}）。处理结果会通过站内通知送达。
        </p>
      ) : null}

      {error ? (
        <p role="alert" className={`${ws.fieldError} m-0`}>
          {error}
        </p>
      ) : null}

      <label className="block">
        <span className="text-[var(--ink-3)]">反馈内容（10–2000 字）</span>
        <Textarea
          className="mt-1"
          rows={4}
          value={body}
          placeholder="说说遇到的问题或建议；和某个页面有关时，带上地址更好查。"
          onChange={(event) => setBody(event.target.value)}
        />
      </label>

      <p
        className={`m-0 text-xs ${tooLong ? ws.fieldError : 'text-[var(--ink-4)]'}`}
        aria-live="polite"
        data-testid="feedback-count"
      >
        {length} / {MAX_CHARS}
        {hint ? ' · ' + hint : ''}
      </p>

      <Button type="submit" disabled={blocked || submit.isPending}>
        {submit.isPending ? '提交中…' : '提交反馈'}
      </Button>
    </form>
  );
}

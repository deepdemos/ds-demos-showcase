import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';

import { Button, Input } from '@/components/ui';
import { delistModel, restoreModel, type AdminModelRow } from '@/api';

/**
 * 下架 / 重新上架（#599 / 模型域 §4.7.8）。
 *
 * # 界面上要先说清「下架不是删除」
 *
 * 操作者最容易犯的两个错方向刚好相反：以为行没了所以不敢点，或者以为只是打个标记所以
 * 随手点。真正的后果是三件——公开目录与投稿选择器里看不到、别人不能再声明它、
 * 管理端仍然看得到并且随时能重新上架。行不会删，slug 也不会释放。
 *
 * # 原因必填
 *
 * 审计的原因列是这条动作唯一说得清「为什么」的地方（契约里 `reason` 也是必填）：
 * 下架不改行是否存在，before / after 只能表达「状态变了」。「驳回候选」走的就是这条
 * 路径，驳回理由要留给作者与后来的人看。
 *
 * # 按 slug 说话
 *
 * 与候选确认、合并 / 撤销合并同一个口径（管理端动作按公开地址寻址）：列表本来只带
 * `{model, specs}`，slug 创建后不可变，用它不必在契约里多带一个内部 id。
 *
 * # 「重新上架」不做二次确认
 *
 * 它是可逆动作、没有附加输入。给它加一个确认框只会让「恢复」比「下架」更难——方向正好反过来。
 */

export interface ModelDelistPanelProps {
  /** 要下架的那一行。 */
  row: AdminModelRow;
  /** 成功之后收起面板 + 报一句结果（调用方负责刷新列表）。 */
  onDone: () => void;
  /** 取消：**只收起面板，不报结果**。和 onDone 分开是必须的——合成一个的话，
   *  点「取消」也会显示「已下架 X」，等于对一个没发生的动作下了结论。 */
  onCancel: () => void;
}

export function ModelDelistPanel({ row, onDone, onCancel }: ModelDelistPanelProps) {
  const queryClient = useQueryClient();
  const [reason, setReason] = useState('');
  const [problem, setProblem] = useState<string | null>(null);

  const trimmed = reason.trim();

  const delist = useMutation({
    mutationFn: async () => delistModel(row.model.slug, { reason: trimmed }),
    onSuccess: (res) => {
      // orval 生成的函数对非 2xx 不 throw：不自己判，403 会变成「什么都没发生」。
      const status: number = res.status;
      if (res.status === 200) {
        setProblem(null);
        void queryClient.invalidateQueries({ queryKey: ['admin', 'models'] });
        void queryClient.invalidateQueries({ queryKey: ['models'] });
        onDone();
        return;
      }
      if (res.status === 409 || res.status === 404 || res.status === 400) {
        // 这三条是写给操作者看的（已下架 / 已合并 / 理由不合规），直接展示。
        setProblem(res.data.message);
        return;
      }
      if (res.status === 403) {
        setProblem('没有模型治理权限（需要 model.govern）');
        return;
      }
      if (res.status === 401) {
        setProblem('请先登录');
        return;
      }
      if (res.status === 503) {
        setProblem('服务暂时不可用，稍后再试');
        return;
      }
      setProblem('下架失败（HTTP ' + status + '）');
    },
    onError: () => setProblem('请求没发出去，检查网络后重试'),
  });

  const pending = delist.isPending;

  return (
    <section
      className="rounded-lg border border-gray-200 p-3 text-sm"
      aria-label={`下架模型 ${row.model.name}`}
    >
      <p className="m-0 text-xs text-gray-600">
        下架之后：公开模型目录与投稿选择器里都看不到它，别人也不能再声明用它；
        管理端这一页仍然看得到，随时可以重新上架。行不会删，slug 也不会释放。
      </p>

      <label className="mt-3 flex flex-col gap-1 text-sm">
        下架原因
        <Input
          fullWidth
          value={reason}
          maxLength={500}
          placeholder="例如：上游停止维护，站内已没有作品在用"
          onChange={(event) => setReason(event.target.value)}
        />
      </label>
      <p className="m-0 mt-1 text-xs text-gray-500">
        原因会写进审计，最长 500 字。驳回候选也走这条。
      </p>

      <div className="mt-3 flex flex-wrap items-center gap-3">
        <Button
          primary
          disabled={pending || trimmed === ''}
          onClick={() => {
            setProblem(null);
            delist.mutate();
          }}
        >
          {pending ? '下架中…' : '确认下架'}
        </Button>
        <Button disabled={pending} onClick={onCancel}>
          取消
        </Button>
      </div>

      {problem ? (
        <div role="alert" className="mt-3 text-sm text-red-700">
          <p>{problem}</p>
        </div>
      ) : null}
    </section>
  );
}

/**
 * 已下架那一行的「重新上架」。
 *
 * 只有「已下架」（已退役且没有归宿）才会渲染它——已合并的模型要恢复得走撤销合并，
 * 界面上不放假按钮（点下去只会得到 409）。
 */
export function ModelRestoreButton({
  row,
  onRestored,
}: {
  row: AdminModelRow;
  /** 成功之后通知调用方（列表据此给一句「已重新上架 X」）。 */
  onRestored?: () => void;
}) {
  const queryClient = useQueryClient();
  const [problem, setProblem] = useState<string | null>(null);

  const restore = useMutation({
    mutationFn: async () => restoreModel(row.model.slug),
    onSuccess: (res) => {
      const status: number = res.status;
      if (res.status === 200) {
        setProblem(null);
        void queryClient.invalidateQueries({ queryKey: ['admin', 'models'] });
        void queryClient.invalidateQueries({ queryKey: ['models'] });
        onRestored?.();
        return;
      }
      if (res.status === 409 || res.status === 404) {
        setProblem(res.data.message);
        return;
      }
      if (res.status === 403) {
        setProblem('没有模型治理权限（需要 model.govern）');
        return;
      }
      if (res.status === 401) {
        setProblem('请先登录');
        return;
      }
      if (res.status === 503) {
        setProblem('服务暂时不可用，稍后再试');
        return;
      }
      setProblem('重新上架失败（HTTP ' + status + '）');
    },
    onError: () => setProblem('请求没发出去，检查网络后重试'),
  });

  return (
    <span className="flex flex-col gap-1">
      <Button
        disabled={restore.isPending}
        onClick={() => {
          setProblem(null);
          restore.mutate();
        }}
      >
        {restore.isPending ? '上架中…' : '重新上架'}
      </Button>
      {problem ? (
        <span role="alert" className="text-xs text-red-700">
          {problem}
        </span>
      ) : null}
    </span>
  );
}

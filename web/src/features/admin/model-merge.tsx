import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router';

import { Button, Select } from '@/components/ui';
import { mergeModel, unmergeModel, type AdminModelRow } from '@/api';

/**
 * 合并到已有 / 撤销合并（模型域 §4.4，票 #598）。
 *
 * # 合并之后有三件事变了、两件事没变
 *
 * 变了：源模型置「已退役 + 有归宿」（旧链接仍打得开，页面上说「已合并到 X」）、
 * 上游认领改指归宿、写一条 `merge` 审计。
 *
 * 没变：**作品声明一行不动**（展示与解析靠读侧沿指针走到尽头）、**别名与档案留在
 * 源模型上**。这正是撤销合并真正可逆的前提——搬走的东西搬回来就不再是原来那一份。
 *
 * # 为什么按 slug 而不是内部 id 说话
 *
 * 管理端模型动作的既有口径就是公开地址（`POST /admin/models/{slug}/confirmation`），
 * 而列表本来只带 `{model, specs}`。slug 创建后不可变，用它不必在契约里多加一个内部 id。
 *
 * # 为什么归宿只能是「没退役」的模型
 *
 * 接在一条已经退役（已合并 / 已下架）或自己也要被合并掉的节点后面，读侧解析会多绕
 * 一层，而读侧的窗口只有 20 层（运行手册第 10 条）。服务端对这条规则判得很细，
 * 这里只做入口可见性——把不能选的收起来，比让人点了才被拒好。
 *
 * # 撤销合并为什么不给「二次确认」对话框
 *
 * 撤销是这条写路径上**唯一**的回头路，而且它要读审计快照才能恢复原状态（服务端负责）。
 * 加一层「确定吗」只是把同一个判断问两遍——真错了还能再合一次。
 */

interface Problem {
  message: string;
  /** 合并被拒时，源模型当前的归宿（契约里的 existingSlug）。 */
  existingSlug?: string;
}

/**
 * 把失败响应翻成人话（与确认面板同一套口径：403 说清缺哪个键，409 说清状态）。
 *
 * 只在这里翻译一次：合并与撤销两条 mutation 的失败面是同一组状态码，各写一份迟早
 * 出现「同一个 409 在两个按钮下说法不同」。
 */
function problemOf(status: number, data: { message?: string; existingSlug?: string }): Problem {
  if (status === 400 || status === 404 || status === 409) {
    return {
      message: data.message ?? '请求被拒绝了（HTTP ' + status + '）',
      existingSlug: data.existingSlug,
    };
  }
  if (status === 403) return { message: '没有合并 / 撤销合并的权限（需要 model.govern）' };
  if (status === 401) return { message: '请先登录' };
  if (status === 503) return { message: '服务暂时不可用，稍后再试' };
  return { message: '请求失败（HTTP ' + status + '）' };
}

/** 归宿下拉里的一行文案：名字 + slug（slug 是唯一不会撞的那个键）。 */
function targetLabel(candidate: AdminModelRow): string {
  return candidate.model.name + ' · ' + candidate.model.slug;
}

export interface ModelMergePanelProps {
  /** 要合并掉的那一行。 */
  row: AdminModelRow;
  /** 全量行：归宿从这里挑（本组件负责筛掉它自己与已退役的）。 */
  candidates: AdminModelRow[];
  /** 成功后收起面板 + 报一句结果（调用方负责刷新列表）。 */
  onDone: () => void;
  /** 取消：**只收起面板，不报结果**（与 onDone 分开，否则点取消会说「已合并」）。 */
  onCancel: () => void;
}

export function ModelMergePanel({ row, candidates, onDone, onCancel }: ModelMergePanelProps) {
  const queryClient = useQueryClient();
  const [targetSlug, setTargetSlug] = useState('');
  const [problem, setProblem] = useState<Problem | null>(null);

  const options = candidates
    .filter(
      (candidate) =>
        candidate.model.slug !== row.model.slug && candidate.model.status !== 'deprecated',
    )
    .map((candidate) => ({ value: candidate.model.slug, label: targetLabel(candidate) }));

  const merge = useMutation({
    mutationFn: async () => mergeModel(row.model.slug, { targetSlug }),
    onSuccess: (res) => {
      if (res.status === 200) {
        setProblem(null);
        void queryClient.invalidateQueries({ queryKey: ['admin', 'models'] });
        void queryClient.invalidateQueries({ queryKey: ['models'] });
        onDone();
        return;
      }
      setProblem(problemOf(res.status, res.data));
    },
    onError: () => setProblem({ message: '请求没发出去，检查网络后重试' }),
  });

  const pending = merge.isPending;

  return (
    <section
      className="rounded-lg border border-gray-200 p-3 text-sm"
      aria-label={`合并模型 ${row.model.name}`}
    >
      <p className="m-0 text-xs text-gray-600">
        合并之后「{row.model.name}」会退役并指向归宿：旧链接仍能打开并提示去向，作品声明不搬
        （展示沿指针解析到归宿），上游认领会搬到归宿。别名与档案留在原处。合并可以撤销。
      </p>

      <div className="mt-3 flex flex-col gap-2">
        <label className="flex flex-col gap-1 text-xs text-gray-600">
          归宿（必须是没退役的模型）
          <Select
            value={targetSlug}
            options={options}
            disabled={pending || options.length === 0}
            placeholder={options.length === 0 ? '没有可用的归宿' : '选一个归宿'}
            onChange={setTargetSlug}
          />
        </label>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-3">
        <Button
          primary
          disabled={pending || targetSlug === ''}
          onClick={() => {
            setProblem(null);
            merge.mutate();
          }}
        >
          {pending ? '合并中…' : '合并'}
        </Button>
        <Button disabled={pending} onClick={onCancel}>
          取消
        </Button>
      </div>

      {problem ? (
        <div role="alert" className="mt-3 text-sm text-red-700">
          <p>{problem.message}</p>
          {problem.existingSlug ? (
            <p className="mt-1">
              它现在的归宿：
              <Link className="underline" to={'/models/' + problem.existingSlug}>
                {problem.existingSlug}
              </Link>
            </p>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

export interface ModelUnmergeButtonProps {
  /** 已合并的那一行（`status = deprecated` 且归宿非空）。 */
  row: AdminModelRow;
  /** 成功后收起 / 刷新（调用方负责让列表重新读一遍）。 */
  onDone?: () => void;
}

/**
 * 撤销合并（一行一个按钮）。
 *
 * 为什么不问「确定吗」：这是唯一的回头路，而且服务端按审计快照恢复原状态——撤销之后
 * 还能再合一次，代价是一次点击而不是一条被误合的数据。
 */
export function ModelUnmergeButton({ row, onDone }: ModelUnmergeButtonProps) {
  const queryClient = useQueryClient();
  const [problem, setProblem] = useState<Problem | null>(null);

  const unmerge = useMutation({
    mutationFn: async () => unmergeModel(row.model.slug),
    onSuccess: (res) => {
      if (res.status === 200) {
        setProblem(null);
        void queryClient.invalidateQueries({ queryKey: ['admin', 'models'] });
        void queryClient.invalidateQueries({ queryKey: ['models'] });
        onDone?.();
        return;
      }
      setProblem(problemOf(res.status, res.data));
    },
    onError: () => setProblem({ message: '请求没发出去，检查网络后重试' }),
  });

  return (
    <span className="flex flex-col gap-1">
      <Button disabled={unmerge.isPending} onClick={() => unmerge.mutate()}>
        {unmerge.isPending ? '撤销中…' : '撤销合并'}
      </Button>
      {problem ? (
        <span role="alert" className="text-xs text-red-700">
          {problem.message}
        </span>
      ) : null}
    </span>
  );
}

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { addDemoChannel, listDemoChannels, removeDemoChannel } from '@/api';
import type { DemoChannel } from '@/api';
import {
  CHANNEL_MASTER_QUERY_KEY,
  channelLabelOf,
  useChannelMaster,
} from '@/features/admin/channel-master';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { ErrorState } from '@/components/ui/error-state';
import { Skeleton } from '@/components/ui/skeleton';
import wsStyles from '@/routes/workspace-pages.module.css';

/**
 * 渠道面板：这件作品现在挂在哪些渠道上，还能挂到哪、从哪撤下来。
 *
 * # 为什么要有它
 *
 * 渠道端点（`POST/DELETE /admin/demos/{slug}/channels`）做完只有 curl 能调。
 * 「作品发过一次就再也发不到第二个渠道」这个限制（松点 26）在接口层已经解掉，
 * 但界面上没有入口，等于只解了一半：真正的管理员不会开终端。
 *
 * # 为什么读列表要另开一个端点
 *
 * 详情是公开读的出口，字段面讲的是「读者看到的这一件作品」；渠道是运营视角。
 * 塞进详情要么让公开字段变胖，要么要按角色裁剪同一份 schema。
 *
 * # 可上架渠道为什么读主数据
 *
 * 这里以前也写死 `deep` / `astra`。现在可上架集合来自 `GET /api/v1/admin/channels`
 * 里 `status='active'` 的渠道；已停用的渠道仍返回展示名，让已经挂在旧渠道上的作品
 * 能正常显示与撤下，但不会出现在「上架到 …」按钮里。
 *
 * # 为什么撤下不做二次确认
 *
 * 撤下只删一条渠道行，作品还在、内容还在，再点一次「上架」就回来了——
 * 这不是删除，给它加确认框只会训练人无脑点「确定」。真正的破坏性动作（删作品）
 * 才需要确认，那里已经有「要点两次」的交互。
 */

const VISIBILITY_LABELS: Record<string, string> = {
  listed: '公开列出',
  unlisted: '有链接可见',
  hidden: '隐藏',
};

/** 与发布卡片同一张表：优先用后端的中文 message，没有才落到这里。 */
const CHANNEL_ERROR: Record<number, string> = {
  400: '渠道或可见性不合法',
  401: '登录已过期，请重新登录',
  403: '没有发布权限',
  404: '作品不存在',
  409: '这件作品还没有对外版本，或这是最后一个渠道',
  503: '服务暂时不可用，请稍后重试',
};

function errorText(err: unknown): string {
  if (err && typeof err === 'object' && 'status' in err) {
    const status = (err as { status: number }).status;
    const serverMessage =
      'serverMessage' in err ? (err as { serverMessage?: string }).serverMessage : undefined;
    if (serverMessage) return serverMessage;
    return CHANNEL_ERROR[status] ?? `渠道操作失败（HTTP ${status}）`;
  }
  return '渠道操作失败，请重试';
}

/** orval 生成的函数对非 2xx 也 resolve，不自己翻成异常的话所有失败都静默。 */
async function unwrap<T extends { status: number }>(promise: Promise<T>): Promise<T> {
  const res = await promise;
  if (res.status >= 400) {
    const data = (res as { data?: unknown }).data;
    const serverMessage =
      typeof data === 'object' && data && 'message' in data
        ? String((data as { message?: unknown }).message)
        : undefined;
    throw Object.assign(new Error(serverMessage || `HTTP ${res.status}`), {
      status: res.status,
      serverMessage,
    });
  }
  return res;
}

function isBadRequest(err: unknown): boolean {
  return Boolean(err && typeof err === 'object' && 'status' in err && err.status === 400);
}

export function ChannelPanel({ slug }: { slug: string }) {
  const queryClient = useQueryClient();
  const master = useChannelMaster();

  const query = useQuery({
    queryKey: ['channels', slug],
    queryFn: async () => {
      const res = await unwrap(listDemoChannels(slug));
      // 生成物把成功体与错误体并成一个联合类型；status 已经保证了是 2xx，
      // 这里再做一次形状判定，免得把 Error 当成列表读。
      if (!('items' in res.data)) {
        throw new Error('渠道列表的形状不对');
      }
      return res.data.items;
    },
    staleTime: 30 * 1000,
  });

  const invalidate = () => queryClient.invalidateQueries({ queryKey: ['channels', slug] });

  const add = useMutation({
    mutationFn: async (channel: string) => {
      // astra 是英文橱窗，渠道规则要求 lang='en'——这是渠道属性，不是用户的选择。
      const lang = channel === 'astra' ? 'en' : 'zh';
      await unwrap(addDemoChannel(slug, { channel, visibility: 'unlisted', lang }));
    },
    onSuccess: invalidate,
    onError: (err) => {
      // 渠道可能刚从 active 变成 deprecated（服务端 400）；刷新主数据把按钮收掉。
      if (isBadRequest(err)) {
        void queryClient.invalidateQueries({ queryKey: CHANNEL_MASTER_QUERY_KEY });
      }
    },
  });

  const remove = useMutation({
    mutationFn: async (channel: string) => {
      await unwrap(removeDemoChannel(slug, channel));
    },
    onSuccess: invalidate,
  });

  if (query.isPending) {
    return <Skeleton lines={2} />;
  }
  if (query.isError) {
    return (
      <ErrorState
        title="渠道读不到"
        description="这件作品的渠道列表没有加载成功。"
        onRetry={() => void query.refetch()}
        retrying={query.isFetching}
      />
    );
  }

  const channels: DemoChannel[] = query.data;
  const existing = new Set(channels.map((item) => item.channel));
  const masterChannels = master.data ?? [];
  const activeChannels = masterChannels.filter((item) => item.status === 'active');
  const addable = activeChannels.filter((item) => !existing.has(item.code));
  const busy = add.isPending || remove.isPending;

  return (
    <section className="space-y-3" aria-labelledby={`channels-heading-${slug}`}>
      <h3 id={`channels-heading-${slug}`} className="text-sm font-medium text-[var(--ink-1)]">
        渠道
      </h3>

      {channels.length === 0 ? (
        <EmptyState title="还没有渠道" description="发布过一次之后才会有渠道行。" />
      ) : (
        <ul className="list-none space-y-2 p-0">
          {channels.map((item) => (
            <li key={item.channel} className="flex items-center gap-3 text-sm">
              <span className="font-medium text-[var(--ink-1)]">
                {channelLabelOf(masterChannels, item.channel)}
              </span>
              <span className="text-[var(--ink-4)]">
                {VISIBILITY_LABELS[item.visibility] ?? item.visibility} · {item.lang}
              </span>
              <Button
                type="button"
                danger
                disabled={busy || channels.length === 1}
                onClick={() => remove.mutate(item.channel)}
              >
                撤下
              </Button>
              {channels.length === 1 ? (
                <span className="text-xs text-[var(--ink-4)]">最后一个渠道不能撤</span>
              ) : null}
            </li>
          ))}
        </ul>
      )}

      {master.isPending ? (
        <Skeleton lines={1} />
      ) : master.isError ? (
        <div className="flex items-center gap-2 text-sm">
          <span role="alert" className={wsStyles.fieldError}>
            可选渠道没有加载成功。
          </span>
          <Button type="button" disabled={master.isFetching} onClick={() => void master.refetch()}>
            {master.isFetching ? '重试中…' : '重试'}
          </Button>
        </div>
      ) : addable.length > 0 ? (
        <div className="flex flex-wrap gap-2">
          {addable.map((item) => (
            <Button
              key={item.code}
              type="button"
              disabled={busy}
              onClick={() => add.mutate(item.code)}
            >
              上架到 {item.name}
            </Button>
          ))}
        </div>
      ) : activeChannels.length === 0 ? (
        <p className="text-xs text-[var(--ink-4)]">
          暂无可上架的渠道，请先在渠道主数据里启用渠道。
        </p>
      ) : null}

      {add.isError || remove.isError ? (
        <p role="alert" className={wsStyles.fieldError}>
          {errorText(add.isError ? add.error : remove.error)}
        </p>
      ) : null}
    </section>
  );
}

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { publishDemo } from '@/api';
import { ChannelPanel } from '@/features/admin/channel-panel';
import {
  CHANNEL_MASTER_QUERY_KEY,
  channelLabelOf,
  useChannelMaster,
} from '@/features/admin/channel-master';
import type { PublishRequestLang, PublishRequestVisibility } from '@/api';
import { Button } from '@/components/ui/button';
import { ErrorState } from '@/components/ui/error-state';
import { Select } from '@/components/ui/select';
import type { SelectOption } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import wsStyles from '@/routes/workspace-pages.module.css';
import adminStyles from '@/routes/admin-pages.module.css';

/**
 * 发布失败时的兜底文案。优先用后端返回的 message（中文、带具体原因），
 * 只有响应体没有 message 时才落到这张表——与审核页的 DECIDE_ERROR 同口径。
 */
const PUBLISH_ERROR: Record<number, string> = {
  400: '请求参数不合法（渠道 / 可见性 / 语言）',
  401: '登录已过期，请重新登录',
  403: '没有发布权限',
  404: '作品不存在',
  409: '这条作品现在不在可发布的状态，刷新后再看一遍',
  503: '服务暂时不可用，请稍后重试',
};

const VISIBILITIES = [
  { value: 'listed', label: '公开列出（会出现在作品库）' },
  { value: 'unlisted', label: '有链接可见（不上列表）' },
  { value: 'hidden', label: '隐藏' },
] as const satisfies readonly SelectOption[];

const LANGS = [
  { value: 'zh', label: '中文' },
  { value: 'en', label: '英文' },
] as const satisfies readonly SelectOption[];

const VISIBILITY_VALUES = VISIBILITIES.map((item) => item.value);

/**
 * 渠道规则（Demo 域 §7.4 / #508）：Astra 是橱窗，只收公开列出与有链接可见 ——
 * 「隐藏」在橱窗上等价于删掉渠道行，后端会 400。所以这里直接把这一档从选项里拿掉，
 * 而不是让用户选完再吃一个错误。
 */
function visibilityOptionsFor(channel: string): SelectOption[] {
  if (channel !== 'astra') return [...VISIBILITIES];
  return VISIBILITIES.filter((item) => item.value !== 'hidden');
}
const LANG_VALUES = LANGS.map((item) => item.value);

/**
 * `Select` 的 onChange 只保证给回一个 string（控件库不该认识业务枚举），所以这里
 * 把它收窄回契约枚举再落进 state。用 `some` 写类型谓词而不是 `as`：值和枚举对不上
 * 时**什么都不做**，而不是把一个假值塞进请求体，让后端去报 400。
 */
function isOneOf<T extends string>(pool: readonly T[], value: string): value is T {
  return pool.some((item) => item === value);
}

/**
 * 审核通过之后的发布卡片：选渠道 / 可见性 / 语言，调 `POST /admin/demos/{slug}/publish`。
 *
 * # 为什么这一段必须存在
 *
 * 「审核通过 ≠ 已发布」是 Demo 域 §6.1 的规则，两个动作是两个端点（`demo.review` /
 * `demo.publish`）。审核队列只列待审作品，一通过就从队列里消失；如果没有这块卡片，
 * 管理员点完「通过」就再也找不到这条作品，它会永远停在 `draft`——我在做闭环 e2e 时
 * 正是卡在这里发现的。
 *
 * # 渠道为什么读主数据
 *
 * 可选渠道来自 `channels` 表（#801）：写死 `deep` / `astra` 时，运营新增渠道不会出现、
 * 停用渠道仍可选。加载后只把 `status='active'` 的渠道放进下拉；已停用的仍保留展示名。
 * 选中后渠道被停用有两种情况：主数据刷新时把选中项标成已停用，界面提示并切到第一个
 * 可选渠道；若停用发生在加载之后，服务端发布校验（`activeChannel`）仍会拒绝，界面
 * 照常展示后端返回的原因并刷新主数据。
 *
 * # 为什么 astra 会把语言锁成 en
 *
 * 渠道规则（Demo 域 §7.4）：`astra` 是英文橱窗，要求 `lang='en'`。这是渠道的属性，
 * 不是用户的选择，所以切到 astra 时直接改语言并禁用选择，而不是让用户选完再报错。
 *
 * # 为什么发布后不把卡片移除
 *
 * 发布是这条作品在这个界面上的终点，但「刚才发到哪了」需要看得见——移除后如果
 * 没记下来，管理员会怀疑自己到底有没有点成功。所以留在原地、换成结果态。
 */
export function PublishCard({ slug, title }: { slug: string; title: string }) {
  const queryClient = useQueryClient();
  const [channel, setChannel] = useState('');
  const [channelNotice, setChannelNotice] = useState<string | null>(null);
  const [visibility, setVisibility] = useState<PublishRequestVisibility>('listed');
  const [lang, setLang] = useState<PublishRequestLang>('zh');

  const master = useChannelMaster();
  const channels = master.data ?? [];
  const active = channels.filter((item) => item.status === 'active');
  const effectiveChannel = active.some((item) => item.code === channel)
    ? channel
    : (active[0]?.code ?? '');

  // 主数据到位（或刷新）后把选中项对齐到可选渠道：首次选第一个；选中项被停用时
  // 提示并退回第一个可选渠道。真正的「不能发布已停用渠道」由服务端把关。
  useEffect(() => {
    if (!master.data) return;
    const current = master.data.find((item) => item.code === channel);
    if (current && current.status === 'active') return;

    if (channel !== '') {
      setChannelNotice(`所选渠道「${current?.name ?? channel}」已停用，请重新选择。`);
    }
    const next = master.data.find((item) => item.status === 'active')?.code ?? '';
    setChannel(next);
    if (next === 'astra') {
      setLang('en');
      setVisibility((currentVisibility) =>
        currentVisibility === 'hidden' ? 'listed' : currentVisibility,
      );
    }
  }, [master.data, channel]);

  const publish = useMutation({
    // 与审核页同样的理由：orval 生成的函数对非 2xx 也 resolve，不自己翻成异常的话
    // 409 / 403 / 503 全都没有任何提示。
    mutationFn: async (targetChannel: string) => {
      const res = await publishDemo(slug, { channel: targetChannel, visibility, lang });
      if (res.status !== 200) {
        const message =
          typeof res.data === 'object' && res.data && 'message' in res.data
            ? String((res.data as { message?: unknown }).message)
            : null;
        throw Object.assign(
          new Error(message || PUBLISH_ERROR[res.status] || `发布失败（${res.status}）`),
          { status: res.status },
        );
      }
      return res;
    },
    onError: (err) => {
      // 400 可能是「选的渠道刚被停用」；刷新主数据让下拉与提示跟上，错误本身仍展示。
      if (err && typeof err === 'object' && 'status' in err && err.status === 400) {
        void queryClient.invalidateQueries({ queryKey: CHANNEL_MASTER_QUERY_KEY });
      }
    },
  });

  if (publish.isSuccess) {
    const publishedChannel = publish.variables ?? effectiveChannel;
    const channelLabel = channelLabelOf(channels, publishedChannel);
    return (
      <li className={adminStyles.sheetSuccess}>
        <p className="text-sm">
          <span className="font-medium">{title}</span> 已发布到「{channelLabel}」。
        </p>
        <p className="mt-1 text-sm">
          <Link to={`/demos/${slug}`} className={wsStyles.textLink}>
            查看作品页
          </Link>
        </p>
        {/* 发布成功之后才有渠道行，所以面板放在这里：管理员发完主站就能顺手挂第二个渠道。 */}
        <div className={`${adminStyles.sheetDivider} mt-3 pt-3`}>
          <ChannelPanel slug={slug} />
        </div>
      </li>
    );
  }

  if (master.isPending) {
    return (
      <li className={wsStyles.sheet}>
        <h3 className={`${adminStyles.cardTitle} truncate`}>{title}</h3>
        <div className="mt-3">
          <Skeleton lines={2} />
        </div>
      </li>
    );
  }

  if (master.isError) {
    return (
      <li className={wsStyles.sheet}>
        <h3 className={`${adminStyles.cardTitle} truncate`}>{title}</h3>
        <div className="mt-3">
          <ErrorState
            title="渠道读不到"
            description="可选渠道没有加载成功，暂时不能发布。"
            onRetry={() => void master.refetch()}
            retrying={master.isFetching}
          />
        </div>
      </li>
    );
  }

  if (active.length === 0) {
    return (
      <li className={wsStyles.sheet}>
        <h3 className={`${adminStyles.cardTitle} truncate`}>{title}</h3>
        <p role="status" className="mt-3 text-sm text-[var(--ink-3)]">
          暂无可发布渠道，请先在渠道主数据里启用渠道。
        </p>
      </li>
    );
  }

  const channelOptions: SelectOption[] = active.map((item) => ({
    value: item.code,
    label: item.name,
  }));

  return (
    <li className={wsStyles.sheet}>
      <h3 className={`${adminStyles.cardTitle} truncate`}>{title}</h3>

      <div className="mt-3 grid gap-3 sm:grid-cols-3">
        <label className="block text-sm" htmlFor={`publish-channel-${slug}`}>
          <span className="text-[var(--ink-3)]">渠道</span>
          <Select
            id={`publish-channel-${slug}`}
            value={effectiveChannel}
            options={channelOptions}
            onChange={(value) => {
              if (!active.some((item) => item.code === value)) return;
              setChannel(value);
              setChannelNotice(null);
              // 渠道规则：astra 是英文橱窗，且不收「隐藏」。切过去的同时把两个值
              // 摆正，免得用户先看到一个不成立的组合（后端会 400，来不及解释）。
              if (value === 'astra') {
                setLang('en');
                setVisibility((current) => (current === 'hidden' ? 'listed' : current));
              }
            }}
            disabled={publish.isPending}
          />
        </label>

        <label className="block text-sm" htmlFor={`publish-visibility-${slug}`}>
          <span className="text-[var(--ink-3)]">可见性</span>
          <Select
            id={`publish-visibility-${slug}`}
            value={visibility}
            options={visibilityOptionsFor(effectiveChannel)}
            onChange={(value) => {
              if (isOneOf(VISIBILITY_VALUES, value)) setVisibility(value);
            }}
            disabled={publish.isPending}
          />
        </label>

        <label className="block text-sm" htmlFor={`publish-lang-${slug}`}>
          <span className="text-[var(--ink-3)]">语言</span>
          <Select
            id={`publish-lang-${slug}`}
            value={lang}
            options={LANGS}
            onChange={(value) => {
              if (isOneOf(LANG_VALUES, value)) setLang(value);
            }}
            disabled={publish.isPending || effectiveChannel === 'astra'}
          />
        </label>
      </div>

      {channelNotice ? (
        <p role="status" className="mt-2 text-xs text-[var(--ink-4)]">
          {channelNotice}
        </p>
      ) : null}

      {effectiveChannel === 'astra' ? (
        <p className="mt-2 text-xs text-[var(--ink-4)]">
          Astra 是英文橱窗：语言已自动切到 en，可见性不收「隐藏」（要撤下请删掉这个渠道行）。
        </p>
      ) : null}

      {publish.isError ? (
        <p role="alert" className={`${wsStyles.fieldError} mt-2`}>
          {publish.error instanceof Error ? publish.error.message : '发布失败，请重试'}
        </p>
      ) : null}

      <div className="mt-3">
        <Button
          primary
          disabled={publish.isPending || !effectiveChannel}
          onClick={() => publish.mutate(effectiveChannel)}
        >
          {publish.isPending ? '发布中…' : '发布'}
        </Button>
      </div>
    </li>
  );
}

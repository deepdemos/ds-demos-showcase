import { useQuery } from '@tanstack/react-query';
import { listAdminChannels } from '@/api';
import type { ChannelMaster } from '@/api';

/**
 * 渠道主数据（`GET /api/v1/admin/channels`）的唯一前端读取入口。
 *
 * 发布面板与渠道面板以前各自写死 `deep` / `astra`，后台新增或停用渠道后界面不会跟。
 * 主数据由服务端给：`active` 才是当前可选渠道，`deprecated` 仍返回，供已挂在旧渠道上
 * 的作品显示展示名（不能新发布或新上架）。
 */
export const CHANNEL_MASTER_QUERY_KEY = ['admin', 'channels'] as const;

async function fetchChannelMaster(): Promise<ChannelMaster[]> {
  const res = await listAdminChannels();
  if (res.status !== 200) {
    const data = res.data as unknown;
    const message =
      typeof data === 'object' && data && 'message' in data
        ? String((data as { message?: unknown }).message)
        : `HTTP ${res.status}`;
    throw Object.assign(new Error(message), { status: res.status });
  }
  return res.data.items;
}

export function useChannelMaster() {
  return useQuery({
    queryKey: CHANNEL_MASTER_QUERY_KEY,
    queryFn: fetchChannelMaster,
    staleTime: 30 * 1000,
  });
}

export function channelLabelOf(channels: readonly ChannelMaster[], code: string): string {
  return channels.find((item) => item.code === code)?.name ?? code;
}

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { getDemo, listDemos, type DemoDetail, type DemoList, type DemoSummary } from '@/api';
import type { ArchiveRecord } from '@/components/ui';
import { isTombstone } from '@/features/demo/tombstone';
import { buildExploreArchiveDataset } from './archive-adapter';

export const EXPLORE_PAGE_SIZE = 50;
const EMPTY_ITEMS: readonly DemoSummary[] = [];

export function explorePublicDetailQueryKey(slug: string | null) {
  return ['explore', 'public', 'demo-detail', slug] as const;
}

function isPublicDetailAccessible(detail: DemoDetail): boolean {
  return !isTombstone(detail) && detail.demoType.trim().length > 0 && detail.title !== null;
}

async function loadPublicList(page: number): Promise<DemoList> {
  const response = await listDemos(
    { page, pageSize: EXPLORE_PAGE_SIZE, sort: 'latest' },
    { credentials: 'omit' },
  );
  if (response.status !== 200) {
    throw new Error('作品列表加载失败');
  }
  return response.data;
}

async function loadPublicDetail(slug: string): Promise<DemoDetail> {
  const response = await getDemo(slug, { credentials: 'omit' });
  if (response.status !== 200 || !isPublicDetailAccessible(response.data)) {
    throw new Error('作品详情加载失败');
  }
  return response.data;
}

export function useExploreData(page: number) {
  const queryClient = useQueryClient();
  const listQuery = useQuery({
    queryKey: ['explore', 'public', 'list', page, EXPLORE_PAGE_SIZE],
    queryFn: () => loadPublicList(page),
    placeholderData: keepPreviousData,
  });
  const items = listQuery.data?.items ?? EMPTY_ITEMS;
  const [selectedSlug, setSelectedSlug] = useState<string | null>(null);

  useEffect(() => {
    setSelectedSlug((current) => {
      if (current && items.some((item) => item.slug === current)) return current;
      return items[0]?.slug ?? null;
    });
  }, [items]);

  const detailQuery = useQuery({
    queryKey: explorePublicDetailQueryKey(selectedSlug),
    queryFn: () => loadPublicDetail(selectedSlug as string),
    enabled: selectedSlug !== null,
    staleTime: 5 * 60 * 1000,
  });

  const origin = typeof window === 'undefined' ? 'http://localhost' : window.location.origin;
  const currentDetail = detailQuery.isError ? undefined : detailQuery.data;
  const prevDetailsRef = useRef<DemoDetail[]>([]);
  const details = useMemo(() => {
    const cached: DemoDetail[] = [];
    for (const item of items) {
      const queryState = queryClient.getQueryState<DemoDetail>(
        explorePublicDetailQueryKey(item.slug),
      );
      if (queryState?.status !== 'success' || !queryState.data) continue;
      const detail = currentDetail?.slug === item.slug ? currentDetail : queryState.data;
      if (detail && detail.slug === item.slug && isPublicDetailAccessible(detail)) {
        cached.push(detail);
      }
    }
    const prev = prevDetailsRef.current;
    if (prev.length === cached.length && prev.every((entry, index) => entry === cached[index])) {
      return prev;
    }
    prevDetailsRef.current = cached;
    return cached;
  }, [currentDetail, items, queryClient]);
  const dataset = useMemo(
    () => buildExploreArchiveDataset(items, details, origin),
    [details, items, origin],
  );

  const selectRecord = useCallback((record: ArchiveRecord) => {
    setSelectedSlug((current) => (current === record.id ? current : record.id));
  }, []);

  const retryDetail = useCallback(() => {
    if (selectedSlug) void detailQuery.refetch();
  }, [detailQuery, selectedSlug]);

  return {
    listQuery,
    detailQuery,
    dataset,
    selectedSlug,
    selectRecord,
    retryDetail,
  };
}

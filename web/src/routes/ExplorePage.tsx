import { useCallback, useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { ArchiveShowcase, Button, EmptyState, Pagination } from '@/components/ui';
import { preloadArchiveShowcase } from '@/components/ui/archive-showcase';
import { useExploreData } from '@/features/explore/use-explore-data';

function readPage(raw: string | null): number {
  const page = Number(raw);
  return Number.isInteger(page) && page >= 1 ? page : 1;
}

/**
 * 画布右下角的次级入口。
 *
 * 这些入口原在站点页脚，/explore 不渲染页脚（routes.ts 的 chrome: 'full'），
 * 所以在这里承担。按 DESIGN「纯无底、信息由排版承担」：无底色、无边框、
 * 无下划线，只靠字重与颜色区分层次。
 */
function ExploreFootLinks() {
  return (
    <nav
      aria-label="次级入口"
      className="pointer-events-auto absolute bottom-4 right-6 z-20 flex max-w-[calc(100%-7rem)] flex-wrap items-center justify-end gap-x-4 gap-y-1 text-xs text-[#7c7263] [@media(pointer:coarse)]:right-20"
    >
      <Link
        className="font-medium text-[#5c5246] no-underline transition-colors hover:text-[#171410] focus-visible:text-[#171410]"
        to="/community-guidelines"
      >
        社区规范
      </Link>
      <Link
        className="font-medium text-[#5c5246] no-underline transition-colors hover:text-[#171410] focus-visible:text-[#171410]"
        to="/me/history"
      >
        浏览历史
      </Link>
      <Link
        className="font-medium text-[#5c5246] no-underline transition-colors hover:text-[#171410] focus-visible:text-[#171410]"
        to="/about"
      >
        关于
      </Link>
      {import.meta.env.DEV ? (
        <Link
          className="font-medium text-[#7c7263] no-underline transition-colors hover:text-[#171410] focus-visible:text-[#171410]"
          to="/dev-room"
        >
          开发房间
        </Link>
      ) : null}
    </nav>
  );
}

export function ExplorePage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const page = readPage(searchParams.get('page'));
  const { listQuery, detailQuery, dataset, selectedSlug, selectRecord, retryDetail } =
    useExploreData(page);
  // 与公开列表同一轮启动；翻页不重复调度，详情仍只跟随选中记录。
  useEffect(() => {
    void preloadArchiveShowcase('high');
  }, []);
  const [sceneFailed, setSceneFailed] = useState(false);
  const [sceneAttempt, setSceneAttempt] = useState(0);

  const goToPage = (nextPage: number) => {
    const params = new URLSearchParams(searchParams);
    if (nextPage <= 1) params.delete('page');
    else params.set('page', String(nextPage));
    setSceneFailed(false);
    setSearchParams(params);
  };

  const retryScene = useCallback(() => {
    setSceneFailed(false);
    setSceneAttempt((attempt) => attempt + 1);
  }, []);

  const handleSceneError = useCallback(() => {
    setSceneFailed(true);
  }, []);

  const data = listQuery.data;
  const pageCount = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  // 翻页通过 ArchiveShowcase 就地切换数据集，不卸载重建 WebGL 场景；仅在场景错误手动重试时变更 key。
  const sceneKey = String(sceneAttempt);
  const heading = <h1 className="sr-only">探索</h1>;

  if (listQuery.isError) {
    return (
      <div className="relative flex h-full min-h-0 w-full flex-col items-center justify-center bg-[#f3eee5] px-6 text-center text-[#171410]">
        {heading}
        <div className="flex max-w-md flex-col items-center gap-3" role="alert">
          <p className="m-0 text-base font-semibold text-[#171410]">探索作品加载失败</p>
          <p className="m-0 text-sm text-[#5c5246]">
            公开作品列表暂时不可用，请稍后重试，或前往作品库浏览。
          </p>
          <div className="mt-1 flex items-center gap-4">
            <Button onClick={() => void listQuery.refetch()} disabled={listQuery.isFetching}>
              {listQuery.isFetching ? '重试中…' : '重试'}
            </Button>
            <Link className="text-sm text-[#5c5246] underline underline-offset-4" to="/demos">
              返回作品库
            </Link>
          </div>
        </div>
        <ExploreFootLinks />
      </div>
    );
  }

  if (data && data.items.length === 0) {
    return (
      <div className="relative flex h-full min-h-0 w-full flex-col items-center justify-center bg-[#f3eee5] px-6 text-[#171410]">
        {heading}
        <EmptyState
          title={page > 1 ? '这一页没有作品' : '还没有公开作品'}
          description={
            page > 1
              ? '当前页码超出了可用范围，可以回到第一页继续浏览。'
              : '作品发布并通过审核后会出现在这里。'
          }
          action={
            page > 1 ? (
              <Button onClick={() => goToPage(1)}>回到第一页</Button>
            ) : (
              <Link className="text-sm text-[#5c5246] underline underline-offset-4" to="/demos">
                返回作品库
              </Link>
            )
          }
        />
        <ExploreFootLinks />
      </div>
    );
  }

  const hasBottomLeftStack = detailQuery.isError || Boolean(data && pageCount > 1);

  return (
    <div
      data-testid="explore-canvas-shell"
      className="relative flex h-full min-h-0 w-full flex-col overflow-hidden bg-[#f3eee5] text-[#171410]"
    >
      {heading}

      <div className="relative flex-1 min-h-0 overflow-hidden">
        {sceneFailed ? (
          <div className="flex h-full min-h-0 flex-col items-center justify-center px-6 text-center">
            <p className="m-0 text-base font-semibold text-[#171410]">档案场景不可用</p>
            <p className="m-0 mt-2 max-w-md text-sm text-[#5c5246]">
              当前浏览器可能无法使用 WebGL。可重试场景，或前往作品库浏览。
            </p>
            <div className="mt-4 flex items-center gap-4">
              <Button onClick={retryScene}>重试</Button>
              <Link className="text-sm text-[#5c5246] underline underline-offset-4" to="/demos">
                返回作品库
              </Link>
            </div>
          </div>
        ) : (
          <ArchiveShowcase
            key={sceneKey}
            loading={listQuery.isPending}
            records={dataset.records}
            columns={dataset.columns}
            categories={dataset.categories}
            modelVotes={null}
            selectedId={selectedSlug ?? undefined}
            onSelectRecord={selectRecord}
            onError={handleSceneError}
            containerClassName="h-full min-h-0 w-full"
          />
        )}

        {hasBottomLeftStack ? (
          <div
            data-testid="explore-bottom-left-stack"
            className="pointer-events-none absolute bottom-4 left-6 z-20 flex flex-col items-start gap-2"
          >
            {detailQuery.isError ? (
              <div
                className="pointer-events-auto flex items-center gap-3 bg-[#f3eee5]/90 px-2.5 py-1 text-xs text-[#7c2d12]"
                role="alert"
              >
                <span>作品详情加载失败，当前展示公开摘要</span>
                <Button onClick={retryDetail} disabled={detailQuery.isFetching}>
                  {detailQuery.isFetching ? '重试中…' : '重试'}
                </Button>
              </div>
            ) : null}

            {data && pageCount > 1 ? (
              <div className="pointer-events-auto">
                <Pagination
                  page={data.page}
                  pageCount={pageCount}
                  onPageChange={goToPage}
                  disabled={listQuery.isFetching}
                />
              </div>
            ) : null}
          </div>
        ) : null}

        <ExploreFootLinks />
      </div>
    </div>
  );
}

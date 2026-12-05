import { useQuery } from '@tanstack/react-query';
import { Link, useParams, useSearchParams } from 'react-router';
import { EmptyState, ErrorState, Pagination, Skeleton } from '@/components/ui';
import { ArchiveSheet } from '@/components/archive-sheet';
import { Page, PageSection } from '@/components/layout/page';
import { getUserProfile, listUserDemos } from '@/api';
import { DemoCard } from '@/features/demo/demo-card';
import shared from './public-pages.module.css';
import styles from './AuthorPage.module.css';

/**
 * 作者主页（#425）：/u/:username。
 *
 * # 只做「公开资料 + 公开作品」
 *
 * issue 里的四个区块有两个没有数据源：社区贡献依赖关注/获赞，公开收藏夹依赖收藏域。
 * 这里不拿空区块占位——一个写着「暂无」的区块和「没有这项功能」是两种事实，
 * 混在一起会让读者以为作者真的没有贡献/收藏。等数据源落地再补区块。
 *
 * # 404 与空列表
 *
 * 用户名不存在（或账号非 active）时资料端点回 404，页面落「没有这个作者」；
 * 作者存在但没有公开作品时列表回 200 + 空数组，页面落「还没有公开作品」。
 * 两者不能混：前者是地址错了，后者是作者还没发东西。
 */

const PAGE_SIZE = 12;

function parsePage(raw: string | null): number {
  const value = Number(raw);
  return Number.isInteger(value) && value >= 1 ? value : 1;
}

export function AuthorPage() {
  const { username = '' } = useParams();
  const [searchParams, setSearchParams] = useSearchParams();
  const page = parsePage(searchParams.get('page'));

  const profile = useQuery({
    queryKey: ['author', username],
    queryFn: async () => {
      const response = await getUserProfile(username);
      // 契约只声明 200 / 404；非 200 一律当作「没有这个作者」。
      if (response.status !== 200) return null;
      return response.data;
    },
    enabled: username !== '',
  });

  const demos = useQuery({
    queryKey: ['author-demos', username, page],
    queryFn: async () => {
      const response = await listUserDemos(username, { page, pageSize: PAGE_SIZE });
      if (response.status !== 200) {
        throw new Error('作品列表加载失败（' + response.status + '）');
      }
      return response.data;
    },
    enabled: profile.data !== null && profile.data !== undefined,
  });

  const goToPage = (next: number) => {
    const params = new URLSearchParams(searchParams);
    if (next <= 1) params.delete('page');
    else params.set('page', String(next));
    setSearchParams(params, { replace: true });
  };

  if (profile.isPending) {
    return (
      <Page title="作者">
        <Skeleton lines={4} />
      </Page>
    );
  }

  if (profile.isError) {
    return (
      <Page title="作者">
        <ErrorState
          title="作者资料加载失败"
          description="请稍后重试。"
          onRetry={() => void profile.refetch()}
          retrying={profile.isFetching}
        />
      </Page>
    );
  }

  if (profile.data === null) {
    return (
      <Page title="作者">
        <EmptyState
          title="没有这个作者"
          description="用户名不存在，或者这个账号已经不可见。"
          action={
            <Link className={shared.textLink} to="/demos">
              去作品库
            </Link>
          }
        />
      </Page>
    );
  }

  const author = profile.data;
  const total = demos.data?.total ?? author.demoCount;

  return (
    <Page title={author.displayName || author.username}>
      {/* 釉面徽章别在纸的右上沿（设计文档 §5「作者页·档案纸」），
          不进通用页头的 actions 槽：那会让它悬在离姓名几百px的行末。 */}
      <ArchiveSheet
        ear="作者档案"
        className="mt-6"
        bodyClassName={styles.authorBody}
        pin={
          author.avatarUrl ? (
            <img src={author.avatarUrl} alt="" className={styles.authorBadge} />
          ) : (
            <span aria-hidden="true" className={styles.authorBadgeEmpty}>
              {Array.from((author.displayName || author.username).trim())[0]?.toUpperCase() ?? '作'}
            </span>
          )
        }
      >
        <p className={styles.authorHandle + ' m-0'}>@{author.username}</p>
        <p className={styles.authorMeta + ' m-0 mt-1'}>
          加入于 {new Date(author.joinedAt).toLocaleDateString('zh-CN')} · 公开作品 {total} 件
        </p>
        {author.bio ? <p className={styles.authorBio + ' m-0 mt-2'}>{author.bio}</p> : null}
      </ArchiveSheet>

      <PageSection title="公开作品">
        {demos.isError ? (
          <ErrorState
            title="作品列表加载失败"
            description="请稍后重试。"
            onRetry={() => void demos.refetch()}
            retrying={demos.isFetching}
          />
        ) : null}

        {demos.isPending ? <Skeleton lines={3} lineHeight="h-24" /> : null}

        {demos.data && demos.data.items.length === 0 ? (
          <EmptyState title="还没有公开作品" description="作者发布并通过审核的作品会出现在这里。" />
        ) : null}

        {demos.data && demos.data.items.length > 0 ? (
          <>
            {/* 窄版心（768px）：网格最多 2 列，不写 lg 档 */}
            <ul className="m-0 grid list-none grid-cols-1 gap-x-4 gap-y-7 p-0 sm:grid-cols-2 sm:gap-x-6">
              {demos.data.items.map((demo) => (
                <li key={demo.slug}>
                  <DemoCard demo={{ ...demo, matchedIn: 'title' }} />
                </li>
              ))}
            </ul>

            <div className="mt-4 flex items-center justify-between">
              <span className={shared.mono + ' whitespace-nowrap text-sm text-[var(--ink-4)]'}>
                共 {total} 个作品
              </span>
              <Pagination
                page={demos.data.page}
                pageCount={Math.max(1, Math.ceil(demos.data.total / demos.data.pageSize))}
                onPageChange={goToPage}
                disabled={demos.isFetching}
              />
            </div>
          </>
        ) : null}
      </PageSection>
    </Page>
  );
}

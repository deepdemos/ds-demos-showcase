import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { ArchiveSheet } from '@/components/archive-sheet';
import { listRelatedDemos } from '@/api';
import { useOpenDemo } from './use-open-demo';
import styles from '@/routes/detail-pages.module.css';

/**
 * 相关作品（内容信号：共用分类 / 共用模型 / 同一作者）。
 *
 * 三个刻意的选择：
 * - **读不到或为空就整块不渲染**。
 * - **不显示「因为共用 3D建模」**。
 * - **不按流量排**。
 */
export function RelatedSection({ slug }: { slug: string }) {
  const query = useQuery({
    queryKey: ['related', slug],
    queryFn: async () => {
      const response = await listRelatedDemos(slug);
      if (response.status !== 200) throw new Error(`相关作品加载失败（HTTP ${response.status}）`);
      return response.data;
    },
    staleTime: 5 * 60 * 1000,
    retry: false,
  });

  const items = query.data?.items ?? [];
  if (query.isError || items.length === 0) return null;

  return (
    <ArchiveSheet id="related-heading" ear="相关作品" aside={`${items.length} 件`}>
      <ul className={'m-0 ' + styles.relatedList}>
        {items.map((item) => (
          <RelatedRow
            key={item.slug}
            slug={item.slug}
            title={item.title ?? item.slug}
            classifications={item.classifications ?? []}
            coverUrl={item.coverUrl}
          />
        ))}
      </ul>
    </ArchiveSheet>
  );
}

/** 相关作品的一行：点进去同样先备好详情再做过场，只是行不是夹体，不参与共享元素。 */
function RelatedRow({
  slug,
  title,
  classifications,
  coverUrl,
}: {
  slug: string;
  title: string;
  classifications: { label: string }[];
  coverUrl?: string | null;
}) {
  const open = useOpenDemo(slug, '/demos/' + slug);
  return (
    <li>
      <Link
        to={'/demos/' + slug}
        viewTransition
        className={styles.relatedItem}
        onClick={open.onClick}
        onPointerEnter={open.onPointerEnter}
        onFocus={open.onFocus}
        aria-busy={open.pending || undefined}
      >
        {coverUrl ? (
          <span className={styles.thumbSm}>
            <img src={coverUrl} alt="" />
          </span>
        ) : null}
        <span className="min-w-0 flex-1">
          <span className={'block truncate ' + styles.relatedTitle}>{title}</span>
          {classifications.length ? (
            <span className={'mt-0.5 block truncate ' + styles.relatedMeta}>
              {classifications.map((c) => c.label).join(' · ')}
            </span>
          ) : null}
        </span>
      </Link>
    </li>
  );
}

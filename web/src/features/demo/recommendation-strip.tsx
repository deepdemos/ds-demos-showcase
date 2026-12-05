import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { cardMetaParts, formatArchiveNo } from '@/features/demo/demo-card';
import { listRecommendations, type DemoSummary } from '@/api';
import shared from '@/routes/public-pages.module.css';

/** 纸签耳签上的字：有编号写编号，没有就写分类；都没有写「未分类」。 */
export function slipEar(item: DemoSummary): string {
  return formatArchiveNo(item.no) ?? item.classifications?.[0]?.label ?? '未分类';
}

export interface RecommendationStripProps {
  /** 由外层容器直接传入已加载的推荐项；省略时组件自行查询。 */
  items?: readonly DemoSummary[];
  /** 当前在顶部轮播大窗中展示的作品 slug，用于高亮对应卡片。 */
  activeSlug?: string;
  /** 悬停或聚焦卡片时通知顶部轮播大窗切换展示项。 */
  onFocusItem?: (slug: string) => void;
  /** 可选容器附加样式类。 */
  className?: string;
}

/** 共享推荐列表查询：统一 queryKey 与缓存策略，避免页面内重复请求。 */
export function useRecommendations(enabled = true) {
  return useQuery({
    queryKey: ['recommendations'],
    queryFn: async () => {
      const res = await listRecommendations({ limit: 6 });
      if (res.status !== 200) throw new Error(`推荐加载失败（HTTP ${res.status}）`);
      return res.data.items;
    },
    // 现算的改动频次很低：浏览一件作品就可能改一次排序，但那不值得每次进列表页都重算。
    staleTime: 5 * 60 * 1000,
    retry: false,
    enabled,
  });
}

/**
 * 「为你推荐」条。
 *
 * 只在登录后才可能有内容，而「未登录」与「还没有推荐」在界面上是同一种处置：
 * 整块不渲染。区别在接口上（401 vs 空数组），不在界面上——给访客看一句
 * 「登录后为你推荐」既占地方又泄了「我们知道你是谁」的错觉。
 *
 * 放在列表页顶部而不是详情页：详情页已经有「相关作品」，那是「这件作品旁边有什么」，
 * 这里是「你可能会想看的」，两件事，别塞进同一个区块。
 */
export function RecommendationStrip({
  items: controlledItems,
  activeSlug,
  onFocusItem,
  className,
}: RecommendationStripProps = {}) {
  const query = useRecommendations(controlledItems === undefined);

  const items = controlledItems ?? (query.isError ? [] : (query.data ?? []));
  if (items.length === 0) return null;

  return (
    <section
      className={className ? `${shared.rec} ${className}` : shared.rec}
      aria-labelledby="recommendation-heading"
    >
      <div className={shared.recHead}>
        <h2 id="recommendation-heading" className={shared.recTitle}>
          为你推荐
        </h2>
      </div>
      <ul className={shared.recList}>
        {items.map((item) => {
          // 「正被翻开的那一张」只靠 data-active 表达：选中的样子写在样式表里，不由调用方拼
          const isActive = Boolean(activeSlug && item.slug === activeSlug);
          return (
            <li key={item.slug}>
              <Link
                to={`/demos/${item.slug}`}
                className={shared.recCard}
                data-active={isActive ? 'true' : undefined}
                onMouseEnter={() => onFocusItem?.(item.slug)}
                onFocus={() => onFocusItem?.(item.slug)}
              >
                <span className={`pp-ear pp-ear--start ${shared.recEar}`} aria-hidden="true">
                  {slipEar(item)}
                </span>
                <span className={shared.recCardInner}>
                  {item.coverUrl ? (
                    <span className={shared.thumbSm}>
                      <img src={item.coverUrl} alt="" decoding="async" />
                    </span>
                  ) : (
                    <span className={shared.thumbSmEmpty} aria-hidden="true" />
                  )}
                  <span className={shared.recBody}>
                    <span className={shared.recName}>{item.title ?? '（无标题）'}</span>
                    {/* 耳签已经写了编号 / 分类，第二行换成作者 · 类型 · 评分，不把分类念两遍 */}
                    <span className={shared.recMeta}>{cardMetaParts(item).join(' · ')}</span>
                  </span>
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

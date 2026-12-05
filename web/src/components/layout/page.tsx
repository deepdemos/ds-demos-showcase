import { createContext, useContext, type ReactNode } from 'react';
import type { PageWidth } from '@/app/routes';

// 五档宽度取 tokens.css 的 --w-*：改版心只改令牌，这里与 routes.ts 的声明都不用动
const WIDTH_CLASS: Record<PageWidth, string> = {
  auth: 'max-w-[var(--w-auth)]',
  form: 'max-w-[var(--w-form)]',
  narrow: 'max-w-[var(--w-narrow)]',
  default: 'max-w-[var(--w-default)]',
  wide: 'max-w-[var(--w-wide)]',
};

/** 路由层用清单里的 width 包住页面；页面自己写错也覆盖不了。 */
const PageWidthContext = createContext<PageWidth | null>(null);

export function PageWidthProvider({ width, children }: { width: PageWidth; children: ReactNode }) {
  return <PageWidthContext.Provider value={width}>{children}</PageWidthContext.Provider>;
}

export interface PageHeaderProps {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  eyebrow?: ReactNode;
}

/** 页面抬头：h1、说明、一组主/次操作。 */
export function PageHeader({ title, description, actions, eyebrow }: PageHeaderProps) {
  return (
    <header className="pp-page-header flex flex-col gap-4 pb-5 sm:flex-row sm:items-end sm:justify-between">
      <div className="min-w-0">
        {eyebrow ? <p className="pp-mono-label m-0 mb-2 text-[var(--ink-4)]">{eyebrow}</p> : null}
        <h1 className="pp-page-title m-0 text-[var(--ink-1)]">{title}</h1>
        {description ? (
          <p className="m-0 mt-2 max-w-[62ch] text-sm leading-relaxed text-[var(--ink-3)]">
            {description}
          </p>
        ) : null}
      </div>
      {actions ? (
        <div className="flex shrink-0 flex-wrap items-center gap-2 pb-0.5">{actions}</div>
      ) : null}
    </header>
  );
}

export interface PageSectionProps {
  title?: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
}

/** 页面里的一段；标题与操作同一行，移动端堆叠。 */
export function PageSection({
  title,
  description,
  actions,
  children,
  className = '',
}: PageSectionProps) {
  return (
    <section className={'pp-section-reveal mt-8 ' + className}>
      {title || actions ? (
        <div className="mb-4 flex flex-col gap-2 sm:flex-row sm:items-baseline sm:justify-between">
          <div className="min-w-0">
            {title ? (
              <h2 className="m-0 text-lg font-semibold leading-snug tracking-[0.01em] text-[var(--ink-1)]">
                {title}
              </h2>
            ) : null}
            {description ? (
              <p className="m-0 mt-1 text-sm text-[var(--ink-3)]">{description}</p>
            ) : null}
          </div>
          {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
        </div>
      ) : null}
      {children}
    </section>
  );
}

export interface PageProps {
  title?: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  eyebrow?: ReactNode;
  width?: PageWidth;
  hideHeader?: boolean;
  children: ReactNode;
}

/**
 * 页面外壳：宽度、留白、抬头。
 *
 * 页面不再自己写 max-w-* 与 px-4 py-8；五档宽度是站点级决定，
 * 视觉负责人换样式时只改这里。
 */
export function Page({
  title,
  description,
  actions,
  eyebrow,
  width = 'default',
  hideHeader = false,
  children,
}: PageProps) {
  // 路由层已经按 routes.ts 声明了宽度时，以清单为准；独立渲染（如单测）才看 props。
  const routeWidth = useContext(PageWidthContext);
  const effectiveWidth = routeWidth ?? width;
  return (
    <div
      data-testid="page"
      data-page-width={effectiveWidth}
      className={'mx-auto w-full px-4 py-8 sm:px-6 lg:px-8 ' + WIDTH_CLASS[effectiveWidth]}
    >
      {!hideHeader && title !== undefined ? (
        <PageHeader title={title} description={description} actions={actions} eyebrow={eyebrow} />
      ) : null}
      {children}
    </div>
  );
}

import { useEffect, useId, useRef, type FormEventHandler, type ReactNode } from 'react';

export interface ArchiveSheetProps {
  /** 题签：这张附页叫什么（「档案信息」「版本历史」）。 */
  ear: ReactNode;
  /** 题签右侧的等宽小字：编号、件数这类索引信息，不抢题签。 */
  aside?: ReactNode;
  /**
   * 题签的标签名；默认 h2，一张附页内部再分节时用 h3。
   * 封面页用 p：那时耳签只是「编号 · 分类」的标签，这张纸的标题是纸上的题名（h1）。
   */
  as?: 'h2' | 'h3' | 'p';
  /** 题签的 id；页面别处要用 aria-labelledby 指向它时传，不传则自动生成。 */
  id?: string;
  /** 纸本身是什么元素：表单附页把纸直接做成 form，耳签才真正属于这张表单。默认 div。 */
  bodyAs?: 'div' | 'form';
  /** bodyAs 为 form 时的提交回调。 */
  onSubmit?: FormEventHandler<HTMLFormElement>;
  /** 别在纸沿上的物件（头像徽章、回形针）：由调用方绝对定位到 section 的坐标系。 */
  pin?: ReactNode;
  className?: string;
  earClassName?: string;
  bodyClassName?: string;
  children: ReactNode;
}

/**
 * 带题签的档案附页：全站唯一的「耳签 + 纸」配方（样式在 folder.css 的 .pp-filed）。
 * 耳签贴在纸的左上角；相邻两张附页之间由配方留出间距，页面不要再自己加 margin。
 * 题签放得下就一行，放不下就换行、自己长高——耳签不截断（M-06）。
 */
export function ArchiveSheet({
  ear,
  aside,
  as: Heading = 'h2',
  id,
  bodyAs = 'div',
  onSubmit,
  pin,
  className = '',
  earClassName = '',
  bodyClassName = '',
  children,
}: ArchiveSheetProps) {
  const autoId = useId();
  const headingId = id ?? autoId;
  const bodyClass = 'pp-filed__body ' + bodyClassName;

  // M-06「贴签」：题签的字真的换了（筛选生效、翻页）才播一次落下。
  // 首次挂载、与题签无关的重渲染都不播——列表重渲染时反复重放会变成噪音
  const earKey = typeof ear === 'string' ? ear : null;
  const lastEarKey = useRef(earKey);
  const tagged = earKey !== null && earKey !== lastEarKey.current;
  useEffect(() => {
    lastEarKey.current = earKey;
  }, [earKey]);
  return (
    <section className={'pp-filed ' + className} aria-labelledby={headingId}>
      <Heading id={headingId} className={'pp-filed__ear pp-ear pp-ear--start ' + earClassName}>
        <span
          key={earKey ?? undefined}
          className={'pp-filed__ear-label' + (tagged ? ' is-tagged' : '')}
        >
          {ear}
        </span>
        {/* 题签与旁注之间留一个真空格：耳是 inline-flex，空格不占宽，读屏却能把两段分开念 */}
        {aside !== undefined ? (
          <>
            {' '}
            <span className="pp-filed__aside">{aside}</span>
          </>
        ) : null}
      </Heading>
      {pin}
      {bodyAs === 'form' ? (
        <form className={bodyClass} onSubmit={onSubmit}>
          {children}
        </form>
      ) : (
        <div className={bodyClass}>{children}</div>
      )}
    </section>
  );
}

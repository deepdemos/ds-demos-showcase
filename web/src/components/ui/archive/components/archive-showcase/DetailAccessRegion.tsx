import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react';
import { GhostButton } from '../ui';
import type { ArchiveRecord } from '../../data';
import { sanitizeHttpUrl } from '../../url';
import { categoryLabel } from './shared';

export interface DetailAccessRegionHandle {
  focusToggle: () => void;
  containsActiveElement: () => boolean;
}

export interface DetailAccessRegionProps {
  visible: boolean;
  open: boolean;
  record: ArchiveRecord | undefined;
  promptText: string;
  onToggle: () => void;
  onCopyPrompt: () => void;
  onFocusIn: () => void;
}

export const DetailAccessRegion = forwardRef<DetailAccessRegionHandle, DetailAccessRegionProps>(
  function DetailAccessRegion(
    { visible, open, record, promptText, onToggle, onCopyPrompt, onFocusIn },
    ref,
  ) {
    const rootRef = useRef<HTMLDivElement | null>(null);
    const toggleRef = useRef<HTMLButtonElement | null>(null);
    const contentRef = useRef<HTMLElement | null>(null);
    const copyRef = useRef<HTMLButtonElement | null>(null);
    const sourceRef = useRef<HTMLAnchorElement | null>(null);

    useImperativeHandle(
      ref,
      () => ({
        focusToggle: () => {
          toggleRef.current?.focus({ preventScroll: true });
        },
        containsActiveElement: () => Boolean(rootRef.current?.contains(document.activeElement)),
      }),
      [],
    );

    const sourceUrl = record ? sanitizeHttpUrl(record.source) : '';

    useEffect(() => {
      if (!visible || !open) {
        if (!open && contentRef.current && contentRef.current.contains(document.activeElement)) {
          toggleRef.current?.focus({ preventScroll: true });
        }
        if (contentRef.current) contentRef.current.scrollTop = 0;
        return;
      }
      if (
        (!promptText && document.activeElement === copyRef.current) ||
        (!sourceUrl && document.activeElement === sourceRef.current)
      ) {
        contentRef.current?.focus({ preventScroll: true });
      }
    }, [visible, open, promptText, sourceUrl]);

    const meta = record
      ? [record.id, categoryLabel(record.category), record.date, record.en]
          .filter(Boolean)
          .join(' · ')
      : '';

    return (
      <div
        id="detail-access"
        ref={rootRef}
        className="detail-access"
        hidden={!visible}
        onFocus={onFocusIn}
      >
        <GhostButton
          id="detail-access-toggle"
          ref={toggleRef}
          aria-expanded={visible && open}
          aria-controls="detail-access-content"
          onClick={onToggle}
        >
          {visible && open ? '收起详情' : '查看详情'}
        </GhostButton>
        <section
          id="detail-access-content"
          ref={contentRef}
          tabIndex={0}
          aria-labelledby="detail-access-title"
          hidden={!visible || !open}
        >
          <h2 id="detail-access-title">{record?.title ?? ''}</h2>
          <p id="detail-access-meta">{meta}</p>
          <h3>描述</h3>
          <p id="detail-access-description">{record?.abstract ?? ''}</p>
          <h3>第一轮提示词</h3>
          <p id="detail-access-prompt">{promptText || '暂无首轮提示词。'}</p>
          <GhostButton
            id="detail-access-copy"
            ref={copyRef}
            hidden={!promptText}
            onClick={onCopyPrompt}
          >
            复制提示词
          </GhostButton>
          <h3>档案记录</h3>
          <p id="detail-access-findings">{record ? record.findings.join('\n') : ''}</p>
          <a
            id="detail-access-source"
            ref={sourceRef}
            href={sourceUrl || undefined}
            hidden={!sourceUrl}
            target="_blank"
            rel="noopener noreferrer"
          >
            打开原作品 ↗
          </a>
        </section>
      </div>
    );
  },
);

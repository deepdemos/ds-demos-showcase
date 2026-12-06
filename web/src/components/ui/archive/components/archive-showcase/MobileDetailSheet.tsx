import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { GhostButton } from '../ui';
import type { ArchiveRecord } from '../../data';
import { MistDissolveSurface } from '../../mist-dissolve-surface';
import { MIST_RETURN_DURATION_MS } from '../../mist-etch-dissolve';
import { modelProvider, modelProviderAssetPath } from '../../model-provider';
import { sanitizeHttpUrl } from '../../url';
import { categoryLabel } from './shared';

export type MobileSheetState = 'off' | 'bar' | 'open';

export interface MobileDetailSheetHandle {
  finish: () => void;
  focusExpand: () => void;
  focusCollapse: () => void;
  queueBarExpandFocus: () => void;
  showCopiedFeedback: (record: ArchiveRecord) => void;
  clearCopiedFeedback: () => void;
}

export interface MobileDetailSheetProps {
  sheetState: MobileSheetState;
  record: ArchiveRecord | undefined;
  promptText: string;
  animated: boolean;
  coarse: boolean;
  isPortrait: boolean;
  modalOpen: boolean;
  modalSiblingsInert: boolean;
  resolveAssetUrl: (path: string) => string;
  onToggleSheet: () => void;
  onCopyPrompt: () => void;
  onReturnFocusToScene: () => void;
  onSheetStateDomChange: (state: string) => void;
}

export const MobileDetailSheet = forwardRef<MobileDetailSheetHandle, MobileDetailSheetProps>(
  function MobileDetailSheet(
    {
      sheetState,
      record,
      promptText,
      animated,
      coarse,
      isPortrait,
      modalOpen,
      modalSiblingsInert,
      resolveAssetUrl,
      onToggleSheet,
      onCopyPrompt,
      onReturnFocusToScene,
      onSheetStateDomChange,
    },
    ref,
  ) {
    const sheetRef = useRef<HTMLElement | null>(null);
    const barRef = useRef<HTMLDivElement | null>(null);
    const bodyRef = useRef<HTMLDivElement | null>(null);
    const headRef = useRef<HTMLElement | null>(null);
    const providerRef = useRef<HTMLImageElement | null>(null);
    const titleRef = useRef<HTMLHeadingElement | null>(null);
    const modelRef = useRef<HTMLParagraphElement | null>(null);
    const sec0Ref = useRef<HTMLDivElement | null>(null);
    const sec1Ref = useRef<HTMLDivElement | null>(null);
    const sec2Ref = useRef<HTMLDivElement | null>(null);
    const footRef = useRef<HTMLElement | null>(null);
    const scrollRef = useRef<HTMLDivElement | null>(null);
    const expandBtnRef = useRef<HTMLButtonElement | null>(null);
    const collapseBtnRef = useRef<HTMLButtonElement | null>(null);
    const barSourceRef = useRef<HTMLAnchorElement | null>(null);
    const copyBtnRef = useRef<HTMLButtonElement | null>(null);
    const bodySourceRef = useRef<HTMLAnchorElement | null>(null);

    const barSurfaceRef = useRef<MistDissolveSurface | null>(null);
    const bodySurfaceRef = useRef<MistDissolveSurface | null>(null);
    const targetStateRef = useRef<MobileSheetState>('off');
    const pendingBarFocusRef = useRef(false);
    const copiedTimerRef = useRef(0);
    const [copiedRecord, setCopiedRecord] = useState<ArchiveRecord | undefined>(undefined);

    const clearCopiedFeedback = useCallback(() => {
      if (copiedTimerRef.current) {
        window.clearTimeout(copiedTimerRef.current);
        copiedTimerRef.current = 0;
      }
      setCopiedRecord(undefined);
    }, []);

    const showCopiedFeedback = useCallback(
      (targetRecord: ArchiveRecord) => {
        clearCopiedFeedback();
        setCopiedRecord(targetRecord);
        copiedTimerRef.current = window.setTimeout(() => {
          copiedTimerRef.current = 0;
          setCopiedRecord(undefined);
        }, 1800);
      },
      [clearCopiedFeedback],
    );

    useLayoutEffect(() => {
      const sheetEl = sheetRef.current;
      if (!sheetEl) return;
      if (sheetEl.dataset.state === undefined) {
        sheetEl.dataset.state = 'off';
        sheetEl.hidden = true;
      }
    }, []);

    useEffect(() => {
      const sheetEl = sheetRef.current;
      const barEl = barRef.current;
      const headEl = headRef.current;
      const provEl = providerRef.current;
      const titleEl = titleRef.current;
      const modelEl = modelRef.current;
      const s0 = sec0Ref.current;
      const s1 = sec1Ref.current;
      const s2 = sec2Ref.current;
      const footEl = footRef.current;
      if (
        !sheetEl ||
        !barEl ||
        !headEl ||
        !provEl ||
        !titleEl ||
        !modelEl ||
        !s0 ||
        !s1 ||
        !s2 ||
        !footEl
      ) {
        return;
      }

      const barSurf = new MistDissolveSurface({
        svgHost: sheetEl,
        blocks: [{ el: barEl, variant: 'text', cols: 10, rows: 3 }],
        revealDuration: MIST_RETURN_DURATION_MS,
        hideDuration: 380,
      });
      const bodySurf = new MistDissolveSurface({
        svgHost: sheetEl,
        blocks: [
          {
            el: headEl,
            variant: 'text',
            cols: 10,
            rows: 3,
            delay: 0,
            span: 0.72,
            hideDelay: 0,
            hideSpan: 0.8,
          },
          {
            el: provEl,
            variant: 'icon',
            cols: 5,
            rows: 5,
            delay: 0.04,
            span: 0.7,
            hideDelay: 0.04,
            hideSpan: 0.8,
          },
          {
            el: titleEl,
            variant: 'text',
            cols: 10,
            rows: 4,
            delay: 0.1,
            span: 0.72,
            hideDelay: 0.02,
            hideSpan: 0.8,
          },
          {
            el: modelEl,
            variant: 'text',
            cols: 10,
            rows: 3,
            delay: 0.14,
            span: 0.7,
            hideDelay: 0.04,
            hideSpan: 0.8,
          },
          ...[s0, s1, s2].map((section, index) => ({
            el: section,
            variant: 'text' as const,
            cols: 12,
            rows: 4,
            delay: 0.18 + index * 0.06,
            span: 0.68,
            hideDelay: 0.06 + index * 0.02,
            hideSpan: 0.8,
          })),
          {
            el: footEl,
            variant: 'text',
            cols: 10,
            rows: 3,
            delay: 0.28,
            span: 0.7,
            hideDelay: 0.12,
            hideSpan: 0.8,
          },
        ],
        revealDuration: MIST_RETURN_DURATION_MS,
        hideDuration: 380,
      });

      barSurfaceRef.current = barSurf;
      bodySurfaceRef.current = bodySurf;
      return () => {
        clearCopiedFeedback();
        barSurf.dispose();
        bodySurf.dispose();
        barSurfaceRef.current = null;
        bodySurfaceRef.current = null;
        targetStateRef.current = 'off';
      };
    }, [clearCopiedFeedback]);

    useImperativeHandle(
      ref,
      () => ({
        finish: () => {
          barSurfaceRef.current?.finish();
          bodySurfaceRef.current?.finish();
        },
        focusExpand: () => {
          pendingBarFocusRef.current = false;
          expandBtnRef.current?.focus({ preventScroll: true });
        },
        focusCollapse: () => {
          pendingBarFocusRef.current = false;
          collapseBtnRef.current?.focus({ preventScroll: true });
        },
        queueBarExpandFocus: () => {
          pendingBarFocusRef.current = true;
        },
        showCopiedFeedback,
        clearCopiedFeedback,
      }),
      [clearCopiedFeedback, showCopiedFeedback],
    );

    const sourceUrl = record ? sanitizeHttpUrl(record.source) : '';

    useEffect(() => {
      const sheetEl = sheetRef.current;
      const barEl = barRef.current;
      const bodyEl = bodyRef.current;
      const scrollEl = scrollRef.current;
      const barSurf = barSurfaceRef.current;
      const bodySurf = bodySurfaceRef.current;
      if (!sheetEl || !barEl || !bodyEl || !scrollEl || !barSurf || !bodySurf) {
        return;
      }

      const prev = targetStateRef.current;
      if (sheetState === prev) {
        if (sheetState !== 'off' && record) {
          if (
            sheetState === 'bar' &&
            !sourceUrl &&
            document.activeElement === barSourceRef.current
          ) {
            expandBtnRef.current?.focus({ preventScroll: true });
          }
          if (
            sheetState === 'open' &&
            ((!promptText && document.activeElement === copyBtnRef.current) ||
              (!sourceUrl && document.activeElement === bodySourceRef.current))
          ) {
            collapseBtnRef.current?.focus({ preventScroll: true });
          }
        }
        return;
      }

      targetStateRef.current = sheetState;
      const canAnim = animated && coarse && isPortrait && !document.hidden;

      if (sheetState === 'off') {
        pendingBarFocusRef.current = false;
        if (!modalOpen && sheetEl.contains(document.activeElement)) {
          onReturnFocusToScene();
        }
        sheetEl.inert = true;
        onSheetStateDomChange('off');

        const finalizeOff = () => {
          if (targetStateRef.current !== 'off') return;
          barSurf.cancel();
          bodySurf.cancel();
          sheetEl.hidden = true;
          barEl.hidden = true;
          bodyEl.hidden = true;
          sheetEl.dataset.state = 'off';
          scrollEl.scrollTop = 0;
          clearCopiedFeedback();
        };

        if (canAnim && prev !== 'off' && !sheetEl.hidden) {
          const closingBody = !bodyEl.hidden;
          sheetEl.dataset.state = closingBody ? 'closing-open' : 'closing-bar';
          if (closingBody) bodySurf.hide(true, finalizeOff);
          else barSurf.hide(true, finalizeOff);
        } else {
          finalizeOff();
        }
        return;
      }

      if (!record) return;
      onSheetStateDomChange(sheetState);
      sheetEl.hidden = false;

      if (sheetState === 'bar') {
        if (prev === 'open' && canAnim && !bodyEl.hidden) {
          const returnFocus = bodyEl.contains(document.activeElement);
          if (returnFocus) {
            onReturnFocusToScene();
          }
          sheetEl.inert = true;
          sheetEl.dataset.state = 'closing-open';
          bodySurf.hide(true, () => {
            if (targetStateRef.current !== 'bar') return;
            sheetEl.inert = modalSiblingsInert;
            bodyEl.hidden = true;
            scrollEl.scrollTop = 0;
            sheetEl.dataset.state = 'bar';
            barEl.hidden = false;
            const shouldFocusExpand = returnFocus || pendingBarFocusRef.current;
            pendingBarFocusRef.current = false;
            if (
              shouldFocusExpand &&
              (document.activeElement?.id === 'three-scene' ||
                document.activeElement === document.body)
            ) {
              expandBtnRef.current?.focus({ preventScroll: true });
            }
            barSurf.reveal(animated);
          });
          return;
        }

        bodySurf.cancel();
        sheetEl.inert = modalSiblingsInert;
        barEl.hidden = false;
        if (
          pendingBarFocusRef.current ||
          bodyEl.contains(document.activeElement) ||
          (!sourceUrl && document.activeElement === barSourceRef.current)
        ) {
          pendingBarFocusRef.current = false;
          expandBtnRef.current?.focus({ preventScroll: true });
        }
        bodyEl.hidden = true;
        scrollEl.scrollTop = 0;
        sheetEl.dataset.state = 'bar';
        barSurf.reveal(prev === 'off' && canAnim);
        return;
      }

      pendingBarFocusRef.current = false;
      barSurf.cancel();
      sheetEl.inert = modalSiblingsInert;
      sheetEl.dataset.state = 'open';
      bodyEl.hidden = false;
      if (barEl.contains(document.activeElement)) {
        collapseBtnRef.current?.focus({ preventScroll: true });
      }
      barEl.hidden = true;
      bodySurf.reveal(canAnim);
    }, [
      sheetState,
      record,
      promptText,
      sourceUrl,
      animated,
      coarse,
      isPortrait,
      modalOpen,
      modalSiblingsInert,
      clearCopiedFeedback,
      onReturnFocusToScene,
      onSheetStateDomChange,
    ]);

    useEffect(() => {
      const sheetEl = sheetRef.current;
      if (!sheetEl) return;
      if (
        sheetState === 'off' ||
        sheetEl.dataset.state === 'closing-open' ||
        sheetEl.dataset.state === 'closing-bar'
      ) {
        sheetEl.inert = true;
      } else {
        sheetEl.inert = modalSiblingsInert;
      }
    }, [modalSiblingsInert, sheetState]);

    const prov = record ? modelProvider(record.en) : undefined;
    const copied = Boolean(promptText && record && copiedRecord === record);
    let hostLabel = 'DEEPDEMOS ARCHIVE';
    if (sourceUrl) {
      try {
        hostLabel = new URL(sourceUrl).hostname;
      } catch {
        hostLabel = 'DEEPDEMOS ARCHIVE';
      }
    }
    const metaText = record
      ? [record.id, categoryLabel(record.category), record.date].filter(Boolean).join(' · ')
      : '';

    return (
      <section
        id="mobile-detail-sheet"
        ref={sheetRef}
        className="mobile-detail-sheet"
        aria-label="作品详情"
      >
        <div ref={barRef} className="mobile-sheet-bar">
          <GhostButton
            id="mobile-sheet-expand"
            ref={expandBtnRef}
            data-action="toggle-detail-sheet"
            aria-expanded="false"
            aria-controls="mobile-sheet-body"
            onClick={onToggleSheet}
          >
            展开详情 ↑
          </GhostButton>
          <span className="mobile-sheet-bar-sep" aria-hidden="true" hidden={!sourceUrl} />
          <a
            id="mobile-sheet-bar-source"
            ref={barSourceRef}
            href={sourceUrl || undefined}
            hidden={!sourceUrl}
            target="_blank"
            rel="noopener noreferrer"
          >
            打开原作品 ↗
          </a>
        </div>
        <div id="mobile-sheet-body" ref={bodyRef} className="mobile-sheet-body" hidden>
          <header ref={headRef} className="mobile-sheet-head">
            <span id="mobile-sheet-meta" className="mobile-sheet-meta">
              {metaText}
            </span>
            <GhostButton
              id="mobile-sheet-collapse"
              ref={collapseBtnRef}
              data-action="toggle-detail-sheet"
              aria-expanded="true"
              aria-controls="mobile-sheet-body"
              onClick={onToggleSheet}
            >
              收起 ↓
            </GhostButton>
          </header>
          <div
            id="mobile-sheet-scroll"
            ref={scrollRef}
            className="mobile-sheet-scroll"
            tabIndex={0}
            role="region"
            aria-label="详情正文"
          >
            <div className="mobile-sheet-title-row">
              <img
                id="mobile-sheet-provider"
                ref={providerRef}
                className="mobile-sheet-provider"
                src={prov ? resolveAssetUrl(modelProviderAssetPath(prov)) : undefined}
                alt=""
                aria-hidden="true"
                hidden={!prov}
              />
              <h2 id="mobile-sheet-title" ref={titleRef} className="mobile-sheet-title">
                {record?.title ?? ''}
              </h2>
            </div>
            <p id="mobile-sheet-model" ref={modelRef} className="mobile-sheet-model">
              {record?.en ?? ''}
            </p>
            <div ref={sec0Ref} className="mobile-sheet-section">
              <h3>描述</h3>
              <p id="mobile-sheet-description">{record?.abstract ?? ''}</p>
            </div>
            <div ref={sec1Ref} className="mobile-sheet-section">
              <div className="mobile-sheet-section-head">
                <h3>第一轮提示词</h3>
                <GhostButton
                  id="mobile-sheet-copy"
                  ref={copyBtnRef}
                  data-action="copy-detail-prompt"
                  data-copied={String(copied)}
                  hidden={!promptText}
                  onClick={onCopyPrompt}
                >
                  {copied ? '已复制 ✓' : '复制提示词'}
                </GhostButton>
              </div>
              <p id="mobile-sheet-prompt">{promptText || '暂无首轮提示词。'}</p>
            </div>
            <div ref={sec2Ref} className="mobile-sheet-section">
              <h3>档案记录</h3>
              <p id="mobile-sheet-findings">{record ? record.findings.join('\n') : ''}</p>
            </div>
          </div>
          <footer ref={footRef} className="mobile-sheet-foot">
            <span id="mobile-sheet-host" className="mobile-sheet-host">
              {hostLabel}
            </span>
            <a
              id="mobile-sheet-source"
              ref={bodySourceRef}
              href={sourceUrl || undefined}
              hidden={!sourceUrl}
              target="_blank"
              rel="noopener noreferrer"
            >
              打开原作品 ↗
            </a>
          </footer>
        </div>
      </section>
    );
  },
);

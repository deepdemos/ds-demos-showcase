import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef } from 'react';
import { GhostButton, Input } from '../ui';
import type { ArchiveRecord } from '../../data';
import { MistModalTransition } from '../../mist-dissolve-surface';
import styles from './SearchModal.module.css';

export interface SearchModalHandle {
  hide: (reduced: boolean, onFinished: () => void) => void;
  finish: () => void;
  focusInput: () => void;
}

export interface SearchModalProps {
  open: boolean;
  closing: boolean;
  records: readonly ArchiveRecord[];
  categories: readonly string[];
  query: string;
  filter: string;
  reduced: boolean;
  onQueryChange: (value: string) => void;
  onFilterChange: (category: string) => void;
  onSelectRecord: (record: ArchiveRecord, index: number) => void;
  onReset: () => void;
  onClose: () => void;
}

export const SearchModal = forwardRef<SearchModalHandle, SearchModalProps>(function SearchModal(
  {
    open,
    closing,
    records,
    categories,
    query,
    filter,
    reduced,
    onQueryChange,
    onFilterChange,
    onSelectRecord,
    onReset,
    onClose,
  },
  ref,
) {
  const backdropRef = useRef<HTMLDivElement | null>(null);
  const panelRef = useRef<HTMLElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const transitionRef = useRef<MistModalTransition | null>(null);

  const focusInput = useCallback(() => {
    searchInputRef.current?.focus();
  }, []);

  useEffect(() => {
    if (!open) {
      transitionRef.current?.dispose();
      transitionRef.current = null;
      return;
    }
    const backdrop = backdropRef.current;
    const panel = panelRef.current;
    if (!backdrop || !panel) return;
    backdrop.hidden = true;
    const transition = new MistModalTransition(backdrop, panel);
    transitionRef.current = transition;
    transition.show(reduced);
    const raf = requestAnimationFrame(() => {
      if (backdrop.isConnected && !closing) {
        searchInputRef.current?.focus();
      }
    });
    return () => {
      cancelAnimationFrame(raf);
      transition.dispose();
      if (transitionRef.current === transition) {
        transitionRef.current = null;
      }
    };
    // Only mount transition when modal opens/closes, matching original MistModalTransition lifecycle.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useImperativeHandle(
    ref,
    () => ({
      hide: (isReduced, onFinished) => {
        if (!transitionRef.current) {
          onFinished();
          return;
        }
        transitionRef.current.hide(isReduced, onFinished);
      },
      finish: () => {
        transitionRef.current?.finish();
      },
      focusInput,
    }),
    [focusInput],
  );

  const allLabel = categories[0] ?? '全部作品';
  const results = useMemo(() => {
    const needle = query.toLowerCase();
    return records
      .map((r, i) => ({ r, i }))
      .filter(
        ({ r }) =>
          (filter === allLabel || r.category === filter) &&
          `${r.id} ${r.title} ${r.en} ${r.department} ${r.lead}`.toLowerCase().includes(needle),
      );
  }, [records, filter, allLabel, query]);

  if (!open) return null;

  return (
    <div
      ref={backdropRef}
      className={`modal-backdrop ${styles.modalBackdrop}`}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <section
        ref={panelRef}
        className="terminal-modal"
        role="dialog"
        aria-modal="true"
        aria-label="档案检索"
      >
        <div className="modal-top">
          <span>DEEPDEMOS / ARCHIVE DIRECTORY</span>
          <GhostButton data-action="close-modal" aria-label="关闭窗口" onClick={onClose}>
            CLOSE <span />
          </GhostButton>
        </div>
        <h2>
          ARCHIVE INDEX<small>作品检索</small>
        </h2>
        <div className="search-field">
          <span>⌕</span>
          <Input
            id="archive-search"
            type="search"
            autoComplete="off"
            borderless
            fullWidth
            inputRef={searchInputRef}
            className={styles.searchInputWrap}
            inputClassName={styles.searchInputNative}
            placeholder="输入作品编号、名称或模型"
            aria-label="检索档案"
            value={query}
            onChange={(e) => onQueryChange(e.target.value)}
          />
          <span className="key">ESC</span>
        </div>
        <div className="category-filters">
          {categories.map((c) => (
            <GhostButton
              key={c}
              data-filter={c}
              className={filter === c ? 'active' : undefined}
              onClick={() => onFilterChange(c)}
            >
              {c}
            </GhostButton>
          ))}
        </div>
        <div className="result-header">
          <span>FILE / 作品</span>
          <span>PLATFORM / 平台</span>
          <span>ACCESS</span>
        </div>
        <div id="search-results" className="search-results">
          {results.length > 0 ? (
            results.map(({ r, i }) => (
              <GhostButton
                key={`${r.id}-${i}`}
                className="result-row"
                data-result={String(i)}
                onClick={() => onSelectRecord(r, i)}
              >
                <span className="result-name">
                  <b>{r.id}</b>
                  <span>
                    {r.title}
                    <small>{r.en}</small>
                  </span>
                </span>
                <span>{r.department}</span>
                <span>
                  {r.clearance === 'RESTRICTED' ? 'CATALOG ONLY' : 'AUTHORIZED'} <i>↗</i>
                </span>
              </GhostButton>
            ))
          ) : (
            <div className="empty-results">
              <span>∅</span>
              <strong>没有匹配的作品</strong>
              <p>尝试其他名称、作品编号，或切换分类。</p>
              <GhostButton
                data-action="reset-search"
                onClick={() => {
                  onReset();
                  requestAnimationFrame(() => searchInputRef.current?.focus());
                }}
              >
                重置检索 →
              </GhostButton>
            </div>
          )}
        </div>
        <div className="modal-bottom">
          <span id="result-count" role="status" aria-live="polite" aria-atomic="true">
            {`${String(results.length).padStart(2, '0')} RECORDS FOUND`}
          </span>
          <span>
            DEMO ARCHIVE <i>●</i> CONNECTED
          </span>
        </div>
      </section>
    </div>
  );
});

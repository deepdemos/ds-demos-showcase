import { useEffect, useLayoutEffect, useMemo, useRef, type KeyboardEvent } from 'react';
import { ArchiveShowcase } from './archive-showcase';
import { Button } from './button';
import { EmptyState } from './empty-state';
import { CASSETTE_URL } from './archive/cassette-model';
import {
  ARCHIVE_PAGE_SIZE,
  prepareArchiveRecords,
  type ArchiveBrowseRecord,
  type ArchiveBrowseSort,
} from './archive/browse-data';

export type { ArchiveBrowseRecord, ArchiveBrowseSort } from './archive/browse-data';

export interface ArchiveBrowserProps {
  records: readonly ArchiveBrowseRecord[];
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  sort?: ArchiveBrowseSort;
  modelUrl?: string;
}

export function ArchiveBrowser({
  records,
  selectedId,
  onSelect,
  sort = 'input',
  modelUrl = CASSETTE_URL,
}: ArchiveBrowserProps) {
  const data = useMemo(() => {
    try {
      return { items: prepareArchiveRecords(records, sort), error: '' };
    } catch (error) {
      return { items: [], error: error instanceof Error ? error.message : '无法读取档案。' };
    }
  }, [records, sort]);
  const { items } = data;
  const index = Math.max(
    0,
    items.findIndex((item) => item.id === selectedId),
  );
  const active = items[index];
  const activeId = active?.id ?? null;
  const page = Math.floor(index / ARCHIVE_PAGE_SIZE);
  const rootRef = useRef<HTMLDivElement>(null);
  const focusId = useRef<string | null>(null);
  const rows = useRef(new Map<string, HTMLLIElement>());
  const detachedFocusId = useRef<string | null>(null);

  useEffect(() => {
    if (selectedId !== activeId) onSelect(activeId);
  }, [activeId, selectedId, onSelect]);

  useLayoutEffect(() => {
    // ref 回调在同一数组的无关重渲染时也会执行，快照必须在每次提交后清空。
    const detached = detachedFocusId.current;
    const restore = detached !== null && !items.some((item) => item.id === detached);
    const requested = focusId.current;
    detachedFocusId.current = null;
    focusId.current = null;
    if ((requested === activeId || restore) && activeId !== null) {
      const buttons =
        rootRef.current?.querySelectorAll<HTMLButtonElement>('button[data-archive-id]');
      Array.from(buttons ?? [])
        .find((button) => button.dataset.archiveId === activeId)
        ?.focus();
    }
  });

  const select = (nextIndex: number) => {
    const next = items[Math.max(0, Math.min(items.length - 1, nextIndex))];
    if (!next) return;
    focusId.current = next.id === activeId ? null : next.id;
    onSelect(next.id);
  };
  const onKeyDown = (event: KeyboardEvent, currentIndex: number) => {
    const targets: Record<string, number> = {
      ArrowLeft: currentIndex - 1,
      ArrowUp: currentIndex - 1,
      ArrowRight: currentIndex + 1,
      ArrowDown: currentIndex + 1,
      Home: 0,
      End: items.length - 1,
    };
    if (!Object.hasOwn(targets, event.key)) return;
    event.preventDefault();
    select(targets[event.key]);
  };

  if (data.error) return <p role="alert">档案数据无效：{data.error}</p>;
  if (!active) return <EmptyState title="暂无档案" />;

  return (
    <div ref={rootRef} className="flex flex-col gap-2">
      <p aria-live="polite">已选档案：{active.title}</p>
      <ul aria-label="档案列表" className="grid list-none gap-2 p-0 sm:grid-cols-2">
        {items
          .slice(page * ARCHIVE_PAGE_SIZE, (page + 1) * ARCHIVE_PAGE_SIZE)
          .map((item, offset) => (
            <li
              key={item.id}
              ref={(node) => {
                if (node) {
                  rows.current.set(item.id, node);
                } else {
                  // ref 在节点移除前执行，只有被移除的选择按钮持有焦点才需要迁移。
                  const button = rows.current
                    .get(item.id)
                    ?.querySelector('button[data-archive-id]');
                  if (button === document.activeElement) detachedFocusId.current = item.id;
                  rows.current.delete(item.id);
                }
              }}
            >
              <ArchiveShowcase
                title={item.title}
                description={item.description}
                rotation={0}
                zoom={item.id === activeId ? 1 : 0.85}
                modelUrl={modelUrl}
              />
              <p>
                作者：{item.author} · 下载 {item.downloads ?? '—'}
              </p>
              <Button
                data-archive-id={item.id}
                aria-pressed={item.id === activeId}
                tabIndex={item.id === activeId ? 0 : -1}
                onClick={() => select(page * ARCHIVE_PAGE_SIZE + offset)}
                onKeyDown={(event) => onKeyDown(event, page * ARCHIVE_PAGE_SIZE + offset)}
              >
                选择 {item.title}
              </Button>
            </li>
          ))}
      </ul>
      <nav aria-label="档案分页" className="flex items-center gap-2">
        <Button disabled={page === 0} onClick={() => select((page - 1) * ARCHIVE_PAGE_SIZE)}>
          上一页
        </Button>
        <span>
          第 {page + 1} / {Math.ceil(items.length / ARCHIVE_PAGE_SIZE)} 页
        </span>
        <Button
          disabled={(page + 1) * ARCHIVE_PAGE_SIZE >= items.length}
          onClick={() => select((page + 1) * ARCHIVE_PAGE_SIZE)}
        >
          下一页
        </Button>
      </nav>
    </div>
  );
}

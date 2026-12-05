import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { StackFolderItem } from '@/features/demo/FrostedStackFolder';
import { motionMs, prefersReducedMotion } from '@/features/demo/motion';

export const VISIBLE_STACK_SLOTS = 4;

/** 升位时长（home-stack.css 里 .stack-folder 的 --dur-move，含 40ms 起步延迟）：换夹的几个节点都按它排。 */
const MOVE_MS = motionMs('--dur-move', 520);

const TIMING = {
  hover: 110, // 指针在同一标签上停稳多久才切换
  arrive: Math.round(MOVE_MS * 0.29), // 新队首的内容从这一刻起淡入（旧夹的文字这时已经散掉）
  open: Math.round(MOVE_MS * 0.67), // 落位到七成左右开始翻开
  recycle: Math.round(MOVE_MS * 0.96), // 旧夹淡完后归位队尾
  settle: MOVE_MS + 40, // 升位结束，之后才接下一次切换
  intro: 280, // 首屏：短暂停顿后利落翻开，第一眼尽快露出代表作品
} as const;

export interface ArchiveEntry {
  id: string;
  code: string;
  label: string;
  dimension?: string;
  slug?: string;
  dimensionLabel: string;
  count: number;
  href: string;
  folderItem: StackFolderItem;
}

interface RingSlot {
  ringKey: number;
  entryId: string;
  slot: number;
  rel: 'active' | 'behind';
  open: boolean;
  leaving: boolean;
  returning: boolean;
  arriving: boolean;
}

function makeSlot(ringKey: number, slot: number, entryId: string, open = false): RingSlot {
  return {
    ringKey,
    entryId,
    slot,
    rel: slot === 0 ? 'active' : 'behind',
    open,
    leaving: false,
    returning: false,
    arriving: false,
  };
}

/**
 * 管理 4 层 3D 磨砂文件夹的队列轮转、悬停防抖与切换节奏。
 *
 * 不自动轮播：档案室不该自己动，换夹只由读者触发——索引悬停 / 聚焦、耳签、指示器与前后翻件。
 */
export function useArchiveStack(entries: readonly ArchiveEntry[]) {
  const entryMap = useMemo(() => new Map(entries.map((e) => [e.id, e])), [entries]);
  const allIds = useMemo(() => entries.map((e) => e.id), [entries]);
  const cycleEntries = useMemo(
    () => entries.filter((e) => !e.id.startsWith('pad-')).slice(0, 6),
    [entries],
  );

  const [slots, setSlots] = useState<RingSlot[]>(() =>
    Array.from({ length: VISIBLE_STACK_SLOTS }, (_, i) =>
      makeSlot(i, i, allIds[i % allIds.length]),
    ),
  );
  const [activeId, setActiveId] = useState<string>(() => allIds[0] ?? 'all');
  const [captionId, setCaptionId] = useState<string>(() => allIds[0] ?? 'all');
  const [captionSwitching, setCaptionSwitching] = useState(false);

  const queueRef = useRef<string[]>(allIds);
  const activeIdRef = useRef(activeId);
  const switchingRef = useRef(false);
  const pendingIdRef = useRef<string | null>(null);
  const timersRef = useRef<number[]>([]);
  const hoverTimerRef = useRef<number | null>(null);
  const capTimerRef = useRef<number | null>(null);

  useEffect(() => {
    const valid = new Set(allIds);
    const current = valid.has(activeIdRef.current) ? activeIdRef.current : allIds[0];
    const nextQueue = [current, ...allIds.filter((id) => id !== current)];
    queueRef.current = nextQueue;
    activeIdRef.current = current;
    setActiveId(current);
    setCaptionId((prev) => (valid.has(prev) ? prev : current));
    if (!switchingRef.current) {
      setSlots((prev) => {
        // 各位次上的分类都没变就原样返回：换成一批新对象会再触发一次渲染，
        // 传入的 entries 若每次渲染都是新数组，这里会和这个副作用来回触发、停不下来
        let changed = false;
        const next = prev.map((s) => {
          const entryId = nextQueue[s.slot % nextQueue.length];
          if (entryId === s.entryId) return s;
          changed = true;
          return { ...s, entryId };
        });
        return changed ? next : prev;
      });
    }
  }, [allIds]);

  useEffect(() => {
    const openFirst = () =>
      setSlots((prev) => prev.map((s) => (s.slot === 0 ? { ...s, open: true } : s)));
    if (prefersReducedMotion()) {
      openFirst();
      return;
    }
    const id = window.setTimeout(openFirst, TIMING.intro);
    return () => window.clearTimeout(id);
  }, []);

  const clearTimers = useCallback(() => {
    for (const id of timersRef.current) window.clearTimeout(id);
    timersRef.current = [];
  }, []);

  useEffect(
    () => () => {
      clearTimers();
      if (hoverTimerRef.current !== null) window.clearTimeout(hoverTimerRef.current);
      if (capTimerRef.current !== null) window.clearTimeout(capTimerRef.current);
    },
    [clearTimers],
  );

  const selectCategory = useCallback(
    (targetId: string) => {
      if (!targetId || !entryMap.has(targetId) || targetId === activeIdRef.current) return;
      if (switchingRef.current) {
        pendingIdRef.current = targetId;
        return;
      }
      if (hoverTimerRef.current !== null) {
        window.clearTimeout(hoverTimerRef.current);
        hoverTimerRef.current = null;
      }
      clearTimers();

      const oldId = activeIdRef.current;
      const nextQueue = [
        targetId,
        ...queueRef.current.filter((id) => id !== targetId && id !== oldId),
        oldId,
      ];
      queueRef.current = nextQueue;
      activeIdRef.current = targetId;
      setActiveId(targetId);

      if (capTimerRef.current !== null) window.clearTimeout(capTimerRef.current);
      setCaptionSwitching(true);
      capTimerRef.current = window.setTimeout(() => {
        capTimerRef.current = null;
        setCaptionId(targetId);
        setCaptionSwitching(false);
      }, 120);

      if (prefersReducedMotion()) {
        setSlots((prev) =>
          prev.map((s) => {
            const next = s.slot === 0 ? 3 : s.slot - 1;
            return makeSlot(s.ringKey, next, nextQueue[next % nextQueue.length], next === 0);
          }),
        );
        return;
      }

      switchingRef.current = true;
      setSlots((prev) =>
        prev.map((s) => {
          if (s.slot === 0) {
            return { ...s, open: false, leaving: true, arriving: false, returning: false };
          }
          const next = s.slot - 1;
          return {
            ...makeSlot(s.ringKey, next, nextQueue[next % nextQueue.length]),
            arriving: next === 0,
          };
        }),
      );

      timersRef.current.push(
        window.setTimeout(() => {
          setSlots((prev) => prev.map((s) => (s.arriving ? { ...s, arriving: false } : s)));
        }, TIMING.arrive),
        window.setTimeout(() => {
          setSlots((prev) =>
            prev.map((s) => (s.slot === 0 && !s.leaving ? { ...s, open: true } : s)),
          );
        }, TIMING.open),
        window.setTimeout(() => {
          const tailId = queueRef.current[3 % queueRef.current.length];
          setSlots((prev) =>
            prev.map((s) =>
              s.leaving
                ? { ...s, leaving: false, returning: true, slot: 3, rel: 'behind', entryId: tailId }
                : s,
            ),
          );
          timersRef.current.push(
            window.setTimeout(() => {
              setSlots((prev) => prev.map((s) => (s.returning ? { ...s, returning: false } : s)));
            }, 40),
          );
        }, TIMING.recycle),
        window.setTimeout(() => {
          switchingRef.current = false;
          const pending = pendingIdRef.current;
          pendingIdRef.current = null;
          if (pending && pending !== activeIdRef.current) selectCategory(pending);
        }, TIMING.settle),
      );
    },
    [clearTimers, entryMap],
  );

  const hoverSelect = useCallback(
    (id: string) => {
      if (hoverTimerRef.current !== null) window.clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = window.setTimeout(() => {
        hoverTimerRef.current = null;
        selectCategory(id);
      }, TIMING.hover);
    },
    [selectCategory],
  );

  const abandonHover = useCallback((id: string) => {
    if (hoverTimerRef.current !== null) {
      window.clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
    }
    if (pendingIdRef.current === id) pendingIdRef.current = null;
  }, []);

  /** 前后翻一件：沿着可切换的分类循环。切换途中的连点不丢，落到最后一次。 */
  const step = useCallback(
    (dir: 1 | -1) => {
      const list = cycleEntries;
      if (list.length < 2) return;
      const idx = list.findIndex((e) => e.id === activeIdRef.current);
      const next = list[(idx + dir + list.length) % list.length];
      if (next) selectCategory(next.id);
    },
    [cycleEntries, selectCategory],
  );

  return {
    slots,
    activeId,
    activeEntry: entryMap.get(activeId) ?? entries[0],
    captionEntry: entryMap.get(captionId) ?? entries[0],
    captionSwitching,
    entryMap,
    cycleEntries,
    selectCategory,
    hoverSelect,
    abandonHover,
    step,
  };
}

export type ArchiveStackState = ReturnType<typeof useArchiveStack>;

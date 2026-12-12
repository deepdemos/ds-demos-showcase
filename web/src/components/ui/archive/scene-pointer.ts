import * as THREE from 'three';
import {
  ArchiveDrag,
  ArchivePlaneMomentum,
  type DragAxis,
  type DragPosition,
  type DragProjection,
} from './archive-drag';
import { COLUMN_SPACING, ROW_SPACING, fileAtCell, type ArchiveCell } from './archive-loop';
import type { ArchiveDataSource } from './data';
import type { DetailHotspot, PulloutCardLayout } from './detail-card-surface';
import type { MotionPreferences } from './motion-preferences';
import { DOUBLE_PRESS_MS } from './scene-fields';

export interface HoverSample {
  clientX: number;
  clientY: number;
  pointerType: string;
}

export interface ScenePointerHost {
  readonly canvas: HTMLCanvasElement;
  readonly signal: AbortSignal;
  readonly data: ArchiveDataSource;
  readonly archiveDrag: ArchiveDrag;
  readonly pointer: THREE.Vector2;
  getColumnCamera(): { value: number; velocity: number };
  getRail(): { value: number; velocity: number };
  getCoordinateOrigin(): ArchiveCell;
  getMotion(): MotionPreferences;
  getClock(): number;
  getTargetDetail(): number;
  getCanInspect(): boolean;
  getRotation(): number;
  getTargetRotation(): number;
  setTargetRotation(value: number): void;
  getDragging(): boolean;
  setDragging(value: boolean): void;
  setHoldingArchive(value: boolean): void;
  getDragTrack(): { lane: number; row: number } | null;
  setDragTrack(track: { lane: number; row: number } | null): void;
  getArchiveMomentum(): { time: number; motion: ArchivePlaneMomentum } | null;
  setArchiveMomentum(value: { time: number; motion: ArchivePlaneMomentum } | null): void;
  getPendingHover(): HoverSample | null;
  setPendingHover(sample: HoverSample | null): void;
  setDetailHoverRefreshPending(value: boolean): void;
  setLastInteraction(time: number): void;
  getIsRearranging(): boolean;
  getDetailDrawerOpen(): boolean;
  getDetailPulloutLayout(): PulloutCardLayout | null;
  isDetailBadgeActive(): boolean;
  getLastPress(): { file: number; time: number };
  setLastPress(press: { file: number; time: number }): void;
  setNavigatingDrag(value: boolean): void;
  clearCachedCanvasRect(): void;
  canBrowse(): boolean;
  canvasRect(): DOMRect;
  pickCell(x: number, y: number): (ArchiveCell & { slide?: boolean }) | null;
  setHover(cell: ArchiveCell | null): void;
  pickDetailHotspot(x: number, y: number): DetailHotspot | null;
  setDetailHover(hit: DetailHotspot | null): void;
  handleDetailHotspotClick(hit: DetailHotspot | null): void;
  scrollDetailCard(delta: number): void;
  beginDetailTextSelection(
    clientX: number,
    clientY: number,
    options: { shiftKey: boolean; clickCount: number },
  ): boolean;
  updateDetailTextSelection(clientX: number, clientY: number): void;
  finishDetailTextSelection(moved: boolean): void;
  clearDetailTextSelection(): void;
  stopMomentum(): void;
  finishIntro(): void;
  finishRearrange(): void;
  dragProjection(): DragProjection;
  trackCoordinate(axis: DragAxis, value: number): number;
  navigatePlane(coordinate: DragPosition): void;
  onSelect?: (index: number, cell?: ArchiveCell) => void;
  onOpen?: (index: number) => void;
  onNavigate?: (axis: 'row' | 'lane', direction: number) => void;
}

export interface BoundPointerControls {
  flushHover: () => void;
  refreshDetailHover: () => void;
  cancelPointer: () => void;
}

export function bindScenePointerEvents(host: ScenePointerHost): BoundPointerControls {
  const canvas = host.canvas;
  let activePointer: number | null = null;
  let previousX = 0;
  let startX = 0;
  let startY = 0;
  let moved = false;
  let browse = false;
  let touchCardScroll = false;
  let selectingDetailText = false;
  let previousY = 0;
  let cancelled = false;
  let startTrack = { lane: 0, row: 0 };
  let wheelTotal = 0;
  let wheelTime = 0;
  let lastCardClickTime = 0;
  let lastCardClickX = 0;
  let lastCardClickY = 0;
  let cardClickCount = 0;
  const pointers = new Set<number>();
  // 保留最后一次鼠标悬停或松手位置，旋转落定后用它补算一次。
  let lastPointer: HoverSample | null = null;

  const hover = (e: HoverSample) => {
    if (e.pointerType !== 'mouse' || host.getArchiveMomentum()) return;
    if (host.canBrowse()) {
      host.setDetailHover(null);
      const r = host.canvasRect();
      host.pointer.set((e.clientX - r.left) / r.width - 0.5, (e.clientY - r.top) / r.height - 0.5);
      if (host.getIsRearranging()) {
        host.setHover(null);
        canvas.style.cursor = 'grab';
        return;
      }
      const cell = host.pickCell(e.clientX, e.clientY);
      host.setHover(cell);
      canvas.style.cursor = cell ? 'pointer' : 'grab';
      return;
    }
    if (host.getTargetDetail() > 0 && host.getCanInspect()) {
      host.setHover(null);
      if (host.getDragging() || Math.abs(host.getRotation() - host.getTargetRotation()) > 0.004) {
        host.setDetailHoverRefreshPending(true);
        host.setDetailHover(null);
        canvas.style.cursor = host.getDragging()
          ? 'grabbing'
          : host.getCanInspect()
            ? 'grab'
            : 'default';
        return;
      }
      const hit = host.pickDetailHotspot(e.clientX, e.clientY);
      host.setDetailHover(hit);
      canvas.style.cursor =
        hit === 'card-body' ? 'text' : hit ? 'pointer' : host.getCanInspect() ? 'grab' : 'default';
    }
  };

  const flushHover = () => {
    const sample = host.getPendingHover();
    host.setPendingHover(null);
    if (!sample) return;
    if (sample.pointerType === 'mouse') lastPointer = sample;
    hover(sample);
  };

  const refreshDetailHover = () => {
    if (!lastPointer || host.getPendingHover()) return;
    hover(lastPointer);
  };

  const reset = () => {
    host.setPendingHover(null);
    const id = activePointer;
    activePointer = null;
    host.setDragging(false);
    host.setDragTrack(null);
    host.setHoldingArchive(false);
    browse = false;
    touchCardScroll = false;
    if (selectingDetailText) {
      selectingDetailText = false;
      host.finishDetailTextSelection(true);
    }
    host.setHover(null);
    host.setDetailHover(null);
    canvas.style.cursor = host.canBrowse() || host.getCanInspect() ? 'grab' : 'default';
    host.setDetailHoverRefreshPending(false);
    if (id !== null && canvas.hasPointerCapture(id)) {
      canvas.releasePointerCapture(id);
    }
  };

  const cancel = () => {
    cancelled = true;
    lastPointer = null;
    reset();
  };

  const cancelPointer = () => {
    host.stopMomentum();
    pointers.clear();
    wheelTotal = 0;
    cancel();
  };

  const moveArchive = (e: PointerEvent) => {
    const pending = !host.archiveDrag.active;
    for (const sample of e.getCoalescedEvents?.() ?? []) {
      host.archiveDrag.move(sample.clientX, sample.clientY, sample.timeStamp);
    }
    host.archiveDrag.move(e.clientX, e.clientY, e.timeStamp);
    moved ||= host.archiveDrag.moved;
    if (!host.archiveDrag.active) return;
    if (pending) {
      host.finishIntro();
      host.finishRearrange();
      startTrack = {
        lane: host.getColumnCamera().value,
        row: host.getRail().value,
      };
    }
    host.setHover(null);
    host.setLastInteraction(host.getClock());
    canvas.style.cursor = 'grabbing';
    const nextTrack = {
      lane: startTrack.lane + host.archiveDrag.value.lane * COLUMN_SPACING,
      row: startTrack.row - host.archiveDrag.value.row * ROW_SPACING,
    };
    host.setDragTrack(nextTrack);
    const columnCamera = host.getColumnCamera();
    const rail = host.getRail();
    columnCamera.value = nextTrack.lane;
    rail.value = nextTrack.row;
    columnCamera.velocity = rail.velocity = 0;
    host.navigatePlane({
      lane: host.trackCoordinate('lane', columnCamera.value),
      row: host.trackCoordinate('row', rail.value),
    });
  };

  canvas.addEventListener(
    'pointerdown',
    (e) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      if (!host.canBrowse() && !host.getCanInspect()) return;
      host.setPendingHover(null);
      pointers.add(e.pointerId);
      if (pointers.size > 1) {
        cancel();
        return;
      }
      activePointer = e.pointerId;
      cancelled = false;
      moved = host.getArchiveMomentum() !== null;
      startX = previousX = e.clientX;
      startY = previousY = e.clientY;
      browse = host.canBrowse();
      host.stopMomentum();
      if (browse) {
        host.getColumnCamera().velocity = 0;
        host.getRail().velocity = 0;
      }
      host.setHoldingArchive(browse);
      const hit =
        !browse && e.pointerType === 'touch' && host.getDetailDrawerOpen()
          ? host.pickDetailHotspot(e.clientX, e.clientY)
          : null;
      touchCardScroll = hit?.startsWith('card-') ?? false;
      let startedTextSelection = false;
      if (
        !browse &&
        host.getCanInspect() &&
        host.getDetailDrawerOpen() &&
        e.pointerType !== 'touch'
      ) {
        const now = e.timeStamp || performance.now();
        if (
          now - lastCardClickTime <= 420 &&
          Math.hypot(e.clientX - lastCardClickX, e.clientY - lastCardClickY) <= 8
        ) {
          cardClickCount = (cardClickCount % 3) + 1;
        } else {
          cardClickCount = 1;
        }
        lastCardClickTime = now;
        lastCardClickX = e.clientX;
        lastCardClickY = e.clientY;
        startedTextSelection = host.beginDetailTextSelection(e.clientX, e.clientY, {
          shiftKey: e.shiftKey,
          clickCount: cardClickCount,
        });
      }
      selectingDetailText = startedTextSelection;
      if (!selectingDetailText && !browse && host.getCanInspect()) {
        const downHit = host.pickDetailHotspot(e.clientX, e.clientY);
        if (!downHit || downHit === 'card-body') {
          host.clearDetailTextSelection();
        }
      }
      host.setDragging(!browse && host.getCanInspect() && !touchCardScroll && !selectingDetailText);
      if (selectingDetailText) {
        canvas.style.cursor = 'text';
      }
      startTrack = {
        lane: host.getColumnCamera().value,
        row: host.getRail().value,
      };
      host.archiveDrag.start(e.clientX, e.clientY, host.dragProjection(), e.timeStamp);
      try {
        canvas.setPointerCapture(e.pointerId);
      } catch {
        /* ignore synthetic pointers without an active OS pointer id */
      }
    },
    { signal: host.signal },
  );

  canvas.addEventListener(
    'pointermove',
    (e) => {
      if (activePointer !== null && e.pointerId !== activePointer) return;
      if (activePointer === null) {
        host.setPendingHover({
          clientX: e.clientX,
          clientY: e.clientY,
          pointerType: e.pointerType,
        });
        return;
      }
      if (cancelled) return;
      moved ||= Math.hypot(e.clientX - startX, e.clientY - startY) > 7;
      if (browse) {
        if (!host.canBrowse()) {
          cancelPointer();
          return;
        }
        moveArchive(e);
        return;
      }
      if (touchCardScroll) {
        if (moved) {
          host.scrollDetailCard((previousY - e.clientY) * 3);
          previousY = e.clientY;
        }
        return;
      }
      if (selectingDetailText) {
        host.updateDetailTextSelection(e.clientX, e.clientY);
        return;
      }
      if (host.getDragging() && host.getCanInspect()) {
        host.setTargetRotation(
          THREE.MathUtils.clamp(
            host.getTargetRotation() + (e.clientX - previousX) * 0.004,
            -0.8,
            0.8,
          ),
        );
        previousX = e.clientX;
      }
    },
    { signal: host.signal },
  );

  canvas.addEventListener(
    'pointerup',
    (e) => {
      pointers.delete(e.pointerId);
      if (e.pointerId !== activePointer) return;
      if (!cancelled && browse && host.canBrowse()) {
        moveArchive(e);
        if (host.archiveDrag.active) {
          if (host.getMotion().dragMomentum) {
            host.setArchiveMomentum({
              time: performance.now() / 1000,
              motion: new ArchivePlaneMomentum(
                {
                  lane: host.trackCoordinate('lane', host.getColumnCamera().value),
                  row: host.trackCoordinate('row', host.getRail().value),
                },
                host.archiveDrag.releaseVelocity(e.timeStamp, false),
              ),
            });
          }
        } else if (!moved) {
          const cell = host.pickCell(e.clientX, e.clientY);
          if (cell) {
            const now = e.timeStamp || performance.now();
            const file = fileAtCell(cell, host.getCoordinateOrigin().row, host.data);
            const prev = host.getLastPress();
            const repeat = prev.file === file && now - prev.time < DOUBLE_PRESS_MS;
            host.setLastPress({ file, time: now });
            if (cell.slide || repeat) {
              host.setLastPress({ file: -1, time: now });
              host.onOpen?.(file);
            } else {
              host.onSelect?.(file, cell);
            }
          }
        }
      } else if (!cancelled && !browse && selectingDetailText) {
        selectingDetailText = false;
        host.finishDetailTextSelection(moved);
      } else if (
        !cancelled &&
        !browse &&
        !moved &&
        host.getTargetDetail() > 0 &&
        host.getCanInspect()
      ) {
        const hit = host.pickDetailHotspot(e.clientX, e.clientY);
        host.handleDetailHotspotClick(hit);
      }
      reset();
      if (!cancelled && e.pointerType === 'mouse' && host.getTargetDetail() > 0) {
        lastPointer = {
          clientX: e.clientX,
          clientY: e.clientY,
          pointerType: e.pointerType,
        };
        host.setDetailHoverRefreshPending(true);
      }
    },
    { signal: host.signal },
  );

  canvas.addEventListener(
    'pointercancel',
    (e) => {
      pointers.delete(e.pointerId);
      if (e.pointerId === activePointer) cancel();
    },
    { signal: host.signal },
  );
  canvas.addEventListener(
    'lostpointercapture',
    (e) => {
      pointers.delete(e.pointerId);
      if (e.pointerId === activePointer) cancel();
    },
    { signal: host.signal },
  );
  canvas.addEventListener(
    'pointerleave',
    () => {
      host.setPendingHover(null);
      lastPointer = null;
      host.setDetailHoverRefreshPending(false);
      host.pointer.set(0, 0);
      host.setHover(null);
      host.setDetailHover(null);
    },
    { signal: host.signal },
  );

  canvas.addEventListener(
    'wheel',
    (e) => {
      const pulloutLayout = host.getDetailPulloutLayout();
      if (
        !host.canBrowse() &&
        host.isDetailBadgeActive() &&
        host.getDetailDrawerOpen() &&
        pulloutLayout &&
        pulloutLayout.maxScroll > 0 &&
        activePointer === null &&
        !e.ctrlKey
      ) {
        const hit = host.pickDetailHotspot(e.clientX, e.clientY);
        if (hit && hit.startsWith('card-')) {
          e.preventDefault();
          const delta = THREE.MathUtils.clamp(
            e.deltaY * (e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? canvas.clientHeight : 1),
            -240,
            240,
          );
          host.scrollDetailCard(delta * 1.4);
          return;
        }
      }
      if (
        !host.canBrowse() ||
        activePointer !== null ||
        e.ctrlKey ||
        Math.abs(e.deltaX) > Math.abs(e.deltaY)
      )
        return;
      e.preventDefault();
      if (host.getArchiveMomentum()) host.stopMomentum();
      const now = performance.now();
      const delta = THREE.MathUtils.clamp(
        e.deltaY * (e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? canvas.clientHeight : 1),
        -300,
        300,
      );
      if (now - wheelTime > 180 || Math.sign(delta) !== Math.sign(wheelTotal)) {
        wheelTotal = 0;
      }
      wheelTime = now;
      wheelTotal += delta;
      const steps = Math.min(3, Math.floor(Math.abs(wheelTotal) / 100));
      if (!steps) return;
      const direction = Math.sign(wheelTotal);
      wheelTotal -= direction * steps * 100;
      host.finishIntro();
      host.finishRearrange();
      host.setNavigatingDrag(true);
      try {
        host.onNavigate?.('row', direction * steps);
      } finally {
        host.setNavigatingDrag(false);
      }
    },
    { passive: false, signal: host.signal },
  );

  window.addEventListener('blur', () => cancelPointer(), {
    signal: host.signal,
  });
  document.addEventListener(
    'visibilitychange',
    () => {
      if (document.hidden) cancelPointer();
    },
    { signal: host.signal },
  );
  window.addEventListener(
    'resize',
    () => {
      host.clearCachedCanvasRect();
      cancelPointer();
    },
    { signal: host.signal },
  );
  window.addEventListener(
    'scroll',
    () => {
      host.clearCachedCanvasRect();
    },
    { passive: true, signal: host.signal },
  );
  window.addEventListener('pointerup', (e) => pointers.delete(e.pointerId), {
    signal: host.signal,
  });
  window.addEventListener('pointercancel', (e) => pointers.delete(e.pointerId), {
    signal: host.signal,
  });

  return { flushHover, refreshDetailHover, cancelPointer };
}

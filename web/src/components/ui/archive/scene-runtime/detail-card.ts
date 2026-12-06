import * as THREE from 'three';
import { sanitizeHttpUrl } from '../url';
import { type ArchiveCardStats } from '../data';
import {
  COVER_CANVAS_H,
  COVER_CANVAS_W,
  COVER_H,
  COVER_PAD,
  COVER_W,
  drawDetailUnderlayCard,
  hitTestDetailUnderlayCard,
  type DetailHotspot,
  type DetailSurfaceState,
} from '../detail-card-surface';
import {
  expandParagraphSelection,
  expandWordSelection,
  extractSelectedText,
  hasNonEmptySelection,
  hitTestSelectionPoint,
  selectAllSelection,
  selectionPointsEqual,
} from '../detail-card-selection';
import type { ArchiveSceneRuntime } from './runtime-types';

export const detailCardSceneMethods = {
  currentDetailSurfaceState(this: ArchiveSceneRuntime, interactive: boolean): DetailSurfaceState {
    return {
      hovered: interactive ? this.detailHoveredHotspot : null,
      drawerOpen: interactive && this.detailDrawerOpen,
      copied:
        interactive &&
        this.detailCopiedRecord !== undefined &&
        this.detailCopiedRecord === this.data.records[this.selectedIndex],
      scrollY: this.detailCardScrollY,
      interactive,
      selection: interactive ? this.detailTextSelection : null,
      selectionCopied: interactive && this.detailSelectionCopied,
    };
  },
  clearDetailTextSelectionState(this: ArchiveSceneRuntime, redraw = true) {
    this.detailTextSelecting = false;
    this.detailTextDragClient = null;
    this.detailTextAutoScrollSpeed = 0;
    const hadState =
      this.detailTextSelection !== null ||
      this.detailSelectionCopied ||
      this.detailSelectionCopiedTimer !== 0;
    this.detailTextSelection = null;
    this.detailSelectionCopied = false;
    if (this.detailSelectionCopiedTimer) {
      window.clearTimeout(this.detailSelectionCopiedTimer);
      this.detailSelectionCopiedTimer = 0;
    }
    if (
      redraw &&
      hadState &&
      this.isDetailBadgeActive() &&
      (this.detailDrawerOpen || this.detailCoverDissolveMode !== 'visible')
    ) {
      this.redrawDetailUnderlayCard();
    }
  },
  redrawDetailUnderlayCard(this: ArchiveSceneRuntime) {
    if (!this.detailUnderlayTexture || !this.loaded) return;
    const index = this.selectedIndex;
    const record = this.data.records[index];
    const stats: ArchiveCardStats = {
      ...record?.stats,
      ...this.cardStatsOverrides.get(index),
    };
    stats.sample ??= '评分未加载';
    this.detailPulloutLayout = drawDetailUnderlayCard(
      this.detailUnderlayCanvas,
      record,
      stats,
      this.currentDetailSurfaceState(this.isDetailBadgeActive()),
    );
    if (this.detailCardScrollY > this.detailPulloutLayout.maxScroll) {
      this.detailCardScrollY = this.detailPulloutLayout.maxScroll;
    }
    this.detailUnderlayTexture.needsUpdate = true;
    this.renderState.invalidate();
  },
  scrollDetailCard(this: ArchiveSceneRuntime, delta: number) {
    const maxScroll = this.detailPulloutLayout?.maxScroll ?? 0;
    const next = THREE.MathUtils.clamp(this.detailCardScrollY + delta, 0, maxScroll);
    if (next === this.detailCardScrollY) return;
    this.detailCardScrollY = next;
    this.redrawDetailUnderlayCard();
  },
  setDetailHover(this: ArchiveSceneRuntime, next: DetailHotspot | null) {
    if (next === this.detailHoveredHotspot) return;
    const prev = this.detailHoveredHotspot;
    this.detailHoveredHotspot = next;
    // 指针离开贴纸后立刻忘记所在角，避免下一次进入时沿用旧角。
    if (next !== 'note' && next !== 'copy-prompt') {
      this.detailStickerHoverCorner = -1;
    }
    if (this.isDetailBadgeActive()) {
      const isStickerHotspot = (h: DetailHotspot | null) => h === 'note' || h === 'copy-prompt';
      const isToggleHotspot = (h: DetailHotspot | null) => h === 'toggle-detail';
      const isFaceStatHotspot = (h: DetailHotspot | null) =>
        h === 'cover' || h === 'rating' || h === 'downloads' || h === 'comments';
      const isUnderlayHotspot = (h: DetailHotspot | null) =>
        h === 'card-copy-prompt' || h === 'card-open-source' || h === 'card-copy-selection';
      if (isStickerHotspot(prev) || isStickerHotspot(next)) {
        this.redrawDetailSticker();
      }
      if (isToggleHotspot(prev) || isToggleHotspot(next)) {
        this.redrawDetailToggleCanvas(
          this.detailToggleInCanvas,
          this.detailToggleInTexture,
          this.detailToggleLabelOpen,
          next === 'toggle-detail',
        );
      }
      if (isFaceStatHotspot(prev) || isFaceStatHotspot(next)) {
        this.drawFullDetailCover(this.selectedIndex);
      }
      if (isUnderlayHotspot(prev) || isUnderlayHotspot(next)) {
        this.redrawDetailUnderlayCard();
      }
      this.renderState.invalidate();
    }
  },
  setDetailCardOpen(this: ArchiveSceneRuntime, open: boolean) {
    const next = Boolean(open) && Boolean(this.targetDetail);
    if (next === this.detailDrawerOpen) return;
    const prev = this.detailDrawerOpen;
    this.detailDrawerOpen = next;
    this.lastInteraction = this.clock;
    if (next) {
      if (
        this.detailHoveredHotspot === 'cover' ||
        this.detailHoveredHotspot === 'rating' ||
        this.detailHoveredHotspot === 'downloads' ||
        this.detailHoveredHotspot === 'comments'
      ) {
        this.setDetailHover(null);
      }
      this.redrawDetailUnderlayCard();
    } else {
      this.clearDetailTextSelectionState(prev);
      if (
        this.detailHoveredHotspot === 'card-body' ||
        this.detailHoveredHotspot === 'card-copy-prompt' ||
        this.detailHoveredHotspot === 'card-open-source' ||
        this.detailHoveredHotspot === 'card-copy-selection' ||
        this.detailHoveredHotspot === 'card-close'
      ) {
        this.setDetailHover(null);
      }
    }
    this.updateCoverDissolve(0, !this.motion.surfaceTransitions || document.hidden);
    this.handleDetailToggleOpenChange(prev, next);
    if (!this.motion.detailTransition) {
      this.detailDrawer = { value: next ? 1 : 0, velocity: 0 };
    }
    this.renderState.invalidate();
    this.onDetailCardOpenChange?.();
  },
  async copyDetailPrompt(this: ArchiveSceneRuntime) {
    if (this.disposed || !this.targetDetail) return;
    const record = this.data.records[this.selectedIndex];
    const text = this.data.resolveRecordPrompt(record);
    if (!text || !(await this.onCopyPrompt?.(text))) return;
    if (this.disposed || !this.targetDetail || record !== this.data.records[this.selectedIndex]) {
      return;
    }
    const redraw = () => {
      if (!this.isDetailBadgeActive()) return;
      this.redrawDetailSticker();
      if (this.detailDrawerOpen || this.detailCoverDissolveMode !== 'visible') {
        this.redrawDetailUnderlayCard();
      }
    };
    this.detailCopiedRecord = record;
    if (this.detailCopiedTimer) window.clearTimeout(this.detailCopiedTimer);
    this.detailCopiedTimer = window.setTimeout(() => {
      this.detailCopiedTimer = 0;
      this.detailCopiedRecord = undefined;
      if (!this.disposed) redraw();
    }, 1800);
    redraw();
  },
  handleDetailHotspotClick(this: ArchiveSceneRuntime, hit: DetailHotspot | null) {
    if (!hit) return;
    const record = this.data.records[this.selectedIndex];
    if (hit === 'toggle-detail') {
      this.setDetailCardOpen(!this.detailDrawerOpen);
      return;
    }
    if (hit === 'note') {
      if (!this.detailDrawerOpen) this.setDetailCardOpen(true);
      return;
    }
    if (hit === 'card-close') {
      this.setDetailCardOpen(false);
      return;
    }
    if (hit === 'copy-prompt' || hit === 'card-copy-prompt') {
      void this.copyDetailPrompt();
      return;
    }
    if (hit === 'card-copy-selection') {
      void this.copySelectedDetailText();
      return;
    }
    if (hit === 'card-open-source' || hit === 'cover') {
      const source = sanitizeHttpUrl(record?.source);
      if (source) {
        window.open(source, '_blank', 'noopener,noreferrer');
      }
    }
  },
  pickDetailCardCanvasPoint(
    this: ArchiveSceneRuntime,
    clientX: number,
    clientY: number,
    clampToPlane = false,
  ): {
    cx: number;
    cy: number;
  } | null {
    if (
      !this.loaded ||
      this.modelBounds.isEmpty() ||
      !this.detailCoverGroup ||
      !this.detailCoverGroup.visible ||
      !this.detailDrawerOpen ||
      this.detailCoverDissolveMode !== 'hidden' ||
      this.usePortraitDetailSheet() ||
      !this.detailPulloutLayout
    ) {
      return null;
    }
    const r = this.canvasRect();
    if (r.width <= 0 || r.height <= 0) return null;
    this.cursor.set(
      ((clientX - r.left) / r.width) * 2 - 1,
      (-(clientY - r.top) / r.height) * 2 + 1,
    );
    this.raycaster.setFromCamera(this.cursor, this.camera);
    this.detailCoverGroup.updateMatrixWorld(true);
    if (Math.abs(this.detailCoverGroup.matrixWorld.determinant()) < 1e-12) {
      return null;
    }
    this.pickInvMatrix.copy(this.detailCoverGroup.matrixWorld).invert();
    this.pickLocalRay.copy(this.raycaster.ray).applyMatrix4(this.pickInvMatrix);
    this.detailPickPlane.set(new THREE.Vector3(0, 0, 1), 0);
    if (
      this.pickLocalRay.direction.z >= -0.15 ||
      !this.pickLocalRay.intersectPlane(this.detailPickPlane, this.detailPickPoint)
    ) {
      return null;
    }
    if (
      !clampToPlane &&
      (Math.abs(this.detailPickPoint.x) > COVER_W / 2 ||
        Math.abs(this.detailPickPoint.y) > COVER_H / 2)
    ) {
      return null;
    }
    return {
      cx: ((this.detailPickPoint.x + COVER_W / 2) / COVER_W) * COVER_CANVAS_W,
      cy: ((COVER_H / 2 - this.detailPickPoint.y) / COVER_H) * COVER_CANVAS_H,
    };
  },
  beginDetailTextSelection(
    this: ArchiveSceneRuntime,
    clientX: number,
    clientY: number,
    options: {
      shiftKey: boolean;
      clickCount: number;
    },
  ): boolean {
    const pt = this.pickDetailCardCanvasPoint(clientX, clientY, false);
    const layout = this.detailPulloutLayout;
    if (!pt || !layout || !layout.lines.length) return false;
    const hit = hitTestDetailUnderlayCard(pt.cx, pt.cy, layout);
    if (hit !== 'card-body') return false;
    const ctx = this.detailUnderlayCanvas.getContext('2d', {
      willReadFrequently: true,
    });
    if (!ctx) return false;
    const point = hitTestSelectionPoint(
      ctx,
      layout.lines,
      pt.cx,
      pt.cy,
      layout.clampedScroll,
      layout.bodyRect,
    );
    if (!point) return false;
    const hadNonEmpty = hasNonEmptySelection(this.detailTextSelection, layout.lines);
    this.detailTextSelecting = true;
    this.detailTextDragClient = { x: clientX, y: clientY };
    this.detailTextAutoScrollSpeed = 0;
    this.lastInteraction = this.clock;
    if (this.detailSelectionCopiedTimer) {
      window.clearTimeout(this.detailSelectionCopiedTimer);
      this.detailSelectionCopiedTimer = 0;
    }
    const wasCopied = this.detailSelectionCopied;
    this.detailSelectionCopied = false;
    if (options.clickCount === 2) {
      this.detailTextSelection = expandWordSelection(layout.lines, point) ?? {
        anchor: point,
        focus: point,
      };
      this.redrawDetailUnderlayCard();
      return true;
    }
    if (options.clickCount === 3) {
      this.detailTextSelection = expandParagraphSelection(layout.lines, point) ?? {
        anchor: point,
        focus: point,
      };
      this.redrawDetailUnderlayCard();
      return true;
    }
    if (options.shiftKey && this.detailTextSelection) {
      if (!selectionPointsEqual(this.detailTextSelection.focus, point) || wasCopied) {
        this.detailTextSelection = {
          anchor: this.detailTextSelection.anchor,
          focus: point,
        };
        this.redrawDetailUnderlayCard();
      }
      return true;
    }
    this.detailTextSelection = { anchor: point, focus: point };
    if (hadNonEmpty || wasCopied) {
      this.redrawDetailUnderlayCard();
    }
    return true;
  },
  updateDetailTextSelection(this: ArchiveSceneRuntime, clientX: number, clientY: number) {
    if (!this.detailTextSelecting || !this.detailTextSelection) return;
    this.detailTextDragClient = { x: clientX, y: clientY };
    this.lastInteraction = this.clock;
    const raw = this.pickDetailCardCanvasPoint(clientX, clientY, true);
    const layout = this.detailPulloutLayout;
    if (!raw || !layout || !layout.lines.length) {
      this.detailTextAutoScrollSpeed = 0;
      return;
    }
    if (layout.maxScroll > 0) {
      if (raw.cy < layout.bodyRect.y + 18 && this.detailCardScrollY > 0) {
        const over = Math.min(180, layout.bodyRect.y + 18 - raw.cy);
        this.detailTextAutoScrollSpeed = -(260 + over * 5);
      } else if (
        raw.cy > layout.bodyRect.y + layout.bodyRect.h - 18 &&
        this.detailCardScrollY < layout.maxScroll
      ) {
        const over = Math.min(180, raw.cy - (layout.bodyRect.y + layout.bodyRect.h - 18));
        this.detailTextAutoScrollSpeed = 260 + over * 5;
      } else {
        this.detailTextAutoScrollSpeed = 0;
      }
    } else {
      this.detailTextAutoScrollSpeed = 0;
    }
    const ctx = this.detailUnderlayCanvas.getContext('2d', {
      willReadFrequently: true,
    });
    if (!ctx) return;
    const clampedCx = THREE.MathUtils.clamp(raw.cx, COVER_PAD, COVER_CANVAS_W - COVER_PAD);
    const clampedCy = THREE.MathUtils.clamp(raw.cy, COVER_PAD, COVER_CANVAS_H - COVER_PAD);
    const point = hitTestSelectionPoint(
      ctx,
      layout.lines,
      clampedCx,
      clampedCy,
      layout.clampedScroll,
      layout.bodyRect,
    );
    if (!point) return;
    if (!selectionPointsEqual(this.detailTextSelection.focus, point)) {
      this.detailTextSelection = {
        anchor: this.detailTextSelection.anchor,
        focus: point,
      };
      if (this.detailSelectionCopied) {
        this.detailSelectionCopied = false;
        if (this.detailSelectionCopiedTimer) {
          window.clearTimeout(this.detailSelectionCopiedTimer);
          this.detailSelectionCopiedTimer = 0;
        }
      }
      this.redrawDetailUnderlayCard();
    }
  },
  finishDetailTextSelection(this: ArchiveSceneRuntime, _moved: boolean) {
    void _moved;
    this.detailTextSelecting = false;
    this.detailTextDragClient = null;
    this.detailTextAutoScrollSpeed = 0;
    if (
      this.detailTextSelection &&
      selectionPointsEqual(this.detailTextSelection.anchor, this.detailTextSelection.focus)
    ) {
      this.detailTextSelection = null;
    }
  },
  clearDetailTextSelection(this: ArchiveSceneRuntime) {
    this.clearDetailTextSelectionState(true);
  },
  getSelectedDetailText(this: ArchiveSceneRuntime): string {
    if (
      !this.detailDrawerOpen ||
      this.detailCoverDissolveMode !== 'hidden' ||
      this.usePortraitDetailSheet() ||
      !this.detailPulloutLayout ||
      !this.detailTextSelection
    ) {
      return '';
    }
    return extractSelectedText(this.detailPulloutLayout.lines, this.detailTextSelection);
  },
  selectAllDetailText(this: ArchiveSceneRuntime): boolean {
    if (
      !this.detailDrawerOpen ||
      this.detailCoverDissolveMode !== 'hidden' ||
      this.usePortraitDetailSheet() ||
      !this.detailPulloutLayout
    ) {
      return false;
    }
    const next = selectAllSelection(this.detailPulloutLayout.lines);
    if (!next) return false;
    this.detailTextSelection = next;
    this.detailSelectionCopied = false;
    if (this.detailSelectionCopiedTimer) {
      window.clearTimeout(this.detailSelectionCopiedTimer);
      this.detailSelectionCopiedTimer = 0;
    }
    this.lastInteraction = this.clock;
    this.redrawDetailUnderlayCard();
    return true;
  },
  markDetailSelectionCopied(this: ArchiveSceneRuntime) {
    if (this.disposed || !this.getSelectedDetailText()) return;
    this.detailSelectionCopied = true;
    if (this.detailSelectionCopiedTimer) {
      window.clearTimeout(this.detailSelectionCopiedTimer);
    }
    this.detailSelectionCopiedTimer = window.setTimeout(() => {
      this.detailSelectionCopiedTimer = 0;
      this.detailSelectionCopied = false;
      if (
        !this.disposed &&
        this.isDetailBadgeActive() &&
        (this.detailDrawerOpen || this.detailCoverDissolveMode !== 'visible')
      ) {
        this.redrawDetailUnderlayCard();
      }
    }, 1800);
    if (this.isDetailBadgeActive()) {
      this.redrawDetailUnderlayCard();
    }
  },
  async copySelectedDetailText(this: ArchiveSceneRuntime) {
    if (this.disposed || !this.targetDetail) return;
    const text = this.getSelectedDetailText();
    if (!text || !(await this.onCopySelection?.(text))) return;
    if (this.disposed || !this.targetDetail || !this.detailDrawerOpen) return;
    this.markDetailSelectionCopied();
  },
};

export type DetailCardSceneMethods = typeof detailCardSceneMethods;

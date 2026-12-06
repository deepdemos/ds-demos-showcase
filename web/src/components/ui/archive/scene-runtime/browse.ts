import * as THREE from 'three';
import {
  sameCell,
  selectionCell,
  COLUMN_SPACING,
  ROW_SPACING,
  type ArchiveCell,
  type ArchiveNavigation,
} from '../archive-loop';
import { INSPECTION_LIFT } from '../motion';
import {
  MAX_OUTGOING_POOL,
  MIN_OUTGOING_SPAWN_LIFT,
  shiftArchiveField,
  type RearrangeOverrides,
} from '../scene-fields';
import { STICKER_REST_CORNER } from '../scene-detail-meshes';
import { OVERVIEW_BADGE_SETTLE_SECONDS } from '../scene-card-painting';
import type { ArchiveSceneRuntime } from './runtime-types';

export const browseSceneMethods = {
  cellPosition(this: ArchiveSceneRuntime, cell: ArchiveCell) {
    return new THREE.Vector3(
      (cell.lane - 2) * COLUMN_SPACING,
      -4.6,
      (cell.row - 15.5) * ROW_SPACING,
    );
  },
  rebaseCoordinates(this: ArchiveSceneRuntime) {
    // Periodically reduce the logical coordinates while preserving every
    // relative position, spring velocity, ripple and idle phase.
    const lanePeriod = Math.max(1, this.data.archiveColumns.length);
    const shift = {
      lane:
        Math.abs(this.selectedCell.lane) > 2048
          ? Math.round((this.selectedCell.lane - 2) / lanePeriod) * lanePeriod
          : 0,
      // Lookups retain the row origin modulo each column's own period.
      row: Math.abs(this.selectedCell.row) > 2048 ? this.selectedCell.row - 12 : 0,
    };
    if (!shift.lane && !shift.row) return;
    this.setHover(null);
    this.hoverLifts.clear();
    this.selectedCell.lane -= shift.lane;
    this.selectedCell.row -= shift.row;
    if (this.introRelease) {
      this.introRelease.cell.lane -= shift.lane;
      this.introRelease.cell.row -= shift.row;
    }
    if (this.rearrange) {
      this.rearrange.startSwapOriginRow -= shift.row;
      shiftArchiveField(this.rearrange.prevField, -shift.lane, -shift.row);
    }
    if (this.rearrangeRelease) {
      this.rearrangeRelease.cell.lane -= shift.lane;
      this.rearrangeRelease.cell.row -= shift.row;
      this.rearrangeRelease.startSwapOriginRow -= shift.row;
      shiftArchiveField(this.rearrangeRelease.prevField, -shift.lane, -shift.row);
    }
    this.slotUnderlights.rebase(shift.lane, shift.row);
    this.coordinateOrigin.lane += shift.lane;
    this.coordinateOrigin.row += shift.row;
    if (this.hoverStickerCell) {
      this.hoverStickerCell.lane -= shift.lane;
      this.hoverStickerCell.row -= shift.row;
    }
    this.laneFocus.value -= shift.lane;
    this.shoulder.value -= shift.row;
    this.columnCamera.value -= shift.lane * COLUMN_SPACING;
    this.rail.value += shift.row * ROW_SPACING;
    for (const old of this.outgoing) {
      old.cell.lane -= shift.lane;
      old.cell.row -= shift.row;
    }
    for (const pulse of this.pulses) {
      pulse.lane -= shift.lane;
      pulse.row -= shift.row;
    }
    for (const pulse of this.frozenPulses) {
      pulse.lane -= shift.lane;
      pulse.row -= shift.row;
    }
    if (this.pendingPulse) {
      this.pendingPulse.lane -= shift.lane;
      this.pendingPulse.row -= shift.row;
    }
  },
  isDetailBadgeActive(this: ArchiveSceneRuntime) {
    return (
      !this.holdingArchive && !this.archiveMomentum && (this.targetDetail > 0 || this.detail > 0.05)
    );
  },
  badgeAnisotropy(this: ArchiveSceneRuntime) {
    return Math.min(this.quality.anisotropy, this.renderer.capabilities.getMaxAnisotropy());
  },
  select(this: ArchiveSceneRuntime, index: number, navigation?: ArchiveNavigation) {
    if (!this.navigatingDrag) this.cancelPointer();
    this.setHover(null);
    this.lastInteraction = this.clock;
    this.consecutiveReusedFrames = 0;
    const indexChanged = index !== this.selectedIndex;
    this.selectedIndex = index;
    const next = this.data.fileLocation(index).slot;
    const previousCell = this.selectedCell;
    const cell = selectionCell(
      index,
      previousCell,
      navigation,
      this.coordinateOrigin.row,
      this.data,
    );
    const changed = !sameCell(cell, previousCell);
    if (changed && this.intro) this.finishIntro(false, true);
    if (this.rearrange) this.finishRearrange(false);
    const sameColumnRowSwitch = changed && cell.lane === previousCell.lane;
    if (
      changed &&
      this.loaded &&
      (Math.abs(this.lift.value) >= MIN_OUTGOING_SPAWN_LIFT || this.rotation !== 0)
    ) {
      while (this.outgoing.length >= MAX_OUTGOING_POOL) {
        let evictIndex = -1;
        let lowestScore = Infinity;
        for (let i = 0; i < this.outgoing.length; i++) {
          const item = this.outgoing[i];
          const score = (item.returnY !== null ? 1000 : 0) + Math.abs(item.lift.value);
          if (score < lowestScore) {
            lowestScore = score;
            evictIndex = i;
          }
        }
        if (evictIndex < 0) break;
        const [evicted] = this.outgoing.splice(evictIndex, 1);
        this.releaseOutgoingGroup(evicted.group);
      }
      const group = this.acquireOutgoingGroup();
      this.appearance.apply(
        group,
        this.appearanceInSlot(this.lift.value, this.slotUnderlights.directFor(previousCell)),
      );
      this.appearance.setClarity(group, 0);
      this.scene.add(group);
      this.outgoing.push({
        group,
        slot: this.selectedSlot,
        cell: { ...this.selectedCell },
        lift: { ...this.lift },
        returnY: group.rotation.y !== 0 ? group.position.y : null,
      });
    }
    this.selectedSlot = next;
    this.selectedCell = cell;
    this.slotUnderlights.select(cell, !this.motion.selectionTransition);
    if (changed) {
      this.lift = { value: 0, velocity: 0 };
      this.rotation = 0;
      this.returnY = null;
      if (this.fixedDetailCameraHeld) {
        this.fixedDetailLiftTarget = INSPECTION_LIFT;
        this.fixedDetailTargetPose = undefined;
        this.fixedDetailCameraBasis = undefined;
      }
    }
    const returning = this.outgoing.findIndex((o) => sameCell(o.cell, cell));
    if (returning >= 0) {
      const o = this.outgoing[returning];
      this.lift = { ...o.lift };
      this.rotation = o.group.rotation.y;
      this.returnY = o.returnY;
      this.outgoing.splice(returning, 1);
      this.releaseOutgoingGroup(o.group);
    }
    if (sameColumnRowSwitch) {
      this.pendingPulse = null;
      this.freezePulses();
    } else if (this.deferSelectionPulse) {
      this.pendingPulse = { ...cell };
    } else this.emitPulse(cell);
    this.targetRotation = 0;
    // The overview keeps the shared baked print. The 2K record print is
    // generated only once the details are opened.
    if (!this.hasBakedCardTexture) this.drawLabel(index);
    if (index !== this.overviewBadgeFullIndex) {
      this.overviewBadgeFullDirty = true;
    }
    if (index !== this.detailCoverFullIndex) {
      this.detailCoverFullDirty = true;
    }
    if (indexChanged) {
      this.clearDetailTextSelectionState(false);
      this.setDetailCardOpen(false);
      this.resetCoverDissolveToVisible();
      this.detailCardScrollY = 0;
      this.detailHoveredHotspot = null;
      this.overviewBadgeFullAfter = this.clock + OVERVIEW_BADGE_SETTLE_SECONDS;
      this.detailCoverDirty = true;
    }
    if (this.isDetailBadgeActive()) {
      this.ensureFullOverviewBadge(index);
      this.overviewBadgeDirty = false;
      this.ensureFullDetailCover(index);
    } else {
      this.overviewBadgeDirty = true;
    }
    if (indexChanged && this.loaded) {
      this.detailStickerDirty = true;
      // 详情态立即重绘贴纸；总览快速翻卡时延后到贴纸实际可见帧再绘制，避免每次按键同步 texSubImage2D。
      if (this.isDetailBadgeActive()) {
        this.redrawDetailSticker();
      }
    }
  },
  applyReloadStateAndOverrides(this: ArchiveSceneRuntime, overrides?: RearrangeOverrides) {
    this.cardPhotos.clear();
    this.cardPhotoSrc.clear();
    this.cardPhotoTokens.clear();
    this.cardStatsOverrides.clear();
    this.clearDetailTextSelectionState(false);
    this.detailPulloutLayout = null;
    this.resetCoverDissolveToVisible();
    for (let corner = 0; corner < this.detailStickerCornerPeel.length; corner++) {
      const spring = this.detailStickerCornerPeel[corner];
      spring.value = corner === STICKER_REST_CORNER ? 0.24 : 0;
      spring.velocity = 0;
    }
    this.detailStickerHoverCorner = -1;
    this.overviewBadgeFullIndex = -1;
    this.overviewBadgeFullDirty = true;
    this.overviewBadgeFullAfter = 0;
    this.overviewBadgeDirty = false;
    this.detailCoverFullIndex = -1;
    this.detailCoverFullDirty = true;
    this.detailCoverDirty = true;
    this.detailCoverBoundIndex = -1;
    this.pendingOverviewBadgeRefresh = false;
    this.hoverBadgeInstance.value = -1;
    this.hoverBadgeIndex = -1;
    this.hoverStickerCell = null;
    this.hoverStickerIndex = -1;
    if (this.hoverStickerGroup) this.hoverStickerGroup.visible = false;
    // These writes belong to the new ordering, rather than the outgoing cache.
    if (overrides) {
      for (const [index, src] of overrides.photos) {
        this.loadCardPhoto(src, index, false);
      }
      for (const [index, stats] of overrides.stats) {
        if (stats) this.cardStatsOverrides.set(index, stats);
      }
    }
  },
  disposeReloadCaches(this: ArchiveSceneRuntime) {
    this.overviewBadgeUniform.value = this.hoverBadgeFallback ?? this.overviewBadgeTexture;
    this.overviewBadgeHeightFraction.value = 1;
    for (const entry of this.overviewHeaderCache.values()) {
      entry.texture.dispose();
    }
    this.overviewHeaderCache.clear();
    for (const entry of this.overviewFullCache.values()) {
      entry.texture.dispose();
    }
    this.overviewFullCache.clear();
    this.hoverBadgeUniform.value = this.hoverBadgeFallback;
    for (const entry of this.hoverBadgeCache.values()) {
      entry.texture.dispose();
    }
    this.hoverBadgeCache.clear();
    if (this.hoverStickerFrontMat) {
      this.hoverStickerFrontMat.map = null;
      this.hoverStickerFrontMat.emissiveMap = null;
    }
    for (const entry of this.hoverStickerCache.values()) {
      entry.texture.dispose();
    }
    this.hoverStickerCache.clear();
    if (this.detailCoverFrontMat) {
      this.detailCoverFrontMat.map = this.detailCoverTexture ?? null;
      this.detailCoverFrontMat.emissiveMap = this.detailCoverTexture ?? null;
      this.detailCoverFrontMat.needsUpdate = true;
    }
    for (const entry of this.overviewCoverCache.values()) {
      entry.texture.dispose();
    }
    this.overviewCoverCache.clear();
    this.detailCoverBoundIndex = -1;
  },
  bindReloadSelectedBadge(this: ArchiveSceneRuntime, target: number) {
    if (!this.loaded) return;
    if (this.isDetailBadgeActive()) {
      this.ensureFullOverviewBadge(target);
      this.ensureFullDetailCover(target);
    } else {
      this.bindOverviewFullBadge(target);
      this.bindOverviewCover(target);
    }
    this.overviewBadgeDirty = false;
    this.redrawDetailSticker();
  },
  flushReloadCachesAndBindSelected(
    this: ArchiveSceneRuntime,
    target: number,
    overrides?: RearrangeOverrides,
  ) {
    this.applyReloadStateAndOverrides(overrides);
    this.disposeReloadCaches();
    this.bindReloadSelectedBadge(target);
  },
};

export type BrowseSceneMethods = typeof browseSceneMethods;

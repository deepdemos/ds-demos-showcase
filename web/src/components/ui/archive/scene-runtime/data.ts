import * as THREE from 'three';
import { INSPECTION_LIFT } from '../motion';
import {
  INTRO_RELEASE_DURATION,
  REARRANGE_FOLD_START,
  REARRANGE_LIGHT_EXIT_DURATION,
  REARRANGE_PRESS_DURATION,
  REARRANGE_RELEASE_DURATION,
  REARRANGE_RISE_START,
  REARRANGE_SWAP_DURATION,
  REARRANGE_SWAP_START,
  SELECTED_ROW_ANCHOR_Z,
  ease,
  introField,
  rearrangeField,
  shiftArchiveField,
  type ArchiveFieldSnapshot,
} from '../scene-fields';
import type { ArchiveSceneRuntime } from './runtime-types';

export const dataSceneMethods = {
  reloadData(
    this: ArchiveSceneRuntime,
    nextIndex = 0,
    options: {
      animate?: boolean;
      rearrange?: boolean;
    } = {},
  ) {
    if (!this.data.records.length) return;
    const target = Math.max(0, Math.min(this.data.records.length - 1, Math.trunc(nextIndex)));
    const useRearrange =
      Boolean(options.rearrange) &&
      this.loaded &&
      this.motion.selectionTransition &&
      this.motion.selectionWave &&
      this.targetDetail <= 0 &&
      this.detail <= 0.01 &&
      !this.fixedDetailCameraHeld &&
      this.returnY === null &&
      this.rotation === 0;
    const prevSelectedLane = this.selectedCell.lane;
    const prevSelectedRow = this.selectedCell.row;
    const startLift = this.lift.value;
    const startLightGain = this.slotUnderlights.barIntensity;
    const startBarRowOffset = this.slotUnderlights.barPosition.row - prevSelectedRow;
    let startTerrace = 1;
    let startSwapElapsed: number | null = null;
    let startSwapOriginRow = prevSelectedRow;
    let startSwapScale = 0;
    let prevField: ArchiveFieldSnapshot | null = null;
    let alreadyFlat = false;
    if (useRearrange) {
      if (this.rearrange) {
        startTerrace = rearrangeField(
          0,
          prevSelectedRow,
          prevSelectedRow,
          this.rearrange.elapsed,
          1,
          this.rearrange.startTerrace,
        ).terrace;
        alreadyFlat =
          this.rearrange.elapsed >= REARRANGE_PRESS_DURATION &&
          this.rearrange.elapsed < REARRANGE_RISE_START &&
          startLift <= 0.001 &&
          startLightGain <= 0.001;
        if (!alreadyFlat) {
          prevField = {
            kind: 'rearrange',
            elapsed: this.rearrange.elapsed,
            startTerrace: this.rearrange.startTerrace,
            releaseT: 0,
            cell: { lane: prevSelectedLane, row: prevSelectedRow },
            previous: this.rearrange.prevField,
            previousBlend: ease(
              (this.rearrange.elapsed - this.rearrange.startElapsed) / REARRANGE_FOLD_START,
            ),
          };
        }
        if (
          this.rearrange.elapsed >= REARRANGE_SWAP_START &&
          this.rearrange.elapsed < REARRANGE_SWAP_START + REARRANGE_SWAP_DURATION
        ) {
          startSwapElapsed = this.rearrange.elapsed;
          startSwapOriginRow = prevSelectedRow;
          startSwapScale = 1;
        } else if (
          this.rearrange.elapsed < REARRANGE_SWAP_START &&
          this.rearrange.startSwapElapsed !== null
        ) {
          startSwapElapsed = this.rearrange.startSwapElapsed;
          startSwapOriginRow = this.rearrange.startSwapOriginRow;
          startSwapScale =
            this.rearrange.startSwapScale *
            (1 -
              ease(
                (this.rearrange.elapsed - this.rearrange.startElapsed) /
                  REARRANGE_LIGHT_EXIT_DURATION,
              ));
        }
      } else if (this.intro) {
        startTerrace = introField(0, this.intro.elapsed, 1).terrace;
        prevField = {
          kind: 'intro',
          elapsed: this.intro.elapsed,
          startTerrace: 1,
          releaseT: 0,
          cell: { lane: prevSelectedLane, row: prevSelectedRow },
        };
      } else if (this.rearrangeRelease) {
        const base = rearrangeField(
          0,
          this.rearrangeRelease.cell.row,
          this.rearrangeRelease.cell.row,
          this.rearrangeRelease.elapsed,
          1,
          this.rearrangeRelease.startTerrace,
        ).terrace;
        const releaseT = ease(this.rearrangeRelease.age / REARRANGE_RELEASE_DURATION);
        startTerrace = THREE.MathUtils.lerp(base, 1, releaseT);
        prevField = {
          kind: 'rearrange',
          elapsed: this.rearrangeRelease.elapsed,
          startTerrace: this.rearrangeRelease.startTerrace,
          releaseT,
          cell: { ...this.rearrangeRelease.cell },
          previous: this.rearrangeRelease.prevField,
          previousBlend: this.rearrangeRelease.prevFieldBlend,
        };
        if (
          this.rearrangeRelease.elapsed < REARRANGE_SWAP_START &&
          this.rearrangeRelease.startSwapElapsed !== null
        ) {
          startSwapElapsed = this.rearrangeRelease.startSwapElapsed;
          startSwapOriginRow = this.rearrangeRelease.startSwapOriginRow;
          startSwapScale =
            this.rearrangeRelease.startSwapScale *
            (1 -
              ease(
                (this.rearrangeRelease.elapsed - this.rearrangeRelease.startElapsed) /
                  REARRANGE_LIGHT_EXIT_DURATION,
              )) *
            (1 - releaseT);
        } else if (
          this.rearrangeRelease.elapsed >= REARRANGE_SWAP_START &&
          this.rearrangeRelease.elapsed < REARRANGE_SWAP_START + REARRANGE_SWAP_DURATION
        ) {
          startSwapElapsed = this.rearrangeRelease.elapsed;
          startSwapOriginRow = this.rearrangeRelease.cell.row;
          startSwapScale = 1 - releaseT;
        }
      } else if (this.introRelease) {
        const base = introField(0, this.introRelease.elapsed, 1).terrace;
        const releaseT = ease(this.introRelease.age / INTRO_RELEASE_DURATION);
        startTerrace = THREE.MathUtils.lerp(base, 1, releaseT);
        prevField = {
          kind: 'intro',
          elapsed: this.introRelease.elapsed,
          startTerrace: 1,
          releaseT,
          cell: { ...this.introRelease.cell },
        };
      }
    }
    if (!this.navigatingDrag) this.cancelPointer();
    this.setHover(null);
    this.hoverLifts.clear();
    this.hoverStickerCell = null;
    if (this.hoverStickerGroup) this.hoverStickerGroup.visible = false;
    this.finishIntro(true, true);
    this.introRelease = null;
    this.finishRearrange(true, true);
    this.rearrangeRelease = null;
    this.archiveMomentum = null;
    for (const { group } of this.outgoing) {
      this.releaseOutgoingGroup(group);
    }
    this.outgoing.length = 0;
    this.pulses = [];
    this.frozenPulses = [];
    this.pendingPulse = null;
    this.setDetailCardOpen(false);
    this.resetCoverDissolveToVisible();
    this.detailDrawer = { value: 0, velocity: 0 };
    this.detailCardScrollY = 0;
    this.detailHoveredHotspot = null;
    const loc = this.data.fileLocation(target);
    this.selectedIndex = target;
    this.selectedSlot = loc.slot;
    this.selectedCell = { lane: loc.lane, row: loc.row };
    this.coordinateOrigin = { lane: 0, row: 0 };
    this.rotation = 0;
    this.targetRotation = 0;
    this.returnY = null;
    if (useRearrange) {
      const rowDelta = loc.row - prevSelectedRow;
      const laneDelta = loc.lane - prevSelectedLane;
      if (startSwapElapsed !== null) {
        startSwapOriginRow += rowDelta;
      }
      shiftArchiveField(prevField, laneDelta, rowDelta);
      const startElapsed = alreadyFlat
        ? startSwapElapsed !== null && startSwapScale > 0
          ? REARRANGE_SWAP_START - REARRANGE_LIGHT_EXIT_DURATION
          : REARRANGE_PRESS_DURATION
        : 0;
      this.cardPhotoTokens.clear();
      this.overviewBadgeDirty = false;
      this.overviewBadgeFullDirty = false;
      this.pendingOverviewBadgeRefresh = false;
      const chosen = this.cellPosition(this.selectedCell);
      this.columnCamera = { value: chosen.x, velocity: 0 };
      this.rail = { value: SELECTED_ROW_ANCHOR_Z - chosen.z, velocity: 0 };
      this.shoulder = { value: this.selectedCell.row, velocity: 0 };
      this.laneFocus = { value: this.selectedCell.lane, velocity: 0 };
      this.slotUnderlights.select(this.selectedCell, true);
      this.slotUnderlights.setBarRow(this.selectedCell.row + startBarRowOffset);
      this.slotUnderlights.setIntroGain(startLightGain);
      this.lift = { value: startLift, velocity: 0 };
      this.rearrange = {
        elapsed: startElapsed,
        startElapsed,
        started: false,
        badgeCleared: alreadyFlat,
        swapped: false,
        swapStage: 0,
        fullLiftUnlocked: false,
        startLift,
        startTerrace,
        startLightGain,
        startBarRowOffset,
        startSwapElapsed,
        startSwapOriginRow,
        startSwapScale,
        prevField,
        overrides: { photos: new Map(), stats: new Map() },
      };
      this.idleGain = 0;
      this.lastInteraction = this.clock;
      this.renderState.invalidate();
      return;
    }
    if (this.detailStickerGroup) this.detailStickerGroup.visible = false;
    if (this.detailCoverGroup) this.detailCoverGroup.visible = false;
    this.flushReloadCachesAndBindSelected(target);
    this.slotUnderlights.setIntroGain(1);
    if (this.loaded) {
      const chosen = this.cellPosition(this.selectedCell);
      this.columnCamera = { value: chosen.x, velocity: 0 };
      this.rail = { value: SELECTED_ROW_ANCHOR_Z - chosen.z, velocity: 0 };
      this.shoulder = { value: this.selectedCell.row, velocity: 0 };
      this.laneFocus = { value: this.selectedCell.lane, velocity: 0 };
      this.slotUnderlights.select(this.selectedCell, !options.animate);
      if (options.animate) {
        this.lift = { value: 0, velocity: 0 };
        this.emitPulse(this.selectedCell);
      }
      if (this.fixedDetailCameraHeld) {
        this.fixedDetailLiftTarget = INSPECTION_LIFT;
        this.fixedDetailTargetPose = undefined;
        this.fixedDetailCameraBasis = undefined;
      }
    }
    this.renderState.invalidate();
  },
  invalidateOverviewFullCache(this: ArchiveSceneRuntime, index: number) {
    const cachedFull = this.overviewFullCache.get(index);
    if (!cachedFull) return;
    if (this.overviewBadgeUniform.value === cachedFull.texture) {
      this.overviewBadgeUniform.value = this.overviewBadgeTexture;
      this.overviewBadgeHeightFraction.value = 1;
    }
    cachedFull.texture.dispose();
    this.overviewFullCache.delete(index);
  },
  refreshRecord(
    this: ArchiveSceneRuntime,
    index: number,
    options: {
      coverChanged?: boolean;
      statsChanged?: boolean;
    } = {},
  ) {
    if (index < 0 || index >= this.data.records.length) return;
    if (this.rearrange && !this.rearrange.swapped) {
      if (options.coverChanged) this.rearrange.overrides.photos.delete(index);
      if (options.statsChanged) this.rearrange.overrides.stats.delete(index);
      this.pendingOverviewBadgeRefresh = true;
      return;
    }
    const cachedHeader = this.overviewHeaderCache.get(index);
    if (cachedHeader) {
      if (this.overviewBadgeUniform.value === cachedHeader.texture) {
        this.overviewBadgeUniform.value = this.overviewBadgeTexture;
        this.overviewBadgeHeightFraction.value = 1;
      }
      cachedHeader.texture.dispose();
      this.overviewHeaderCache.delete(index);
    }
    this.invalidateOverviewFullCache(index);
    this.invalidateOverviewCoverCache(index);
    if (options.coverChanged) {
      this.cardPhotoTokens.set(index, ++this.cardPhotoSeq);
      this.cardPhotoSrc.delete(index);
      this.cardPhotos.delete(index);
    }
    if (options.statsChanged) {
      this.cardStatsOverrides.delete(index);
    }
    const cachedHover = this.hoverBadgeCache.get(index);
    if (cachedHover) {
      if (this.hoverBadgeUniform.value === cachedHover.texture) {
        this.hoverBadgeUniform.value = this.hoverBadgeFallback;
        this.hoverBadgeInstance.value = -1;
      }
      cachedHover.texture.dispose();
      this.hoverBadgeCache.delete(index);
    }
    if (this.hoverBadgeIndex === index) {
      this.hoverBadgeIndex = -1;
    }
    const cachedSticker = this.hoverStickerCache.get(index);
    if (cachedSticker) {
      cachedSticker.texture.dispose();
      this.hoverStickerCache.delete(index);
    }
    if (this.hoverStickerIndex === index) {
      this.hoverStickerIndex = -1;
    }
    if (index === this.overviewBadgeFullIndex) {
      this.overviewBadgeFullDirty = true;
    }
    if (index === this.selectedIndex && this.loaded) {
      this.overviewBadgeDirty = true;
      this.detailCoverDirty = true;
      this.detailStickerDirty = true;
      if (this.intro) {
        this.pendingOverviewBadgeRefresh = true;
      } else if (this.isDetailBadgeActive()) {
        this.flushOverviewBadge();
        this.flushDetailCover();
        this.redrawDetailSticker();
      }
      if (
        this.isDetailBadgeActive() &&
        (this.detailDrawerOpen || this.detailCoverDissolveMode !== 'visible')
      ) {
        this.clearDetailTextSelectionState(false);
        this.redrawDetailUnderlayCard();
      } else {
        this.clearDetailTextSelectionState(false);
      }
    }
    this.renderState.invalidate();
  },
};

export type DataSceneMethods = typeof dataSceneMethods;

import * as THREE from 'three';
import {
  COVER_CANVAS_H,
  COVER_CANVAS_W,
  STICKER_CANVAS_H,
  STICKER_CANVAS_W,
  drawIndustrialDieCutSticker,
  drawStandaloneDetailToggle,
} from '../detail-card-surface';
import { MIST_HIDE_DURATION_MS, MIST_RETURN_DURATION_MS, clamp01 } from '../mist-etch-dissolve';
import {
  DETAIL_TOGGLE_HOVER_COLOR,
  DETAIL_TOGGLE_INK_COLOR,
  HOVER_STICKER_SCALE,
  MAX_HOVER_STICKER_CACHE,
  MAX_OVERVIEW_COVER_CACHE,
  OVERVIEW_COVER_SCALE,
  STICKER_CORNERS,
  buildDetailCoverMesh,
  buildDetailStickerMesh,
  buildDetailToggleMesh,
  buildHoverStickerMesh,
  createDetailSurfaceTexture,
  deformStickerGeometry,
} from '../scene-detail-meshes';
import { paintCoverStickerCanvas } from '../scene-card-painting';
import type { ArchiveSceneRuntime } from './runtime-types';

export const detailMeshesSceneMethods = {
  initDetailStickerMesh(this: ArchiveSceneRuntime) {
    if (this.detailStickerGroup) return;
    const built = buildDetailStickerMesh(
      this.detailStickerCanvas,
      this.renderer.capabilities.getMaxAnisotropy(),
      this.detailStickerShadowPeel,
    );
    this.detailStickerTexture = built.stickerTex;
    this.detailStickerBackTexture = built.backTex;
    this.detailStickerShadowTexture = built.shadowTex;
    this.detailStickerBasePos = built.basePos;
    this.detailStickerGeom = built.stickerGeom;
    this.detailStickerLastPeels = [-1, -1, -1, -1];
    this.detailStickerFrontMat = built.frontMat;
    this.detailStickerBackMat = built.backMat;
    this.detailStickerShadowMat = built.shadowMat;
    this.detailStickerGroup = built.group;
    for (let corner = 0; corner < STICKER_CORNERS.length; corner++) {
      this.detailStickerPeelScratch[corner] = this.detailStickerCornerPeel[corner].value;
    }
    this.applyStickerPeel(this.detailStickerPeelScratch);
    this.scene.add(built.group);
  },
  initDetailCoverMesh(this: ArchiveSceneRuntime) {
    if (this.detailCoverGroup) return;
    const built = buildDetailCoverMesh(
      this.detailCoverCanvas,
      this.detailUnderlayCanvas,
      this.renderer.capabilities.getMaxAnisotropy(),
      this.detailCoverDissolveProgress,
    );
    this.detailCoverTexture = built.coverTex;
    this.detailUnderlayTexture = built.underlayTex;
    this.detailCoverBackTexture = built.backTex;
    this.detailCoverShadowTexture = built.shadowTex;
    this.detailCoverFrontMat = built.frontMat;
    this.detailCoverBackMat = built.backMat;
    this.detailCoverShadowMat = built.shadowMat;
    this.detailCoverGroup = built.group;
    this.scene.add(built.group);
  },
  resetCoverDissolveToVisible(this: ArchiveSceneRuntime) {
    this.detailCoverDissolveMode = 'visible';
    this.detailCoverDissolveProgress.value = 0;
  },
  updateCoverDissolve(this: ArchiveSceneRuntime, dt: number, immediate: boolean) {
    const showUnderlay =
      this.targetDetail > 0 && this.detailDrawerOpen && !this.usePortraitDetailSheet();
    let progress = this.detailCoverDissolveProgress.value;
    if (immediate || !this.targetDetail) {
      progress = showUnderlay ? 1 : 0;
    } else if (showUnderlay) {
      progress = clamp01(progress + (dt * 1000) / MIST_HIDE_DURATION_MS);
    } else {
      progress = clamp01(progress - (dt * 1000) / MIST_RETURN_DURATION_MS);
    }
    this.detailCoverDissolveProgress.value = progress;
    const nextMode = showUnderlay
      ? progress === 1
        ? 'hidden'
        : 'hide'
      : progress === 0
        ? 'visible'
        : 'reveal';
    if (nextMode !== this.detailCoverDissolveMode) {
      this.detailCoverDissolveMode = nextMode;
      if (nextMode === 'visible' || nextMode === 'hidden') {
        this.detailHoverRefreshPending = true;
      }
    }
  },
  bindCoverFrontTexture(this: ArchiveSceneRuntime, texture: THREE.CanvasTexture) {
    if (!this.detailCoverFrontMat) return;
    const hadMap = this.detailCoverFrontMat.map !== null;
    this.detailCoverFrontMat.map = texture;
    this.detailCoverFrontMat.emissiveMap = texture;
    if (!hadMap) this.detailCoverFrontMat.needsUpdate = true;
  },
  invalidateOverviewCoverCache(this: ArchiveSceneRuntime, index: number) {
    const cached = this.overviewCoverCache.get(index);
    if (cached) {
      if (this.detailCoverFrontMat?.map === cached.texture) {
        // Keep the currently bound cover visible as a fallback until the next
        // permitted redraw (e.g. after intro finishes) overwrites it in place.
        cached.stale = true;
      } else {
        cached.texture.dispose();
        this.overviewCoverCache.delete(index);
      }
    }
    if (index === this.detailCoverFullIndex) {
      this.detailCoverFullDirty = true;
    }
  },
  drawFullDetailCover(this: ArchiveSceneRuntime, index: number) {
    if (!this.detailCoverTexture || !this.loaded) return;
    const record = this.data.records[index];
    const cover = this.data.resolveRecordCover(record, index);
    if (cover && !this.cardPhotoSrc.has(index)) {
      this.loadCardPhoto(cover, index, false);
    }
    const painted = paintCoverStickerCanvas({
      canvas: this.detailCoverCanvas,
      record,
      scale: 1,
      photo: this.cardPhotos.get(index),
      overrideStats: this.cardStatsOverrides.get(index),
      surfaceState: this.currentDetailSurfaceState(this.isDetailBadgeActive()),
    });
    if (!painted) return;
    this.lastShowcaseStatRects = painted.statRects;
    this.detailCoverTexture.needsUpdate = true;
    this.bindCoverFrontTexture(this.detailCoverTexture);
    this.detailCoverFullIndex = index;
    this.detailCoverFullDirty = false;
    this.detailCoverBoundIndex = index;
    this.detailCoverDirty = false;
    this.renderState.invalidate();
  },
  ensureFullDetailCover(this: ArchiveSceneRuntime, index: number) {
    if (
      this.detailCoverFullIndex === index &&
      !this.detailCoverFullDirty &&
      this.detailCoverTexture
    ) {
      this.bindCoverFrontTexture(this.detailCoverTexture);
      this.detailCoverBoundIndex = index;
      this.detailCoverDirty = false;
      return;
    }
    this.drawFullDetailCover(index);
  },
  bindOverviewCover(this: ArchiveSceneRuntime, index: number) {
    if (!this.detailCoverTexture || !this.loaded) return;
    const record = this.data.records[index];
    const cover = this.data.resolveRecordCover(record, index);
    if (cover && !this.cardPhotoSrc.has(index)) {
      this.loadCardPhoto(cover, index, false);
    }
    const photo = this.cardPhotos.get(index);
    const hasPhoto = Boolean(photo?.naturalWidth && photo.naturalHeight);
    let entry = this.overviewCoverCache.get(index);
    if (entry && !entry.stale && entry.hasPhoto === hasPhoto) {
      this.overviewCoverCache.delete(index);
      this.overviewCoverCache.set(index, entry);
      this.bindCoverFrontTexture(entry.texture);
      this.detailCoverBoundIndex = index;
      this.detailCoverDirty = false;
      this.renderState.invalidate();
      return;
    }
    if (!entry) {
      if (this.overviewCoverCache.size >= MAX_OVERVIEW_COVER_CACHE) {
        const oldestKey = this.overviewCoverCache.keys().next().value;
        if (oldestKey !== undefined) {
          const oldest = this.overviewCoverCache.get(oldestKey);
          this.overviewCoverCache.delete(oldestKey);
          if (oldest) {
            if (this.detailCoverFrontMat?.map === oldest.texture) {
              this.bindCoverFrontTexture(this.detailCoverTexture);
              this.detailCoverBoundIndex = -1;
            }
            entry = oldest;
          }
        }
      }
      if (!entry) {
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(COVER_CANVAS_W * OVERVIEW_COVER_SCALE);
        canvas.height = Math.round(COVER_CANVAS_H * OVERVIEW_COVER_SCALE);
        const texture = createDetailSurfaceTexture(canvas);
        texture.colorSpace = THREE.SRGBColorSpace;
        texture.anisotropy = this.badgeAnisotropy();
        entry = { canvas, texture, hasPhoto: false, stale: false };
      }
    } else {
      this.overviewCoverCache.delete(index);
    }
    const painted = paintCoverStickerCanvas({
      canvas: entry.canvas,
      record,
      scale: OVERVIEW_COVER_SCALE,
      photo,
      overrideStats: this.cardStatsOverrides.get(index),
      surfaceState: this.currentDetailSurfaceState(false),
    });
    if (!painted) {
      if (this.detailCoverFrontMat?.map === entry.texture) {
        this.bindCoverFrontTexture(this.detailCoverTexture);
        this.detailCoverBoundIndex = -1;
      }
      entry.texture.dispose();
      return;
    }
    entry.hasPhoto = hasPhoto;
    entry.stale = false;
    entry.texture.needsUpdate = true;
    this.overviewCoverCache.set(index, entry);
    this.bindCoverFrontTexture(entry.texture);
    this.detailCoverBoundIndex = index;
    this.detailCoverDirty = false;
    this.renderState.invalidate();
  },
  flushDetailCover(this: ArchiveSceneRuntime) {
    if (
      !this.loaded ||
      this.intro ||
      (this.rearrange && this.rearrange.swapStage < 3) ||
      !this.detailCoverTexture ||
      !this.detailCoverFrontMat
    ) {
      return;
    }
    if (this.isDetailBadgeActive()) {
      if (
        !this.detailCoverDirty &&
        !this.detailCoverFullDirty &&
        this.detailCoverFullIndex === this.selectedIndex &&
        this.detailCoverFrontMat.map === this.detailCoverTexture
      ) {
        return;
      }
      this.ensureFullDetailCover(this.selectedIndex);
      return;
    }
    const photo = this.cardPhotos.get(this.selectedIndex);
    const hasPhoto = Boolean(photo?.naturalWidth && photo.naturalHeight);
    const cached = this.overviewCoverCache.get(this.selectedIndex);
    if (cached && !cached.stale && cached.hasPhoto === hasPhoto) {
      if (
        this.detailCoverBoundIndex !== this.selectedIndex ||
        this.detailCoverFrontMat.map !== cached.texture ||
        this.detailCoverDirty
      ) {
        this.bindOverviewCover(this.selectedIndex);
      }
      return;
    }
    if (
      !this.holdingArchive &&
      !this.archiveMomentum &&
      this.clock >= this.overviewBadgeFullAfter
    ) {
      this.bindOverviewCover(this.selectedIndex);
    }
  },
  initHoverStickerMesh(this: ArchiveSceneRuntime) {
    if (this.hoverStickerGroup || !this.detailStickerShadowTexture) return;
    const built = buildHoverStickerMesh(this.detailStickerShadowTexture);
    this.hoverStickerShadowMat = built.shadowMat;
    this.hoverStickerFrontMat = built.frontMat;
    this.hoverStickerGroup = built.group;
    this.scene.add(built.group);
  },
  bindHoverStickerTexture(this: ArchiveSceneRuntime, index: number) {
    if (!this.hoverStickerFrontMat || index === this.hoverStickerIndex) return;
    let entry = this.hoverStickerCache.get(index);
    if (entry) {
      this.hoverStickerCache.delete(index);
      this.hoverStickerCache.set(index, entry);
      const hadMap = this.hoverStickerFrontMat.map !== null;
      this.hoverStickerFrontMat.map = entry.texture;
      this.hoverStickerFrontMat.emissiveMap = entry.texture;
      if (!hadMap) this.hoverStickerFrontMat.needsUpdate = true;
      this.hoverStickerIndex = index;
      return;
    }
    if (this.hoverStickerCache.size >= MAX_HOVER_STICKER_CACHE) {
      const oldestKey = this.hoverStickerCache.keys().next().value;
      if (oldestKey !== undefined) {
        const oldest = this.hoverStickerCache.get(oldestKey);
        this.hoverStickerCache.delete(oldestKey);
        if (oldest) entry = oldest;
      }
    }
    if (!entry) {
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(STICKER_CANVAS_W * HOVER_STICKER_SCALE);
      canvas.height = Math.round(STICKER_CANVAS_H * HOVER_STICKER_SCALE);
      const texture = createDetailSurfaceTexture(canvas);
      texture.colorSpace = THREE.SRGBColorSpace;
      texture.anisotropy = this.badgeAnisotropy();
      entry = { canvas, texture };
    }
    drawIndustrialDieCutSticker(
      entry.canvas,
      this.data.records[index],
      this.currentDetailSurfaceState(false),
      HOVER_STICKER_SCALE,
    );
    entry.texture.needsUpdate = true;
    this.hoverStickerCache.set(index, entry);
    const hadMap = this.hoverStickerFrontMat.map !== null;
    this.hoverStickerFrontMat.map = entry.texture;
    this.hoverStickerFrontMat.emissiveMap = entry.texture;
    if (!hadMap) this.hoverStickerFrontMat.needsUpdate = true;
    this.hoverStickerIndex = index;
  },
  initDetailToggleMesh(this: ArchiveSceneRuntime) {
    if (this.detailToggleGroup) return;
    const built = buildDetailToggleMesh(
      this.detailToggleInCanvas,
      this.detailToggleOutCanvas,
      this.badgeAnisotropy(),
    );
    this.detailToggleInTexture = built.inTexture;
    this.detailToggleOutTexture = built.outTexture;
    this.detailToggleOutMesh = built.outMesh;
    this.detailToggleOutUniforms = built.outUniforms;
    this.detailToggleInMesh = built.inMesh;
    this.detailToggleInUniforms = built.inUniforms;
    this.detailToggleGroup = built.group;
    this.scene.add(built.group);
    this.redrawDetailToggleCanvas(
      this.detailToggleInCanvas,
      this.detailToggleInTexture,
      false,
      false,
    );
  },
  redrawDetailToggleCanvas(
    this: ArchiveSceneRuntime,
    canvas: HTMLCanvasElement,
    texture: THREE.CanvasTexture | undefined,
    drawerOpen: boolean,
    hovered: boolean,
  ) {
    drawStandaloneDetailToggle(canvas, { drawerOpen, hovered });
    const targetMesh =
      texture === this.detailToggleOutTexture ? this.detailToggleOutMesh : this.detailToggleInMesh;
    if (targetMesh?.material instanceof THREE.MeshBasicMaterial) {
      targetMesh.material.color.copy(hovered ? DETAIL_TOGGLE_HOVER_COLOR : DETAIL_TOGGLE_INK_COLOR);
    }
    if (texture) {
      texture.needsUpdate = true;
      this.renderState.invalidate();
    }
  },
  handleDetailToggleOpenChange(this: ArchiveSceneRuntime, prevOpen: boolean, nextOpen: boolean) {
    if (this.detailToggleMode !== 'visible' && this.detailToggleMode !== 'reveal') {
      return;
    }
    const hovered = this.detailHoveredHotspot === 'toggle-detail';
    this.detailToggleLabelOpen = nextOpen;
    if (!this.motion.surfaceTransitions) {
      this.detailToggleSwitchActive = false;
      if (this.detailToggleOutMesh) this.detailToggleOutMesh.visible = false;
      this.redrawDetailToggleCanvas(
        this.detailToggleInCanvas,
        this.detailToggleInTexture,
        nextOpen,
        hovered,
      );
      return;
    }
    this.redrawDetailToggleCanvas(
      this.detailToggleOutCanvas,
      this.detailToggleOutTexture,
      prevOpen,
      false,
    );
    this.redrawDetailToggleCanvas(
      this.detailToggleInCanvas,
      this.detailToggleInTexture,
      nextOpen,
      hovered,
    );
    this.detailToggleSwitchActive = true;
    this.detailToggleSwitchElapsed = 0;
  },
  applyStickerPeel(this: ArchiveSceneRuntime, peels: ArrayLike<number>) {
    if (!this.detailStickerGeom || !this.detailStickerBasePos) return;
    let changed = false;
    for (let corner = 0; corner < STICKER_CORNERS.length; corner++) {
      const p = THREE.MathUtils.clamp(peels[corner] ?? 0, 0, 1);
      if (Math.abs(p - this.detailStickerLastPeels[corner]) > 0.00001) {
        changed = true;
      }
    }
    if (!changed) return;
    for (let corner = 0; corner < STICKER_CORNERS.length; corner++) {
      this.detailStickerLastPeels[corner] = THREE.MathUtils.clamp(peels[corner] ?? 0, 0, 1);
    }
    deformStickerGeometry(
      this.detailStickerGeom,
      this.detailStickerBasePos,
      this.detailStickerLastPeels,
    );
    this.renderState.invalidate();
  },
  redrawDetailSticker(this: ArchiveSceneRuntime) {
    if (!this.detailStickerTexture || !this.loaded) return;
    const record = this.data.records[this.selectedIndex];
    drawIndustrialDieCutSticker(
      this.detailStickerCanvas,
      record,
      this.currentDetailSurfaceState(this.targetDetail > 0),
    );
    this.detailStickerTexture.needsUpdate = true;
    this.detailStickerDirty = false;
    this.renderState.invalidate();
  },
};

export type DetailMeshesSceneMethods = typeof detailMeshesSceneMethods;

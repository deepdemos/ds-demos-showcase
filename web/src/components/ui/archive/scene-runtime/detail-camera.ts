import * as THREE from 'three';
import { normalizeQuality, superPerformanceQuality, type RenderQuality } from '../render-quality';
import { applyTextureQuality } from '../quality-renderer';
import {
  COVER_CANVAS_H,
  COVER_CANVAS_W,
  COVER_H,
  COVER_W,
  STICKER_CANVAS_H,
  STICKER_CANVAS_W,
  STICKER_H,
  STICKER_W,
  hitTestCoverFace,
  hitTestDetailFace,
  hitTestDetailUnderlayCard,
  hitTestStickerFace,
  type DetailHotspot,
} from '../detail-card-surface';
import { fullMotion, reducedMotion, type MotionPreferences } from '../motion-preferences';
import { INSPECTION_LIFT } from '../motion';
import { MIST_HIDE_DURATION_MS } from '../mist-etch-dissolve';
import {
  ARCHIVE_CANVAS_ARIA_LABEL,
  DETAIL_CANVAS_ARIA_LABEL,
  OVERVIEW_LIFT,
  OVERVIEW_VISUAL_LIFT,
  type FixedDetailCameraBasis,
  type FixedDetailCameraPose,
} from '../scene-fields';
import { stickerCornerAt } from '../scene-detail-meshes';
import {
  applyFixedDetailCameraPoseMove,
  applyFixedDetailCameraProjection,
  captureFixedDetailCameraPose,
  fixedDetailCameraBasisChanged as hasFixedDetailCameraBasisChanged,
  solveFixedDetailCameraPose as solveFixedDetailCameraPoseForBounds,
} from '../scene-detail-camera';
import { OVERVIEW_BADGE_HEIGHT, OVERVIEW_BADGE_WIDTH } from '../scene-card-painting';
import type { ArchiveSceneRuntime } from './runtime-types';

export const detailCameraSceneMethods = {
  pickDetailHotspot(
    this: ArchiveSceneRuntime,
    clientX: number,
    clientY: number,
  ): DetailHotspot | null {
    this.detailStickerHoverCorner = -1;
    if (!this.loaded || this.modelBounds.isEmpty()) return null;
    const r = this.canvasRect();
    if (r.width <= 0 || r.height <= 0) return null;
    this.cursor.set(
      ((clientX - r.left) / r.width) * 2 - 1,
      (-(clientY - r.top) / r.height) * 2 + 1,
    );
    this.raycaster.setFromCamera(this.cursor, this.camera);
    if (this.detailStickerGroup && this.detailStickerGroup.visible) {
      this.detailStickerGroup.updateMatrixWorld(true);
      if (Math.abs(this.detailStickerGroup.matrixWorld.determinant()) >= 1e-12) {
        this.pickInvMatrix.copy(this.detailStickerGroup.matrixWorld).invert();
        this.pickLocalRay.copy(this.raycaster.ray).applyMatrix4(this.pickInvMatrix);
        this.detailPickPlane.set(new THREE.Vector3(0, 0, 1), 0);
        if (
          this.pickLocalRay.direction.z < -0.15 &&
          this.pickLocalRay.intersectPlane(this.detailPickPlane, this.detailPickPoint) &&
          Math.abs(this.detailPickPoint.x) <= STICKER_W / 2 &&
          Math.abs(this.detailPickPoint.y) <= STICKER_H / 2
        ) {
          const sx = ((this.detailPickPoint.x + STICKER_W / 2) / STICKER_W) * STICKER_CANVAS_W;
          const sy = ((STICKER_H / 2 - this.detailPickPoint.y) / STICKER_H) * STICKER_CANVAS_H;
          this.detailStickerHoverCorner = stickerCornerAt(
            this.detailPickPoint.x,
            this.detailPickPoint.y,
          );
          return hitTestStickerFace(
            sx,
            sy,
            Boolean(this.data.resolveRecordPrompt(this.data.records[this.selectedIndex])),
          );
        }
      }
    }
    if (this.detailCoverGroup && this.detailCoverGroup.visible) {
      this.detailCoverGroup.updateMatrixWorld(true);
      if (Math.abs(this.detailCoverGroup.matrixWorld.determinant()) >= 1e-12) {
        this.pickInvMatrix.copy(this.detailCoverGroup.matrixWorld).invert();
        this.pickLocalRay.copy(this.raycaster.ray).applyMatrix4(this.pickInvMatrix);
        this.detailPickPlane.set(new THREE.Vector3(0, 0, 1), 0);
        if (
          this.pickLocalRay.direction.z < -0.15 &&
          this.pickLocalRay.intersectPlane(this.detailPickPlane, this.detailPickPoint) &&
          Math.abs(this.detailPickPoint.x) <= COVER_W / 2 &&
          Math.abs(this.detailPickPoint.y) <= COVER_H / 2
        ) {
          const cx = ((this.detailPickPoint.x + COVER_W / 2) / COVER_W) * COVER_CANVAS_W;
          const cy = ((COVER_H / 2 - this.detailPickPoint.y) / COVER_H) * COVER_CANVAS_H;
          if (
            this.detailDrawerOpen &&
            this.detailCoverDissolveMode === 'hidden' &&
            !this.usePortraitDetailSheet() &&
            this.detailPulloutLayout
          ) {
            return hitTestDetailUnderlayCard(cx, cy, this.detailPulloutLayout);
          }
          if (!this.detailDrawerOpen && this.detailCoverDissolveMode === 'visible') {
            const coverHit = hitTestCoverFace(cx, cy, this.lastShowcaseStatRects);
            if (coverHit) return coverHit;
          }
          return null;
        }
      }
    }
    this.model.updateMatrixWorld(true);
    if (Math.abs(this.model.matrixWorld.determinant()) < 1e-12) return null;
    this.pickInvMatrix.copy(this.model.matrixWorld).invert();
    this.pickLocalRay.copy(this.raycaster.ray).applyMatrix4(this.pickInvMatrix);
    this.detailPickPlane.set(new THREE.Vector3(0, 0, 1), -this.glassFrontZ);
    if (
      this.pickLocalRay.direction.z >= -0.15 ||
      !this.pickLocalRay.intersectPlane(this.detailPickPlane, this.detailPickPoint)
    ) {
      return null;
    }
    const localX = this.detailPickPoint.x;
    const localY = this.detailPickPoint.y;
    if (localX < -2.362 || localX > 2.362 || localY < 0.139 || localY > 3.565) {
      return null;
    }
    const px = ((localX + 2.362) / 4.724) * OVERVIEW_BADGE_WIDTH;
    const py = ((3.565 - localY) / 3.426) * OVERVIEW_BADGE_HEIGHT;
    const hit = hitTestDetailFace(px, py, this.lastShowcaseStatRects);
    if (
      hit === 'toggle-detail' &&
      !(
        this.targetDetail > 0 &&
        (this.detailToggleMode === 'visible' ||
          (this.detailToggleMode === 'reveal' && this.detailToggleVisibility > 0.35))
      )
    ) {
      return null;
    }
    return hit;
  },
  captureFixedDetailCameraEntry(this: ArchiveSceneRuntime) {
    this.fixedDetailCameraPose = captureFixedDetailCameraPose(
      this.camera,
      this.cameraAim,
      this.lastRenderedFocusDepth,
    );
    this.fixedDetailTargetPose = undefined;
    this.fixedDetailCameraBasis = undefined;
  },
  /** Blend along a monotonic spherical arc from overview to detail framing. */
  applyFixedDetailCameraMove(this: ArchiveSceneRuntime, orbitAmount: number, aimAmount: number) {
    const entry = this.fixedDetailCameraPose;
    if (!entry) return;
    applyFixedDetailCameraPoseMove(
      this.camera,
      this.cameraAim,
      entry,
      this.fixedDetailTargetPose ?? entry,
      orbitAmount,
      aimAmount,
      this.container.clientWidth / this.container.clientHeight,
    );
  },
  applyFixedDetailProjection(this: ArchiveSceneRuntime, amount: number) {
    applyFixedDetailCameraProjection(
      this.camera,
      this.fixedDetailCameraPose,
      this.fixedDetailTargetPose,
      amount,
    );
  },
  overviewVisualLift(this: ArchiveSceneRuntime) {
    const overviewLift = THREE.MathUtils.smoothstep(this.lift.value, 0, OVERVIEW_LIFT);
    return OVERVIEW_VISUAL_LIFT * overviewLift;
  },
  usePortraitDetailSheet(this: ArchiveSceneRuntime): boolean {
    const stage = this.container.closest<HTMLElement>('[data-layout]');
    return stage?.dataset.orientation === 'portrait' && stage?.dataset.touch === 'true';
  },
  /** Solve a 3/4-front hero close-up pose at constant telephoto FOV. */
  solveFixedDetailCameraPose(
    this: ArchiveSceneRuntime,
    basis: FixedDetailCameraBasis,
  ): FixedDetailCameraPose | undefined {
    return solveFixedDetailCameraPoseForBounds(
      basis,
      this.fixedDetailCameraPose,
      this.modelBounds,
      this.model.scale,
      this.camera.near,
    );
  },
  fixedDetailCameraBasisChanged(this: ArchiveSceneRuntime, next: FixedDetailCameraBasis) {
    return hasFixedDetailCameraBasisChanged(this.fixedDetailCameraBasis, next);
  },
  setMode(this: ArchiveSceneRuntime, mode: 'archive' | 'detail') {
    this.cancelPointer();
    this.setHover(null);
    this.consecutiveReusedFrames = 0;
    this.renderer.domElement.setAttribute(
      'aria-label',
      mode === 'detail' ? DETAIL_CANVAS_ARIA_LABEL : ARCHIVE_CANVAS_ARIA_LABEL,
    );
    if (mode === 'detail') {
      if (!this.fixedDetailCameraHeld) {
        this.detailCameraMove = { value: 0, velocity: 0 };
        this.detailCameraAimMove = { value: 0, velocity: 0 };
        if (this.overviewCameraReady) {
          this.captureFixedDetailCameraEntry();
        }
      }
      this.fixedDetailLiftTarget = INSPECTION_LIFT;
      this.fixedDetailTargetPose = undefined;
      this.fixedDetailCameraBasis = undefined;
      this.fixedDetailCameraHeld = true;
    } else if (!this.fixedDetailCameraPose) {
      this.fixedDetailCameraHeld = false;
    }
    if (mode === 'detail') {
      this.finishIntro(true);
      this.finishRearrange(true);
      this.ensureFullOverviewBadge(this.selectedIndex);
      this.overviewBadgeDirty = false;
    }
    if (mode !== 'archive') this.pendingPulse = null;
    this.lastInteraction = this.clock;
    this.targetReveal = 1;
    this.targetDetail = mode === 'detail' ? 1 : 0;
    this.redrawDetailSticker();
    if (mode === 'detail') {
      this.drawFullDetailCover(this.selectedIndex);
    }
    this.dragging = false;
    this.detailHoverRefreshPending = false;
    if (mode !== 'detail') {
      this.clearDetailTextSelectionState(false);
      this.setDetailCardOpen(false);
      this.resetCoverDissolveToVisible();
      this.detailCardScrollY = 0;
      this.setDetailHover(null);
      this.detailToggleSwitchActive = false;
      if (this.detailToggleOutMesh) this.detailToggleOutMesh.visible = false;
      if (this.detailToggleMode === 'visible' || this.detailToggleMode === 'reveal') {
        if (!this.motion.surfaceTransitions) {
          this.detailToggleMode = 'hidden';
          this.detailToggleVisibility = 0;
          this.detailToggleLabelOpen = false;
          if (this.detailToggleGroup) this.detailToggleGroup.visible = false;
        } else {
          this.detailToggleMode = 'hide';
          this.detailToggleDuration = MIST_HIDE_DURATION_MS / 1000;
          this.detailToggleElapsed = (1 - this.detailToggleVisibility) * this.detailToggleDuration;
        }
      }
      this.targetRotation = 0;
      if (this.rotation !== 0) this.returnY = this.model.position.y;
    } else this.returnY = null;
  },
  // Legacy review pages use the old whole-scene toggle.
  setReduced(this: ArchiveSceneRuntime, value: boolean) {
    this.setMotion(value ? reducedMotion() : fullMotion());
  },
  setMotion(this: ArchiveSceneRuntime, rawValue: MotionPreferences) {
    const value = this.softwareWebGL ? reducedMotion() : rawValue;
    this.consecutiveReusedFrames = 0;
    if (
      (!value.pointerParallax || !value.dragMomentum) &&
      (this.motion.pointerParallax || this.motion.dragMomentum)
    )
      this.cancelPointer();
    if (!value.dragMomentum) {
      this.archiveMomentum = null;
      this.columnCamera.velocity = 0;
      this.rail.velocity = 0;
    }
    if (!value.pointerParallax) this.pointer.set(0, 0);
    if (!value.selectionWave) {
      this.pulses = [];
      this.frozenPulses = [];
    }
    if (!value.selectionTransition || !value.selectionWave) {
      this.finishIntro(true);
      this.introRelease = null;
      this.finishRearrange(true);
      this.rearrangeRelease = null;
    }
    if (!value.idleWave) this.idleGain = 0;
    if (!value.surfaceTransitions) {
      if (this.detailToggleMode === 'reveal') {
        this.detailToggleMode = 'visible';
        this.detailToggleVisibility = 1;
      } else if (this.detailToggleMode === 'hide') {
        this.detailToggleMode = 'hidden';
        this.detailToggleVisibility = 0;
        this.detailToggleLabelOpen = false;
        if (this.detailToggleGroup) this.detailToggleGroup.visible = false;
      }
      if (this.detailToggleSwitchActive) {
        this.detailToggleSwitchActive = false;
        if (this.detailToggleOutMesh) this.detailToggleOutMesh.visible = false;
        this.redrawDetailToggleCanvas(
          this.detailToggleInCanvas,
          this.detailToggleInTexture,
          this.detailToggleLabelOpen,
          this.detailHoveredHotspot === 'toggle-detail',
        );
      }
      this.updateCoverDissolve(0, true);
    }
    this.motion = { ...value };
  },
  setQuality(this: ArchiveSceneRuntime, value: RenderQuality | boolean) {
    this.consecutiveReusedFrames = 0;
    const quality = this.softwareWebGL
      ? superPerformanceQuality
      : typeof value === 'boolean'
        ? normalizeQuality(undefined, value)
        : normalizeQuality(value);
    const key = JSON.stringify(quality);
    if (this.appliedQuality === key) return;
    this.appliedQuality = key;
    this.quality = quality;
    this.bokeh.enabled = this.shouldEnableBokeh();
    this.smaa.enabled = quality.antialias === 'smaa';
    this.renderer.shadowMap.enabled = quality.shadows > 0;
    const effectiveShadows = this.useCleanEcoBudget ? 1024 : quality.shadows;
    const size = Math.min(effectiveShadows || 1024, this.renderer.capabilities.maxTextureSize);
    if (this.light.shadow.mapSize.x !== size) {
      this.light.shadow.map?.dispose();
      this.light.shadow.map = null;
      this.light.shadow.mapSize.set(size, size);
    }
    this.light.shadow.needsUpdate = true;
    applyTextureQuality(this.scene, this.renderer, quality);
    const badgeAnisotropy = Math.min(
      quality.anisotropy,
      this.renderer.capabilities.getMaxAnisotropy(),
    );
    for (const tex of [
      this.overviewBadgeTexture,
      this.labelTexture,
      this.hoverBadgeFallback,
      this.detailUnderlayTexture,
      this.detailStickerTexture,
      this.detailStickerBackTexture,
      this.detailStickerShadowTexture,
      this.detailCoverTexture,
      this.detailCoverBackTexture,
      this.detailCoverShadowTexture,
      this.detailToggleInTexture,
      this.detailToggleOutTexture,
    ]) {
      if (tex && tex.anisotropy !== badgeAnisotropy) {
        tex.anisotropy = badgeAnisotropy;
        tex.needsUpdate = true;
      }
    }
    for (const cache of [
      this.overviewHeaderCache,
      this.overviewFullCache,
      this.overviewCoverCache,
      this.hoverBadgeCache,
      this.hoverStickerCache,
    ]) {
      for (const entry of cache.values()) {
        if (entry.texture.anisotropy !== badgeAnisotropy) {
          entry.texture.anisotropy = badgeAnisotropy;
          entry.texture.needsUpdate = true;
        }
      }
    }
    this.resize();
  },
};

export type DetailCameraSceneMethods = typeof detailCameraSceneMethods;

import * as THREE from 'three';
import {
  COVER_LOCAL_X,
  COVER_LOCAL_Y,
  STICKER_LOCAL_X,
  STICKER_LOCAL_Y,
  STICKER_TILT_Z,
  TOGGLE_LOCAL_X,
  TOGGLE_LOCAL_Y,
} from '../detail-card-surface';
import { COLUMN_SPACING, ROW_SPACING } from '../archive-loop';
import { archiveFraming } from '../viewport-layout';
import { settlingWave, damp } from '../motion';
import {
  MIST_RETURN_DURATION_MS,
  MIST_SWITCH_DURATION_MS,
  clamp01,
  easeMistReveal,
  easeOutCubic,
  easeOutQuad,
} from '../mist-etch-dissolve';
import {
  DETAIL_CAMERA_AIM_OPEN_RATE,
  DETAIL_CAMERA_CLOSE_RATE,
  DETAIL_CAMERA_LEAD_END,
  DETAIL_CAMERA_LEAD_START,
  DETAIL_CAMERA_ORBIT_OPEN_RATE,
  LIGHT_OVERVIEW_FILL_COLOR,
  LIGHT_OVERVIEW_FILL_POSITION,
  LIGHT_OVERVIEW_HORIZONTAL_SCALE,
  LIGHT_OVERVIEW_KEY_COLOR,
  LIGHT_OVERVIEW_KEY_POSITION,
  LIGHT_OVERVIEW_KEY_TARGET,
  LIGHT_OVERVIEW_ROLL,
  LIGHT_OVERVIEW_VERTICAL_SCALE,
  OVERVIEW_AZIMUTH,
  OVERVIEW_ELEVATION,
  OVERVIEW_LIFT,
  OVERVIEW_MIST,
  OVERVIEW_RECT_LIGHT_INTENSITY,
  OVERVIEW_RECT_LIGHT_Y,
  OVERVIEW_RECT_LIGHT_Z_OFFSET,
  SELECTED_ROW_ANCHOR_Z,
  ease,
  snapSpring,
  type FixedDetailCameraBasis,
  type MistDissolveShaderUniforms,
} from '../scene-fields';
import {
  COVER_LIT_COLOR,
  COVER_LIT_EMISSIVE,
  HOVER_STICKER_LIT_COLOR,
  HOVER_STICKER_LIT_EMISSIVE,
  HOVER_STICKER_SHADED_COLOR,
  HOVER_STICKER_SHADED_EMISSIVE,
  STICKER_PLATE_LIFT,
} from '../scene-detail-meshes';
import type { ArchiveSceneRuntime } from './runtime-types';
import type {
  ArchiveFrameField,
  ArchiveDetailFrame,
  ArchiveRigFrame,
  ArchiveSceneHoverLift,
} from './frame-types';

export const frameVisualSceneMethods = {
  updateVisualRig(
    this: ArchiveSceneRuntime,
    dt: number,
    trackX: number,
    hoverLift: ArchiveSceneHoverLift,
    frame: ArchiveFrameField,
    detailFrame: ArchiveDetailFrame,
  ): ArchiveRigFrame {
    const { selectedRow, selectedLane, field } = frame;
    const { detail, selectedDirectLight, selectedVisualLift, entryZ } = detailFrame;
    // Extraction only changes elevation. Reframing belongs to the camera.
    this.model.rotation.set(
      (field(selectedRow + 0.5, selectedLane) - field(selectedRow - 0.5, selectedLane)) *
        0.024 *
        (1 - ease(this.lift.value / OVERVIEW_LIFT)),
      this.rotation,
      0,
    );
    this.updateCoverDissolve(dt, !this.motion.surfaceTransitions || document.hidden);
    if (this.detailStickerGroup) {
      const showSticker =
        this.loaded && this.reveal > 0.5 && (this.targetDetail > 0 || this.lift.value > 0.12);
      if (!showSticker) {
        this.detailStickerGroup.visible = false;
      } else {
        if (this.detailStickerDirty) {
          this.redrawDetailSticker();
        }
        this.model.updateMatrixWorld();
        this.detailStickerGroup.visible = true;
        this.detailStickerGroup.position
          .set(STICKER_LOCAL_X, STICKER_LOCAL_Y, this.glassFrontZ + STICKER_PLATE_LIFT)
          .applyMatrix4(this.model.matrixWorld);
        this.detailStickerGroup.quaternion.copy(this.model.quaternion);
        this.detailStickerGroup.rotateZ(STICKER_TILT_Z);
        this.applyStickerPeel(this.detailStickerPeelScratch);
        this.detailStickerShadowPeel.value.set(
          this.detailStickerPeelScratch[0],
          this.detailStickerPeelScratch[1],
          this.detailStickerPeelScratch[2],
          this.detailStickerPeelScratch[3],
        );
        const slotLight = THREE.MathUtils.clamp(
          selectedDirectLight * this.overviewSlotLightGain.value,
          0,
          1,
        );
        const stickerLight = THREE.MathUtils.clamp(Math.max(detail, slotLight), 0, 1);
        const liftAlpha =
          this.targetDetail > 0 || detail > 0.05
            ? 1
            : THREE.MathUtils.smoothstep(this.lift.value, 0.12, OVERVIEW_LIFT * 0.72);
        if (this.detailStickerFrontMat) {
          this.detailStickerFrontMat.color
            .copy(HOVER_STICKER_SHADED_COLOR)
            .lerp(HOVER_STICKER_LIT_COLOR, stickerLight);
          this.detailStickerFrontMat.emissive
            .copy(HOVER_STICKER_SHADED_EMISSIVE)
            .lerp(HOVER_STICKER_LIT_EMISSIVE, stickerLight);
          this.detailStickerFrontMat.emissiveIntensity = THREE.MathUtils.lerp(
            0.1,
            0.46,
            stickerLight,
          );
          this.detailStickerFrontMat.opacity = liftAlpha;
        }
        if (this.detailStickerBackMat) {
          this.detailStickerBackMat.emissiveIntensity = THREE.MathUtils.lerp(
            0.1,
            0.48,
            stickerLight,
          );
          this.detailStickerBackMat.opacity = liftAlpha;
        }
        if (this.detailStickerShadowMat) {
          let peelMax = 0;
          for (let corner = 0; corner < this.detailStickerPeelScratch.length; corner++) {
            peelMax = Math.max(peelMax, this.detailStickerPeelScratch[corner]);
          }
          const shadowOpacity = THREE.MathUtils.lerp(
            0.82,
            1.0,
            THREE.MathUtils.clamp((peelMax - 0.1) / 0.68, 0, 1),
          );
          this.detailStickerShadowMat.opacity =
            shadowOpacity * liftAlpha * THREE.MathUtils.lerp(0.55, 1, stickerLight);
        }
      }
    }
    if (this.detailCoverGroup) {
      const coverMatchesSlot =
        this.rearrange && !this.rearrange.swapped
          ? !this.rearrange.badgeCleared && this.detailCoverBoundIndex >= 0
          : this.detailCoverBoundIndex === this.selectedIndex;
      const showCover =
        this.loaded &&
        this.reveal > 0.5 &&
        (this.targetDetail > 0 || this.lift.value > 0.12) &&
        coverMatchesSlot;
      if (!showCover) {
        this.detailCoverGroup.visible = false;
      } else {
        this.model.updateMatrixWorld();
        this.detailCoverGroup.visible = true;
        this.detailCoverGroup.position
          .set(COVER_LOCAL_X, COVER_LOCAL_Y, this.glassFrontZ + STICKER_PLATE_LIFT)
          .applyMatrix4(this.model.matrixWorld);
        this.detailCoverGroup.quaternion.copy(this.model.quaternion);
        if (
          this.targetDetail > 0 &&
          !this.usePortraitDetailSheet() &&
          (this.detailDrawerOpen || this.detailCoverDissolveMode !== 'visible') &&
          !this.detailPulloutLayout
        ) {
          this.redrawDetailUnderlayCard();
        }
        const slotLight = THREE.MathUtils.clamp(
          selectedDirectLight * this.overviewSlotLightGain.value,
          0,
          1,
        );
        const coverLight = THREE.MathUtils.clamp(Math.max(detail, slotLight), 0, 1);
        const liftAlpha =
          this.targetDetail > 0 || detail > 0.05
            ? 1
            : THREE.MathUtils.smoothstep(this.lift.value, 0.12, OVERVIEW_LIFT * 0.72);
        if (this.detailCoverFrontMat) {
          this.detailCoverFrontMat.color
            .copy(HOVER_STICKER_SHADED_COLOR)
            .lerp(COVER_LIT_COLOR, coverLight);
          this.detailCoverFrontMat.emissive
            .copy(HOVER_STICKER_SHADED_EMISSIVE)
            .lerp(COVER_LIT_EMISSIVE, coverLight);
          this.detailCoverFrontMat.emissiveIntensity = THREE.MathUtils.lerp(0.1, 0.48, coverLight);
          this.detailCoverFrontMat.opacity = liftAlpha;
        }
        if (this.detailCoverBackMat) {
          this.detailCoverBackMat.emissiveIntensity = THREE.MathUtils.lerp(0.1, 0.48, coverLight);
          this.detailCoverBackMat.opacity = liftAlpha;
        }
        if (this.detailCoverShadowMat) {
          this.detailCoverShadowMat.opacity =
            0.84 * liftAlpha * THREE.MathUtils.lerp(0.55, 1, coverLight);
        }
      }
    }
    if (
      this.detailToggleGroup &&
      this.detailToggleInMesh &&
      this.detailToggleOutMesh &&
      this.detailToggleInUniforms &&
      this.detailToggleOutUniforms
    ) {
      if (this.loaded && this.targetDetail > 0 && detail >= 0.45) {
        if (this.detailToggleMode === 'hidden' || this.detailToggleMode === 'hide') {
          this.detailToggleLabelOpen = this.detailDrawerOpen;
          this.detailToggleSwitchActive = false;
          this.detailToggleOutMesh.visible = false;
          this.redrawDetailToggleCanvas(
            this.detailToggleInCanvas,
            this.detailToggleInTexture,
            this.detailToggleLabelOpen,
            this.detailHoveredHotspot === 'toggle-detail',
          );
          if (!this.motion.surfaceTransitions) {
            this.detailToggleMode = 'visible';
            this.detailToggleVisibility = 1;
          } else {
            this.detailToggleMode = 'reveal';
            this.detailToggleDuration = MIST_RETURN_DURATION_MS / 1000;
            this.detailToggleElapsed = this.detailToggleVisibility * this.detailToggleDuration;
          }
        }
      }
      if (this.detailToggleMode === 'reveal') {
        this.detailToggleElapsed += dt;
        const raw = clamp01(this.detailToggleElapsed / this.detailToggleDuration);
        this.detailToggleVisibility = easeMistReveal(raw);
        if (raw >= 1) {
          this.detailToggleMode = 'visible';
          this.detailToggleVisibility = 1;
        }
      } else if (this.detailToggleMode === 'hide') {
        this.detailToggleElapsed += dt;
        const raw = clamp01(this.detailToggleElapsed / this.detailToggleDuration);
        this.detailToggleVisibility = 1 - easeOutQuad(raw);
        if (raw >= 1) {
          this.detailToggleMode = 'hidden';
          this.detailToggleVisibility = 0;
          if (this.detailToggleLabelOpen) {
            this.detailToggleLabelOpen = false;
            this.redrawDetailToggleCanvas(
              this.detailToggleInCanvas,
              this.detailToggleInTexture,
              false,
              false,
            );
          }
        }
      }
      const showToggle = this.loaded && this.reveal > 0.5 && this.detailToggleMode !== 'hidden';
      if (!showToggle) {
        this.detailToggleGroup.visible = false;
        this.detailToggleInMesh.visible = false;
        this.detailToggleOutMesh.visible = false;
      } else {
        this.model.updateMatrixWorld();
        this.detailToggleGroup.visible = true;
        this.detailToggleGroup.position
          .set(TOGGLE_LOCAL_X, TOGGLE_LOCAL_Y, this.glassFrontZ + 0.0025)
          .applyMatrix4(this.model.matrixWorld);
        this.detailToggleGroup.quaternion.copy(this.model.quaternion);
        const worldPerBadgePx = 3.426 / 1485;
        const applyStateMotion = (
          mesh: THREE.Mesh,
          uniforms: MistDissolveShaderUniforms,
          localT: number,
          hiding: boolean,
          isSwitch: boolean,
        ) => {
          const motionT = hiding ? easeOutQuad(localT) : easeOutCubic(localT);
          const dyMag = isSwitch ? 6.5 : hiding ? 11 : 12;
          const scaleDelta = isSwitch ? 0.028 : 0.045;
          const dyPx = hiding ? -motionT * dyMag : (1 - motionT) * dyMag;
          const scale = hiding ? 1 - scaleDelta * motionT : 1 - scaleDelta + scaleDelta * motionT;
          mesh.visible = true;
          mesh.position.set(
            0,
            -dyPx * worldPerBadgePx,
            mesh === this.detailToggleOutMesh ? -0.0003 : 0,
          );
          mesh.scale.set(scale, scale, 1);
          uniforms.uActive.value = 1;
          uniforms.uHiding.value = hiding ? 1 : 0;
          uniforms.uModeSwitch.value = isSwitch ? 1 : 0;
          uniforms.uProgress.value = localT;
        };
        if (
          this.detailToggleSwitchActive &&
          (this.detailToggleMode === 'visible' || this.detailToggleMode === 'reveal')
        ) {
          this.detailToggleSwitchElapsed += dt;
          const outDur = (MIST_SWITCH_DURATION_MS * 0.62) / 1000;
          const inDelay = (MIST_SWITCH_DURATION_MS * 0.14) / 1000;
          const inDur = (MIST_SWITCH_DURATION_MS - MIST_SWITCH_DURATION_MS * 0.14) / 1000;
          if (this.detailToggleSwitchElapsed < outDur) {
            const outT = easeOutQuad(clamp01(this.detailToggleSwitchElapsed / outDur));
            applyStateMotion(
              this.detailToggleOutMesh,
              this.detailToggleOutUniforms,
              outT,
              true,
              true,
            );
          } else {
            this.detailToggleOutMesh.visible = false;
            this.detailToggleOutUniforms.uActive.value = 0;
          }
          if (this.detailToggleSwitchElapsed <= inDelay) {
            this.detailToggleInMesh.visible = false;
            this.detailToggleInUniforms.uActive.value = 1;
            this.detailToggleInUniforms.uProgress.value = 0;
          } else {
            const inT = easeMistReveal(clamp01((this.detailToggleSwitchElapsed - inDelay) / inDur));
            applyStateMotion(
              this.detailToggleInMesh,
              this.detailToggleInUniforms,
              inT,
              false,
              true,
            );
          }
          if (
            this.detailToggleSwitchElapsed >= inDelay + inDur &&
            this.detailToggleSwitchElapsed >= outDur
          ) {
            this.detailToggleSwitchActive = false;
            this.detailToggleOutMesh.visible = false;
            this.detailToggleOutUniforms.uActive.value = 0;
            this.detailToggleInUniforms.uActive.value = 0;
            this.detailToggleInUniforms.uProgress.value = 1;
            this.detailToggleInMesh.position.set(0, 0, 0);
            this.detailToggleInMesh.scale.set(1, 1, 1);
          }
        } else {
          this.detailToggleOutMesh.visible = false;
          this.detailToggleOutUniforms.uActive.value = 0;
          if (this.detailToggleMode === 'visible') {
            this.detailToggleInMesh.visible = true;
            this.detailToggleInMesh.position.set(0, 0, 0);
            this.detailToggleInMesh.scale.set(1, 1, 1);
            this.detailToggleInUniforms.uActive.value = 0;
            this.detailToggleInUniforms.uHiding.value = 0;
            this.detailToggleInUniforms.uModeSwitch.value = 0;
            this.detailToggleInUniforms.uProgress.value = 1;
          } else if (this.detailToggleMode === 'reveal') {
            const raw = clamp01(this.detailToggleElapsed / this.detailToggleDuration);
            applyStateMotion(
              this.detailToggleInMesh,
              this.detailToggleInUniforms,
              easeMistReveal(raw),
              false,
              false,
            );
          } else if (this.detailToggleMode === 'hide') {
            const raw = clamp01(this.detailToggleElapsed / this.detailToggleDuration);
            applyStateMotion(
              this.detailToggleInMesh,
              this.detailToggleInUniforms,
              easeOutQuad(raw),
              true,
              false,
            );
          }
        }
      }
    }
    const fixedDetailBasis: FixedDetailCameraBasis | undefined = this.fixedDetailCameraHeld
      ? {
          index: this.selectedIndex,
          x: this.model.position.x,
          // Measure from the rendered pose with only this frame's extraction
          // and transient lifts removed. The slot field, shoulder wave, rail
          // and reveal offset are already represented in this baseline.
          y:
            this.model.position.y -
            this.lift.value -
            selectedVisualLift -
            hoverLift(this.selectedCell),
          z: this.model.position.z,
          aspect: this.container.clientWidth / this.container.clientHeight,
          height: this.container.clientHeight,
          drawer: this.usePortraitDetailSheet()
            ? Math.round(this.detailDrawer.value * 1000) / 1000
            : 0,
          portraitSheet: this.usePortraitDetailSheet(),
        }
      : undefined;
    if (
      this.fixedDetailCameraHeld &&
      this.fixedDetailCameraPose &&
      fixedDetailBasis &&
      (this.fixedDetailTargetPose === undefined ||
        this.fixedDetailCameraBasisChanged(fixedDetailBasis))
    ) {
      const nextTarget = this.solveFixedDetailCameraPose(fixedDetailBasis);
      if (nextTarget) {
        this.fixedDetailTargetPose = nextTarget;
        this.fixedDetailCameraBasis = { ...fixedDetailBasis };
      }
    }
    // The long lens keeps the case edges parallel as the selected file rises.
    const fixedPose = this.fixedDetailCameraHeld ? this.fixedDetailCameraPose : undefined;
    if (fixedPose) {
      if (!this.motion.detailTransition) {
        this.detailCameraMove.value = this.targetDetail;
        this.detailCameraMove.velocity = 0;
        this.detailCameraAimMove.value = this.targetDetail;
        this.detailCameraAimMove.velocity = 0;
      } else if (this.targetDetail) {
        const lead = THREE.MathUtils.smoothstep(
          this.lift.value,
          DETAIL_CAMERA_LEAD_START,
          DETAIL_CAMERA_LEAD_END,
        );
        damp(this.detailCameraAimMove, 1, DETAIL_CAMERA_AIM_OPEN_RATE, dt);
        snapSpring(this.detailCameraAimMove, 1);
        damp(this.detailCameraMove, lead, DETAIL_CAMERA_ORBIT_OPEN_RATE, dt);
        snapSpring(this.detailCameraMove, lead);
      } else if (this.returnY === null) {
        damp(this.detailCameraAimMove, 0, DETAIL_CAMERA_CLOSE_RATE, dt);
        snapSpring(this.detailCameraAimMove, 0);
        damp(this.detailCameraMove, 0, DETAIL_CAMERA_CLOSE_RATE, dt);
        snapSpring(this.detailCameraMove, 0);
      }
    }
    const cameraMove = fixedPose ? THREE.MathUtils.clamp(this.detailCameraMove.value, 0, 1) : 0;
    const cameraAimMove = fixedPose
      ? THREE.MathUtils.clamp(this.detailCameraAimMove.value, 0, 1)
      : 0;
    if (fixedPose) {
      this.applyFixedDetailCameraMove(cameraMove, cameraAimMove);
      this.cameraInitialized = true;
    } else {
      // A direct detail URL has no overview frame yet. Seed and capture the
      // ordinary overview pose here rather than duplicating its construction.
      const span = 6.3;
      const distance = 55;
      const cameraAim = new THREE.Vector3(-0.62, -0.13, 0.43);
      const viewDirection = new THREE.Vector3(
        -Math.sin(OVERVIEW_AZIMUTH) * Math.cos(OVERVIEW_ELEVATION),
        Math.sin(OVERVIEW_ELEVATION),
        Math.cos(OVERVIEW_AZIMUTH) * Math.cos(OVERVIEW_ELEVATION),
      ).normalize();
      const framing = archiveFraming(this.container.clientWidth, this.container.clientHeight, span);
      const right = new THREE.Vector3()
        .crossVectors(new THREE.Vector3(0, 1, 0), viewDirection)
        .normalize();
      const up = new THREE.Vector3().crossVectors(viewDirection, right).normalize();
      const width = this.container.clientWidth,
        height = this.container.clientHeight;
      const pixelScale = height / framing.span;
      if (framing.portrait) {
        // Keep the preview camera independent of the live lift, wave and rail.
        // Following model.position here would visually cancel those motions.
        const previewAim = new THREE.Vector3(
          0,
          -4.6 + settlingWave(0, 26.56) + OVERVIEW_LIFT + 1.85,
          SELECTED_ROW_ANCHOR_Z,
        );
        previewAim.addScaledVector(up, ((framing.previewY - 0.5) * height) / pixelScale);
        cameraAim.copy(previewAim);
      } else {
        cameraAim.addScaledVector(right, -Math.min((0.024 * width) / pixelScale, 0.48));
        cameraAim.addScaledVector(up, 0.037 * framing.span);
      }
      const cameraPosition = cameraAim.clone().addScaledVector(viewDirection, distance);
      if (this.motion.pointerParallax) {
        cameraPosition.x += this.pointer.x * 0.12;
        cameraPosition.y -= this.pointer.y * 0.12;
      }
      const cameraTransition =
        this.targetDetail || this.detail > 0.01
          ? this.motion.detailTransition
          : this.motion.selectionTransition;
      const cameraBlend =
        !this.cameraInitialized || this.fixedDetailCameraHeld
          ? 1
          : cameraTransition
            ? 1 - Math.exp(-dt * 5)
            : 1;
      this.camera.position.lerp(cameraPosition, cameraBlend);
      if (this.camera.position.distanceToSquared(cameraPosition) < 1e-6) {
        this.camera.position.copy(cameraPosition);
      }
      this.cameraAim.lerp(cameraAim, cameraBlend);
      if (this.cameraAim.distanceToSquared(cameraAim) < 1e-6) {
        this.cameraAim.copy(cameraAim);
      }
      this.camera.lookAt(this.cameraAim);
      this.camera.rotateZ(LIGHT_OVERVIEW_ROLL);
      const targetFov = THREE.MathUtils.radToDeg(2 * Math.atan(framing.span / (2 * distance)));
      this.camera.fov = THREE.MathUtils.lerp(this.camera.fov, targetFov, cameraBlend);
      if (Math.abs(this.camera.fov - targetFov) < 1e-4) {
        this.camera.fov = targetFov;
      }
      this.cameraInitialized = true;
    }
    const fog = this.scene.fog as THREE.Fog;
    // The camera position is damped after its target distance changes. Anchor
    // fog to the rendered camera, or entry puts the array behind the far plane
    // until the camera catches up (a brief white wash that exit never showed).
    const renderedDistance = this.camera.position.distanceTo(this.cameraAim);
    fog.near = renderedDistance + 3;
    fog.far = renderedDistance + 25;
    fog.color.copy(OVERVIEW_MIST);
    (this.scene.background as THREE.Color).copy(OVERVIEW_MIST);
    // Unified studio rig across overview and detail: soft warm key (with real
    // soft shadows) + sky/bounce hemisphere + front-right fill + warm slot strip.
    this.scene.environmentIntensity = 0.18;
    this.studioSkyLight.intensity = 0.22;
    this.fillLight.color.copy(LIGHT_OVERVIEW_FILL_COLOR);
    this.fillLight.intensity = 0.07;
    this.fillLight.position.copy(LIGHT_OVERVIEW_FILL_POSITION);
    this.overviewTrackOffset.value.set(trackX, this.rail.value + entryZ);
    const bar = this.slotUnderlights.barPosition;
    const stripX = (bar.lane - 2) * COLUMN_SPACING - trackX;
    const stripZ =
      (bar.row - 15.5) * ROW_SPACING + entryZ + this.rail.value + OVERVIEW_RECT_LIGHT_Z_OFFSET;
    const stripGain = this.slotUnderlights.barIntensity * this.overviewSlotLightGain.value;
    this.overviewAreaLight.position.set(stripX, OVERVIEW_RECT_LIGHT_Y, stripZ);
    this.overviewAreaLight.intensity = OVERVIEW_RECT_LIGHT_INTENSITY * stripGain * (1 - detail);
    const extractedFromSlot = THREE.MathUtils.smoothstep(
      this.lift.value,
      OVERVIEW_LIFT + 0.15,
      OVERVIEW_LIFT + 1.85,
    );
    this.overviewSelectedSlotProximity.value = 1 - Math.max(extractedFromSlot, detail);
    this.overviewLightStrip.position.set(stripX, -4.52, stripZ);
    this.overviewLightStripMaterial.opacity = Math.min(1, 0.95 * stripGain);
    this.overviewLightStrip.visible = stripGain > 0.005;
    this.light.color.copy(LIGHT_OVERVIEW_KEY_COLOR);
    this.light.castShadow = true;
    this.light.shadow.radius = 4;
    this.light.angle = 0.56;
    this.light.penumbra = 0.96;
    this.light.decay = 1.62;
    this.light.position.copy(LIGHT_OVERVIEW_KEY_POSITION);
    this.light.target.position.copy(LIGHT_OVERVIEW_KEY_TARGET);
    this.light.intensity = 205;
    this.overviewBottomLight.value = 1;
    if (this.fixedDetailCameraHeld && this.fixedDetailCameraPose) {
      this.applyFixedDetailProjection(cameraMove);
    } else {
      this.camera.updateProjectionMatrix();
      // Keep the light-overview calibration in the projection matrix so camera
      // picking, coverage and WebGL rendering share one optical transform.
      this.camera.projectionMatrix.elements[0] *= LIGHT_OVERVIEW_HORIZONTAL_SCALE;
      this.camera.projectionMatrix.elements[5] *= LIGHT_OVERVIEW_VERTICAL_SCALE;
      this.camera.projectionMatrixInverse.copy(this.camera.projectionMatrix).invert();
      this.camera.updateMatrixWorld();
      this.overviewCameraReady = true;
      if (this.fixedDetailCameraHeld && !this.fixedDetailCameraPose) {
        this.captureFixedDetailCameraEntry();
      }
    }
    return { cameraMove, fixedPose, fog, entryZ };
  },
};

export type FrameVisualSceneMethods = typeof frameVisualSceneMethods;

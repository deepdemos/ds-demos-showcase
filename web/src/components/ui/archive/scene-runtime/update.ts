import * as THREE from 'three';
import { cellKey, sameCell, COLUMN_SPACING, ROW_SPACING, type ArchiveCell } from '../archive-loop';
import {
  baselineSelectionWave,
  rippleEnvelope,
  settlingWave,
  damp,
  columnStrength,
  idleWave,
  INSPECTION_LIFT,
  returnStep,
} from '../motion';
import {
  DETAIL_LIFT_OPEN_RATE,
  HOVER_PREVIEW_LIFT,
  INTRO_BAR_START_OFFSET,
  INTRO_FULL_LIFT_THRESHOLD,
  INTRO_LIGHT_DURATION,
  INTRO_LIGHT_START,
  INTRO_RELEASE_DURATION,
  INTRO_TOTAL_DURATION,
  OVERVIEW_LIFT,
  OVERVIEW_RIGHT_X,
  OVERVIEW_RIGHT_Z,
  REARRANGE_BADGE_CLEAR_TIME,
  REARRANGE_BAR_START_OFFSET,
  REARRANGE_FOLD_START,
  REARRANGE_LIGHT_DURATION,
  REARRANGE_LIGHT_EXIT_DURATION,
  REARRANGE_LIGHT_EXIT_FADE_DURATION,
  REARRANGE_LIGHT_EXIT_FADE_START,
  REARRANGE_LIGHT_EXIT_OFFSET,
  REARRANGE_LIGHT_FADE_IN,
  REARRANGE_LIGHT_START,
  REARRANGE_LIFT_RETURN_DURATION,
  REARRANGE_LIFT_RETURN_START,
  REARRANGE_RELEASE_DURATION,
  REARRANGE_SWAP_START,
  REARRANGE_TOTAL_DURATION,
  REFERENCE_ROW_SPACING,
  SELECTED_ROW_ANCHOR_Z,
  SELECTION_WAVE_STOP_FADE_SECONDS,
  columnSwitchWave,
  ease,
  introField,
  rearrangeField,
  sampleArchiveField,
  snapSpring,
} from '../scene-fields';
import type { ArchiveSceneRuntime } from './runtime-types';
import type { ArchiveFrameField } from './frame-types';

export const updateSceneMethods = {
  update(this: ArchiveSceneRuntime, time: number) {
    this.clock = time;
    if (!this.loaded || this.contextLost) return;
    const elapsed = this.last === null ? 0 : Math.max(0, time - this.last);
    const dt = Math.min(elapsed, 0.05);
    this.last = time;
    // Selection waves advance with simulation time, not wall time. A slow
    // compile or upload frame therefore delays the crest instead of skipping it.
    this.pulseClock += dt;
    this.flushHover();
    if (
      this.detailTextSelecting &&
      this.detailTextAutoScrollSpeed !== 0 &&
      this.detailTextDragClient
    ) {
      this.scrollDetailCard(this.detailTextAutoScrollSpeed * dt);
      this.updateDetailTextSelection(this.detailTextDragClient.x, this.detailTextDragClient.y);
    }
    this.flushOverviewBadge();
    this.flushDetailCover();
    this.slotUnderlights.update(dt, !this.motion.selectionTransition);
    if (this.introRelease) {
      this.introRelease.age += dt;
      if (this.introRelease.age >= INTRO_RELEASE_DURATION) this.introRelease = null;
    }
    if (this.rearrangeRelease) {
      this.rearrangeRelease.age += dt;
      if (this.rearrangeRelease.age >= REARRANGE_RELEASE_DURATION) this.rearrangeRelease = null;
    }
    if (this.rearrange) {
      if (this.rearrange.started) {
        this.rearrange.elapsed += dt;
      } else {
        this.rearrange.started = true;
      }
      this.lastInteraction = time;
      if (!this.rearrange.swapped) {
        const exitU = Math.max(
          0,
          Math.min(1, this.rearrange.elapsed / REARRANGE_LIGHT_EXIT_DURATION),
        );
        const exitSlide = exitU ** 3;
        const exitFade = ease(
          (this.rearrange.elapsed - REARRANGE_LIGHT_EXIT_FADE_START) /
            REARRANGE_LIGHT_EXIT_FADE_DURATION,
        );
        this.slotUnderlights.setBarRow(
          this.selectedCell.row +
            this.rearrange.startBarRowOffset * (1 - exitSlide) -
            REARRANGE_LIGHT_EXIT_OFFSET * exitSlide,
        );
        this.slotUnderlights.setIntroGain(this.rearrange.startLightGain * (1 - exitFade));
        if (!this.rearrange.badgeCleared && this.rearrange.elapsed >= REARRANGE_BADGE_CLEAR_TIME) {
          this.rearrange.badgeCleared = true;
          this.overviewBadgeUniform.value = this.hoverBadgeFallback ?? this.overviewBadgeTexture;
          this.overviewBadgeHeightFraction.value = 1;
          if (this.detailStickerGroup) this.detailStickerGroup.visible = false;
          if (this.detailCoverGroup) this.detailCoverGroup.visible = false;
        }
        if (this.rearrange.elapsed >= REARRANGE_SWAP_START) {
          this.rearrange.swapped = true;
          this.rearrange.swapStage = 1;
          this.applyReloadStateAndOverrides(this.rearrange.overrides);
          this.slotUnderlights.setIntroGain(0);
          this.slotUnderlights.setBarRow(this.selectedCell.row - REARRANGE_BAR_START_OFFSET);
        }
      } else if (this.rearrange.swapStage === 1) {
        this.rearrange.swapStage = 2;
        this.disposeReloadCaches();
      } else if (this.rearrange.swapStage === 2) {
        this.rearrange.swapStage = 3;
        this.bindReloadSelectedBadge(this.selectedIndex);
      }
      if (this.rearrange.swapped) {
        if (this.rearrange.elapsed < REARRANGE_LIGHT_START) {
          this.slotUnderlights.setIntroGain(0);
          this.slotUnderlights.setBarRow(this.selectedCell.row - REARRANGE_BAR_START_OFFSET);
        } else {
          const u = Math.max(
            0,
            Math.min(
              1,
              (this.rearrange.elapsed - REARRANGE_LIGHT_START) / REARRANGE_LIGHT_DURATION,
            ),
          );
          const remain = (1 - u) ** 3;
          this.slotUnderlights.setIntroGain(
            ease((this.rearrange.elapsed - REARRANGE_LIGHT_START) / REARRANGE_LIGHT_FADE_IN),
          );
          this.slotUnderlights.setBarRow(
            this.selectedCell.row - REARRANGE_BAR_START_OFFSET * remain,
          );
        }
        if (
          !this.rearrange.fullLiftUnlocked &&
          this.slotUnderlights.directFor(this.selectedCell) >= INTRO_FULL_LIFT_THRESHOLD
        ) {
          this.rearrange.fullLiftUnlocked = true;
        }
      }
      if (this.rearrange.elapsed >= REARRANGE_TOTAL_DURATION) {
        this.finishRearrange();
      }
    }
    if (this.intro) {
      if (this.intro.started) {
        this.intro.elapsed += dt;
      } else {
        this.intro.started = true;
      }
      this.lastInteraction = time;
      const u = Math.max(
        0,
        Math.min(1, (this.intro.elapsed - INTRO_LIGHT_START) / INTRO_LIGHT_DURATION),
      );
      const remain = (1 - u) ** 3;
      this.slotUnderlights.setIntroGain(
        this.intro.elapsed < INTRO_LIGHT_START
          ? 0
          : ease((this.intro.elapsed - INTRO_LIGHT_START) / 0.16),
      );
      this.slotUnderlights.setBarRow(this.selectedCell.row - INTRO_BAR_START_OFFSET * remain);
      if (
        !this.intro.fullLiftUnlocked &&
        this.slotUnderlights.directFor(this.selectedCell) >= INTRO_FULL_LIFT_THRESHOLD
      ) {
        this.intro.fullLiftUnlocked = true;
      }
      if (this.intro.elapsed >= INTRO_TOTAL_DURATION) {
        this.finishIntro();
      }
    }
    this.syncOverviewSlotLights();
    const blend = 1 - Math.exp(-dt * (this.motion.selectionTransition ? 2.8 : 35));
    const detailBlend = 1 - Math.exp(-dt * (this.motion.detailTransition ? 2.8 : 35));
    this.reveal = THREE.MathUtils.lerp(this.reveal, this.targetReveal, blend);
    if (Math.abs(this.reveal - this.targetReveal) < 1e-4) {
      this.reveal = this.targetReveal;
    }
    this.rotation = this.targetDetail
      ? THREE.MathUtils.lerp(this.rotation, this.targetRotation, detailBlend)
      : returnStep(this.rotation, dt, !this.motion.detailTransition);
    if (this.targetDetail && Math.abs(this.rotation - this.targetRotation) < 1e-4) {
      this.rotation = this.targetRotation;
    }
    if (!this.canBrowse()) {
      this.setHover(null);
      if (this.holdingArchive || this.archiveMomentum) this.cancelPointer();
    }
    if (!this.holdingArchive && !this.archiveMomentum) this.rebaseCoordinates();
    const momentum = this.archiveMomentum;
    if (momentum) {
      momentum.motion.step(Math.min(Math.max(time - momentum.time, 0), 0.25));
      momentum.time = time;
      this.navigatePlane(momentum.motion.value);
      this.lastInteraction = time;
    }
    const hoverKey = this.hoverCell ? cellKey(this.hoverCell) : null;
    const hoverTarget =
      this.hoverCell && sameCell(this.hoverCell, this.selectedCell) ? 0.28 : HOVER_PREVIEW_LIFT;
    if (hoverKey && !this.hoverLifts.has(hoverKey)) this.hoverLifts.set(hoverKey, 0);
    for (const [key, value] of this.hoverLifts) {
      const target = key === hoverKey ? hoverTarget : 0;
      const next = !this.motion.selectionTransition
        ? target
        : THREE.MathUtils.lerp(value, target, 1 - Math.exp(-dt * 14));
      if (target === 0 && next < 0.0001) this.hoverLifts.delete(key);
      else if (target > 0 && Math.abs(next - target) < 0.0005) this.hoverLifts.set(key, target);
      else this.hoverLifts.set(key, next);
    }
    const hoverLift = (cell: ArchiveCell) => this.hoverLifts.get(cellKey(cell)) ?? 0;
    if (this.canBrowse() && !this.intro && !this.rearrange && this.loaded) {
      if (this.hoverCell && !sameCell(this.hoverCell, this.selectedCell)) {
        this.hoverStickerCell = { ...this.hoverCell };
      } else if (
        this.hoverStickerCell &&
        (sameCell(this.hoverStickerCell, this.selectedCell) ||
          hoverLift(this.hoverStickerCell) <= 0.03)
      ) {
        this.hoverStickerCell = null;
      }
    } else {
      this.hoverStickerCell = null;
    }
    const chosen = this.cellPosition(this.selectedCell);
    const selectedRow = this.selectedCell.row;
    const selectedLane = this.selectedCell.lane;
    if (!this.motion.selectionTransition) {
      this.shoulder = { value: selectedRow, velocity: 0 };
      this.laneFocus = { value: selectedLane, velocity: 0 };
      // A held or freely coasting plane owns both tracks; selection cannot pull it.
      if (!this.holdingArchive && !momentum) {
        this.columnCamera = { value: chosen.x, velocity: 0 };
        this.rail = { value: SELECTED_ROW_ANCHOR_Z - chosen.z, velocity: 0 };
      }
    } else {
      damp(this.shoulder, selectedRow, 5, dt);
      snapSpring(this.shoulder, selectedRow);
      damp(this.laneFocus, selectedLane, 4, dt);
      snapSpring(this.laneFocus, selectedLane);
      // A held or freely coasting plane owns both tracks; selection cannot pull it.
      if (!this.holdingArchive && !momentum) {
        damp(this.columnCamera, chosen.x, 3.7, dt);
        snapSpring(this.columnCamera, chosen.x);
        const railTarget = SELECTED_ROW_ANCHOR_Z - chosen.z;
        damp(this.rail, railTarget, 3.7, dt);
        snapSpring(this.rail, railTarget);
      }
    }
    if (momentum) {
      this.columnCamera.value = this.trackPosition('lane', momentum.motion.lane.value);
      this.rail.value = this.trackPosition('row', momentum.motion.row.value);
      this.columnCamera.velocity = momentum.motion.lane.velocity * COLUMN_SPACING;
      this.rail.velocity = -momentum.motion.row.velocity * ROW_SPACING;
      if (momentum.motion.phase === 'idle') this.archiveMomentum = null;
    }
    if (this.dragTrack) {
      this.columnCamera.value = this.dragTrack.lane;
      this.rail.value = this.dragTrack.row;
      this.columnCamera.velocity = this.rail.velocity = 0;
    }
    // Keep the illuminated set near the origin. Lateral navigation is a track
    // movement of the whole array, just like the existing front/back rail.
    const trackX = this.columnCamera.value;
    this.pulses = this.pulses.filter((p) => this.pulseClock - p.time < 3.2);
    this.frozenPulses = this.frozenPulses.filter(
      (pulse) => this.pulseClock - pulse.stoppedAt < SELECTION_WAVE_STOP_FADE_SECONDS,
    );
    const aligningCopy = this.outgoing.some((o) => o.returnY !== null);
    // Breathing is ambient, not content. Once nobody has touched the terminal
    // for a while it settles completely, which lets the exact-state reuse below
    // skip every draw until the next input. Any pointer, key or wheel wakes it.
    const idleFor = time - this.lastInteraction;
    const focused = typeof document.hasFocus !== 'function' || document.hasFocus();
    const idle =
      this.motion.idleWave &&
      this.targetReveal > 0 &&
      !this.targetDetail &&
      this.detail < 0.01 &&
      this.returnY === null &&
      !aligningCopy &&
      idleFor > 2.5 &&
      idleFor < 7.5 &&
      focused;
    this.idleGain = THREE.MathUtils.lerp(
      this.idleGain,
      idle ? 1 : 0,
      1 - Math.exp(-dt * (idle ? 0.8 : focused ? 5 : 8)),
    );
    // Snap, or the exponential tail would keep the matrices changing forever.
    if (!idle && this.idleGain < 5e-4) this.idleGain = 0;
    this.idleNow = idle;
    const pulseTarget = this.targetDetail || this.returnY !== null || aligningCopy ? 0 : 1;
    this.pulseGain = THREE.MathUtils.lerp(this.pulseGain, pulseTarget, 1 - Math.exp(-dt * 8));
    if (Math.abs(this.pulseGain - pulseTarget) < 1e-4) {
      this.pulseGain = pulseTarget;
    }
    const frame = this.createFrameField(time, dt);
    const detailFrame = this.updateDetailAndBodies(dt, detailBlend, trackX, hoverLift, frame);
    const rigFrame = this.updateVisualRig(dt, trackX, hoverLift, frame, detailFrame);
    this.renderFrame(idle, trackX, hoverLift, frame, detailFrame, rigFrame);
  },
  createFrameField(this: ArchiveSceneRuntime, time: number, dt: number): ArchiveFrameField {
    // advances independently for application state.
    const chosen = this.cellPosition(this.selectedCell);
    const selectedRow = this.selectedCell.row;
    const selectedLane = this.selectedCell.lane;
    const fieldCache = new Map<number, Map<number, number>>();
    const introFieldState = this.intro ?? this.introRelease;
    const introOrigin = this.introRelease?.cell ?? this.selectedCell;
    const introRelease = this.introRelease
      ? ease(this.introRelease.age / INTRO_RELEASE_DURATION)
      : 0;
    const rearrangeFieldState = this.rearrange ?? this.rearrangeRelease;
    const rearrangeOrigin = this.rearrangeRelease?.cell ?? this.selectedCell;
    const rearrangeReleaseT = this.rearrangeRelease
      ? ease(this.rearrangeRelease.age / REARRANGE_RELEASE_DURATION)
      : 0;
    const calculateField = (row: number, lane: number) => {
      const breathing =
        idleWave(row + this.coordinateOrigin.row, lane + this.coordinateOrigin.lane, time) *
        this.idleGain;
      let pulseHeight = 0;
      if (this.motion.selectionWave) {
        const useColumnSwitchWave =
          this.selectionPulse === baselineSelectionWave && !this.deferSelectionPulse;
        let ripple = 0;
        for (const p of this.pulses) {
          const age = this.pulseClock - p.time;
          if (useColumnSwitchWave) {
            ripple += columnSwitchWave(row, lane, p.row, p.lane, age);
          } else {
            const distance = Math.hypot(
              (row - p.row) * (ROW_SPACING / REFERENCE_ROW_SPACING),
              (lane - p.lane) * 2.2,
            );
            ripple +=
              this.selectionPulse(distance, age) *
              (this.deferSelectionPulse ? rippleEnvelope(distance, age) : 1);
          }
        }
        for (const p of this.frozenPulses) {
          const age = p.stoppedAt - p.time;
          const fade = 1 - ease((this.pulseClock - p.stoppedAt) / SELECTION_WAVE_STOP_FADE_SECONDS);
          if (useColumnSwitchWave) {
            ripple += columnSwitchWave(row, lane, p.row, p.lane, age) * fade;
          } else {
            const distance = Math.hypot(
              (row - p.row) * (ROW_SPACING / REFERENCE_ROW_SPACING),
              (lane - p.lane) * 2.2,
            );
            ripple +=
              this.selectionPulse(distance, age) *
              (this.deferSelectionPulse ? rippleEnvelope(distance, age) : 1) *
              fade;
          }
        }
        pulseHeight =
          THREE.MathUtils.clamp(ripple, -0.6, useColumnSwitchWave ? 0.82 : 0.6) * this.pulseGain;
      }
      const distance = row - this.shoulder.value;
      const columnWave = THREE.MathUtils.lerp(columnStrength(lane, this.laneFocus.value), 1, 0.18);
      const settling = settlingWave(distance * (ROW_SPACING / REFERENCE_ROW_SPACING), 26.56);
      // Lift the static rear trough back to the slot plane with a soft edge.
      const planeTransition = THREE.MathUtils.smoothstep(settling, 0, 0.16);
      const overviewSettling = Math.max(0, settling) * planeTransition;
      if (introFieldState) {
        const rightOffset =
          (lane - introOrigin.lane) * COLUMN_SPACING * OVERVIEW_RIGHT_X +
          (row - introOrigin.row) * ROW_SPACING * OVERVIEW_RIGHT_Z;
        const terraceTarget = overviewSettling * columnWave;
        const { crest, terrace } = introField(rightOffset, introFieldState.elapsed, terraceTarget);
        const terraceWeight = THREE.MathUtils.lerp(terrace, 1, introRelease);
        return (
          terraceTarget * terraceWeight +
          breathing * planeTransition * terraceWeight +
          crest * (1 - introRelease) +
          pulseHeight
        );
      } else if (rearrangeFieldState) {
        const rightOffset =
          (lane - rearrangeOrigin.lane) * COLUMN_SPACING * OVERVIEW_RIGHT_X +
          (row - rearrangeOrigin.row) * ROW_SPACING * OVERVIEW_RIGHT_Z;
        const terraceTarget = overviewSettling * columnWave;
        let { crest, terrace } = rearrangeField(
          rightOffset,
          row,
          rearrangeOrigin.row,
          rearrangeFieldState.elapsed,
          terraceTarget,
          rearrangeFieldState.startTerrace,
        );
        const prevField = rearrangeFieldState.prevField;
        const blend = this.rearrange
          ? ease((this.rearrange.elapsed - this.rearrange.startElapsed) / REARRANGE_FOLD_START)
          : this.rearrangeRelease!.prevFieldBlend;
        if (prevField && blend < 1) {
          const prevSample = sampleArchiveField(prevField, row, lane, terraceTarget);
          terrace = THREE.MathUtils.lerp(prevSample.terrace, terrace, blend);
          crest = THREE.MathUtils.lerp(prevSample.crest, crest, blend);
        }
        const terraceWeight = THREE.MathUtils.lerp(terrace, 1, rearrangeReleaseT);
        return (
          terraceTarget * terraceWeight +
          breathing * planeTransition * terraceWeight +
          crest * (1 - rearrangeReleaseT) +
          pulseHeight
        );
      }
      return overviewSettling * columnWave + breathing * planeTransition + pulseHeight;
    };
    const field = (row: number, lane: number): number => {
      let values = fieldCache.get(lane);
      if (!values) {
        values = new Map();
        fieldCache.set(lane, values);
      }
      const previous = values.get(row);
      if (previous !== undefined) return previous;
      const value = calculateField(row, lane);
      values.set(row, value);
      return value;
    };
    const selectedBase = chosen.y + field(selectedRow, selectedLane);
    const introLiftScale =
      (!this.intro || this.intro.fullLiftUnlocked) &&
      (!this.rearrange || this.rearrange.fullLiftUnlocked)
        ? 1
        : 0;
    if (this.returnY !== null && this.rotation !== 0) {
      this.lift.value = this.returnY - selectedBase;
      this.lift.velocity = 0;
    } else if (this.rearrange && !this.rearrange.swapped && !this.targetDetail) {
      this.returnY = null;
      this.lift.value =
        this.rearrange.startLift *
        (1 -
          ease(
            (this.rearrange.elapsed - REARRANGE_LIFT_RETURN_START) / REARRANGE_LIFT_RETURN_DURATION,
          ));
      this.lift.velocity = 0;
    } else {
      this.returnY = null;
      const detailLift = this.fixedDetailLiftTarget ?? INSPECTION_LIFT;
      const liftTarget = this.targetDetail
        ? detailLift
        : this.outgoing.some(
              (o) =>
                o.returnY !== null &&
                o.cell.lane === selectedLane &&
                Math.abs(o.cell.row - selectedRow) < 5,
            )
          ? 0
          : OVERVIEW_LIFT * this.targetReveal * introLiftScale;
      if (!this.motion.detailTransition) {
        this.lift = { value: liftTarget, velocity: 0 };
      } else {
        damp(
          this.lift,
          liftTarget,
          this.targetDetail
            ? DETAIL_LIFT_OPEN_RATE
            : this.deferSelectionPulse && !this.targetDetail && this.lift.value < OVERVIEW_LIFT
              ? 7.6
              : 4.2,
          dt,
        );
        snapSpring(this.lift, liftTarget);
      }
    }
    return { chosen, selectedRow, selectedLane, field, selectedBase };
  },
};

export type UpdateSceneMethods = typeof updateSceneMethods;

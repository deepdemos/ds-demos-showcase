import * as THREE from 'three';
import { damp, returnStep } from '../motion';
import {
  OUTGOING_CATCH_UP_RATE,
  OUTGOING_FINISH_LIFT,
  OUTGOING_NORMAL_RETURN_COUNT,
  OVERVIEW_LIFT,
  OVERVIEW_VISUAL_LIFT,
  ease,
  snapSpring,
} from '../scene-fields';
import { STICKER_HOVER_PEEL, STICKER_REST_CORNER, stickerPeelLift } from '../scene-detail-meshes';
import type { ArchiveSceneRuntime } from './runtime-types';
import type { ArchiveFrameField, ArchiveDetailFrame, ArchiveSceneHoverLift } from './frame-types';

export const frameDetailSceneMethods = {
  updateDetailAndBodies(
    this: ArchiveSceneRuntime,
    dt: number,
    detailBlend: number,
    trackX: number,
    hoverLift: ArchiveSceneHoverLift,
    frame: ArchiveFrameField,
  ): ArchiveDetailFrame {
    const { chosen, selectedRow, selectedLane, field, selectedBase } = frame;
    const cameraTarget = this.targetDetail;
    this.detail = !this.motion.detailTransition
      ? cameraTarget
      : THREE.MathUtils.lerp(this.detail, cameraTarget, detailBlend);
    if (Math.abs(this.detail - cameraTarget) < 0.001) {
      this.detail = cameraTarget;
    }
    const drawerTarget = this.targetDetail && this.detailDrawerOpen ? 1 : 0;
    if (!this.motion.detailTransition) {
      this.detailDrawer = { value: drawerTarget, velocity: 0 };
    } else {
      damp(this.detailDrawer, drawerTarget, 6.5, dt);
      snapSpring(this.detailDrawer, drawerTarget);
    }
    const stickerHovering =
      this.isDetailBadgeActive() &&
      (this.detailHoveredHotspot === 'note' || this.detailHoveredHotspot === 'copy-prompt');
    // 只有右下角在静置态保留轻卷；指针停在贴纸上时，离指针最近的角掀起。
    const restPeel = this.detail > 0.5 ? 0.24 : 0.1;
    const hoveredCorner =
      stickerHovering && this.detailStickerHoverCorner >= 0 ? this.detailStickerHoverCorner : -1;
    // 换角时先让上一个角基本落回静置，再抬新角，保证同一时刻只掀一个角。
    // 门限用真实抬升幅度（满幅 0.092）：旧角残余抬升降到约 13% 以内才放行新角。
    let otherLift = 0;
    for (let corner = 0; corner < this.detailStickerCornerPeel.length; corner++) {
      if (corner === hoveredCorner) continue;
      const rest = corner === STICKER_REST_CORNER ? restPeel : 0;
      otherLift = Math.max(
        otherLift,
        stickerPeelLift(this.detailStickerCornerPeel[corner].value) - stickerPeelLift(rest),
      );
    }
    const handover = 1 - THREE.MathUtils.smoothstep(otherLift, 0.004, 0.012);
    for (let corner = 0; corner < this.detailStickerCornerPeel.length; corner++) {
      const spring = this.detailStickerCornerPeel[corner];
      // 悬停角用「静置基线 + 增量」：右下角在放行前保持 0.24，不会被压平。
      const base = corner === STICKER_REST_CORNER ? restPeel : 0;
      const target =
        corner === hoveredCorner ? base + (STICKER_HOVER_PEEL - base) * handover : base;
      if (!this.motion.detailTransition) {
        spring.value = target;
        spring.velocity = 0;
      } else {
        damp(spring, target, 10, dt);
        snapSpring(spring, target);
      }
      this.detailStickerPeelScratch[corner] = spring.value;
    }
    if (this.detailDrawerOpen && !this.detailPulloutLayout) {
      this.redrawDetailUnderlayCard();
    }
    const detail = this.detail;
    const selectedVisualLift = this.overviewVisualLift();
    const selectedDirectLight = this.slotUnderlights.directFor(this.selectedCell);
    this.appearance.apply(this.model, this.appearanceInSlot(this.lift.value, selectedDirectLight));
    this.appearance.setClarity(this.model, 0);
    this.setGroupSlotLight(
      this.model,
      selectedDirectLight,
      this.slotUnderlights.reflectionFor(this.selectedCell),
      this.slotUnderlights.lateralFor(this.selectedCell),
      this.slotUnderlights.topRailFor(this.selectedCell),
    );
    // The array travels forward from behind the camera as the archive opens.
    const entryZ = -28 * (1 - this.reveal);
    // Clear the backlog of older return animations without moving a card abruptly.
    const fastReturnCount = this.outgoing.length - OUTGOING_NORMAL_RETURN_COUNT;
    for (let i = this.outgoing.length - 1; i >= 0; i--) {
      const o = this.outgoing[i];
      const p = this.cellPosition(o.cell);
      const baseY = p.y + field(o.cell.row, o.cell.lane);
      o.group.rotation.y = returnStep(o.group.rotation.y, dt, !this.motion.detailTransition);
      if (o.returnY !== null) {
        o.lift.value = o.returnY - baseY;
        o.lift.velocity = 0;
        if (o.group.rotation.y === 0) o.returnY = null;
      } else {
        const rate = this.motion.detailTransition
          ? i < fastReturnCount
            ? OUTGOING_CATCH_UP_RATE
            : 4.5
          : 35;
        damp(o.lift, 0, rate, dt);
      }
      o.group.position.set(
        p.x - trackX + this.currentRearrangeShiftX(o.cell.row),
        baseY +
          o.lift.value +
          OVERVIEW_VISUAL_LIFT * THREE.MathUtils.smoothstep(o.lift.value, 0, OVERVIEW_LIFT) +
          hoverLift(o.cell),
        p.z + entryZ + this.rail.value,
      );
      const quality = ease(o.lift.value / OVERVIEW_LIFT);
      const directLight = this.slotUnderlights.directFor(o.cell);
      this.appearance.apply(o.group, this.appearanceInSlot(o.lift.value, directLight));
      this.appearance.setClarity(o.group, 0);
      this.setGroupSlotLight(
        o.group,
        directLight,
        this.slotUnderlights.reflectionFor(o.cell),
        this.slotUnderlights.lateralFor(o.cell),
        this.slotUnderlights.topRailFor(o.cell),
      );
      const { row, lane } = o.cell;
      o.group.rotation.x =
        (field(row + 0.5, lane) - field(row - 0.5, lane)) * 0.024 * (1 - quality);
      if (Math.abs(o.lift.value) < OUTGOING_FINISH_LIFT && Math.abs(o.group.rotation.y) < 0.001) {
        this.outgoing.splice(i, 1);
        this.releaseOutgoingGroup(o.group);
      }
    }
    if (this.pendingPulse && !this.targetDetail && this.targetReveal) {
      const selectedY = selectedBase + this.lift.value;
      const oldCardsLower = this.outgoing.every(
        (old) =>
          old.cell.lane !== selectedLane ||
          Math.abs(old.cell.row - selectedRow) > 4 ||
          old.group.position.y + 0.015 < selectedY,
      );
      // The new file causes the wave: finish most of its rise and let nearby
      // outgoing files get below it before starting the outward pulse.
      if (this.lift.value >= OVERVIEW_LIFT * 0.87 && this.returnY === null && oldCardsLower) {
        if (this.motion.selectionWave) this.emitPulse(this.pendingPulse);
        this.pendingPulse = null;
      }
    }
    const selectedShiftX = this.currentRearrangeShiftX(selectedRow);
    this.model.position.set(
      chosen.x - trackX + selectedShiftX,
      chosen.y +
        field(selectedRow, selectedLane) +
        this.lift.value +
        selectedVisualLift +
        hoverLift(this.selectedCell),
      chosen.z + entryZ + this.rail.value,
    );
    return {
      detail,
      selectedDirectLight,
      selectedVisualLift,
      entryZ,
    };
  },
};

export type FrameDetailSceneMethods = typeof frameDetailSceneMethods;

import * as THREE from 'three';
import { REVEAL_ROLE, surfaceRole } from '../archive-surfaces';
import { MAX_OVERVIEW_SLOT_LIGHTS } from '../archive-slot-underlight';
import { STICKER_LOCAL_X, STICKER_LOCAL_Y } from '../detail-card-surface';
import { COLUMN_SPACING, ROW_SPACING } from '../archive-loop';
import { easeOutQuad } from '../mist-etch-dissolve';
import {
  OVERVIEW_LIFT,
  OVERVIEW_RECT_LIGHT_Y,
  REARRANGE_LIGHT_START,
  REARRANGE_SWAP_DURATION,
  REARRANGE_SWAP_START,
  ease,
} from '../scene-fields';
import { STICKER_PLATE_LIFT } from '../scene-detail-meshes';
import type { ArchiveSceneRuntime } from './runtime-types';

export const stateSceneMethods = {
  /** Cheap wake signal for the frame governor and the idle settle timer. */
  wake(this: ArchiveSceneRuntime) {
    this.lastInteraction = this.clock;
    this.consecutiveReusedFrames = 0;
  },
  setContextLostNotice(this: ArchiveSceneRuntime, visible: boolean) {
    if (!visible) {
      this.contextLostNotice?.remove();
      this.contextLostNotice = null;
      return;
    }
    if (this.contextLostNotice || typeof document === 'undefined') return;
    const notice = document.createElement('div');
    notice.className = 'webgl-context-notice';
    notice.setAttribute('role', 'alert');
    const text = document.createElement('p');
    text.textContent = '图形上下文已中断，正在尝试恢复；如画面未恢复，请刷新页面。';
    const action = document.createElement('button');
    action.type = 'button';
    action.textContent = '刷新页面 →';
    action.addEventListener('click', () => location.reload());
    notice.append(text, action);
    this.container.appendChild(notice);
    this.contextLostNotice = notice;
  },
  getStats(this: ArchiveSceneRuntime) {
    this.model.updateMatrixWorld(true);
    const activeSlotLights = this.slotUnderlights.activeLights();
    const project = (x: number, y: number, z: number) => {
      const p = this.model.localToWorld(new THREE.Vector3(x, y, z)).project(this.camera);
      return [
        Math.round(((p.x + 1) * this.container.clientWidth) / 2),
        Math.round(((1 - p.y) * this.container.clientHeight) / 2),
      ];
    };
    const { min, max } = this.modelBounds;
    const detailCassetteBottom =
      this.targetDetail && !this.modelBounds.isEmpty()
        ? Math.max(
            project(min.x, min.y, min.z)[1],
            project(min.x, min.y, max.z)[1],
            project(max.x, min.y, min.z)[1],
            project(max.x, min.y, max.z)[1],
          )
        : null;
    return {
      cardPlaneZ: this.cardPlaneZ,
      topLeft: project(-2.5, 3.7, 0),
      topRight: project(2.5, 3.7, 0),
      detailCassetteBottom,
      labelTopLeft: project(-1.855, 3.27, 0.255),
      labelBottomLeft: project(-1.855, 2.81, 0.255),
      stickerCenter: project(
        STICKER_LOCAL_X,
        STICKER_LOCAL_Y,
        this.glassFrontZ + STICKER_PLATE_LIFT,
      ),
      modelPosition: this.model.position.toArray().map((v) => Math.round(v * 10000) / 10000),
      cameraPosition: this.camera.position.toArray().map((v) => Math.round(v * 10000) / 10000),
      fieldOfView: this.camera.fov,
      loaded: this.loaded,
      contextLost: this.contextLost,
      drawCalls: this.renderer.info.render.calls,
      renderedFrames: this.renderedFrames,
      reusedFrames: this.reusedFrames,
      superPerformance: this.superPerformance,
      triangles: this.renderer.info.render.triangles,
      archiveCount: this.drawnCells.length,
      archiveCandidates: this.cells.length,
      archiveCulled: this.cells.length - this.drawnCells.length,
      archiveCapacity: this.instanceCapacity,
      returningFiles: this.outgoing.length,
      selectionPhase: this.pendingPulse
        ? 'lifting'
        : this.pulses.length || this.frozenPulses.length
          ? 'wave'
          : 'settled',
      pendingPulse: this.pendingPulse ? { ...this.pendingPulse } : null,
      pulses: this.pulses.map((pulse) => ({ ...pulse })),
      frozenPulses: this.frozenPulses.map((pulse) => ({ ...pulse })),
      selectedSlot: this.selectedSlot,
      selectedLane: this.data.fileLocation(this.selectedIndex).lane,
      selectedCell: { ...this.selectedCell },
      hoverCell: this.hoverCell ? { ...this.hoverCell } : null,
      hoverLifts: Object.fromEntries(this.hoverLifts),
      dragTrack: this.dragTrack ? { ...this.dragTrack } : null,
      archiveMomentum: this.archiveMomentum
        ? {
            phase: this.archiveMomentum.motion.phase,
            value: this.archiveMomentum.motion.value,
            velocity: this.archiveMomentum.motion.velocity,
          }
        : null,
      holdingArchive: this.holdingArchive,
      dragProjection: this.dragProjection(),
      dragMapping: this.archiveDrag.active ? 'free' : null,
      coordinateOrigin: { ...this.coordinateOrigin },
      poolBounds: {
        minLane: Math.min(...this.cells.map((c) => c.lane)),
        maxLane: Math.max(...this.cells.map((c) => c.lane)),
        minRow: Math.min(...this.cells.map((c) => c.row)),
        maxRow: Math.max(...this.cells.map((c) => c.row)),
      },
      laneFocus: this.laneFocus.value,
      columnCamera: this.columnCamera.value,
      rotation: this.rotation,
      clearance: this.clearance,
      canInspect: this.canInspect,
      detailCardOpen: this.detailDrawerOpen,
      detailDrawer: Math.round(this.detailDrawer.value * 1000) / 1000,
      detailHover: this.detailHoveredHotspot,
      detailSelection: (() => {
        const selectedText = this.getSelectedDetailText();
        return {
          active: selectedText.length > 0,
          length: selectedText.length,
        };
      })(),
      detailToggle: {
        state: this.detailToggleMode,
        visibility: Math.round(this.detailToggleVisibility * 1000) / 1000,
        switching: this.detailToggleSwitchActive,
      },
      coverDissolve: {
        state: this.detailCoverDissolveMode,
        visibility:
          Math.round((1 - easeOutQuad(this.detailCoverDissolveProgress.value)) * 1000) / 1000,
      },
      returnPhase: this.returnY !== null ? 'aligning' : 'lowering',
      extraction: Math.round(this.lift.value * 1000) / 1000,
      appearance: Math.round(ease(this.lift.value / OVERVIEW_LIFT) * 1000) / 1000,
      cameraDetail: Math.round(this.detail * 1000) / 1000,
      idleGain: this.idleGain,
      cameraDistance: this.camera.position.distanceTo(this.cameraAim),
      cameraNear: this.camera.near,
      cameraFar: this.camera.far,
      fogNear: (this.scene.fog as THREE.Fog).near,
      fogFar: (this.scene.fog as THREE.Fog).far,
      overviewSlotLights: {
        activeGain: this.overviewSlotLightGain.value,
        baseline: 'constant' as const,
        maximum: MAX_OVERVIEW_SLOT_LIGHTS,
        bar: { ...this.slotUnderlights.barPosition },
        selected: {
          cell: { ...this.selectedCell },
          intensity: this.slotUnderlights.selectedIntensity,
        },
        active: activeSlotLights.map((light) => ({
          cell: light.cell,
          intensity: light.intensity,
          position: [
            (light.cell.lane - 2) * COLUMN_SPACING - this.overviewTrackOffset.value.x,
            OVERVIEW_RECT_LIGHT_Y,
            (light.cell.row - 15.5) * ROW_SPACING + this.overviewTrackOffset.value.y,
          ],
        })),
        sameLane: Array.from({ length: 7 }, (_, index) => {
          const offset = index - 3;
          const cell = {
            lane: this.selectedCell.lane,
            row: this.selectedCell.row + offset,
          };
          return {
            offset,
            direct: Math.round(this.slotUnderlights.directFor(cell) * 10000) / 10000,
            reflection: Math.round(this.slotUnderlights.reflectionFor(cell) * 10000) / 10000,
          };
        }),
        lateralNeighbors: Array.from({ length: 10 }, (_, index) => {
          const laneOffset = index % 2 === 0 ? -1 : 1;
          const rowOffset = Math.floor(index / 2) - 2;
          const cell = {
            lane: this.selectedCell.lane + laneOffset,
            row: this.selectedCell.row + rowOffset,
          };
          return {
            laneOffset,
            rowOffset,
            reflection: Math.round(this.slotUnderlights.reflectionFor(cell) * 10000) / 10000,
            lateral: Math.round(this.slotUnderlights.lateralFor(cell) * 10000) / 10000,
            topRail: Math.round(this.slotUnderlights.topRailFor(cell) * 10000) / 10000,
          };
        }),
      },
      overviewAreaLight: {
        slot: this.selectedSlot,
        selectedCell: { ...this.selectedCell },
        selectedIntensity: this.slotUnderlights.selectedIntensity,
        position: this.overviewAreaLight.position
          .toArray()
          .map((value) => Math.round(value * 10000) / 10000),
        intensity: Math.round(this.overviewAreaLight.intensity * 10000) / 10000,
        width: this.overviewAreaLight.width,
        height: this.overviewAreaLight.height,
      },
      returningAppearance: this.outgoing.map((o) => ({
        slot: o.slot,
        clarity: o.group.children.find(
          (child) => surfaceRole(child.userData.surface as string) === REVEAL_ROLE,
        )?.userData.glassClarity?.value,
        cell: { ...o.cell },
        lift: o.lift.value,
        quality: ease(o.lift.value / OVERVIEW_LIFT),
        rotation: o.group.rotation.y,
        worldY: o.group.position.y,
        phase: o.returnY !== null ? 'aligning' : 'lowering',
      })),
      rail: Math.round(this.rail.value * 1000) / 1000,
      intro: this.intro
        ? {
            elapsed: Math.round(this.intro.elapsed * 1000) / 1000,
            fullLiftUnlocked: this.intro.fullLiftUnlocked,
          }
        : null,
      rearrange: this.rearrange
        ? {
            elapsed: Math.round(this.rearrange.elapsed * 1000) / 1000,
            phase:
              this.rearrange.elapsed < REARRANGE_SWAP_START
                ? ('press' as const)
                : this.rearrange.elapsed < REARRANGE_SWAP_START + REARRANGE_SWAP_DURATION
                  ? ('swap' as const)
                  : this.rearrange.elapsed < REARRANGE_LIGHT_START
                    ? ('rise' as const)
                    : ('light' as const),
            swapped: this.rearrange.swapped,
            fullLiftUnlocked: this.rearrange.fullLiftUnlocked,
            swapShiftX:
              Math.round(this.currentRearrangeShiftX(this.selectedCell.row) * 1000) / 1000,
          }
        : null,
    };
  },
};

export type StateSceneMethods = typeof stateSceneMethods;

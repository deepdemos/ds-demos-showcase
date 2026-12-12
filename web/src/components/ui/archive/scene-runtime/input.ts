import * as THREE from 'three';
import { resizeQuality } from '../quality-renderer';
import {
  sameCell,
  fileAtCell,
  COLUMN_SPACING,
  ROW_SPACING,
  type ArchiveCell,
} from '../archive-loop';
import { type DragAxis, type DragProjection, type DragPosition } from '../archive-drag';
import { SELECTED_ROW_ANCHOR_Z } from '../scene-fields';
import { bindScenePointerEvents } from '../scene-pointer';
import type { ArchiveSceneRuntime } from './runtime-types';

export const inputSceneMethods = {
  canvasRect(this: ArchiveSceneRuntime) {
    if (
      this.cachedCanvasRect &&
      this.cachedCanvasRect.width > 0 &&
      this.cachedCanvasRect.height > 0
    ) {
      return this.cachedCanvasRect;
    }
    this.cachedCanvasRect = this.renderer.domElement.getBoundingClientRect();
    return this.cachedCanvasRect;
  },
  resize(this: ArchiveSceneRuntime) {
    this.cachedCanvasRect = null;
    this.renderState.invalidate();
    const w = Math.max(1, this.container.clientWidth),
      h = Math.max(1, this.container.clientHeight);
    const pixelBudget = this.superPerformance ? 921600 : this.useCleanEcoBudget ? 2073600 : 8294400;
    resizeQuality(
      this.renderer,
      this.composer,
      this.container,
      this.quality,
      this.superPerformance,
      pixelBudget,
    );
    this.bokeh.enabled = this.shouldEnableBokeh();
    const transmission = this.transmissionScale;
    this.renderer.transmissionResolutionScale = transmission;
    this.container.dataset.renderQuality = JSON.stringify({
      ...this.readRenderMetrics(),
      transmission,
      shadows: this.renderer.shadowMap.enabled ? this.light.shadow.mapSize.x : 0,
      depthOfField: this.bokeh.enabled ? this.quality.depthOfField : 0,
    });
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    if (!this.fixedDetailCameraHeld) this.overviewCameraReady = false;
    if (this.fixedDetailCameraHeld && this.fixedDetailCameraPose && this.targetDetail) {
      this.fixedDetailTargetPose = undefined;
      this.fixedDetailCameraBasis = undefined;
    }
  },
  /** Previous metrics for this container; a corrupt value simply restarts them. */
  readRenderMetrics(this: ArchiveSceneRuntime): Record<string, unknown> {
    const raw = this.container.dataset.renderQuality;
    if (!raw) return {};
    try {
      const value: unknown = JSON.parse(raw);
      return value && typeof value === 'object' && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : {};
    } catch {
      return {};
    }
  },
  canBrowse(this: ArchiveSceneRuntime) {
    return (
      !this.targetDetail &&
      this.detail < 0.2 &&
      this.reveal >= 0.8 &&
      this.loaded &&
      !this.container.closest('[inert]')
    );
  },
  setHover(this: ArchiveSceneRuntime, cell: ArchiveCell | null) {
    if (this.rearrange) cell = null;
    if ((!cell && !this.hoverCell) || (cell && this.hoverCell && sameCell(cell, this.hoverCell)))
      return;
    // Hover lifts animate; keep the frame governor at full rate while the
    // pointer is moving over the array.
    this.lastInteraction = this.clock;
    this.hoverCell = cell ? { ...cell } : null;
    this.onHover?.(cell ? fileAtCell(cell, this.coordinateOrigin.row, this.data) : null);
  },
  pickCell(this: ArchiveSceneRuntime, x: number, y: number) {
    if (this.modelBounds.isEmpty()) return null;
    const r = this.canvasRect();
    if (r.width <= 0 || r.height <= 0) return null;
    this.cursor.set(((x - r.left) / r.width) * 2 - 1, (-(y - r.top) / r.height) * 2 + 1);
    this.raycaster.setFromCamera(this.cursor, this.camera);
    this.model.updateMatrixWorld();
    const instances = this.instances[0];
    if (instances) instances.updateMatrixWorld();
    let bestDistSq = Infinity;
    let bestCell: ArchiveCell | null = null;
    const testMatrix = (worldMatrix: THREE.Matrix4) => {
      if (Math.abs(worldMatrix.determinant()) < 1e-12) return false;
      this.pickInvMatrix.copy(worldMatrix).invert();
      this.pickLocalRay.copy(this.raycaster.ray).applyMatrix4(this.pickInvMatrix);
      if (!this.pickLocalRay.intersectBox(this.modelBounds, this.pickHitPoint)) {
        return false;
      }
      this.pickHitPoint.applyMatrix4(worldMatrix);
      const distSq = this.pickHitPoint.distanceToSquared(this.raycaster.ray.origin);
      if (distSq < bestDistSq) {
        bestDistSq = distSq;
        return true;
      }
      return false;
    };
    if (instances) {
      const worldIsIdentity = instances.matrixWorld.equals(this.pickIdentityMatrix);
      for (let i = 0; i < this.drawnCells.length; i++) {
        instances.getMatrixAt(i, this.pickInstMatrix);
        if (!worldIsIdentity) {
          this.pickInstMatrix.premultiply(instances.matrixWorld);
        }
        if (testMatrix(this.pickInstMatrix)) {
          bestCell = this.drawnCells[i];
        }
      }
    }
    if (testMatrix(this.model.matrixWorld)) {
      bestCell = this.selectedCell;
    }
    for (const o of this.outgoing) {
      o.group.updateMatrixWorld();
      if (testMatrix(o.group.matrixWorld)) {
        bestCell = o.cell;
      }
    }
    const slide = this.slide.mesh;
    if (this.slide.interactive) {
      slide.updateMatrixWorld();
      const hit = this.raycaster.intersectObject(slide, false)[0];
      if (hit && hit.distance ** 2 < bestDistSq) return { ...this.selectedCell, slide: true };
    }
    return bestCell ? { ...bestCell } : null;
  },
  trackCoordinate(this: ArchiveSceneRuntime, axis: DragAxis, value: number) {
    return axis === 'lane'
      ? value / COLUMN_SPACING + 2
      : (-value - SELECTED_ROW_ANCHOR_Z) / ROW_SPACING + 15.5;
  },
  dragProjection(this: ArchiveSceneRuntime): DragProjection {
    this.model.updateMatrixWorld(true);
    this.camera.updateMatrixWorld(true);
    const center = this.model.localToWorld(new THREE.Vector3(0, 1.85, 0));
    const rect = this.canvasRect();
    const project = (motion: THREE.Vector3) => {
      const from = center.clone().addScaledVector(motion, -0.5).project(this.camera);
      const to = center.clone().addScaledVector(motion, 0.5).project(this.camera);
      return {
        x: ((to.x - from.x) * rect.width) / 2,
        y: (-(to.y - from.y) * rect.height) / 2,
      };
    };
    // Positive navigation moves the array along -X for columns and -Z for rows.
    return {
      lane: project(new THREE.Vector3(-COLUMN_SPACING, 0, 0)),
      row: project(new THREE.Vector3(0, 0, -ROW_SPACING)),
    };
  },
  trackPosition(this: ArchiveSceneRuntime, axis: DragAxis, coordinate: number) {
    return axis === 'lane'
      ? (coordinate - 2) * COLUMN_SPACING
      : SELECTED_ROW_ANCHOR_Z - (coordinate - 15.5) * ROW_SPACING;
  },
  navigatePlane(this: ArchiveSceneRuntime, coordinate: DragPosition) {
    const goal = {
      lane: Math.round(coordinate.lane),
      row: Math.round(coordinate.row),
    };
    if (sameCell(goal, this.selectedCell)) return;
    const from = { ...this.selectedCell };
    const steps = Math.min(
      64,
      Math.max(Math.abs(goal.lane - from.lane), Math.abs(goal.row - from.row)),
    );
    this.navigatingDrag = true;
    try {
      // Select physical cells along the travelled segment in one update per cell.
      // Column memory is updated by onSelect, but never pulls a held plane away.
      for (let i = 1; i <= steps; i++) {
        const cell = {
          lane: Math.round(from.lane + ((goal.lane - from.lane) * i) / steps),
          row: Math.round(from.row + ((goal.row - from.row) * i) / steps),
        };
        if (!sameCell(cell, this.selectedCell))
          this.onSelect?.(fileAtCell(cell, this.coordinateOrigin.row, this.data), cell);
      }
    } finally {
      this.navigatingDrag = false;
    }
  },
  stopMomentum(this: ArchiveSceneRuntime) {
    if (this.archiveMomentum) {
      this.columnCamera.velocity = 0;
      this.rail.velocity = 0;
    }
    this.archiveMomentum = null;
  },
  bindPointer(this: ArchiveSceneRuntime) {
    const controls = bindScenePointerEvents({
      canvas: this.renderer.domElement,
      signal: this.inputEvents.signal,
      data: this.data,
      archiveDrag: this.archiveDrag,
      pointer: this.pointer,
      getColumnCamera: () => this.columnCamera,
      getRail: () => this.rail,
      getCoordinateOrigin: () => this.coordinateOrigin,
      getMotion: () => this.motion,
      getClock: () => this.clock,
      getTargetDetail: () => this.targetDetail,
      getCanInspect: () => this.canInspect,
      getRotation: () => this.rotation,
      getTargetRotation: () => this.targetRotation,
      setTargetRotation: (v) => {
        this.targetRotation = v;
      },
      getDragging: () => this.dragging,
      setDragging: (v) => {
        this.dragging = v;
      },
      setHoldingArchive: (v) => {
        this.holdingArchive = v;
      },
      getDragTrack: () => this.dragTrack,
      setDragTrack: (t) => {
        this.dragTrack = t;
      },
      getArchiveMomentum: () => this.archiveMomentum,
      setArchiveMomentum: (m) => {
        this.archiveMomentum = m;
      },
      getPendingHover: () => this.pendingHover,
      setPendingHover: (s) => {
        this.pendingHover = s;
      },
      setDetailHoverRefreshPending: (v) => {
        this.detailHoverRefreshPending = v;
      },
      setLastInteraction: (t) => {
        this.lastInteraction = t;
      },
      getIsRearranging: () => Boolean(this.rearrange),
      getDetailDrawerOpen: () => this.detailDrawerOpen,
      getDetailPulloutLayout: () => this.detailPulloutLayout,
      isDetailBadgeActive: () => this.isDetailBadgeActive(),
      getLastPress: () => this.lastPress,
      setLastPress: (p) => {
        this.lastPress = p;
      },
      setNavigatingDrag: (v) => {
        this.navigatingDrag = v;
      },
      clearCachedCanvasRect: () => {
        this.cachedCanvasRect = null;
      },
      canBrowse: () => this.canBrowse(),
      canvasRect: () => this.canvasRect(),
      pickCell: (x, y) => this.pickCell(x, y),
      setHover: (cell) => this.setHover(cell),
      pickDetailHotspot: (x, y) => this.pickDetailHotspot(x, y),
      setDetailHover: (hit) => this.setDetailHover(hit),
      handleDetailHotspotClick: (hit) => this.handleDetailHotspotClick(hit),
      scrollDetailCard: (delta) => this.scrollDetailCard(delta),
      beginDetailTextSelection: (x, y, options) => this.beginDetailTextSelection(x, y, options),
      updateDetailTextSelection: (x, y) => this.updateDetailTextSelection(x, y),
      finishDetailTextSelection: (moved) => this.finishDetailTextSelection(moved),
      clearDetailTextSelection: () => this.clearDetailTextSelection(),
      stopMomentum: () => this.stopMomentum(),
      finishIntro: () => this.finishIntro(),
      finishRearrange: () => this.finishRearrange(),
      dragProjection: () => this.dragProjection(),
      trackCoordinate: (axis, value) => this.trackCoordinate(axis, value),
      navigatePlane: (coord) => this.navigatePlane(coord),
      onSelect: (index, cell) => this.onSelect?.(index, cell),
      onOpen: (index) => this.onOpen?.(index),
      onNavigate: (axis, direction) => this.onNavigate?.(axis, direction),
    });
    this.flushHover = controls.flushHover;
    this.refreshDetailHover = controls.refreshDetailHover;
    this.cancelPointer = controls.cancelPointer;
  },
};

export type InputSceneMethods = typeof inputSceneMethods;

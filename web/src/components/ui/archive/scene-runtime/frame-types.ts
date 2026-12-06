import type * as THREE from 'three';
import type { FixedDetailCameraPose } from '../scene-fields';

export interface ArchiveFrameField {
  chosen: { x: number; y: number; z: number };
  selectedRow: number;
  selectedLane: number;
  field: (row: number, lane: number) => number;
  selectedBase: number;
}

export interface ArchiveDetailFrame {
  detail: number;
  selectedDirectLight: number;
  selectedVisualLift: number;
  entryZ: number;
}

export interface ArchiveRigFrame {
  entryZ: number;
  cameraMove: number;
  fixedPose?: FixedDetailCameraPose;
  fog: THREE.Fog;
}

export type ArchiveSceneHoverLift = (cell: { row: number; lane: number }) => number;

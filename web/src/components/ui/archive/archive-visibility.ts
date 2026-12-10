import * as THREE from 'three';
import { CARD_BOUNDS, COLUMN_SPACING, ROW_SPACING, type ArchiveCell } from './archive-loop';

const edges = [
  [0, 1],
  [0, 2],
  [0, 4],
  [1, 3],
  [1, 5],
  [2, 3],
  [2, 6],
  [3, 7],
  [4, 5],
  [4, 6],
  [5, 7],
  [6, 7],
];
/** A view-aligned pool, clipped to the height slab the array can occupy. */
export class ArchiveVisibility {
  private camera = new THREE.PerspectiveCamera();
  private frustum = new THREE.Frustum();
  private matrix = new THREE.Matrix4();
  private box = new THREE.Box3();
  candidates = 0;
  private previous = new Float64Array(38);
  private hasPrevious = false;
  private cachedCells: ArchiveCell[] = [];
  update(
    source: THREE.PerspectiveCamera,
    far: number,
    trackX: number,
    trackZ: number,
    extra: boolean,
  ): ArchiveCell[] {
    const p = source.projectionMatrix.elements;
    const m = source.matrixWorldInverse.elements;
    const extraNum = Number(extra);
    if (this.hasPrevious) {
      let same =
        this.previous[32] === source.near &&
        this.previous[33] === source.far &&
        this.previous[34] === far &&
        this.previous[35] === trackX &&
        this.previous[36] === trackZ &&
        this.previous[37] === extraNum;
      if (same) {
        for (let i = 0; i < 16; i++) {
          if (this.previous[i] !== p[i] || this.previous[16 + i] !== m[i]) {
            same = false;
            break;
          }
        }
      }
      if (same) return this.cachedCells;
    }
    this.previous.set(p, 0);
    this.previous.set(m, 16);
    this.previous[32] = source.near;
    this.previous[33] = source.far;
    this.previous[34] = far;
    this.previous[35] = trackX;
    this.previous[36] = trackZ;
    this.previous[37] = extraNum;
    this.hasPrevious = true;
    this.camera.copy(source, false);
    this.camera.far = Math.min(source.far, Math.max(source.near + 1, far + 8));
    this.camera.updateProjectionMatrix();
    // Screen-space overscan plus the complete card bounds keep silhouettes and
    // off-screen shadow casters alive before they reach an edge.
    const margin = extra ? 1.5 : 1.18;
    this.camera.projectionMatrix.elements[0] /= margin;
    this.camera.projectionMatrix.elements[5] /= margin;
    this.camera.projectionMatrixInverse.copy(this.camera.projectionMatrix).invert();
    this.matrix.multiplyMatrices(this.camera.projectionMatrix, source.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.matrix);
    const inverse = this.matrix.clone().invert();
    const vertices = Array.from({ length: 8 }, (_, i) =>
      new THREE.Vector3(i & 1 ? 1 : -1, i & 2 ? 1 : -1, i & 4 ? 1 : -1).applyMatrix4(inverse),
    );
    const slab = new THREE.Box3();
    const bottom = -6.5,
      top = 6.5;
    for (const point of vertices)
      if (point.y >= bottom && point.y <= top) slab.expandByPoint(point);
    for (const [a, b] of edges)
      for (const y of [bottom, top]) {
        const start = vertices[a],
          end = vertices[b],
          dy = end.y - start.y;
        if (Math.abs(dy) < 1e-9) continue;
        const t = (y - start.y) / dy;
        if (t >= 0 && t <= 1) slab.expandByPoint(start.clone().lerp(end, t));
      }
    if (slab.isEmpty()) {
      this.candidates = 0;
      return (this.cachedCells = []);
    }
    const padX = extra ? COLUMN_SPACING : 0;
    const minLane =
      Math.floor((slab.min.x - CARD_BOUNDS.halfX - padX + trackX) / COLUMN_SPACING + 2) - 1;
    const maxLane =
      Math.ceil((slab.max.x + CARD_BOUNDS.halfX + padX + trackX) / COLUMN_SPACING + 2) + 1;
    const minRow = Math.floor((slab.min.z - 0.6 - trackZ) / ROW_SPACING + 15.5) - 2;
    const maxRow = Math.ceil((slab.max.z + 0.6 - trackZ) / ROW_SPACING + 15.5) + 2;
    const camX = source.position?.x ?? 0;
    const camZ = source.position?.z ?? 0;
    const lanes: number[] = [];
    for (let lane = minLane; lane <= maxLane; lane++) lanes.push(lane);
    lanes.sort(
      (a, b) =>
        Math.abs((a - 2) * COLUMN_SPACING - trackX - camX) -
        Math.abs((b - 2) * COLUMN_SPACING - trackX - camX),
    );
    const rows: number[] = [];
    for (let row = minRow; row <= maxRow; row++) rows.push(row);
    rows.sort(
      (a, b) =>
        Math.abs((a - 15.5) * ROW_SPACING + trackZ - camZ) -
        Math.abs((b - 15.5) * ROW_SPACING + trackZ - camZ),
    );
    const cells: ArchiveCell[] = [];
    for (const lane of lanes)
      for (const row of rows) {
        const x = (lane - 2) * COLUMN_SPACING - trackX,
          z = (row - 15.5) * ROW_SPACING + trackZ;
        this.box.min.set(x - CARD_BOUNDS.halfX - padX, bottom, z - CARD_BOUNDS.halfZ);
        this.box.max.set(x + CARD_BOUNDS.halfX + padX, top, z + CARD_BOUNDS.halfZ);
        if (this.frustum.intersectsBox(this.box)) cells.push({ lane, row });
      }
    this.candidates = cells.length;
    return (this.cachedCells = cells);
  }
  intersects(x: number, y: number, z: number) {
    // Conservative over the subtle x-axis lean and normal wave amplitude.
    // Additional depth keeps adjacent offscreen shadow casters in the set.
    this.box.min.set(x - CARD_BOUNDS.halfX, y + CARD_BOUNDS.minY, z - CARD_BOUNDS.halfZ);
    this.box.max.set(x + CARD_BOUNDS.halfX, y + CARD_BOUNDS.maxY, z + CARD_BOUNDS.halfZ);
    return this.frustum.intersectsBox(this.box);
  }
}

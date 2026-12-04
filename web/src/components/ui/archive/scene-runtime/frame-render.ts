import { Vector3, type Mesh, type PerspectiveCamera, type Scene, type WebGLRenderer } from 'three';
import {
  computeQuadHomographyMatrix3d,
  DETAIL_DOM_HEIGHT,
  DETAIL_DOM_WIDTH,
  DETAIL_OVERLAY_SUPERSAMPLE,
  type ArchiveProjectionFrame,
  type ProjectedCorner2D,
} from '../detail-card-projection';
import { type RenderState } from '../render-state';

export const CARD_WIDTH = 2.4;
export const CARD_HEIGHT = (CARD_WIDTH * DETAIL_DOM_HEIGHT) / DETAIL_DOM_WIDTH;

interface FrameViewport {
  width: number;
  height: number;
  pixelRatio: number;
}

interface ArchiveFrame {
  state: RenderState;
  card: Mesh;
  camera: PerspectiveCamera;
  scene: Scene;
  renderer: Pick<WebGLRenderer, 'render'>;
  viewport: FrameViewport;
  publishProjection: (frame: ArchiveProjectionFrame | null) => void;
  /** 详情镜头进度，0 为外部姿态、1 为详情取景；同时驱动阅读层内容切换。 */
  detailProgress?: number;
  paper?: { x: number; y: number; z: number; width: number; height: number };
}

export function renderArchiveFrame({
  state,
  card,
  camera,
  scene,
  renderer,
  viewport,
  publishProjection,
  detailProgress = 0,
  paper = { x: 0, y: 0, z: 0, width: CARD_WIDTH, height: CARD_HEIGHT },
}: ArchiveFrame): boolean {
  const { width, height, pixelRatio } = viewport;
  if (width <= 0 || height <= 0) return false;

  state.begin();
  state.add(width, height, pixelRatio);
  state.float(card.position.x);
  state.float(card.position.y);
  state.float(card.rotation.y);
  state.float(card.scale.x);
  state.float(detailProgress);
  if (!state.end()) return false;

  renderer.render(scene, camera);
  card.updateWorldMatrix(true, false);
  camera.updateWorldMatrix(true, false);

  // 与完整档案场景相同，以 WebGL 卡面四角的屏幕投影定位 DOM 阅读层。
  const corner = new Vector3();
  const projectCorner = (x: number, y: number): ProjectedCorner2D => {
    corner
      .set(x + paper.x, y + paper.y, paper.z)
      .applyMatrix4(card.matrixWorld)
      .project(camera);
    return { x: (corner.x * 0.5 + 0.5) * width, y: (0.5 - corner.y * 0.5) * height };
  };
  const matrix3d = computeQuadHomographyMatrix3d(
    DETAIL_DOM_WIDTH * DETAIL_OVERLAY_SUPERSAMPLE,
    DETAIL_DOM_HEIGHT * DETAIL_OVERLAY_SUPERSAMPLE,
    projectCorner(-paper.width / 2, paper.height / 2),
    projectCorner(paper.width / 2, paper.height / 2),
    projectCorner(-paper.width / 2, -paper.height / 2),
    projectCorner(paper.width / 2, -paper.height / 2),
  );
  publishProjection(
    matrix3d === null
      ? null
      : { matrix3d, renderScale: DETAIL_OVERLAY_SUPERSAMPLE, detailProgress },
  );
  return true;
}

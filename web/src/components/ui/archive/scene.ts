import {
  MathUtils,
  AmbientLight,
  Mesh,
  MeshBasicMaterial,
  PerspectiveCamera,
  PlaneGeometry,
  Scene,
  WebGLRenderer,
} from 'three';
import { RenderState } from './render-state';
import { loadCassette } from './cassette-model';
import {
  approachDetailProgress,
  mixDetailPose,
  solveDetailOffset,
  solveDetailScale,
} from './detail-pose';
import { type ArchiveProjectionFrame } from './detail-card-projection';
import { CARD_HEIGHT, CARD_WIDTH, renderArchiveFrame } from './scene-runtime/frame-render';

export interface ArchiveScenePose {
  rotation: number;
  zoom: number;
}

export interface ArchiveFrameStats {
  rendered: number;
  reused: number;
}

const MAX_ROTATION_DEGREES = 50;
const MAX_ZOOM = 1.15;
const FIRST_FRAME_MS = 16;

function fitCardToViewport(camera: PerspectiveCamera): number {
  // 近侧卡角会在旋转时变大，按最外侧投影留出 4% 的边距。
  const verticalSlope = Math.tan(MathUtils.degToRad(camera.fov / 2)) * 0.96;
  const horizontalSlope = verticalSlope * camera.aspect;
  const halfWidth = CARD_WIDTH / 2;
  const horizontalScale =
    (camera.position.z * horizontalSlope) / (halfWidth * Math.hypot(1, horizontalSlope));
  const verticalScale =
    (camera.position.z * verticalSlope) /
    (CARD_HEIGHT / 2 +
      halfWidth * Math.sin(MathUtils.degToRad(MAX_ROTATION_DEGREES)) * verticalSlope);
  return Math.min(1, horizontalScale / MAX_ZOOM, verticalScale / MAX_ZOOM);
}

function prefersReducedMotion(): boolean {
  return (
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

export function createArchiveScene(
  viewport: HTMLElement,
  canvas: HTMLCanvasElement,
  publishProjection: (frame: ArchiveProjectionFrame | null) => void,
  showFallback: () => void,
  modelUrl?: string,
) {
  const renderer = new WebGLRenderer({ canvas, alpha: true, antialias: true });
  const scene = new Scene();
  const camera = new PerspectiveCamera(35, 1, 0.1, 20);
  camera.position.z = 4;
  const geometry = new PlaneGeometry(CARD_WIDTH, CARD_HEIGHT);
  const material = new MeshBasicMaterial({ color: 0xe5e7eb });
  const card = new Mesh(geometry, material);
  scene.add(card);
  scene.add(new AmbientLight(0xffffff, 3));
  const state = new RenderState();
  const size = { width: 0, height: 0, pixelRatio: 1 };
  let width = viewport.clientWidth;
  let height = viewport.clientHeight;
  const observer = new ResizeObserver(() => {
    width = viewport.clientWidth;
    height = viewport.clientHeight;
  });
  observer.observe(viewport);

  let pose: ArchiveScenePose = { rotation: 0, zoom: 1 };
  let handle = 0;
  let rendered = 0;
  let reused = 0;
  let contextLost = false;
  let fitScale = 1;
  let disposed = false;
  let model: Awaited<ReturnType<typeof loadCassette>> | undefined;
  let modelReady = modelUrl === undefined;
  // 详情镜头只改卡片自身的缩放与旋转，相机保持在原处，关闭后回到外部姿态。
  let detailTarget = 0;
  let detailProgress = 0;
  let lastTime: number | undefined;

  if (modelUrl !== undefined) {
    showFallback();
    void loadCassette(modelUrl).then(
      (loaded) => {
        if (disposed) {
          loaded.dispose();
          return;
        }
        model = loaded;
        material.visible = false;
        card.add(loaded.group);
        modelReady = true;
        state.invalidate();
      },
      () => {
        if (!disposed) showFallback();
      },
    );
  }

  const onContextLost = (event: Event) => {
    event.preventDefault();
    contextLost = true;
    showFallback();
  };
  const onContextRestored = () => {
    contextLost = false;
    state.invalidate();
  };
  canvas.addEventListener('webglcontextlost', onContextLost);
  canvas.addEventListener('webglcontextrestored', onContextRestored);

  function tick(time: number) {
    handle = requestAnimationFrame(tick);
    if (contextLost || !modelReady) return;

    if (width === 0 || height === 0) return;
    const pixelRatio = Math.min(window.devicePixelRatio || 1, 2);
    if (size.width !== width || size.height !== height || size.pixelRatio !== pixelRatio) {
      Object.assign(size, { width, height, pixelRatio });
      renderer.setPixelRatio(pixelRatio);
      renderer.setSize(width, height, false);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
      fitScale = fitCardToViewport(camera);
    }

    const elapsed = lastTime === undefined ? FIRST_FRAME_MS : time - lastTime;
    lastTime = time;
    if (detailProgress !== detailTarget) {
      detailProgress = approachDetailProgress(
        detailProgress,
        detailTarget,
        elapsed,
        prefersReducedMotion(),
      );
    }

    const paper = model?.paper;
    const detailScale = solveDetailScale(
      camera.fov,
      camera.aspect,
      camera.position.z,
      paper?.width ?? CARD_WIDTH,
      paper?.height ?? CARD_HEIGHT,
      paper?.z ?? 0,
    );
    const mixed = mixDetailPose(
      MathUtils.clamp(pose.zoom, 0.7, MAX_ZOOM) * fitScale,
      MathUtils.clamp(pose.rotation, -MAX_ROTATION_DEGREES, MAX_ROTATION_DEGREES),
      detailScale,
      detailProgress,
    );
    const offset = solveDetailOffset(paper?.x ?? 0, paper?.y ?? 0, mixed.scale, detailProgress);
    card.position.set(offset.x, offset.y, 0);
    card.rotation.y = MathUtils.degToRad(mixed.rotation);
    card.scale.setScalar(mixed.scale);
    if (
      renderArchiveFrame({
        state,
        card,
        camera,
        scene,
        renderer,
        viewport: size,
        publishProjection,
        detailProgress,
        paper: model?.paper,
      })
    ) {
      rendered++;
    } else {
      reused++;
    }
  }

  return {
    start() {
      handle = requestAnimationFrame(tick);
    },
    setPose(nextPose: ArchiveScenePose) {
      pose = nextPose;
    },
    /** 打开时卡片缓动到接近满幅的正面取景，关闭时回到外部姿态。 */
    setDetail(open: boolean) {
      detailTarget = open ? 1 : 0;
    },
    getDetailProgress() {
      return detailProgress;
    },
    getStats(): ArchiveFrameStats {
      return { rendered, reused };
    },
    dispose() {
      disposed = true;
      cancelAnimationFrame(handle);
      observer.disconnect();
      canvas.removeEventListener('webglcontextlost', onContextLost);
      canvas.removeEventListener('webglcontextrestored', onContextRestored);
      geometry.dispose();
      material.dispose();
      model?.dispose();
      renderer.dispose();
    },
  };
}

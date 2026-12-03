import {
  MathUtils,
  Mesh,
  MeshBasicMaterial,
  PerspectiveCamera,
  PlaneGeometry,
  Scene,
  WebGLRenderer,
} from 'three';
import { RenderState } from './render-state';
import { CARD_HEIGHT, CARD_WIDTH, renderArchiveFrame } from './scene-runtime/frame-render';

export interface ArchiveScenePose {
  rotation: number;
  zoom: number;
}

export interface ArchiveFrameStats {
  rendered: number;
  reused: number;
}

export function createArchiveScene(
  viewport: HTMLElement,
  canvas: HTMLCanvasElement,
  publishProjection: (matrix: string | null) => void,
) {
  const renderer = new WebGLRenderer({ canvas, alpha: true, antialias: true });
  const scene = new Scene();
  const camera = new PerspectiveCamera(35, 1, 0.1, 20);
  camera.position.z = 4;
  const geometry = new PlaneGeometry(CARD_WIDTH, CARD_HEIGHT);
  const material = new MeshBasicMaterial({ color: 0xe5e7eb });
  const card = new Mesh(geometry, material);
  scene.add(card);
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

  const onContextLost = (event: Event) => {
    event.preventDefault();
    contextLost = true;
    publishProjection(null);
  };
  const onContextRestored = () => {
    contextLost = false;
    state.invalidate();
  };
  canvas.addEventListener('webglcontextlost', onContextLost);
  canvas.addEventListener('webglcontextrestored', onContextRestored);

  function tick() {
    handle = requestAnimationFrame(tick);
    if (contextLost) return;

    if (width === 0 || height === 0) return;
    const pixelRatio = Math.min(window.devicePixelRatio || 1, 2);
    if (size.width !== width || size.height !== height || size.pixelRatio !== pixelRatio) {
      Object.assign(size, { width, height, pixelRatio });
      renderer.setPixelRatio(pixelRatio);
      renderer.setSize(width, height, false);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
    }
    card.rotation.y = MathUtils.degToRad(MathUtils.clamp(pose.rotation, -50, 50));
    card.scale.setScalar(MathUtils.clamp(pose.zoom, 0.7, 1.15) * Math.min(camera.aspect, 1));
    if (
      renderArchiveFrame({
        state,
        card,
        camera,
        scene,
        renderer,
        viewport: size,
        publishProjection,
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
    getStats(): ArchiveFrameStats {
      return { rendered, reused };
    },
    dispose() {
      cancelAnimationFrame(handle);
      observer.disconnect();
      canvas.removeEventListener('webglcontextlost', onContextLost);
      canvas.removeEventListener('webglcontextrestored', onContextRestored);
      geometry.dispose();
      material.dispose();
      renderer.dispose();
    },
  };
}

import { useEffect, useRef, useState } from 'react';
import { DETAIL_DOM_HEIGHT, DETAIL_DOM_WIDTH } from './archive/detail-card-projection';
import type { createArchiveScene, ArchiveFrameStats } from './archive/scene';

export type { ArchiveFrameStats } from './archive/scene';

type ArchiveScene = ReturnType<typeof createArchiveScene>;

export interface ArchiveShowcaseProps {
  title: string;
  description: string;
  rotation: number;
  zoom: number;
  onFrameStats?: (stats: ArchiveFrameStats) => void;
  modelUrl?: string;
}

export function ArchiveShowcase({
  title,
  description,
  rotation,
  zoom,
  onFrameStats,
  modelUrl,
}: ArchiveShowcaseProps) {
  const viewportRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const readingRef = useRef<HTMLElement>(null);
  const sceneRef = useRef<ArchiveScene | null>(null);
  const poseRef = useRef({ rotation, zoom });
  const [unavailable, setUnavailable] = useState(false);

  useEffect(() => {
    const viewport = viewportRef.current;
    const canvas = canvasRef.current;
    const reading = readingRef.current;
    if (!viewport || !canvas || !reading) return;

    const publishProjection = (matrix: string | null) => {
      if (matrix === null) {
        reading.style.removeProperty('--archive-reading-transform');
        reading.style.removeProperty('--archive-reading-visibility');
        return;
      }
      reading.style.setProperty('--archive-reading-transform', matrix);
      reading.style.setProperty('--archive-reading-visibility', 'visible');
      setUnavailable(false);
    };
    const showFallback = () => {
      publishProjection(null);
      setUnavailable(true);
    };

    // three 走动态 import：只有组件真正挂载时才下载 3D 引擎，首屏不为它付体积。
    let scene: ArchiveScene | null = null;
    let cancelled = false;
    void (async () => {
      try {
        const { createArchiveScene: createScene } = await import('./archive/scene');
        if (cancelled) return;
        scene = createScene(viewport, canvas, publishProjection, showFallback, modelUrl);
        sceneRef.current = scene;
        scene.setPose(poseRef.current);
        scene.start();
      } catch {
        if (!cancelled) showFallback();
      }
    })();

    return () => {
      cancelled = true;
      sceneRef.current = null;
      scene?.dispose();
    };
  }, [modelUrl]);

  useEffect(() => {
    poseRef.current = { rotation, zoom };
    sceneRef.current?.setPose(poseRef.current);
  }, [rotation, zoom, modelUrl]);

  useEffect(() => {
    if (!onFrameStats || unavailable) return;
    const timer = window.setInterval(() => {
      const stats = sceneRef.current?.getStats();
      if (stats) onFrameStats(stats);
    }, 500);
    return () => window.clearInterval(timer);
  }, [onFrameStats, unavailable]);

  return (
    <div
      ref={viewportRef}
      className={`relative h-64 min-w-0 bg-gray-100 ${unavailable ? 'overflow-auto' : 'overflow-hidden'}`}
    >
      <canvas
        ref={canvasRef}
        className={`absolute inset-0 h-full w-full ${unavailable ? 'invisible' : ''}`}
        aria-hidden="true"
      />
      {unavailable && (
        <p role="status" className="px-4">
          三维场景暂不可用，已显示档案内容。
        </p>
      )}
      <article
        ref={readingRef}
        className={
          unavailable
            ? 'p-4 text-gray-900'
            : 'absolute left-0 top-0 origin-top-left overflow-auto p-6 text-gray-900 [visibility:var(--archive-reading-visibility,hidden)]'
        }
        style={
          unavailable
            ? undefined
            : {
                width: DETAIL_DOM_WIDTH,
                height: DETAIL_DOM_HEIGHT,
                transform: 'var(--archive-reading-transform, none)',
              }
        }
      >
        <h3 className="text-xl font-medium">{title}</h3>
        <p className="whitespace-pre-wrap">{description}</p>
      </article>
    </div>
  );
}

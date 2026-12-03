import { useEffect, useRef, useState } from 'react';
import { DETAIL_DOM_HEIGHT, DETAIL_DOM_WIDTH } from './archive/detail-card-projection';
import { createArchiveScene, type ArchiveFrameStats } from './archive/scene';

export type { ArchiveFrameStats } from './archive/scene';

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
  const sceneRef = useRef<ReturnType<typeof createArchiveScene> | null>(null);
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

    let scene;
    try {
      scene = createArchiveScene(viewport, canvas, publishProjection, showFallback, modelUrl);
    } catch {
      showFallback();
      return;
    }

    sceneRef.current = scene;
    scene.start();
    return () => {
      sceneRef.current = null;
      scene.dispose();
    };
  }, [modelUrl]);

  useEffect(() => {
    sceneRef.current?.setPose({ rotation, zoom });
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

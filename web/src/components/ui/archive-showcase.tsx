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
}

export function ArchiveShowcase({
  title,
  description,
  rotation,
  zoom,
  onFrameStats,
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

    let scene;
    try {
      scene = createArchiveScene(viewport, canvas, (matrix) => {
        reading.style.visibility = matrix ? 'visible' : 'hidden';
        if (matrix) reading.style.transform = matrix;
      });
    } catch {
      setUnavailable(true);
      return;
    }

    sceneRef.current = scene;
    scene.start();
    return () => {
      sceneRef.current = null;
      scene.dispose();
    };
  }, []);

  useEffect(() => {
    sceneRef.current?.setPose({ rotation, zoom });
  }, [rotation, zoom]);

  useEffect(() => {
    if (!onFrameStats || unavailable) return;
    const timer = window.setInterval(() => {
      const stats = sceneRef.current?.getStats();
      if (stats) onFrameStats(stats);
    }, 500);
    return () => window.clearInterval(timer);
  }, [onFrameStats, unavailable]);

  return (
    <div ref={viewportRef} className="relative h-64 min-w-0 overflow-hidden bg-gray-100">
      <canvas ref={canvasRef} className="absolute inset-0 h-full w-full" aria-hidden="true" />
      {unavailable && (
        <p role="status" className="px-4">
          无法启动三维场景，已显示档案内容。
        </p>
      )}
      <article
        ref={readingRef}
        className={
          unavailable
            ? 'p-4 text-gray-900'
            : 'invisible absolute left-0 top-0 origin-top-left overflow-auto p-6 text-gray-900'
        }
        style={unavailable ? undefined : { width: DETAIL_DOM_WIDTH, height: DETAIL_DOM_HEIGHT }}
      >
        <h3 className="text-xl font-medium">{title}</h3>
        <p className="whitespace-pre-wrap">{description}</p>
      </article>
    </div>
  );
}

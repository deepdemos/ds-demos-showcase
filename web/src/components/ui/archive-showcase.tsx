import { useCallback, useEffect, useRef, useState } from 'react';
import type { ArchiveProjectionFrame } from './archive/detail-card-projection';
import type { createArchiveScene, ArchiveFrameStats } from './archive/scene';
import {
  DetailCardOverlay,
  type DetailCardOverlayHandle,
} from './archive-showcase/DetailCardOverlay';

export type { ArchiveFrameStats } from './archive/scene';

type ArchiveScene = ReturnType<typeof createArchiveScene>;

export interface ArchiveShowcaseProps {
  title: string;
  description: string;
  rotation: number;
  zoom: number;
  author?: string;
  /** 详情正文；缺省时沿用摘要里的 description。 */
  body?: string;
  /** 仅用于 Dev Room 的详情示例；普通页面从摘要态开始。 */
  initialOpen?: boolean;
  onFrameStats?: (stats: ArchiveFrameStats) => void;
  modelUrl?: string;
}

export function ArchiveShowcase({
  title,
  description,
  rotation,
  zoom,
  author,
  body,
  initialOpen = false,
  onFrameStats,
  modelUrl,
}: ArchiveShowcaseProps) {
  const viewportRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const overlayRef = useRef<DetailCardOverlayHandle>(null);
  const sceneRef = useRef<ArchiveScene | null>(null);
  const poseRef = useRef({ rotation, zoom });
  const openRef = useRef(initialOpen);
  const unavailableRef = useRef(false);
  const [open, setOpen] = useState(initialOpen);
  const [closing, setClosing] = useState(false);
  const [unavailable, setUnavailable] = useState(false);

  useEffect(() => {
    const viewport = viewportRef.current;
    const canvas = canvasRef.current;
    if (!viewport || !canvas) return;

    const publishProjection = (frame: ArchiveProjectionFrame | null) => {
      overlayRef.current?.applyProjection(frame);
      if (frame === null) {
        if (!unavailableRef.current) {
          unavailableRef.current = true;
          setUnavailable(true);
        }
        setClosing(false);
        return;
      }
      if (unavailableRef.current) {
        unavailableRef.current = false;
        setUnavailable(false);
      }
      // 收起动画回到外部姿态后才卸载正文，避免内容在缩放途中跳回摘要。
      if (!openRef.current && frame.detailProgress === 0) setClosing(false);
    };
    const showFallback = () => {
      publishProjection(null);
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
        scene.setDetail(openRef.current);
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
    openRef.current = open;
    sceneRef.current?.setDetail(open);
  }, [open, modelUrl]);

  useEffect(() => {
    if (unavailable && closing) setClosing(false);
  }, [unavailable, closing]);

  useEffect(() => {
    if (!onFrameStats || unavailable) return;
    const timer = window.setInterval(() => {
      const stats = sceneRef.current?.getStats();
      if (stats) onFrameStats(stats);
    }, 500);
    return () => window.clearInterval(timer);
  }, [onFrameStats, unavailable]);

  const handleOpen = useCallback(() => {
    openRef.current = true;
    setClosing(false);
    setOpen(true);
    sceneRef.current?.setDetail(true);
  }, []);

  const handleClose = useCallback(() => {
    openRef.current = false;
    setOpen(false);
    const scene = sceneRef.current;
    scene?.setDetail(false);
    // 尚未推进过详情帧时，收起动画没有可播的进度，直接切回摘要。
    setClosing(!unavailableRef.current && scene !== null && scene.getDetailProgress() > 0);
  }, []);

  return (
    <div
      ref={viewportRef}
      className={`relative h-64 w-full min-w-0 bg-gray-100 ${unavailable ? 'overflow-auto' : 'overflow-hidden'}`}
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
      <DetailCardOverlay
        ref={overlayRef}
        title={title}
        description={description}
        author={author}
        body={body}
        detailVisible={open || closing}
        fallback={unavailable}
        onOpen={handleOpen}
        onClose={handleClose}
      />
    </div>
  );
}

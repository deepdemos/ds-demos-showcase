import { EtchMaskDefs } from './EtchMaskDefs';
import type { ArchiveCoverCanvasRuntime } from './archive-cover-runtime';

interface ArchiveCoverViewProps {
  src: string | null;
  modalOpen: boolean;
  touchInteractive: boolean;
  canOpen: boolean;
  onTouchOpen: () => void;
  runtime: ArchiveCoverCanvasRuntime;
}

export function ArchiveCoverView({
  src,
  modalOpen,
  touchInteractive,
  canOpen,
  onTouchOpen,
  runtime,
}: ArchiveCoverViewProps) {
  const {
    rootRef,
    shellRef,
    outFrameRef,
    inFrameRef,
    outCanvasRef,
    displayCanvasRef,
    shellMask,
    outMask,
    inMask,
  } = runtime;

  return (
    <div
      id="clean-archive-cover"
      ref={rootRef}
      className="clean-archive-cover"
      aria-hidden={canOpen ? undefined : 'true'}
      role={canOpen ? 'button' : undefined}
      aria-label={canOpen ? '打开当前作品详情' : undefined}
      tabIndex={canOpen ? 0 : undefined}
      onClick={() => {
        if (modalOpen) return;
        const root = rootRef.current;
        if (
          !touchInteractive ||
          !root ||
          root.dataset.visible !== 'true' ||
          root.dataset.dissolving === 'true' ||
          root.dataset.src !== (src ?? '')
        ) {
          return;
        }
        onTouchOpen();
      }}
      onKeyDown={(event) => {
        if (!canOpen) return;
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        rootRef.current?.click();
      }}
    >
      <EtchMaskDefs masks={[shellMask, outMask, inMask]} />
      <div ref={shellRef} className="clean-cover-shell">
        <div
          ref={outFrameRef}
          className="clean-cover-frame clean-cover-frame--out"
          aria-hidden="true"
          hidden
        >
          <canvas ref={outCanvasRef} className="clean-cover-canvas" aria-hidden="true" />
        </div>
        <div ref={inFrameRef} className="clean-cover-frame clean-cover-frame--in">
          <canvas ref={displayCanvasRef} className="clean-cover-canvas" aria-hidden="true" />
        </div>
      </div>
    </div>
  );
}

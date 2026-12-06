import { EtchMaskDefs } from './EtchMaskDefs';
import type { ArchiveTitleOverlayController } from './archive-title-overlay-controller';

interface ArchiveTitleOverlayViewProps {
  controller: ArchiveTitleOverlayController;
  liveTitle: string;
}

export function ArchiveTitleOverlayView({ controller, liveTitle }: ArchiveTitleOverlayViewProps) {
  const {
    rootRef,
    outLayerRef,
    outIconRef,
    outTextRef,
    inIconRef,
    inTextRef,
    outIconMask,
    outTextMask,
    iconMask,
    textMask,
  } = controller;

  return (
    <>
      <div
        id="clean-archive-title"
        ref={rootRef}
        className="clean-archive-title"
        aria-hidden="true"
      >
        <EtchMaskDefs masks={[outIconMask, outTextMask, iconMask, textMask]} />
        <span
          ref={outLayerRef}
          className="clean-title-layer clean-title-layer--out"
          aria-hidden="true"
          hidden
        >
          <img
            ref={outIconRef}
            className="clean-title-provider"
            alt=""
            aria-hidden="true"
            decoding="sync"
            hidden
          />
          <span ref={outTextRef} className="clean-title-text" />
        </span>
        <span className="clean-title-layer clean-title-layer--in">
          <img
            id="clean-title-provider"
            ref={inIconRef}
            className="clean-title-provider"
            alt=""
            aria-hidden="true"
            decoding="sync"
            hidden
          />
          <span id="clean-title-text" ref={inTextRef} className="clean-title-text" />
        </span>
      </div>
      <div id="clean-title-live" className="clean-title-live" aria-live="polite" aria-atomic="true">
        {liveTitle}
      </div>
    </>
  );
}

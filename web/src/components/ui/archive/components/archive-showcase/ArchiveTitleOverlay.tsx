import { forwardRef, useImperativeHandle } from 'react';
import type {
  ArchiveTitleOverlayHandle,
  ArchiveTitleOverlayProps,
} from './archive-title-overlay-model';
import { useArchiveTitleOverlayController } from './archive-title-overlay-controller';
import { ArchiveTitleOverlayView } from './archive-title-overlay-view';

export type {
  ArchiveTitleOverlayHandle,
  ArchiveTitleOverlayProps,
} from './archive-title-overlay-model';

export const ArchiveTitleOverlay = forwardRef<ArchiveTitleOverlayHandle, ArchiveTitleOverlayProps>(
  function ArchiveTitleOverlay(props, ref) {
    const controller = useArchiveTitleOverlayController(props);

    useImperativeHandle(
      ref,
      () => ({
        finish: controller.finish,
        prewarmProviders: controller.prewarmProviders,
      }),
      [controller.finish, controller.prewarmProviders],
    );

    return <ArchiveTitleOverlayView controller={controller} liveTitle={props.liveTitle} />;
  },
);

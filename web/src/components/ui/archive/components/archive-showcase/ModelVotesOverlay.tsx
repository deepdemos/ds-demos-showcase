import { forwardRef, useImperativeHandle } from 'react';
import type { ModelVotesOverlayHandle, ModelVotesOverlayProps } from './model-votes-overlay-model';
import { useModelVotesOverlayController } from './model-votes-overlay-controller';
import { ModelVotesOverlayView } from './model-votes-overlay-view';

export type {
  ModelVotesOverlayHandle,
  ModelVotesOverlayProps,
  ModelVotesPhase,
  ModelVotesStats,
} from './model-votes-overlay-model';

export const ModelVotesOverlay = forwardRef<ModelVotesOverlayHandle, ModelVotesOverlayProps>(
  function ModelVotesOverlay(props, ref) {
    const controller = useModelVotesOverlayController(props);

    useImperativeHandle(
      ref,
      () => ({
        startIntro: controller.startIntro,
        interruptIntro: controller.interruptIntro,
        setArchiveVisible: controller.setArchiveVisible,
        setOpen: controller.setOpen,
        setPaused: controller.setPaused,
        resize: controller.resize,
        finish: controller.finish,
        stats: controller.stats,
      }),
      [
        controller.finish,
        controller.interruptIntro,
        controller.resize,
        controller.setArchiveVisible,
        controller.setOpen,
        controller.setPaused,
        controller.startIntro,
        controller.stats,
      ],
    );

    return (
      <ModelVotesOverlayView
        controller={controller}
        entries={controller.entries}
        activeSortId={props.activeSortId}
        expanded={controller.expanded}
        hoveredIndex={controller.hoveredIndex}
        resolveProviderUrl={props.resolveProviderUrl}
      />
    );
  },
);

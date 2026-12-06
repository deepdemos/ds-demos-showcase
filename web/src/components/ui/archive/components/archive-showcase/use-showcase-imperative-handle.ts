import { useImperativeHandle, type ForwardedRef, type MutableRefObject } from 'react';
import type { ArchiveModelSortTarget } from '../../data';
import { modelProvider } from '../../model-provider';
import type { ModelVoteEntry } from '../../model-votes-data';
import type { ArchiveScene } from '../../scene';
import type { ArchiveShowcaseHandle } from './types';
import type { ShowcaseMode } from './types';

interface NavigationHandle {
  applyModelSort: (target: ArchiveModelSortTarget | null) => {
    activeId: string | null;
    matchCount: number;
    changed: boolean;
  };
  closeModal: () => void;
  openModal: () => void;
  selectIndex: (index: number) => void;
  setModelVotesOpen: (open: boolean) => void;
}

interface ShowcaseImperativeHandleOptions {
  ref: ForwardedRef<ArchiveShowcaseHandle>;
  sceneRef: MutableRefObject<ArchiveScene | null>;
  modelVotes: readonly ModelVoteEntry[];
  navigation: NavigationHandle;
  setMode: (mode: ShowcaseMode) => void;
  buildStats: () => Record<string, unknown>;
}

export function useShowcaseImperativeHandle({
  ref,
  sceneRef,
  modelVotes,
  navigation,
  setMode,
  buildStats,
}: ShowcaseImperativeHandleOptions) {
  useImperativeHandle(
    ref,
    () => ({
      setMode,
      selectIndex: (index) => navigation.selectIndex(index),
      setDetailOpen: (open) => sceneRef.current?.setDetailCardOpen(Boolean(open)),
      replayIntro: () => sceneRef.current?.playIntro(),
      sortByModel: (idOrName) => {
        if (idOrName == null) {
          return navigation.applyModelSort(null);
        }
        const clean = String(idOrName).trim();
        if (!clean) return navigation.applyModelSort(null);
        const matched = modelVotes.find((item) => item.id === clean || item.name === clean);
        return navigation.applyModelSort(
          matched
            ? {
                id: matched.id,
                name: matched.name,
                provider: matched.provider,
              }
            : {
                id: clean,
                name: clean,
                provider: modelProvider(clean),
              },
        );
      },
      setModelVotesOpen: navigation.setModelVotesOpen,
      openSearch: navigation.openModal,
      closeSearch: navigation.closeModal,
      getStats: buildStats,
    }),
    [buildStats, modelVotes, navigation, sceneRef, setMode],
  );
}

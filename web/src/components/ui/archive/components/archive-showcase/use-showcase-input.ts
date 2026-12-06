import { useEffect, type MutableRefObject } from 'react';
import type { ArchiveStore } from '../../data';
import type { ArchiveScene } from '../../scene';
import type { DetailAccessRegionHandle } from './DetailAccessRegion';
import type { MobileDetailSheetHandle } from './MobileDetailSheet';
import type { ShowcaseMode } from './types';
import { readPointerCoarse } from './use-showcase-viewport';

interface ShowcaseInputOptions {
  viewportRef: MutableRefObject<HTMLDivElement | null>;
  stageRef: MutableRefObject<HTMLDivElement | null>;
  sceneRef: MutableRefObject<ArchiveScene | null>;
  mobileSheetRef: MutableRefObject<MobileDetailSheetHandle | null>;
  detailAccessRef: MutableRefObject<DetailAccessRegionHandle | null>;
  storeRef: MutableRefObject<ArchiveStore>;
  selectedIndexRef: MutableRefObject<number>;
  activeModeRef: MutableRefObject<ShowcaseMode>;
  startedRef: MutableRefObject<boolean>;
  readyRef: MutableRefObject<boolean>;
  modalOpenRef: MutableRefObject<boolean>;
  modalClosingRef: MutableRefObject<boolean>;
  controlledDetailOpenRef: MutableRefObject<boolean | undefined>;
  onDetailOpenChangeRef: MutableRefObject<((open: boolean) => void) | undefined>;
  closeModal: () => void;
  notify: (message: string) => void;
  openFile: () => void;
  openModal: () => void;
  setMode: (mode: ShowcaseMode) => void;
  stepColumn: (direction: number) => void;
  stepFile: (direction: number) => void;
}

export function useShowcaseInput(options: ShowcaseInputOptions) {
  const {
    viewportRef,
    stageRef,
    sceneRef,
    mobileSheetRef,
    detailAccessRef,
    storeRef,
    selectedIndexRef,
    activeModeRef,
    startedRef,
    readyRef,
    modalOpenRef,
    modalClosingRef,
    controlledDetailOpenRef,
    onDetailOpenChangeRef,
    closeModal,
    notify,
    openFile,
    openModal,
    setMode,
    stepColumn,
    stepFile,
  } = options;

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!startedRef.current || event.defaultPrevented) return;
      const active = document.activeElement;
      const inShowcase =
        modalOpenRef.current ||
        !active ||
        active === document.body ||
        Boolean(viewportRef.current?.contains(active));
      if (!inShowcase) return;
      if (modalClosingRef.current) {
        event.preventDefault();
        return;
      }
      const typing =
        event.target instanceof HTMLInputElement ||
        event.target instanceof HTMLTextAreaElement ||
        (event.target instanceof HTMLElement && event.target.isContentEditable);

      if (event.key === 'Escape') {
        if (modalOpenRef.current) closeModal();
        else if (activeModeRef.current === 'detail') {
          if (sceneRef.current?.isDetailCardOpen) {
            sceneRef.current.setDetailCardOpen(false);
          } else {
            setMode('archive');
          }
        }
        return;
      }

      if (modalOpenRef.current && event.key === 'Tab') {
        const modalRoot = viewportRef.current?.querySelector('#modal-root');
        if (!modalRoot) return;
        const focusables = [
          ...modalRoot.querySelectorAll<HTMLElement>(
            'a[href],button:not(:disabled),input:not(:disabled),select:not(:disabled),summary,[tabindex="0"]',
          ),
        ];
        const visible = focusables.filter(
          (element) =>
            element.tabIndex >= 0 &&
            !element.matches(':disabled') &&
            element.getClientRects().length > 0,
        );
        const first = visible[0];
        const last = visible.at(-1);
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last?.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first?.focus();
        }
        return;
      }

      if (typing || modalOpenRef.current || !readyRef.current) {
        return;
      }
      const hasModifier = event.ctrlKey || event.metaKey || event.altKey;
      if (!hasModifier && event.key === '/') {
        event.preventDefault();
        openModal();
      }
      const mobileSheetElement = viewportRef.current?.querySelector('#mobile-detail-sheet');
      if (
        detailAccessRef.current?.containsActiveElement() ||
        Boolean(mobileSheetElement?.contains(document.activeElement))
      ) {
        return;
      }
      if (
        (event.ctrlKey || event.metaKey) &&
        !event.altKey &&
        !event.shiftKey &&
        event.key.toLowerCase() === 'a' &&
        activeModeRef.current === 'detail' &&
        sceneRef.current?.isDetailCardOpen
      ) {
        if (sceneRef.current.selectAllDetailText()) {
          event.preventDefault();
        }
        return;
      }
      if (hasModifier) return;
      if (event.key === 'ArrowLeft') {
        event.preventDefault();
        stepColumn(-1);
      }
      if (event.key === 'ArrowRight') {
        event.preventDefault();
        stepColumn(1);
      }
      if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
        event.preventDefault();
        stepFile(event.key === 'ArrowUp' ? -1 : 1);
      }
      if (
        event.key === 'Enter' &&
        (document.activeElement === document.body ||
          ['stage', 'three-scene'].includes(document.activeElement?.id ?? '') ||
          document.activeElement instanceof HTMLCanvasElement)
      ) {
        event.preventDefault();
        if (activeModeRef.current === 'archive') {
          openFile();
        } else if (sceneRef.current) {
          const open = !sceneRef.current.isDetailCardOpen;
          if (controlledDetailOpenRef.current !== undefined) {
            onDetailOpenChangeRef.current?.(open);
            return;
          }
          const willUsePortraitSheet =
            readPointerCoarse() &&
            stageRef.current?.dataset.orientation === 'portrait' &&
            Boolean(storeRef.current.records[selectedIndexRef.current]);
          if (!open && willUsePortraitSheet) {
            mobileSheetRef.current?.queueBarExpandFocus();
          }
          sceneRef.current.setDetailCardOpen(open);
          if (willUsePortraitSheet) {
            if (open) {
              mobileSheetRef.current?.focusCollapse();
            } else {
              mobileSheetRef.current?.focusExpand();
            }
          } else {
            detailAccessRef.current?.focusToggle();
          }
        }
      }
    };

    const onCopy = (event: ClipboardEvent) => {
      if (
        !startedRef.current ||
        activeModeRef.current !== 'detail' ||
        !sceneRef.current?.isDetailCardOpen ||
        modalOpenRef.current
      ) {
        return;
      }
      const active = document.activeElement;
      const inShowcase =
        !active || active === document.body || Boolean(viewportRef.current?.contains(active));
      if (!inShowcase) return;
      if (
        active instanceof HTMLInputElement ||
        active instanceof HTMLTextAreaElement ||
        (active instanceof HTMLElement && active.isContentEditable)
      ) {
        return;
      }
      const domSelection = window.getSelection()?.toString() ?? '';
      if (domSelection.length > 0) return;
      const selectedText = sceneRef.current.getSelectedDetailText();
      if (!selectedText) return;
      if (event.clipboardData) {
        event.clipboardData.setData('text/plain', selectedText);
        event.preventDefault();
        sceneRef.current.markDetailSelectionCopied();
        notify('已复制选中文本');
      } else {
        event.preventDefault();
        void sceneRef.current.copySelectedDetailText();
      }
    };

    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('copy', onCopy);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('copy', onCopy);
    };
  }, [
    activeModeRef,
    closeModal,
    controlledDetailOpenRef,
    detailAccessRef,
    mobileSheetRef,
    modalClosingRef,
    modalOpenRef,
    notify,
    onDetailOpenChangeRef,
    openFile,
    openModal,
    readyRef,
    sceneRef,
    setMode,
    selectedIndexRef,
    stageRef,
    startedRef,
    storeRef,
    stepColumn,
    stepFile,
    viewportRef,
  ]);
}

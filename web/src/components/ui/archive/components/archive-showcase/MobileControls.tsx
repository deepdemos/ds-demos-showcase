import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useRef } from 'react';
import { GhostButton } from '../ui';
import { MistDissolveSurface } from '../../mist-dissolve-surface';
import { MIST_HIDE_DURATION_MS, MIST_RETURN_DURATION_MS } from '../../mist-etch-dissolve';

export interface MobileControlsHandle {
  finish: () => void;
}

export interface MobileControlsProps {
  dockVisible: boolean;
  backVisible: boolean;
  animated: boolean;
  coarse: boolean;
  modalOpen: boolean;
  modalSiblingsInert: boolean;
  onOpenSearch: () => void;
  onBackToArchive: () => void;
  onReturnFocusToScene: () => void;
}

export const MobileControls = forwardRef<MobileControlsHandle, MobileControlsProps>(
  function MobileControls(
    {
      dockVisible,
      backVisible,
      animated,
      coarse,
      modalOpen,
      modalSiblingsInert,
      onOpenSearch,
      onBackToArchive,
      onReturnFocusToScene,
    },
    ref,
  ) {
    const dockRef = useRef<HTMLElement | null>(null);
    const backRef = useRef<HTMLButtonElement | null>(null);
    const dockSurfaceRef = useRef<MistDissolveSurface | null>(null);
    const backSurfaceRef = useRef<MistDissolveSurface | null>(null);
    const prevDockRef = useRef<boolean | null>(null);
    const prevBackRef = useRef<boolean | null>(null);
    const dockStateRef = useRef(dockVisible);
    const backStateRef = useRef(backVisible);
    dockStateRef.current = dockVisible;
    backStateRef.current = backVisible;

    useLayoutEffect(() => {
      if (dockRef.current && dockRef.current.dataset.visibility === undefined) {
        dockRef.current.dataset.visibility = 'hidden';
      }
      if (backRef.current && backRef.current.dataset.visibility === undefined) {
        backRef.current.dataset.visibility = 'hidden';
      }
    }, []);

    useEffect(() => {
      const dockEl = dockRef.current;
      const backEl = backRef.current;
      if (!dockEl || !backEl) return;
      const stageHost = dockEl.parentElement ?? dockEl;
      const dockSurf = new MistDissolveSurface({
        svgHost: stageHost,
        blocks: [{ el: dockEl, variant: 'text', cols: 10, rows: 3 }],
        revealDuration: MIST_RETURN_DURATION_MS,
        hideDuration: MIST_HIDE_DURATION_MS,
      });
      const backSurf = new MistDissolveSurface({
        svgHost: stageHost,
        blocks: [{ el: backEl, variant: 'text', cols: 8, rows: 3 }],
        revealDuration: MIST_RETURN_DURATION_MS,
        hideDuration: 420,
      });
      dockSurfaceRef.current = dockSurf;
      backSurfaceRef.current = backSurf;
      return () => {
        dockSurf.dispose();
        backSurf.dispose();
        dockSurfaceRef.current = null;
        backSurfaceRef.current = null;
        prevDockRef.current = null;
        prevBackRef.current = null;
      };
    }, []);

    useImperativeHandle(
      ref,
      () => ({
        finish: () => {
          dockSurfaceRef.current?.finish();
          backSurfaceRef.current?.finish();
        },
      }),
      [],
    );

    useEffect(() => {
      const dockEl = dockRef.current;
      const surf = dockSurfaceRef.current;
      if (!dockEl || !surf) return;
      if (prevDockRef.current === dockVisible && animated) return;
      prevDockRef.current = dockVisible;

      const canAnim = animated && coarse && !document.hidden;
      if (dockVisible) {
        dockEl.inert = modalSiblingsInert;
        if (!canAnim) {
          surf.cancel();
          dockEl.dataset.visibility = 'visible';
        } else {
          dockEl.dataset.visibility = 'revealing';
          surf.reveal(true, () => {
            if (dockStateRef.current && dockRef.current) {
              dockRef.current.dataset.visibility = 'visible';
            }
          });
        }
      } else {
        if (!modalOpen && dockEl.contains(document.activeElement)) {
          onReturnFocusToScene();
        }
        dockEl.inert = true;
        if (!canAnim) {
          surf.cancel();
          dockEl.dataset.visibility = 'hidden';
        } else {
          dockEl.dataset.visibility = 'hiding';
          surf.hide(true, () => {
            if (!dockStateRef.current && dockRef.current) {
              dockRef.current.dataset.visibility = 'hidden';
            }
          });
        }
      }
    }, [dockVisible, animated, coarse, modalOpen, modalSiblingsInert, onReturnFocusToScene]);

    useEffect(() => {
      const backEl = backRef.current;
      const surf = backSurfaceRef.current;
      if (!backEl || !surf) return;
      if (prevBackRef.current === backVisible && animated) return;
      prevBackRef.current = backVisible;

      const canAnim = animated && coarse && !document.hidden;
      if (backVisible) {
        backEl.inert = modalSiblingsInert;
        if (!canAnim) {
          surf.cancel();
          backEl.dataset.visibility = 'visible';
        } else {
          backEl.dataset.visibility = 'revealing';
          surf.reveal(true, () => {
            if (backStateRef.current && backRef.current) {
              backRef.current.dataset.visibility = 'visible';
            }
          });
        }
      } else {
        if (!modalOpen && backEl.contains(document.activeElement)) {
          onReturnFocusToScene();
        }
        backEl.inert = true;
        if (!canAnim) {
          surf.cancel();
          backEl.dataset.visibility = 'hidden';
        } else {
          backEl.dataset.visibility = 'hiding';
          surf.hide(true, () => {
            if (!backStateRef.current && backRef.current) {
              backRef.current.dataset.visibility = 'hidden';
            }
          });
        }
      }
    }, [backVisible, animated, coarse, modalOpen, modalSiblingsInert, onReturnFocusToScene]);

    useEffect(() => {
      if (dockRef.current) {
        dockRef.current.inert = !dockVisible || modalSiblingsInert;
      }
      if (backRef.current) {
        backRef.current.inert = !backVisible || modalSiblingsInert;
      }
    }, [dockVisible, backVisible, modalSiblingsInert]);

    return (
      <>
        <nav id="mobile-dock" ref={dockRef} className="mobile-dock" aria-label="档案导航">
          <GhostButton data-action="open-search" onClick={onOpenSearch}>
            检索
          </GhostButton>
        </nav>
        <GhostButton
          id="mobile-detail-back"
          ref={backRef}
          className="mobile-detail-back"
          data-action="back-to-archive"
          onClick={onBackToArchive}
        >
          ← 返回
        </GhostButton>
      </>
    );
  },
);

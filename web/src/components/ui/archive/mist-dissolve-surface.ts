import {
  type EtchMaskHandle,
  MIST_HIDE_DURATION_MS,
  MIST_RETURN_DURATION_MS,
  MIST_SVG_NS,
  MIST_SWITCH_DURATION_MS,
  type MistDissolveMode,
  type MistDissolveVariant,
  applyMistEtchDissolve,
  bindEtchMask,
  clamp01,
  clearMistEtchStyles,
  createEtchMask,
  easeMistReveal,
  easeOutQuad,
} from './mist-etch-dissolve';

export interface MistDissolveBlockSpec {
  el: HTMLElement;
  variant?: MistDissolveVariant;
  cols?: number;
  rows?: number;
  delay?: number;
  span?: number;
  hideDelay?: number;
  hideSpan?: number;
}

export interface MistDissolveSurfaceOptions {
  svgHost: HTMLElement;
  blocks: MistDissolveBlockSpec[];
  revealDuration?: number;
  hideDuration?: number;
  mode?: MistDissolveMode;
}

interface CompiledBlock {
  el: HTMLElement;
  variant: MistDissolveVariant;
  delay: number;
  span: number;
  hideDelay: number;
  hideSpan: number;
  mask: EtchMaskHandle;
}

let surfaceMaskCounter = 0;

/**
 * Coordinates objectBoundingBox 8-stratum micro-etch `<mask>` + optical
 * mist-condensation dissolves across one or more staggered DOM blocks,
 * matching the archive title's `BlockDissolveTitle` motion language.
 */
export class MistDissolveSurface {
  private readonly svg: SVGSVGElement;
  private readonly blocks: CompiledBlock[];
  private readonly revealDuration: number;
  private readonly hideDuration: number;
  private readonly dissolveMode: MistDissolveMode;

  private activeBlocks: CompiledBlock[] = [];
  private mode: 'none' | 'reveal' | 'hide' = 'none';
  private rafId = 0;
  private start = 0;
  private progress = 0;
  private backwards = false;
  private duration = MIST_RETURN_DURATION_MS;
  private pendingComplete: (() => void) | undefined;
  private disposed = false;

  constructor(options: MistDissolveSurfaceOptions) {
    this.revealDuration = options.revealDuration ?? MIST_RETURN_DURATION_MS;
    this.hideDuration = options.hideDuration ?? MIST_HIDE_DURATION_MS;
    this.dissolveMode = options.mode ?? 'state';

    const uid = ++surfaceMaskCounter;
    this.svg = document.createElementNS(MIST_SVG_NS, 'svg');
    this.svg.setAttribute('class', 'clean-dissolve-defs');
    this.svg.setAttribute('width', '0');
    this.svg.setAttribute('height', '0');
    this.svg.setAttribute('aria-hidden', 'true');
    this.svg.setAttribute('focusable', 'false');

    const defs = document.createElementNS(MIST_SVG_NS, 'defs');
    this.blocks = options.blocks.map((spec, index) => {
      const mask = createEtchMask(
        `surface-mist-${uid}-${index}`,
        spec.cols ?? 10,
        spec.rows ?? 4,
        151 + uid * 43 + index * 37,
      );
      defs.append(mask.mask);
      return {
        el: spec.el,
        variant: spec.variant ?? 'text',
        delay: clamp01(spec.delay ?? 0),
        span: Math.max(0.15, spec.span ?? 1),
        hideDelay: clamp01(spec.hideDelay ?? 0),
        hideSpan: Math.max(0.15, spec.hideSpan ?? 1),
        mask,
      };
    });
    this.svg.append(defs);
    options.svgHost.prepend(this.svg);
  }

  private stopRaf() {
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }
  }

  private clearActiveStyles() {
    for (const block of this.activeBlocks) {
      clearMistEtchStyles(block.el);
    }
    this.activeBlocks = [];
  }

  private applyProgress(eased: number, hiding: boolean) {
    for (const block of this.activeBlocks) {
      const delay = hiding ? block.hideDelay : block.delay;
      const span = hiding ? block.hideSpan : block.span;
      const localT = clamp01((eased - delay) / span);
      applyMistEtchDissolve(block.el, block.mask, localT, hiding, block.variant, this.dissolveMode);
    }
  }

  private step = (now: number) => {
    this.rafId = 0;
    if (this.disposed || this.mode === 'none') return;

    const elapsed = clamp01((now - this.start) / this.duration);
    const raw = this.backwards ? 1 - elapsed : elapsed;
    this.progress = raw;
    const hiding = this.mode === 'hide';
    const eased = hiding ? easeOutQuad(raw) : easeMistReveal(raw);
    this.applyProgress(eased, hiding);

    if (elapsed < 1) {
      this.rafId = requestAnimationFrame(this.step);
      return;
    }

    const done = this.pendingComplete;
    this.pendingComplete = undefined;
    this.mode = 'none';
    this.clearActiveStyles();
    done?.();
  };

  private startRun(direction: 'reveal' | 'hide', animated: boolean, onComplete?: () => void) {
    if (this.disposed) return 0;
    if (animated && !document.hidden && this.mode !== 'none') {
      // Traverse the mask and its optical styles in reverse from the last
      // painted progress, without ever resetting to full opacity.
      this.stopRaf();
      this.backwards = direction !== this.mode;
      const elapsed = this.backwards ? 1 - this.progress : this.progress;
      this.start = performance.now() - elapsed * this.duration;
      this.pendingComplete = onComplete;
      this.rafId = requestAnimationFrame(this.step);
      return (1 - elapsed) * this.duration;
    }
    this.cancel();

    this.activeBlocks = this.blocks.filter(
      (b) => !b.el.hidden && getComputedStyle(b.el).display !== 'none',
    );
    if (!animated || document.hidden || this.activeBlocks.length === 0) {
      this.clearActiveStyles();
      onComplete?.();
      return 0;
    }

    this.mode = direction;
    this.progress = 0;
    this.backwards = false;
    this.duration = direction === 'hide' ? this.hideDuration : this.revealDuration;
    this.pendingComplete = onComplete;
    const hiding = direction === 'hide';
    for (const block of this.activeBlocks) {
      bindEtchMask(block.el, block.mask, hiding);
    }
    this.applyProgress(0, hiding);
    this.start = performance.now();
    this.rafId = requestAnimationFrame(this.step);
    return this.duration;
  }

  reveal(animated: boolean, onComplete?: () => void) {
    this.startRun('reveal', animated, onComplete);
  }

  hide(animated: boolean, onComplete?: () => void) {
    return this.startRun('hide', animated, onComplete);
  }

  finish() {
    if (this.disposed || this.mode === 'none') return;
    const done = this.pendingComplete;
    this.pendingComplete = undefined;
    this.stopRaf();
    this.mode = 'none';
    this.clearActiveStyles();
    done?.();
  }

  cancel() {
    this.stopRaf();
    this.pendingComplete = undefined;
    this.mode = 'none';
    this.clearActiveStyles();
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.cancel();
    this.svg.remove();
  }
}

/**
 * Replaces abrupt slide/opacity modal transitions with a warm-paper backdrop
 * crossfade synchronized to staggered mist-etch condensation across modal sections.
 */
export class MistModalTransition {
  private readonly surface: MistDissolveSurface;
  private backdropRafId = 0;
  private mode: 'none' | 'show' | 'hide' = 'none';
  private fadeStart = 0;
  private fadeFrom = 0;
  private hideFadeDuration = 340;
  private finishCallback: (() => void) | undefined;
  private disposed = false;

  constructor(
    private readonly root: HTMLElement,
    panel: HTMLElement,
  ) {
    const children = [...panel.children].filter(
      (node): node is HTMLElement => node instanceof HTMLElement,
    );
    const maxDelay = 0.22;
    const count = Math.max(1, children.length - 1);
    const blocks: MistDissolveBlockSpec[] = children.map((el, index) => {
      const ratio = index / count;
      return {
        el,
        variant: 'text',
        cols: el.classList.contains('search-results') ? 12 : 10,
        rows: el.classList.contains('search-results') ? 6 : 3,
        delay: ratio * maxDelay,
        span: 0.76,
        hideDelay: ratio * 0.14,
        hideSpan: 0.84,
      };
    });
    this.surface = new MistDissolveSurface({
      svgHost: panel,
      blocks,
      revealDuration: MIST_SWITCH_DURATION_MS,
      hideDuration: 340,
      mode: 'switch',
    });
  }

  private stopBackdropRaf() {
    if (this.backdropRafId) {
      cancelAnimationFrame(this.backdropRafId);
      this.backdropRafId = 0;
    }
  }

  private stepBackdrop = (now: number) => {
    this.backdropRafId = 0;
    if (this.disposed || this.mode === 'none') return;

    if (this.mode === 'show') {
      const raw = clamp01((now - this.fadeStart) / 280);
      this.root.style.opacity = (this.fadeFrom + (1 - this.fadeFrom) * easeOutQuad(raw)).toFixed(3);
      if (raw < 1) {
        this.backdropRafId = requestAnimationFrame(this.stepBackdrop);
      } else {
        this.root.style.removeProperty('opacity');
      }
      return;
    }

    const raw = clamp01((now - this.fadeStart) / this.hideFadeDuration);
    this.root.style.opacity = (this.fadeFrom * (1 - raw * raw)).toFixed(3);
    if (raw < 1) {
      this.backdropRafId = requestAnimationFrame(this.stepBackdrop);
    }
  };

  show(reduced: boolean) {
    this.run(true, reduced);
  }

  hide(reduced: boolean, finished: () => void = () => {}) {
    this.run(false, reduced, finished);
  }

  finish() {
    if (this.disposed || this.mode === 'none') return;
    const show = this.mode === 'show';
    const done = this.finishCallback;
    this.finishCallback = undefined;
    this.stopBackdropRaf();
    this.mode = 'none';
    this.surface.finish();
    this.root.hidden = !show;
    this.root.dataset.transition = show ? 'open' : 'closed';
    this.root.style.removeProperty('opacity');
    done?.();
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.stopBackdropRaf();
    this.finishCallback = undefined;
    this.mode = 'none';
    this.surface.dispose();
    this.root.style.removeProperty('opacity');
  }

  private run(show: boolean, reduced: boolean, finished?: () => void) {
    if (this.disposed) return;
    this.stopBackdropRaf();
    this.finishCallback = undefined;

    const wasHidden = this.root.hidden;
    if (reduced || document.hidden || (!show && wasHidden)) {
      this.surface.cancel();
      this.mode = 'none';
      this.root.hidden = !show;
      this.root.dataset.transition = show ? 'open' : 'closed';
      this.root.style.removeProperty('opacity');
      finished?.();
      return;
    }

    this.mode = show ? 'show' : 'hide';
    this.finishCallback = finished;
    this.root.hidden = false;
    this.root.dataset.transition = show ? 'opening' : 'closing';
    this.fadeStart = performance.now();
    this.fadeFrom = wasHidden ? 0 : Number(this.root.style.opacity || 1);

    if (show) {
      this.root.style.opacity = this.fadeFrom.toFixed(3);
      this.backdropRafId = requestAnimationFrame(this.stepBackdrop);
      this.surface.reveal(true, () => {
        if (this.disposed || this.mode !== 'show') return;
        this.stopBackdropRaf();
        this.mode = 'none';
        this.root.dataset.transition = 'open';
        this.root.style.removeProperty('opacity');
      });
      return;
    }

    this.backdropRafId = requestAnimationFrame(this.stepBackdrop);
    const remaining = this.surface.hide(true, () => {
      if (this.disposed || this.mode !== 'hide') return;
      const done = this.finishCallback;
      this.finishCallback = undefined;
      this.stopBackdropRaf();
      this.mode = 'none';
      this.root.hidden = true;
      this.root.dataset.transition = 'closed';
      this.root.style.removeProperty('opacity');
      done?.();
    });
    this.hideFadeDuration = Math.max(1, remaining);
  }
}

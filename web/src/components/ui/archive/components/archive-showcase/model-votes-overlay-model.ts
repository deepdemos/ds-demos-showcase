import type { ModelProvider } from '../../model-provider';
import type { ModelVoteEntry } from '../../model-votes-data';

export type ModelVotesPhase = 'hidden' | 'expanded' | 'collapsed';

export interface ModelVotesStats {
  phase: ModelVotesPhase;
  expanded: boolean;
  count: number;
  activeSort: string | null;
}

export interface ModelVotesOverlayHandle {
  startIntro: (animated: boolean) => void;
  interruptIntro: () => void;
  setArchiveVisible: (visible: boolean, animated?: boolean) => void;
  setOpen: (open: boolean) => void;
  setPaused: (paused: boolean) => void;
  resize: () => void;
  finish: () => void;
  stats: () => ModelVotesStats;
}

export interface ModelVotesOverlayProps {
  entries: readonly ModelVoteEntry[];
  activeSortId: string | null;
  resolveProviderUrl: (provider: ModelProvider) => string;
  shouldAnimate: () => boolean;
  onSelectModel: (entry: ModelVoteEntry) => void;
}

export const MAX_VISIBLE_MODELS = 6;
export const BLOCK_FADE_FRACTION = 0.44;
export const ICON_LEAD_FRACTION = 0.06;
export const INTRO_DISSOLVE_DELAY_MS = 600;
export const INTRO_DISSOLVE_DURATION_MS = 1200;
export const AUTO_COLLAPSE_MS = 6500;
export const LEAVE_COLLAPSE_MS = 2800;
export const HOVER_OPEN_DELAY_MS = 180;

export type DissolveMode = 'none' | 'reveal' | 'hide';

export function shuffleBlockDelays(
  count: number,
  previousFirstIndex: number,
): { delays: number[]; firstIndex: number } {
  const safeCount = Math.max(1, count);
  const order = Array.from({ length: safeCount }, (_, index) => index);
  for (let index = order.length - 1; index > 0; index--) {
    const swapIndex = Math.floor(Math.random() * (index + 1));
    [order[index], order[swapIndex]] = [order[swapIndex], order[index]];
  }
  if (order.length > 1 && order[0] === previousFirstIndex) {
    [order[0], order[1]] = [order[1], order[0]];
  }
  const maxDelay = 1 - BLOCK_FADE_FRACTION;
  const delays = new Array<number>(safeCount);
  order.forEach((blockIndex, slot) => {
    delays[blockIndex] = safeCount > 1 ? (slot / (safeCount - 1)) * maxDelay : 0;
  });
  return { delays, firstIndex: order[0] };
}

export function offsetWithinContainer(
  element: HTMLElement,
  container: HTMLElement,
): { x: number; y: number } {
  let x = 0;
  let y = 0;
  let current: HTMLElement | null = element;
  while (current && current !== container) {
    x += current.offsetLeft;
    y += current.offsetTop;
    current = current.offsetParent as HTMLElement | null;
  }
  return { x, y };
}

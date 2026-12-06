import type { RectBox } from './detail-card-surface';

/**
 * Marker-yellow highlighter fill drawn directly behind ink inside the 3D warm
 * cotton-paper detail card, matching the CSS `::selection` accent.
 */
export const HIGHLIGHTER_YELLOW = 'rgba(255, 218, 42, 0.84)';

export interface SelectableTextRun {
  start: number;
  end: number;
  font: string;
  x: number;
  width: number;
}

export interface SelectableTextLine {
  text: string;
  joinAfter: '' | ' ' | '\n';
  font: string;
  x: number;
  baselineY: number;
  ascent: number;
  descent: number;
  width: number;
  scrollable: boolean;
  paragraphId: number;
  runs?: SelectableTextRun[];
}

export interface TextSelectionPoint {
  lineIndex: number;
  charIndex: number;
}

export interface DetailTextSelection {
  anchor: TextSelectionPoint;
  focus: TextSelectionPoint;
}

export type TextMeasurer = {
  font: string;
  measureText(text: string): { width: number };
};

export function compareSelectionPoints(a: TextSelectionPoint, b: TextSelectionPoint): number {
  if (a.lineIndex !== b.lineIndex) return a.lineIndex - b.lineIndex;
  return a.charIndex - b.charIndex;
}

export function selectionPointsEqual(
  a: TextSelectionPoint | null | undefined,
  b: TextSelectionPoint | null | undefined,
): boolean {
  if (!a || !b) return a === b;
  return a.lineIndex === b.lineIndex && a.charIndex === b.charIndex;
}

function clampSelectionPoint(
  point: TextSelectionPoint,
  lines: readonly SelectableTextLine[],
): TextSelectionPoint {
  const maxLine = lines.length - 1;
  const lineIndex = Math.max(0, Math.min(maxLine, Math.trunc(point.lineIndex)));
  const maxChar = lines[lineIndex]?.text.length ?? 0;
  const charIndex = Math.max(0, Math.min(maxChar, Math.trunc(point.charIndex)));
  return { lineIndex, charIndex };
}

export function normalizeTextSelection(
  sel: DetailTextSelection | null | undefined,
  lines: readonly SelectableTextLine[],
): { start: TextSelectionPoint; end: TextSelectionPoint } | null {
  if (!sel || !lines.length) return null;
  const a = clampSelectionPoint(sel.anchor, lines);
  const b = clampSelectionPoint(sel.focus, lines);
  const cmp = compareSelectionPoints(a, b);
  if (cmp === 0) return null;
  return cmp < 0 ? { start: a, end: b } : { start: b, end: a };
}

export function hasNonEmptySelection(
  sel: DetailTextSelection | null | undefined,
  lines: readonly SelectableTextLine[],
): boolean {
  return normalizeTextSelection(sel, lines) !== null;
}

export function extractSelectedText(
  lines: readonly SelectableTextLine[],
  sel: DetailTextSelection | null | undefined,
): string {
  const norm = normalizeTextSelection(sel, lines);
  if (!norm) return '';
  const parts: string[] = [];
  for (let i = norm.start.lineIndex; i <= norm.end.lineIndex; i++) {
    const line = lines[i];
    const from = i === norm.start.lineIndex ? norm.start.charIndex : 0;
    const to = i === norm.end.lineIndex ? norm.end.charIndex : line.text.length;
    parts.push(line.text.slice(from, to));
    const zeroStart =
      i === norm.start.lineIndex && from === line.text.length && line.text.length > 0;
    const zeroEndNext = i === norm.end.lineIndex - 1 && norm.end.charIndex === 0;
    if (i < norm.end.lineIndex && !zeroStart && !zeroEndNext) {
      parts.push(line.joinAfter);
    }
  }
  return parts.join('');
}

export function charBoundaries(text: string): number[] {
  const boundaries = [0];
  let offset = 0;
  for (const ch of text) {
    offset += ch.length;
    boundaries.push(offset);
  }
  return boundaries;
}

export function measureLineCharX(
  ctx: TextMeasurer,
  line: SelectableTextLine,
  charIndex: number,
): number {
  const clamped = Math.max(0, Math.min(line.text.length, charIndex));
  if (!line.runs || line.runs.length === 0) {
    if (clamped === 0) return line.x;
    const savedFont = ctx.font;
    ctx.font = line.font;
    const width = ctx.measureText(line.text.slice(0, clamped)).width;
    ctx.font = savedFont;
    return line.x + width;
  }

  for (let i = 0; i < line.runs.length; i++) {
    const run = line.runs[i];
    if (clamped <= run.start) return run.x;
    if (clamped <= run.end || i === line.runs.length - 1) {
      const end = Math.min(clamped, run.end);
      if (end <= run.start) return run.x;
      if (end === run.end) return run.x + run.width;
      const savedFont = ctx.font;
      ctx.font = run.font;
      const width = ctx.measureText(line.text.slice(run.start, end)).width;
      ctx.font = savedFont;
      return run.x + width;
    }
  }
  return line.x + line.width;
}

function lineBoundsAtScroll(line: SelectableTextLine, scrollY: number) {
  const baseline = line.scrollable ? line.baselineY - scrollY : line.baselineY;
  return {
    top: baseline - line.ascent,
    bottom: baseline + line.descent,
    center: baseline - (line.ascent - line.descent) / 2,
  };
}

export function hitTestSelectionPoint(
  ctx: TextMeasurer,
  lines: readonly SelectableTextLine[],
  cx: number,
  cy: number,
  scrollY: number,
  bodyRect: RectBox,
): TextSelectionPoint | null {
  if (!lines.length) return null;

  const scrollableVisible: number[] = [];
  const scrollableAll: number[] = [];
  const topFixed: number[] = [];
  const bottomFixed: number[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.scrollable) {
      scrollableAll.push(i);
      const b = lineBoundsAtScroll(line, scrollY);
      if (b.bottom > bodyRect.y && b.top < bodyRect.y + bodyRect.h) {
        scrollableVisible.push(i);
      }
    } else if (line.baselineY < bodyRect.y) {
      topFixed.push(i);
    } else {
      bottomFixed.push(i);
    }
  }

  const bodyCandidates = scrollableVisible.length ? scrollableVisible : scrollableAll;
  let candidates: number[];
  if (cy < bodyRect.y) {
    candidates = [...topFixed];
    if (bodyCandidates.length) candidates.push(bodyCandidates[0]);
  } else if (cy > bodyRect.y + bodyRect.h) {
    candidates = [];
    if (bodyCandidates.length) {
      candidates.push(bodyCandidates[bodyCandidates.length - 1]);
    }
    candidates.push(...bottomFixed);
  } else {
    candidates = bodyCandidates.length ? bodyCandidates : [...topFixed, ...bottomFixed];
  }
  if (!candidates.length) {
    candidates = lines.map((_, idx) => idx);
  }

  let bestLine = candidates[0];
  let bestDist = Infinity;
  let bestCenterDist = Infinity;
  for (const idx of candidates) {
    const b = lineBoundsAtScroll(lines[idx], scrollY);
    const dist = cy < b.top ? b.top - cy : cy > b.bottom ? cy - b.bottom : 0;
    const centerDist = Math.abs(cy - b.center);
    if (
      dist < bestDist - 0.001 ||
      (Math.abs(dist - bestDist) <= 0.001 && centerDist < bestCenterDist)
    ) {
      bestDist = dist;
      bestCenterDist = centerDist;
      bestLine = idx;
    }
  }

  const line = lines[bestLine];
  const boundaries = charBoundaries(line.text);
  if (boundaries.length <= 1) {
    return { lineIndex: bestLine, charIndex: 0 };
  }

  const xs = boundaries.map((offset) => measureLineCharX(ctx, line, offset));
  if (cx <= xs[0]) {
    return { lineIndex: bestLine, charIndex: boundaries[0] };
  }
  const last = xs.length - 1;
  if (cx >= xs[last]) {
    return { lineIndex: bestLine, charIndex: boundaries[last] };
  }

  let low = 0;
  let high = last - 1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if (cx < xs[mid]) {
      high = mid - 1;
    } else if (cx > xs[mid + 1]) {
      low = mid + 1;
    } else {
      const pick = cx - xs[mid] <= xs[mid + 1] - cx ? mid : mid + 1;
      return { lineIndex: bestLine, charIndex: boundaries[pick] };
    }
  }
  return { lineIndex: bestLine, charIndex: boundaries[last] };
}

type WordSegment = { index: number; length: number };

function segmentLineWords(text: string): WordSegment[] {
  if (!text.length) return [];
  const SegmenterCtor = (
    Intl as unknown as {
      Segmenter?: new (
        locales?: string | string[],
        options?: { granularity?: 'word' | 'grapheme' | 'sentence' },
      ) => {
        segment(input: string): Iterable<{ segment: string; index: number }>;
      };
    }
  ).Segmenter;
  if (typeof SegmenterCtor === 'function') {
    const segmenter = new SegmenterCtor('zh', { granularity: 'word' });
    const segments: WordSegment[] = [];
    for (const part of segmenter.segment(text)) {
      if (part.segment.length > 0) {
        segments.push({ index: part.index, length: part.segment.length });
      }
    }
    if (segments.length) return segments;
  }
  const fallback: WordSegment[] = [];
  const tokenRe = /[A-Za-z0-9_.-]+|\s+|[\u4E00-\u9FFF]|[\s\S]/gu;
  for (const match of text.matchAll(tokenRe)) {
    fallback.push({ index: match.index ?? 0, length: match[0].length });
  }
  return fallback;
}

export function expandWordSelection(
  lines: readonly SelectableTextLine[],
  point: TextSelectionPoint,
): DetailTextSelection | null {
  if (!lines.length) return null;
  const clamped = clampSelectionPoint(point, lines);
  const line = lines[clamped.lineIndex];
  if (!line.text.length) return null;
  const segments = segmentLineWords(line.text);
  if (!segments.length) return null;
  const probe =
    clamped.charIndex >= line.text.length ? Math.max(0, line.text.length - 1) : clamped.charIndex;
  const hit =
    segments.find((seg) => probe >= seg.index && probe < seg.index + seg.length) ??
    segments[segments.length - 1];
  return {
    anchor: { lineIndex: clamped.lineIndex, charIndex: hit.index },
    focus: { lineIndex: clamped.lineIndex, charIndex: hit.index + hit.length },
  };
}

export function expandParagraphSelection(
  lines: readonly SelectableTextLine[],
  point: TextSelectionPoint,
): DetailTextSelection | null {
  if (!lines.length) return null;
  const clamped = clampSelectionPoint(point, lines);
  const pid = lines[clamped.lineIndex].paragraphId;
  let first = clamped.lineIndex;
  let last = clamped.lineIndex;
  while (first > 0 && lines[first - 1].paragraphId === pid) first--;
  while (last + 1 < lines.length && lines[last + 1].paragraphId === pid) last++;
  const endLen = lines[last].text.length;
  if (first === last && endLen === 0) return null;
  return {
    anchor: { lineIndex: first, charIndex: 0 },
    focus: { lineIndex: last, charIndex: endLen },
  };
}

export function selectAllSelection(
  lines: readonly SelectableTextLine[],
): DetailTextSelection | null {
  if (!lines.length) return null;
  const last = lines.length - 1;
  if (last === 0 && lines[0].text.length === 0) return null;
  return {
    anchor: { lineIndex: 0, charIndex: 0 },
    focus: { lineIndex: last, charIndex: lines[last].text.length },
  };
}

export function computeLineHighlightRect(
  ctx: TextMeasurer,
  line: SelectableTextLine,
  lineIndex: number,
  norm: { start: TextSelectionPoint; end: TextSelectionPoint },
  scrollY: number,
): { x: number; y: number; w: number; h: number } | null {
  if (lineIndex < norm.start.lineIndex || lineIndex > norm.end.lineIndex) {
    return null;
  }
  const baseline = line.scrollable ? line.baselineY - scrollY : line.baselineY;
  const y = baseline - line.ascent;
  const h = line.ascent + line.descent;
  const startChar = lineIndex === norm.start.lineIndex ? norm.start.charIndex : 0;
  const endChar = lineIndex === norm.end.lineIndex ? norm.end.charIndex : line.text.length;

  if (line.text.length === 0) {
    if (lineIndex > norm.start.lineIndex && lineIndex < norm.end.lineIndex) {
      return { x: line.x, y, w: 12, h };
    }
    return null;
  }

  if (startChar >= endChar) return null;
  const x1 = measureLineCharX(ctx, line, startChar);
  const x2 = measureLineCharX(ctx, line, endChar);
  if (x2 <= x1) return null;
  return { x: x1, y, w: x2 - x1, h };
}

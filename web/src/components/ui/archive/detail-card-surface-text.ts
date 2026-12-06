import type { ArchiveRecord } from './data-types';
import {
  STICKER_CATEGORY_GAP,
  STICKER_CATEGORY_MAX_W,
  STICKER_CATEGORY_MICRO,
  STICKER_CATEGORY_MICRO_INK,
  STICKER_CATEGORY_VALUE_INK,
  STICKER_STAMP_MICRO_FONT,
  STICKER_STAMP_VALUE_FONT,
} from './detail-card-surface-model';

/** Break opportunities: Latin/number runs stay whole so words are never split. */
const WRAP_TOKEN = /[A-Za-z0-9]+(?:[.:'’/+×·-][A-Za-z0-9]+)*|\s+|[\s\S]/gu;

export interface WrappedLineDetail {
  text: string;
  joinAfter: '' | ' ' | '\n';
  paragraphOffset: number;
}

/** Pulls trailing tokens onto the final line so a block never ends with a widow. */
function computeWidowAdjustment(
  prevLine: string,
  lastLine: string,
  c: CanvasRenderingContext2D,
  maxWidth: number,
): { prev: string; merged: string; hadSpaceBetween: boolean } | null {
  const lastText = lastLine.trim();
  if (!lastText || lastText.length > 3) return null;
  const tokens = prevLine.match(WRAP_TOKEN);
  if (!tokens || tokens.length < 2) return null;
  let moved = '';
  while (tokens.length > 1 && (moved + lastText).length <= 3) {
    moved = String(tokens.pop()) + moved;
  }
  if (!moved) return null;
  if (/[A-Za-z0-9]$/.test(moved) && /^[A-Za-z0-9]/.test(lastText)) return null;
  const rawPrev = tokens.join('');
  const hadSpaceBetween = /\s$/.test(rawPrev) || /^\s/.test(moved);
  const prev = rawPrev.trimEnd();
  const merged = (moved.trimStart() + lastText).trim();
  if (!prev || c.measureText(prev).width > maxWidth) return null;
  if (c.measureText(merged).width > maxWidth) return null;
  return { prev, merged, hadSpaceBetween };
}

function avoidWidowLine(
  lines: string[],
  start: number,
  c: CanvasRenderingContext2D,
  maxWidth: number,
) {
  if (lines.length - start < 2) return;
  const lastIdx = lines.length - 1;
  const adj = computeWidowAdjustment(lines[lastIdx - 1], lines[lastIdx], c, maxWidth);
  if (!adj) return;
  lines[lastIdx - 1] = adj.prev;
  lines[lastIdx] = adj.merged;
}

function avoidWidowLineDetailed(
  lines: WrappedLineDetail[],
  start: number,
  c: CanvasRenderingContext2D,
  maxWidth: number,
) {
  if (lines.length - start < 2) return;
  const lastIdx = lines.length - 1;
  const adj = computeWidowAdjustment(lines[lastIdx - 1].text, lines[lastIdx].text, c, maxWidth);
  if (!adj) return;
  const hadSpace = adj.hadSpaceBetween || lines[lastIdx - 1].joinAfter === ' ';
  lines[lastIdx - 1].text = adj.prev;
  lines[lastIdx - 1].joinAfter = hadSpace ? ' ' : '';
  lines[lastIdx].text = adj.merged;
}

export function wrapTextLinesDetailed(
  c: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
): WrappedLineDetail[] {
  const paragraphs = text.split(/\r?\n/);
  const lines: WrappedLineDetail[] = [];
  for (let pIdx = 0; pIdx < paragraphs.length; pIdx++) {
    const para = paragraphs[pIdx];
    const paraStart = lines.length;
    if (!para.length) {
      lines.push({ text: '', joinAfter: '\n', paragraphOffset: pIdx });
      continue;
    }
    let current = '';
    for (const token of para.match(WRAP_TOKEN) ?? []) {
      const candidate = current + token;
      if (current && c.measureText(candidate).width > maxWidth) {
        const trimmedToken = token.trimStart();
        const droppedLeadingSpace = trimmedToken.length < token.length && !/\s$/.test(current);
        lines.push({
          text: current,
          joinAfter: droppedLeadingSpace ? ' ' : '',
          paragraphOffset: pIdx,
        });
        current = trimmedToken;
      } else {
        current = candidate;
      }
      while (current && c.measureText(current).width > maxWidth) {
        const [head, tail] = splitTextToken(c, current, maxWidth, 1);
        lines.push({ text: head, joinAfter: '', paragraphOffset: pIdx });
        current = tail;
      }
    }
    if (current) {
      lines.push({ text: current, joinAfter: '\n', paragraphOffset: pIdx });
    } else if (lines.length > paraStart) {
      lines[lines.length - 1].joinAfter = '\n';
    }
    avoidWidowLineDetailed(lines, paraStart, c, maxWidth);
  }
  if (!lines.length) {
    lines.push({ text: '', joinAfter: '\n', paragraphOffset: 0 });
  }
  return lines;
}

function splitTextToken(
  c: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  minimumCodePoints = 0,
): [head: string, tail: string] {
  const characters = Array.from(text);
  let low = 0;
  let high = characters.length - 1;
  let fittingCount = 0;
  while (low <= high) {
    const middle = Math.floor((low + high) / 2);
    const candidate = characters.slice(0, middle).join('');
    if (c.measureText(candidate).width <= maxWidth) {
      fittingCount = middle;
      low = middle + 1;
    } else {
      high = middle - 1;
    }
  }
  fittingCount = Math.max(minimumCodePoints, fittingCount);
  return [characters.slice(0, fittingCount).join(''), characters.slice(fittingCount).join('')];
}

export function ellipsizeStickerLine(
  c: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
): string {
  const normalized = text.trimEnd();
  if (c.measureText(`${normalized}…`).width <= maxWidth) {
    return `${normalized}…`;
  }
  const characters = Array.from(normalized);
  let low = 0;
  let high = characters.length - 1;
  let fittingCount = 0;
  while (low <= high) {
    const middle = Math.floor((low + high) / 2);
    const candidate = `${characters.slice(0, middle).join('').trimEnd()}…`;
    if (c.measureText(candidate).width <= maxWidth) {
      fittingCount = middle;
      low = middle + 1;
    } else {
      high = middle - 1;
    }
  }
  return `${characters.slice(0, fittingCount).join('').trimEnd()}…`;
}

/** Normalizes a record category into a single-line, whitespace-collapsed run. */
export function resolveStickerCategory(record: ArchiveRecord | undefined): string {
  return (record?.category ?? '').replace(/\s+/gu, ' ').trim();
}

export interface StickerCategoryStamp {
  /** Classification name already trimmed to the row's width budget. */
  value: string;
  /** Measured width of the micro "分类" label. */
  microW: number;
}

/**
 * Measures the label's classification stamp. The category is trimmed to the
 * stamp's width budget so a long or hostile name never eats the footer row.
 * Returns null when the record carries no category, leaving the row untouched.
 */
export function measureStickerCategoryStamp(
  c: CanvasRenderingContext2D,
  category: string,
): StickerCategoryStamp | null {
  if (!category) return null;
  const savedFont = c.font;
  c.font = STICKER_STAMP_MICRO_FONT;
  const microW = c.measureText(STICKER_CATEGORY_MICRO).width;
  c.font = STICKER_STAMP_VALUE_FONT;
  let value = category;
  if (c.measureText(value).width > STICKER_CATEGORY_MAX_W) {
    value = ellipsizeStickerLine(c, value, STICKER_CATEGORY_MAX_W);
  }
  c.font = savedFont;
  return { value, microW };
}

/**
 * Paints the label's classification stamp from `leftX` on an alphabetic baseline:
 * muted micro "分类" followed by the deep amber value. Ink only — zero fill, zero
 * frame, zero accent bar, matching the label's borderless language.
 */
export function drawStickerCategoryStamp(
  c: CanvasRenderingContext2D,
  stamp: StickerCategoryStamp,
  leftX: number,
  baselineY: number,
) {
  c.save();
  c.textAlign = 'left';
  c.textBaseline = 'alphabetic';
  c.font = STICKER_STAMP_MICRO_FONT;
  c.fillStyle = STICKER_CATEGORY_MICRO_INK;
  c.fillText(STICKER_CATEGORY_MICRO, leftX, baselineY);
  c.font = STICKER_STAMP_VALUE_FONT;
  c.fillStyle = STICKER_CATEGORY_VALUE_INK;
  c.fillText(stamp.value, leftX + stamp.microW + STICKER_CATEGORY_GAP, baselineY);
  c.restore();
}

/**
 * Sticker-only two-line wrapper. Long tokens are split by measured width
 * instead of being stretched by fillText(), and an ellipsis is added only
 * when content beyond the two visible lines is discarded.
 */
export function wrapStickerTextLines(
  c: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines = 2,
): string[] {
  const paragraphs = text.trim().split(/\r?\n/);
  const lines: string[] = [];
  let truncated = false;

  outer: for (const paragraph of paragraphs) {
    if (lines.length >= maxLines) {
      truncated = true;
      break;
    }
    if (!paragraph.length) {
      lines.push('');
      continue;
    }

    const paragraphStart = lines.length;
    const tokens = paragraph.match(WRAP_TOKEN) ?? [];
    let tokenIndex = 0;
    while (tokenIndex < tokens.length) {
      if (lines.length >= maxLines) {
        truncated = true;
        break outer;
      }

      let line = '';
      while (tokenIndex < tokens.length) {
        let token = tokens[tokenIndex];
        if (!line) token = token.trimStart();
        if (!token) {
          tokenIndex += 1;
          continue;
        }

        const candidate = line + token;
        if (c.measureText(candidate).width <= maxWidth) {
          line = candidate;
          tokenIndex += 1;
          continue;
        }

        if (c.measureText(token).width > maxWidth) {
          const availableWidth = maxWidth - c.measureText(line).width;
          const [head, tail] = splitTextToken(c, token, availableWidth);
          if (head) {
            line += head;
            tokens[tokenIndex] = tail.trimStart();
            if (!tokens[tokenIndex]) tokenIndex += 1;
            break;
          }
        }
        if (line) break;

        const characters = Array.from(token);
        line = characters[0] ?? '';
        tokens[tokenIndex] = characters.slice(1).join('').trimStart();
        if (!tokens[tokenIndex]) tokenIndex += 1;
        break;
      }

      if (line) lines.push(line.trimEnd());
    }

    if (lines.length - paragraphStart === maxLines) {
      avoidWidowLine(lines, paragraphStart, c, maxWidth);
    }
  }

  if (truncated && lines.length) {
    const lastIndex = Math.min(lines.length, maxLines) - 1;
    lines[lastIndex] = ellipsizeStickerLine(c, lines[lastIndex], maxWidth);
  }
  return lines.length ? lines : [''];
}

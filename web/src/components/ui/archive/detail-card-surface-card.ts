import { resolveRecordPrompt } from './data-store';
import { formatArchiveCardStats } from './data-stats';
import type { ArchiveCardStats, ArchiveRecord } from './data-types';
import {
  HIGHLIGHTER_YELLOW,
  computeLineHighlightRect,
  normalizeTextSelection,
  type SelectableTextLine,
  type SelectableTextRun,
} from './detail-card-selection';
import {
  CARD_META_CATEGORY_MAX_W,
  CARD_META_MICRO_FONT,
  CARD_META_VALUE_FONT,
  COVER_CANVAS_H,
  COVER_CANVAS_W,
  COVER_DIE_CUT_INSET,
  COVER_INNER_RADIUS,
  COVER_OUTER_RADIUS,
  COVER_PAD,
  STICKER_CATEGORY_GAP,
  STICKER_CATEGORY_MICRO,
  STICKER_CATEGORY_MICRO_INK,
  STICKER_CATEGORY_VALUE_INK,
  inRect,
  type DetailSurfaceState,
  type PulloutCardHotspot,
  type PulloutCardLayout,
  type RectBox,
} from './detail-card-surface-model';
import { getPaperGrainCanvas, roundedRectPath } from './detail-card-surface-primitives';
import {
  ellipsizeStickerLine,
  resolveStickerCategory,
  wrapTextLinesDetailed,
  type WrappedLineDetail,
} from './detail-card-surface-text';

/**
 * Renders the warm archival cotton-paper detail card seated directly beneath
 * the lower showcase photo sticker (`COVER_CANVAS_W × COVER_CANVAS_H`).
 * Revealed when the photo sticker dissolves away via mist-etch animation.
 */
export function drawDetailUnderlayCard(
  canvas: HTMLCanvasElement,
  record: ArchiveRecord | undefined,
  stats: ArchiveCardStats | null | undefined,
  state: DetailSurfaceState,
): PulloutCardLayout {
  const c = canvas.getContext('2d', { willReadFrequently: true });
  const w = COVER_CANVAS_W;
  const h = COVER_CANVAS_H;
  const innerX = COVER_PAD;
  const innerY = COVER_PAD;
  const innerW = w - COVER_PAD * 2;
  const innerH = h - COVER_PAD * 2;
  const padX = COVER_PAD + 54;
  const headerBottomY = COVER_PAD + 90;
  const footerTopY = h - COVER_PAD - 56;
  const contentW = w - padX * 2;
  const bodyRect: RectBox = {
    x: padX,
    y: headerBottomY + 18,
    w: contentW,
    h: footerTopY - (headerBottomY + 18) - 12,
  };
  const fallback: PulloutCardLayout = {
    maxScroll: 0,
    closeRect: null,
    copyPromptRect: null,
    openSourceRect: null,
    copySelectionRect: null,
    bodyRect,
    lines: [],
    clampedScroll: 0,
  };
  if (!c) return fallback;

  c.save();
  c.setTransform(1, 0, 0, 1, 0, 0);

  // Outer warm ivory die-cut border matching paintCoverStickerCanvas pixel-for-pixel
  c.fillStyle = '#fcfaf5';
  c.fillRect(0, 0, w, h);

  const grain = getPaperGrainCanvas();
  const grainPattern = grain ? c.createPattern(grain, 'repeat') : null;
  if (grainPattern) {
    c.save();
    c.globalAlpha = 0.72;
    c.fillStyle = grainPattern;
    c.fillRect(0, 0, w, h);
    c.restore();
  }

  // Die-cut outer hairline & inner bevel catchlight aligned to the sticker mask
  const edge = COVER_DIE_CUT_INSET + 1;
  roundedRectPath(c, edge, edge, w - edge * 2, h - edge * 2, COVER_OUTER_RADIUS - 1);
  c.strokeStyle = 'rgba(88, 76, 62, 0.28)';
  c.lineWidth = 1.6;
  c.stroke();

  roundedRectPath(
    c,
    edge + 1.5,
    edge + 1.5,
    w - (edge + 1.5) * 2,
    h - (edge + 1.5) * 2,
    COVER_OUTER_RADIUS - 2.5,
  );
  c.strokeStyle = 'rgba(255, 255, 255, 0.90)';
  c.lineWidth = 1.25;
  c.stroke();

  // Inner warm cotton-paper well aligned with the photo print inner frame
  c.save();
  roundedRectPath(c, innerX, innerY, innerW, innerH, COVER_INNER_RADIUS);
  c.clip();
  c.fillStyle = '#fbf8f1';
  c.fillRect(innerX, innerY, innerW, innerH);
  if (grainPattern) {
    c.save();
    c.globalAlpha = 0.85;
    c.fillStyle = grainPattern;
    c.fillRect(innerX, innerY, innerW, innerH);
    c.restore();
  }

  // Top metadata strip (no duplicated big title — cassette header already shows it)
  c.textAlign = 'left';
  c.textBaseline = 'alphabetic';
  const metaBaselineY = COVER_PAD + 58;
  const openLabel = '打开原作品 ↗';
  // Reserve the right-hand source link before the meta run starts painting.
  c.font = '600 29px MiSans, sans-serif';
  const openReserve = record?.source ? c.measureText(openLabel).width + 44 : 0;
  const metaLimitX = w - padX - openReserve;
  const metaSep = '   ·   ';
  const metaFont = '600 27px MiSans, sans-serif';
  const metaSepInk = 'rgba(92, 78, 62, 0.45)';
  const metaInk = '#5c5246';
  interface MetaRun {
    text: string;
    font: string;
    color: string;
    x: number;
    width: number;
    gapAfter?: number;
  }
  const metaRuns: MetaRun[] = [];
  let metaX = padX;
  /**
   * Queues one whole entry (separator + its runs) only when it fully fits, so a
   * hostile or over-long field never leaves a dangling separator or a lone
   * ellipsis before the reserved source link.
   */
  const collectMetaGroup = (
    runs: Array<{ text: string; font: string; color: string; gapAfter?: number }>,
  ) => {
    let total = 0;
    const measured: MetaRun[] = [];
    for (const run of runs) {
      c.font = run.font;
      const width = c.measureText(run.text).width;
      measured.push({ ...run, x: metaX + total, width });
      total += width + (run.gapAfter ?? 0);
    }
    if (metaX + total > metaLimitX) return;
    metaRuns.push(...measured);
    metaX += total;
  };
  collectMetaGroup([{ text: record?.id || 'X-000', font: metaFont, color: metaInk }]);
  const categoryText = resolveStickerCategory(record);
  if (categoryText) {
    c.font = CARD_META_VALUE_FONT;
    const trimmedCategory =
      c.measureText(categoryText).width > CARD_META_CATEGORY_MAX_W
        ? ellipsizeStickerLine(c, categoryText, CARD_META_CATEGORY_MAX_W)
        : categoryText;
    collectMetaGroup([
      { text: metaSep, font: metaFont, color: metaSepInk },
      // Same classification stamp language as the 3D label: muted micro prefix,
      // deep amber value, zero fill and zero frame.
      {
        text: STICKER_CATEGORY_MICRO,
        font: CARD_META_MICRO_FONT,
        color: STICKER_CATEGORY_MICRO_INK,
        gapAfter: STICKER_CATEGORY_GAP,
      },
      {
        text: trimmedCategory,
        font: CARD_META_VALUE_FONT,
        color: STICKER_CATEGORY_VALUE_INK,
      },
    ]);
  }
  collectMetaGroup([
    { text: metaSep, font: metaFont, color: metaSepInk },
    { text: record?.date || '0000-00-00', font: metaFont, color: metaInk },
  ]);
  if (record?.department && record.department !== '未标注') {
    collectMetaGroup([
      { text: metaSep, font: metaFont, color: metaSepInk },
      { text: record.department, font: metaFont, color: metaInk },
    ]);
  }
  if (record?.lead) {
    collectMetaGroup([
      { text: metaSep, font: metaFont, color: metaSepInk },
      { text: `作者：${record.lead}`, font: metaFont, color: metaInk },
    ]);
  }

  // Measure body sections for exact scroll bounds, hit testing, and text selection
  const descTitleFont = '700 27px MiSans, sans-serif';
  const descBodyFont = '500 35px MiSans, sans-serif';
  const promptTitleFont = '700 27px MiSans, sans-serif';
  const promptBodyFont = '500 31px MiSans, sans-serif';
  const findingsTitleFont = '700 27px MiSans, sans-serif';
  const findingsBodyFont = '500 29px MiSans, sans-serif';
  const hostFont = '500 22px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';

  c.font = descBodyFont;
  const descText = record?.abstract?.trim() || '暂无作品简介。';
  const descLines = wrapTextLinesDetailed(c, descText, contentW);

  c.font = promptBodyFont;
  const promptText = resolveRecordPrompt(record);
  const promptLines = wrapTextLinesDetailed(c, promptText || '暂无首轮提示词。', contentW - 48);

  const findingsList = record?.findings && record.findings.length ? [...record.findings] : [];
  const statsLine = formatArchiveCardStats(stats);

  const descTitleH = 44;
  const descBodyH = descLines.length * 50;
  const gap1 = 32;
  const promptTitleH = 44;
  const promptBoxPad = 22;
  const promptBoxH = promptBoxPad * 2 + promptLines.length * 44;
  const gap2 = 34;
  const findingsTitleH = 42;
  c.font = findingsBodyFont;
  const findingsEntries: WrappedLineDetail[][] = [];
  let findingsCount = 0;
  for (const item of findingsList) {
    const wrapped = wrapTextLinesDetailed(c, `•  ${item}`, contentW);
    findingsEntries.push(wrapped);
    findingsCount += wrapped.length;
  }
  const statsWrapped = wrapTextLinesDetailed(c, `•  ${statsLine}`, contentW);
  findingsEntries.push(statsWrapped);
  findingsCount += statsWrapped.length;
  const findingsBodyH = findingsCount * 44;

  const totalContentH =
    18 +
    descTitleH +
    descBodyH +
    gap1 +
    promptTitleH +
    promptBoxH +
    gap2 +
    findingsTitleH +
    findingsBodyH +
    20;

  const maxScroll = Math.max(0, totalContentH - bodyRect.h);
  const clampedScroll = Math.max(0, Math.min(maxScroll, state.scrollY));

  let hostText = 'DEEPDEMOS ARCHIVE RECORD';
  if (record?.source) {
    try {
      hostText = new URL(record.source).hostname;
    } catch {
      hostText = record.source;
    }
  }

  // Build ordered SelectableTextLine table matching visual layout pixel-for-pixel
  const lines: SelectableTextLine[] = [];
  let paragraphSeq = 0;

  const metaSelectableRuns: SelectableTextRun[] = [];
  let metaConcat = '';
  for (const run of metaRuns) {
    const start = metaConcat.length;
    metaConcat += run.text;
    const end = metaConcat.length;
    metaSelectableRuns.push({
      start,
      end,
      font: run.font,
      x: run.x,
      width: run.width,
    });
  }
  const metaLineIdx = lines.length;
  lines.push({
    text: metaConcat,
    joinAfter: '\n',
    font: metaFont,
    x: padX,
    baselineY: metaBaselineY,
    ascent: 27,
    descent: 8,
    width: Math.max(0, metaX - padX),
    scrollable: false,
    paragraphId: paragraphSeq++,
    runs: metaSelectableRuns,
  });

  let layoutY = bodyRect.y + 34;
  const descTitleLineIdx = lines.length;
  lines.push({
    text: '描述',
    joinAfter: '\n',
    font: descTitleFont,
    x: padX,
    baselineY: layoutY,
    ascent: 27,
    descent: 8,
    width: (() => {
      c.font = descTitleFont;
      return c.measureText('描述').width;
    })(),
    scrollable: true,
    paragraphId: paragraphSeq++,
  });
  layoutY += descTitleH;

  const descParaBase = paragraphSeq;
  const descLineIndices: number[] = [];
  c.font = descBodyFont;
  for (const dl of descLines) {
    const idx = lines.length;
    descLineIndices.push(idx);
    lines.push({
      text: dl.text,
      joinAfter: dl.joinAfter,
      font: descBodyFont,
      x: padX,
      baselineY: layoutY,
      ascent: 35,
      descent: 11,
      width: c.measureText(dl.text).width,
      scrollable: true,
      paragraphId: descParaBase + dl.paragraphOffset,
    });
    layoutY += 50;
  }
  paragraphSeq = descParaBase + (descLines[descLines.length - 1]?.paragraphOffset ?? 0) + 1;
  layoutY += gap1;

  const promptTitleLineIdx = lines.length;
  lines.push({
    text: '第一轮提示词',
    joinAfter: '\n',
    font: promptTitleFont,
    x: padX,
    baselineY: layoutY,
    ascent: 27,
    descent: 8,
    width: (() => {
      c.font = promptTitleFont;
      return c.measureText('第一轮提示词').width;
    })(),
    scrollable: true,
    paragraphId: paragraphSeq++,
  });
  layoutY += promptTitleH - 12;

  const promptParaBase = paragraphSeq;
  const promptLineIndices: number[] = [];
  let promptLayoutY = layoutY + promptBoxPad + 27;
  c.font = promptBodyFont;
  for (const pl of promptLines) {
    const idx = lines.length;
    promptLineIndices.push(idx);
    lines.push({
      text: pl.text,
      joinAfter: pl.joinAfter,
      font: promptBodyFont,
      x: padX + 24,
      baselineY: promptLayoutY,
      ascent: 31,
      descent: 10,
      width: c.measureText(pl.text).width,
      scrollable: true,
      paragraphId: promptParaBase + pl.paragraphOffset,
    });
    promptLayoutY += 44;
  }
  paragraphSeq = promptParaBase + (promptLines[promptLines.length - 1]?.paragraphOffset ?? 0) + 1;
  layoutY += promptBoxH + gap2;

  const findingsTitleLineIdx = lines.length;
  lines.push({
    text: '档案记录',
    joinAfter: '\n',
    font: findingsTitleFont,
    x: padX,
    baselineY: layoutY,
    ascent: 27,
    descent: 8,
    width: (() => {
      c.font = findingsTitleFont;
      return c.measureText('档案记录').width;
    })(),
    scrollable: true,
    paragraphId: paragraphSeq++,
  });
  layoutY += findingsTitleH;

  const findingsLineIndices: number[] = [];
  c.font = findingsBodyFont;
  for (const entryLines of findingsEntries) {
    const entryParaBase = paragraphSeq;
    for (const fl of entryLines) {
      const idx = lines.length;
      findingsLineIndices.push(idx);
      lines.push({
        text: fl.text,
        joinAfter: fl.joinAfter,
        font: findingsBodyFont,
        x: padX,
        baselineY: layoutY,
        ascent: 29,
        descent: 10,
        width: c.measureText(fl.text).width,
        scrollable: true,
        paragraphId: entryParaBase + fl.paragraphOffset,
      });
      layoutY += 44;
    }
    paragraphSeq = entryParaBase + (entryLines[entryLines.length - 1]?.paragraphOffset ?? 0) + 1;
  }

  const hostLineIdx = lines.length;
  const hostBaselineY = h - COVER_PAD - 20;
  c.font = hostFont;
  lines.push({
    text: hostText,
    joinAfter: '',
    font: hostFont,
    x: padX,
    baselineY: hostBaselineY,
    ascent: 22,
    descent: 7,
    width: c.measureText(hostText).width,
    scrollable: false,
    paragraphId: paragraphSeq,
  });

  const normSelection = normalizeTextSelection(state.selection, lines);
  const paintLineHighlight = (lineIndex: number) => {
    if (!normSelection) return;
    const rect = computeLineHighlightRect(
      c,
      lines[lineIndex],
      lineIndex,
      normSelection,
      clampedScroll,
    );
    if (!rect) return;
    c.save();
    roundedRectPath(c, rect.x - 3, rect.y, rect.w + 6, rect.h, 4);
    c.fillStyle = HIGHLIGHTER_YELLOW;
    c.fill();
    c.restore();
  };

  // Paint metadata highlight then metadata ink
  paintLineHighlight(metaLineIdx);
  for (const run of metaRuns) {
    c.font = run.font;
    c.fillStyle = run.color;
    c.fillText(run.text, run.x, metaBaselineY);
  }

  let openSourceRect: RectBox | null = null;
  if (record?.source) {
    const hoverOpen = state.hovered === 'card-open-source';
    c.textAlign = 'right';
    c.fillStyle = hoverOpen ? '#171410' : '#3d352c';
    c.font = hoverOpen ? '700 29px MiSans, sans-serif' : '600 29px MiSans, sans-serif';
    const ow = c.measureText(openLabel).width;
    c.fillText(openLabel, w - padX, metaBaselineY);
    if (hoverOpen) {
      c.fillRect(w - padX - ow, COVER_PAD + 65, ow, 2.5);
    }
    openSourceRect = {
      x: w - padX - ow - 14,
      y: COVER_PAD + 24,
      w: ow + 28,
      h: 48,
    };
  }

  // Hairline divider under top metadata bar
  c.strokeStyle = 'rgba(92, 78, 62, 0.20)';
  c.lineWidth = 1.5;
  c.beginPath();
  c.moveTo(padX, headerBottomY);
  c.lineTo(w - padX, headerBottomY);
  c.stroke();

  let copyPromptRect: RectBox | null = null;

  c.save();
  c.beginPath();
  c.rect(padX - 4, bodyRect.y, contentW + 8, bodyRect.h);
  c.clip();

  let cursorY = bodyRect.y + 34 - clampedScroll;

  // Section 1: 描述
  c.textAlign = 'left';
  paintLineHighlight(descTitleLineIdx);
  c.fillStyle = '#5a4e41';
  c.font = descTitleFont;
  c.fillText('描述', padX, cursorY);
  cursorY += descTitleH;

  for (const idx of descLineIndices) {
    paintLineHighlight(idx);
    c.fillStyle = '#171410';
    c.font = descBodyFont;
    c.fillText(lines[idx].text, padX, cursorY);
    cursorY += 50;
  }
  cursorY += gap1;

  // Section 2: 第一轮提示词
  paintLineHighlight(promptTitleLineIdx);
  c.fillStyle = '#5a4e41';
  c.font = promptTitleFont;
  c.fillText('第一轮提示词', padX, cursorY);

  const hoverCardCopy = Boolean(promptText) && state.hovered === 'card-copy-prompt';
  if (promptText) {
    const cardCopyLabel = state.copied ? '已复制 ✓' : '复制提示词';
    c.textAlign = 'right';
    c.fillStyle = state.copied ? '#2f523c' : hoverCardCopy ? '#171410' : '#3d352c';
    c.font =
      hoverCardCopy || state.copied ? '700 27px MiSans, sans-serif' : '600 27px MiSans, sans-serif';
    const cwText = c.measureText(cardCopyLabel).width;
    c.fillText(cardCopyLabel, w - padX, cursorY);
    if (hoverCardCopy && !state.copied) {
      c.fillRect(w - padX - cwText, cursorY + 6, cwText, 2.5);
    }
    const buttonTop = Math.max(cursorY - 32, bodyRect.y);
    const buttonBottom = Math.min(cursorY + 12, bodyRect.y + bodyRect.h);
    if (buttonTop < buttonBottom) {
      copyPromptRect = {
        x: w - padX - cwText - 14,
        y: buttonTop,
        w: cwText + 28,
        h: buttonBottom - buttonTop,
      };
    }
  }

  cursorY += promptTitleH - 12;

  // Subtle recessed warm-paper prompt container
  c.textAlign = 'left';
  roundedRectPath(c, padX, cursorY, contentW, promptBoxH, 8);
  c.fillStyle = hoverCardCopy ? '#fffaf0' : '#f3ede1';
  c.fill();
  c.strokeStyle = hoverCardCopy ? 'rgba(23, 20, 16, 0.42)' : 'rgba(92, 78, 62, 0.22)';
  c.lineWidth = 1.6;
  c.stroke();

  let pyLine = cursorY + promptBoxPad + 27;
  for (const idx of promptLineIndices) {
    paintLineHighlight(idx);
    c.fillStyle = '#171410';
    c.font = promptBodyFont;
    c.fillText(lines[idx].text, padX + 24, pyLine);
    pyLine += 44;
  }
  cursorY += promptBoxH + gap2;

  // Section 3: 档案记录
  paintLineHighlight(findingsTitleLineIdx);
  c.fillStyle = '#5a4e41';
  c.font = findingsTitleFont;
  c.fillText('档案记录', padX, cursorY);
  cursorY += findingsTitleH;

  for (const idx of findingsLineIndices) {
    paintLineHighlight(idx);
    c.fillStyle = '#2b2823';
    c.font = findingsBodyFont;
    c.fillText(lines[idx].text, padX, cursorY);
    cursorY += 44;
  }

  c.restore();

  // Minimalist scrollbar thumb if scrollable
  if (maxScroll > 0) {
    const trackX = w - padX + 24;
    const trackH = bodyRect.h;
    const thumbH = Math.max(48, (bodyRect.h / totalContentH) * trackH);
    const thumbY = bodyRect.y + (clampedScroll / maxScroll) * (trackH - thumbH);
    c.fillStyle = 'rgba(92, 78, 62, 0.16)';
    c.fillRect(trackX, bodyRect.y, 4, trackH);
    c.fillStyle = 'rgba(43, 40, 35, 0.5)';
    c.fillRect(trackX, thumbY, 4, thumbH);
  }

  // Quiet bottom hairline & source host stamp
  c.strokeStyle = 'rgba(92, 78, 62, 0.16)';
  c.lineWidth = 1.5;
  c.beginPath();
  c.moveTo(padX, footerTopY);
  c.lineTo(w - padX, footerTopY);
  c.stroke();

  c.textAlign = 'left';
  paintLineHighlight(hostLineIdx);
  c.fillStyle = 'rgba(92, 82, 70, 0.78)';
  c.font = hostFont;
  c.fillText(hostText, padX, hostBaselineY);

  let copySelectionRect: RectBox | null = null;
  if (normSelection || state.selectionCopied) {
    const hoverCopySelection = state.hovered === 'card-copy-selection';
    const selectionLabel = state.selectionCopied ? '已复制 ✓' : '复制选中  Ctrl+C';
    c.textAlign = 'right';
    c.fillStyle = state.selectionCopied ? '#2f523c' : hoverCopySelection ? '#171410' : '#3d352c';
    c.font =
      hoverCopySelection || state.selectionCopied
        ? '700 24px MiSans, sans-serif'
        : '600 24px MiSans, sans-serif';
    const sw = c.measureText(selectionLabel).width;
    c.fillText(selectionLabel, w - padX, hostBaselineY);
    if (hoverCopySelection && !state.selectionCopied) {
      c.fillRect(w - padX - sw, hostBaselineY + 6, sw, 2.5);
    }
    copySelectionRect = {
      x: w - padX - sw - 14,
      y: footerTopY + 4,
      w: sw + 28,
      h: h - COVER_PAD - footerTopY - 4,
    };
  }
  c.restore();

  // Hairline ink-well border matching photo print inner frame
  roundedRectPath(c, innerX, innerY, innerW, innerH, COVER_INNER_RADIUS);
  c.strokeStyle = 'rgba(82, 68, 52, 0.22)';
  c.lineWidth = 1.5;
  c.stroke();

  // Smooth anti-aliased rounded die-cut silhouette mask matching photo print
  c.save();
  c.globalCompositeOperation = 'destination-in';
  roundedRectPath(
    c,
    COVER_DIE_CUT_INSET,
    COVER_DIE_CUT_INSET,
    w - COVER_DIE_CUT_INSET * 2,
    h - COVER_DIE_CUT_INSET * 2,
    COVER_OUTER_RADIUS,
  );
  c.fillStyle = '#000000';
  c.fill();
  c.restore();

  c.restore();
  return {
    maxScroll,
    closeRect: null,
    copyPromptRect,
    openSourceRect,
    copySelectionRect,
    bodyRect,
    lines,
    clampedScroll,
  };
}

export function hitTestDetailUnderlayCard(
  cx: number,
  cy: number,
  layout: PulloutCardLayout,
): PulloutCardHotspot | null {
  if (
    cx < COVER_DIE_CUT_INSET ||
    cx > COVER_CANVAS_W - COVER_DIE_CUT_INSET ||
    cy < COVER_DIE_CUT_INSET ||
    cy > COVER_CANVAS_H - COVER_DIE_CUT_INSET
  ) {
    return null;
  }
  if (inRect(cx, cy, layout.copyPromptRect)) return 'card-copy-prompt';
  if (inRect(cx, cy, layout.openSourceRect, 6)) return 'card-open-source';
  if (inRect(cx, cy, layout.copySelectionRect)) return 'card-copy-selection';
  if (
    cx >= COVER_PAD &&
    cx <= COVER_CANVAS_W - COVER_PAD &&
    cy >= COVER_PAD &&
    cy <= COVER_CANVAS_H - COVER_PAD
  ) {
    return 'card-body';
  }
  return null;
}

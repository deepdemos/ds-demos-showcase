import { describe, expect, it } from 'vitest';
import {
  COVER_DIE_CUT_INSET,
  STICKER_COPY_BTN_RECT,
  hitTestCoverFace,
  hitTestDetailFace,
  hitTestStickerFace,
} from './detail-card-surface';

describe('detail card surface hit testing', () => {
  it('keeps stat hit targets above the cover target', () => {
    const rating = { x: 100, y: 100, w: 40, h: 30 };

    expect(hitTestCoverFace(120, 110, { rating })).toBe('rating');
    expect(hitTestCoverFace(500, 500, { rating })).toBe('cover');
    expect(hitTestCoverFace(0, 0, { rating })).toBeNull();
  });

  it('only exposes the sticker copy target when a prompt exists', () => {
    const x = STICKER_COPY_BTN_RECT.x + 2;
    const y = STICKER_COPY_BTN_RECT.y + 2;

    expect(hitTestStickerFace(x, y, true)).toBe('copy-prompt');
    expect(hitTestStickerFace(x, y, false)).toBe('note');
  });

  it('keeps the detail toggle inset unchanged', () => {
    expect(hitTestDetailFace(1760, 330)).toBe('toggle-detail');
    expect(COVER_DIE_CUT_INSET).toBe(3);
  });
});

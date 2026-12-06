import { describe, expect, it } from 'vitest';
import { paintShowcaseStats } from './scene-card-painting';

function createCanvasMock() {
  const texts: string[] = [];
  const context = {
    font: '',
    textAlign: 'start',
    textBaseline: 'alphabetic',
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 0,
    lineJoin: 'miter',
    shadowColor: '',
    shadowBlur: 0,
    shadowOffsetY: 0,
    measureText(text: string) {
      return { width: text.length * 12 } as TextMetrics;
    },
    fillText(text: string) {
      texts.push(text);
    },
    strokeText() {},
    save() {},
    restore() {},
    beginPath() {},
    moveTo() {},
    lineTo() {},
    stroke() {},
    closePath() {},
  } as unknown as CanvasRenderingContext2D;

  return { context, texts };
}

describe('paintShowcaseStats', () => {
  it('draws explicit unknown labels when stats are absent', () => {
    const { context, texts } = createCanvasMock();

    paintShowcaseStats(context, undefined, undefined, 0, 1000, 40, 90, false);

    expect(texts).toEqual(['评分未加载', '—', '—']);
  });

  it('preserves a real zero and distinguishes the missing count', () => {
    const { context, texts } = createCanvasMock();

    paintShowcaseStats(context, { sample: 'n=4', downloads: 0 }, undefined, 0, 1000, 40, 90, false);

    expect(texts).toEqual(['n=4', '0', '—']);
  });

  it('draws the merged override value without replacing other record stats', () => {
    const { context, texts } = createCanvasMock();

    paintShowcaseStats(
      context,
      { sample: 'n=2', downloads: 3, comments: 4 },
      { downloads: 0 },
      0,
      1000,
      40,
      90,
      false,
    );

    expect(texts).toEqual(['n=2', '0', '4']);
  });
});

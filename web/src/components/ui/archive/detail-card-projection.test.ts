import { describe, expect, it } from 'vitest';
import {
  DETAIL_DOM_HEIGHT,
  DETAIL_DOM_WIDTH,
  computeQuadHomographyMatrix3d,
  type ProjectedCorner2D,
} from './detail-card-projection';

function applyMatrix3d(matrix3d: string, x: number, y: number): ProjectedCorner2D {
  const nums = matrix3d
    .replace(/^matrix3d\(/, '')
    .replace(/\)$/, '')
    .split(',')
    .map((v) => Number(v.trim()));
  // 列主序 4x4 矩阵
  const outX = nums[0] * x + nums[4] * y + nums[12];
  const outY = nums[1] * x + nums[5] * y + nums[13];
  const outW = nums[3] * x + nums[7] * y + nums[15];
  return { x: outX / outW, y: outY / outW };
}

describe('computeQuadHomographyMatrix3d', () => {
  it('maps all four rectangle corners onto a tilted perspective quad accurately', () => {
    const tl = { x: 210.4, y: 148.2 };
    const tr = { x: 1020.8, y: 118.6 };
    const bl = { x: 224.2, y: 632.5 };
    const br = { x: 1044.6, y: 678.9 };

    const matrix = computeQuadHomographyMatrix3d(
      DETAIL_DOM_WIDTH,
      DETAIL_DOM_HEIGHT,
      tl,
      tr,
      bl,
      br,
    );
    expect(matrix).not.toBeNull();

    const pTL = applyMatrix3d(matrix!, 0, 0);
    const pTR = applyMatrix3d(matrix!, DETAIL_DOM_WIDTH, 0);
    const pBL = applyMatrix3d(matrix!, 0, DETAIL_DOM_HEIGHT);
    const pBR = applyMatrix3d(matrix!, DETAIL_DOM_WIDTH, DETAIL_DOM_HEIGHT);

    expect(pTL.x).toBeCloseTo(tl.x, 2);
    expect(pTL.y).toBeCloseTo(tl.y, 2);
    expect(pTR.x).toBeCloseTo(tr.x, 2);
    expect(pTR.y).toBeCloseTo(tr.y, 2);
    expect(pBL.x).toBeCloseTo(bl.x, 2);
    expect(pBL.y).toBeCloseTo(bl.y, 2);
    expect(pBR.x).toBeCloseTo(br.x, 2);
    expect(pBR.y).toBeCloseTo(br.y, 2);
  });

  it('rejects back-facing or degenerate quads', () => {
    // 左右翻转（背面朝向）
    expect(
      computeQuadHomographyMatrix3d(
        DETAIL_DOM_WIDTH,
        DETAIL_DOM_HEIGHT,
        { x: 900, y: 100 },
        { x: 100, y: 100 },
        { x: 900, y: 500 },
        { x: 100, y: 500 },
      ),
    ).toBeNull();

    // 退化共线四点
    expect(
      computeQuadHomographyMatrix3d(
        DETAIL_DOM_WIDTH,
        DETAIL_DOM_HEIGHT,
        { x: 100, y: 100 },
        { x: 200, y: 100 },
        { x: 100, y: 100 },
        { x: 200, y: 100 },
      ),
    ).toBeNull();
  });

  it('rejects non-finite source dimensions', () => {
    const tl = { x: 0, y: 0 };
    const tr = { x: 100, y: 0 };
    const bl = { x: 0, y: 100 };
    const br = { x: 100, y: 100 };

    for (const dimension of [NaN, Infinity]) {
      expect(computeQuadHomographyMatrix3d(dimension, 291, tl, tr, bl, br)).toBeNull();
      expect(computeQuadHomographyMatrix3d(560, dimension, tl, tr, bl, br)).toBeNull();
    }
  });

  it('rejects or accurately maps extreme finite dimensions', () => {
    const tl = { x: 0, y: 0 };
    const tr = { x: 100, y: 0 };
    const bl = { x: 0, y: 100 };
    const br = { x: 100, y: 100 };
    const narrow = 100 / 1e30;
    const matrix = computeQuadHomographyMatrix3d(narrow, 291, tl, tr, bl, br);
    expect(matrix).not.toBeNull();
    expect(applyMatrix3d(matrix!, 0, 0)).toEqual(tl);
    expect(applyMatrix3d(matrix!, narrow, 0).x).toBeCloseTo(tr.x);
    expect(applyMatrix3d(matrix!, 0, 291).y).toBeCloseTo(bl.y);
    const corner = applyMatrix3d(matrix!, narrow, 291);
    expect(corner.x).toBeCloseTo(br.x);
    expect(corner.y).toBeCloseTo(br.y);
    expect(computeQuadHomographyMatrix3d(Number.MIN_VALUE, 291, tl, tr, bl, br)).toBeNull();
  });
});

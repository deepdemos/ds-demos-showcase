import { describe, expect, it } from 'vitest';
import { formatArchiveCardStats, resolveArchiveCardStats } from './data-stats.ts';

describe('archive card stats', () => {
  it('uses explicit unknown labels when stats are absent', () => {
    expect(resolveArchiveCardStats(undefined)).toEqual({
      sample: '评分未加载',
      downloads: '—',
      comments: '—',
    });
  });

  it('preserves real zero values', () => {
    expect(
      resolveArchiveCardStats({
        sample: 'n=1',
        downloads: 0,
        comments: 0,
      }),
    ).toEqual({
      sample: 'n=1',
      downloads: '0',
      comments: '0',
    });
  });

  it('formats a complete stats line without inventing missing counts', () => {
    const line = formatArchiveCardStats({ downloads: 7 });

    expect(line).toContain('评分未加载');
    expect(line).not.toContain('评分 评分未加载');
    expect(line).toContain('下载 7');
    expect(line).toContain('评论 —');
  });
});

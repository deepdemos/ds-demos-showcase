import { describe, expect, test, vi } from 'vitest';
import { getDemo, type DemoDetail } from '@/api';
import { demoDetailOptions, fetchDemoDetail } from './demo-detail-query';

vi.mock('@/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api')>();
  return { ...actual, getDemo: vi.fn() };
});

const demo = { slug: 'orbital-study', title: '轨道习作' } as unknown as DemoDetail;

describe('fetchDemoDetail', () => {
  test('200 返回作品', async () => {
    vi.mocked(getDemo).mockResolvedValue({ status: 200, data: demo } as never);
    await expect(fetchDemoDetail('orbital-study')).resolves.toEqual({ kind: 'ok', demo });
  });

  test('404 不抛错，交给页面渲染「作品不存在」', async () => {
    vi.mocked(getDemo).mockResolvedValue({ status: 404 } as never);
    await expect(fetchDemoDetail('missing')).resolves.toEqual({ kind: 'missing' });
  });

  test('其余状态码才是加载失败，错误里带上状态码', async () => {
    vi.mocked(getDemo).mockResolvedValue({ status: 503 } as never);
    await expect(fetchDemoDetail('orbital-study')).rejects.toThrow('HTTP 503');
  });
});

describe('demoDetailOptions', () => {
  test('详情页与点卡前的预取共用同一个键，空 slug 不发请求', () => {
    const options = demoDetailOptions('orbital-study');
    expect(options.queryKey).toEqual(['demo', 'orbital-study']);
    expect(options.enabled).toBe(true);
    expect(demoDetailOptions('').enabled).toBe(false);
  });
});

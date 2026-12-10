import { describe, expect, test } from 'vitest';
import type { ClassificationRef, DemoDetail, DemoSummary } from '@/api';
import {
  buildExploreArchiveDataset,
  primaryCategory,
  selectPrimaryClassification,
} from './archive-adapter';

function summary(slug: string, classifications: ClassificationRef[] = []): DemoSummary {
  return {
    slug,
    title: `作品 ${slug}`,
    coverUrl: `/covers/${slug}.png`,
    createdAt: '2026-12-02T08:30:00Z',
    classifications,
    lifecycleState: 'published',
    matchedIn: 'title',
  };
}

function detail(slug: string): DemoDetail {
  return {
    ...summary(slug),
    description: `简介 ${slug}`,
    updatedAt: '2026-12-02T09:00:00Z',
    demoType: 'web',
    canEdit: false,
    downloadable: true,
    lifecycleActions: {} as DemoDetail['lifecycleActions'],
    viewCount: 21,
    downloadCount: 8,
    rating: { average: 4.5, count: 2 },
    author: { username: 'example-author', displayName: '示例作者' },
    publishedAt: '2026-12-02T10:00:00Z',
    models: [{ name: '示例模型甲' }, { name: '示例模型乙' }] as DemoDetail['models'],
    moderationState: 'approved',
  };
}

describe('explore archive adapter', () => {
  test('按 genre、technique、subject 顺序稳定选择主分类', () => {
    const classifications = [
      { dimension: 'subject', slug: 'scene', label: '场景' },
      { dimension: 'technique', slug: 'render', label: '渲染' },
      { dimension: 'genre', slug: 'game', label: '小游戏' },
    ] as ClassificationRef[];

    expect(selectPrimaryClassification(classifications)?.label).toBe('小游戏');
    expect(primaryCategory(summary('ordered', classifications))).toBe('小游戏');
    expect(primaryCategory(summary('empty'))).toBe('未分类');
  });

  test('用公开摘要绘卡、去重分类并生成绝对同源详情地址', () => {
    const first = summary('alpha', [
      { dimension: 'genre', slug: 'game', label: '小游戏' },
      { dimension: 'technique', slug: 'render', label: '渲染' },
    ] as ClassificationRef[]);
    const second = summary('beta', [
      { dimension: 'subject', slug: 'scene', label: '场景' },
    ] as ClassificationRef[]);

    const dataset = buildExploreArchiveDataset(
      [first, first, second],
      [],
      'https://deepdemos.example.test',
    );

    expect(dataset.records).toHaveLength(2);
    expect(dataset.columns).toEqual(['小游戏', '场景']);
    expect(dataset.categories).toEqual(['小游戏', '场景']);
    expect(dataset.records[0]).toMatchObject({
      id: 'alpha',
      title: '作品 alpha',
      category: '小游戏',
      en: '模型信息未加载',
      lead: '作者信息未加载',
      abstract: '作品简介未加载',
      prompt: null,
      source: 'https://deepdemos.example.test/demos/alpha',
      cover: '/covers/alpha.png',
    });
    expect(dataset.records[0].stats).toBeUndefined();
  });

  test('详情只补齐当前 slug，空模型明确为未声明模型', () => {
    const emptyModelDetail = {
      ...detail('alpha'),
      models: [],
    };

    const dataset = buildExploreArchiveDataset(
      [summary('alpha'), summary('beta')],
      [emptyModelDetail],
      'https://deepdemos.example.test',
    );

    expect(dataset.records[0]).toMatchObject({
      en: '未声明模型',
      lead: '示例作者',
      abstract: '简介 alpha',
      source: 'https://deepdemos.example.test/demos/alpha',
      stats: {
        sample: '4.5/5 · n=2',
        downloads: 8,
      },
    });
    expect(dataset.records[0].prompt).toBeNull();
    expect(dataset.records[0].stats?.comments).toBeUndefined();
    expect(dataset.records[1]).toMatchObject({
      en: '模型信息未加载',
      lead: '作者信息未加载',
      abstract: '作品简介未加载',
    });
  });

  test('详情已加载但作者名均为空时，不再显示作者信息未加载占位', () => {
    const anonymousAuthorDetail: DemoDetail = {
      ...detail('alpha'),
      author: { username: ' ', displayName: '' },
    };

    const dataset = buildExploreArchiveDataset(
      [summary('alpha')],
      [anonymousAuthorDetail],
      'https://deepdemos.example.test',
    );

    expect(dataset.records[0].lead).toBe('');
  });
});

import { render } from '@testing-library/react';
import { useRef, useState } from 'react';
import { describe, expect, test, vi } from 'vitest';
import { createArchiveStore, type ArchiveRecordInput, type ArchiveStore } from '../../data';
import type { ArchiveScene } from '../../scene';
import type { ArchiveTitleOverlayHandle } from './ArchiveTitleOverlay';
import type { StartupPhase } from './ArchiveStartupOverlay';
import type { ShowcaseMode } from './types';
import { useShowcaseDatasetSync } from './use-showcase-dataset-sync';

function makeSummaryRecord(slug: string, category = '未分类'): ArchiveRecordInput {
  return {
    id: slug,
    title: `作品 ${slug}`,
    en: '模型信息未加载',
    department: category,
    category,
    date: '2026-08-19',
    lead: '作者信息未加载',
    clearance: '公开',
    abstract: '作品简介未加载',
    prompt: null,
    findings: ['当前展示公开作品摘要；详情元数据尚未加载。'],
    source: `http://localhost:5173/demos/${slug}`,
    cover: null,
    stats: undefined,
  };
}

function makeHydratedRecord(slug: string, category = '未分类'): ArchiveRecordInput {
  return {
    ...makeSummaryRecord(slug, category),
    en: '未声明模型',
    lead: `作者 ${slug}`,
    abstract: `简介 ${slug}`,
    findings: ['作品类型：web', '浏览：12 次'],
    stats: {
      sample: '4.5/5 · n=2',
      downloads: 3,
    },
  };
}

interface HarnessProps {
  records: ArchiveRecordInput[];
  columns: string[];
  categories: string[];
  sceneMock: {
    reloadData: ReturnType<typeof vi.fn>;
    refreshRecord: ReturnType<typeof vi.fn>;
    select: ReturnType<typeof vi.fn>;
    setDetailCardOpen: ReturnType<typeof vi.fn>;
  };
  onState?: (state: {
    store: ArchiveStore;
    hoveredCalls: unknown[];
    selectedCalls: unknown[];
  }) => void;
}

function DatasetSyncHarness({ records, columns, categories, sceneMock, onState }: HarnessProps) {
  const storeRef = useRef<ArchiveStore>(createArchiveStore());
  const sceneRef = useRef<ArchiveScene | null>(sceneMock as unknown as ArchiveScene);
  const titleOverlayRef = useRef<ArchiveTitleOverlayHandle | null>(null);
  const activeModeRef = useRef<ShowcaseMode>('archive');
  const startedRef = useRef(true);
  const readyRef = useRef(true);
  const selectedIndexRef = useRef(0);
  const selectedIdRef = useRef('');
  const selectedIdStableRef = useRef(false);
  const columnMemoryRef = useRef<number[]>([]);
  const cardPhotoOverridesRef = useRef(new Map<number, string | null>());
  const controlledSelectedIdRef = useRef<string | undefined>(records[0]?.id);
  controlledSelectedIdRef.current = records[0]?.id;
  const controlledDetailOpenRef = useRef<boolean | undefined>(undefined);
  const exposeWindowDebugApiRef = useRef(false);
  const suppressDetailCallbackRef = useRef(false);
  const hoveredCallsRef = useRef<unknown[]>([]);
  const selectedCallsRef = useRef<unknown[]>([]);

  const [storeRevision, setStoreRevision] = useState(0);
  const [, setCardPhotoOverrideSeq] = useState(0);
  const [, setDetailCardOpen] = useState(false);
  const [, setModalClosing] = useState(false);
  const [, setModalOpen] = useState(false);
  const [, setReady] = useState(true);
  const [, setSearchFilter] = useState('全部作品');
  const [, setStarted] = useState(true);
  const [, setStartupError] = useState<unknown>(undefined);
  const [, setStartupFading] = useState(false);
  const [, setStartupOverlayVisible] = useState(false);
  const [, setStartupPhase] = useState<StartupPhase>('started');

  const setHoveredIndex = vi.fn((value: unknown) => {
    hoveredCallsRef.current.push(value);
  });
  const setSelectedIndex = vi.fn((value: unknown) => {
    selectedCallsRef.current.push(value);
  });

  useShowcaseDatasetSync({
    rawRecords: records,
    columns,
    rawCategories: categories,
    defaultSelectedIndex: 0,
    modelVotes: [],
    controlledSelectedId: records[0]?.id,
    activeMode: 'archive',
    ready: true,
    started: true,
    storeRevision,
    storeRef,
    sceneRef,
    titleOverlayRef,
    activeModeRef,
    startedRef,
    readyRef,
    selectedIndexRef,
    selectedIdRef,
    selectedIdStableRef,
    columnMemoryRef,
    cardPhotoOverridesRef,
    controlledSelectedIdRef,
    controlledDetailOpenRef,
    exposeWindowDebugApiRef,
    suppressDetailCallbackRef,
    motionActive: () => true,
    dispatchDataChange: () => {},
    setters: {
      setCardPhotoOverrideSeq,
      setDetailCardOpen,
      setHoveredIndex,
      setModalClosing,
      setModalOpen,
      setReady,
      setSearchFilter,
      setSelectedIndex,
      setStarted,
      setStartupError,
      setStartupFading,
      setStartupOverlayVisible,
      setStartupPhase,
      setStoreRevision,
    },
  });

  onState?.({
    store: storeRef.current,
    hoveredCalls: hoveredCallsRef.current,
    selectedCalls: selectedCallsRef.current,
  });

  return null;
}

describe('useShowcaseDatasetSync', () => {
  test('单条详情 hydrate 时只原地 refreshRecord，不触发 reloadData 也不清空悬停/选中', () => {
    const sceneMock = {
      reloadData: vi.fn(),
      refreshRecord: vi.fn(),
      select: vi.fn(),
      setDetailCardOpen: vi.fn(),
    };
    let latestState:
      | {
          store: ArchiveStore;
          hoveredCalls: unknown[];
          selectedCalls: unknown[];
        }
      | undefined;

    const initialRecords = [makeSummaryRecord('alpha'), makeSummaryRecord('beta')];
    const { rerender } = render(
      <DatasetSyncHarness
        records={initialRecords}
        columns={['未分类']}
        categories={['未分类']}
        sceneMock={sceneMock}
        onState={(state) => {
          latestState = state;
        }}
      />,
    );

    expect(sceneMock.reloadData).toHaveBeenCalledTimes(1);
    const hoveredAfterMount = latestState!.hoveredCalls.length;
    const selectedAfterMount = latestState!.selectedCalls.length;
    sceneMock.reloadData.mockClear();
    sceneMock.refreshRecord.mockClear();

    const hydratedRecords = [makeSummaryRecord('alpha'), makeHydratedRecord('beta')];
    rerender(
      <DatasetSyncHarness
        records={hydratedRecords}
        columns={['未分类']}
        categories={['未分类']}
        sceneMock={sceneMock}
        onState={(state) => {
          latestState = state;
        }}
      />,
    );

    expect(sceneMock.reloadData).not.toHaveBeenCalled();
    expect(sceneMock.refreshRecord).toHaveBeenCalledTimes(1);
    expect(sceneMock.refreshRecord).toHaveBeenCalledWith(1, {
      coverChanged: false,
      statsChanged: true,
    });
    expect(latestState!.store.records[1]).toMatchObject({
      id: 'beta',
      en: '未声明模型',
      lead: '作者 beta',
      abstract: '简介 beta',
      stats: {
        sample: '4.5/5 · n=2',
        downloads: 3,
      },
    });
    expect(latestState!.hoveredCalls.length).toBe(hoveredAfterMount);
    expect(latestState!.selectedCalls.length).toBe(selectedAfterMount);
  });

  test('已 hydrate 记录回退为摘要时原地清空 stats 并仅调用 refreshRecord', () => {
    const sceneMock = {
      reloadData: vi.fn(),
      refreshRecord: vi.fn(),
      select: vi.fn(),
      setDetailCardOpen: vi.fn(),
    };
    let latestState:
      | {
          store: ArchiveStore;
        }
      | undefined;

    const { rerender } = render(
      <DatasetSyncHarness
        records={[makeHydratedRecord('alpha'), makeSummaryRecord('beta')]}
        columns={['未分类']}
        categories={['未分类']}
        sceneMock={sceneMock}
        onState={(state) => {
          latestState = state;
        }}
      />,
    );

    sceneMock.reloadData.mockClear();
    sceneMock.refreshRecord.mockClear();

    rerender(
      <DatasetSyncHarness
        records={[makeSummaryRecord('alpha'), makeSummaryRecord('beta')]}
        columns={['未分类']}
        categories={['未分类']}
        sceneMock={sceneMock}
        onState={(state) => {
          latestState = state;
        }}
      />,
    );

    expect(sceneMock.reloadData).not.toHaveBeenCalled();
    expect(sceneMock.refreshRecord).toHaveBeenCalledTimes(1);
    expect(sceneMock.refreshRecord).toHaveBeenCalledWith(0, {
      coverChanged: false,
      statsChanged: true,
    });
    expect(latestState!.store.records[0]).toMatchObject({
      id: 'alpha',
      en: '模型信息未加载',
      lead: '作者信息未加载',
      abstract: '作品简介未加载',
    });
    expect(latestState!.store.records[0].stats).toBeUndefined();
  });

  test('引用变化但内容完全一致时不触发 reloadData 或 refreshRecord', () => {
    const sceneMock = {
      reloadData: vi.fn(),
      refreshRecord: vi.fn(),
      select: vi.fn(),
      setDetailCardOpen: vi.fn(),
    };

    const { rerender } = render(
      <DatasetSyncHarness
        records={[makeSummaryRecord('alpha'), makeSummaryRecord('beta')]}
        columns={['未分类']}
        categories={['未分类']}
        sceneMock={sceneMock}
      />,
    );

    sceneMock.reloadData.mockClear();
    sceneMock.refreshRecord.mockClear();

    rerender(
      <DatasetSyncHarness
        records={[makeSummaryRecord('alpha'), makeSummaryRecord('beta')]}
        columns={['未分类']}
        categories={['未分类']}
        sceneMock={sceneMock}
      />,
    );

    expect(sceneMock.reloadData).not.toHaveBeenCalled();
    expect(sceneMock.refreshRecord).not.toHaveBeenCalled();
  });

  test('分页或记录集合变化时走完整 reloadData', () => {
    const sceneMock = {
      reloadData: vi.fn(),
      refreshRecord: vi.fn(),
      select: vi.fn(),
      setDetailCardOpen: vi.fn(),
    };

    const { rerender } = render(
      <DatasetSyncHarness
        records={[makeSummaryRecord('alpha'), makeSummaryRecord('beta')]}
        columns={['未分类']}
        categories={['未分类']}
        sceneMock={sceneMock}
      />,
    );

    sceneMock.reloadData.mockClear();
    sceneMock.refreshRecord.mockClear();

    rerender(
      <DatasetSyncHarness
        records={[makeSummaryRecord('gamma'), makeSummaryRecord('delta')]}
        columns={['未分类']}
        categories={['未分类']}
        sceneMock={sceneMock}
      />,
    );

    expect(sceneMock.reloadData).toHaveBeenCalledTimes(1);
    expect(sceneMock.refreshRecord).not.toHaveBeenCalled();
  });
});

import { useState } from 'react';
import { ArchiveShowcase, type ArchiveFrameStats } from './archive-showcase';
import { Button } from './button';
import { CASSETTE_URL } from './archive/cassette-model';
import {
  ArchiveBrowser,
  type ArchiveBrowseRecord,
  type ArchiveBrowseSort,
} from './archive-browser';

const browseRecords: ArchiveBrowseRecord[] = Array.from({ length: 8 }, (_, index) => ({
  id: `demo-${index}`,
  title: `档案 ${8 - index}`,
  description: '使用选择按钮或方向键切换档案，Home 和 End 跳到首尾。',
  author: index === 0 ? '' : 'anonymous',
  downloads: index === 0 ? 0 : undefined,
}));

export function ArchiveBrowserDefaultDemo() {
  const [records, setRecords] = useState(browseRecords);
  const [selectedId, setSelectedId] = useState<string | null>(browseRecords[0].id);
  const [sort, setSort] = useState<ArchiveBrowseSort>('input');
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap gap-2">
        <Button onClick={() => setSort((value) => (value === 'input' ? 'title' : 'input'))}>
          {sort === 'input' ? '按标题排序' : '按输入排序'}
        </Button>
        <Button
          disabled={!selectedId}
          onClick={() => setRecords((value) => value.filter((item) => item.id !== selectedId))}
        >
          移除所选示例
        </Button>
        <Button onClick={() => setRecords(browseRecords)}>重置示例</Button>
      </div>
      <ArchiveBrowser
        records={records}
        selectedId={selectedId}
        onSelect={setSelectedId}
        sort={sort}
      />
    </div>
  );
}

export function ArchiveBrowserEmptyDemo() {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  return <ArchiveBrowser records={[]} selectedId={selectedId} onSelect={setSelectedId} />;
}

export function ArchiveBrowserFailureDemo() {
  const [selectedId, setSelectedId] = useState<string | null>(browseRecords[0].id);
  return (
    <ArchiveBrowser
      records={browseRecords.slice(0, 1)}
      selectedId={selectedId}
      onSelect={setSelectedId}
      modelUrl={`${import.meta.env.BASE_URL}archive/missing.glb`}
    />
  );
}

export function ArchiveBrowserInvalidDemo() {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  return (
    <ArchiveBrowser
      records={[browseRecords[0], browseRecords[0]]}
      selectedId={selectedId}
      onSelect={setSelectedId}
    />
  );
}

export function ArchiveShowcaseDefaultDemo() {
  const [rotation, setRotation] = useState(0);
  const [zoom, setZoom] = useState(1);
  const [stats, setStats] = useState<ArchiveFrameStats>();
  const [failed, setFailed] = useState(false);
  return (
    <div className="flex flex-col gap-2">
      <ArchiveShowcase
        title="档案详情示例"
        description="旋转和缩放卡片，检查阅读层是否贴合卡面。停止操作后，观察静止帧复用。"
        rotation={rotation}
        zoom={zoom}
        onFrameStats={setStats}
        modelUrl={failed ? `${import.meta.env.BASE_URL}archive/missing.glb` : CASSETTE_URL}
      />
      <div className="flex flex-wrap gap-2">
        <Button onClick={() => setRotation(0)}>正面</Button>
        <Button onClick={() => setRotation(-50)}>向左旋转</Button>
        <Button onClick={() => setRotation(50)}>向右旋转</Button>
        <Button onClick={() => setZoom(0.7)}>缩小</Button>
        <Button onClick={() => setZoom(1.15)}>放大</Button>
        <Button onClick={() => setFailed((value) => !value)}>
          {failed ? '重新加载模型' : '模拟模型失败'}
        </Button>
      </div>
      {stats && (
        <output>
          重绘 {stats.rendered} 帧，复用 {stats.reused} 帧
        </output>
      )}
    </div>
  );
}

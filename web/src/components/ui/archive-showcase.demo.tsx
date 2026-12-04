import { useState } from 'react';
import { ArchiveShowcase, type ArchiveFrameStats } from './archive-showcase';
import { Button } from './button';
import { CASSETTE_URL } from './archive/cassette-model';

export function ArchiveShowcaseDefaultDemo() {
  const [rotation, setRotation] = useState(0);
  const [zoom, setZoom] = useState(1);
  const [stats, setStats] = useState<ArchiveFrameStats>();
  const [failed, setFailed] = useState(false);
  return (
    <div className="flex w-full flex-col gap-2">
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

const DETAIL_BODY = [
  '这条档案在桌面端展开后，卡片会缓动到接近满幅的正面取景，正文以原生 DOM 覆盖在纸面上。',
  '正文区域可以滚动，键盘焦点会进入阅读区；按 Esc 或点击「返回」会回到摘要。',
  '收起过程中正文保持可见，直到卡片回到外部姿态，避免内容在中途跳回摘要。',
  '三维场景不可用时，阅读层退化为文档流里的普通正文，展开与返回仍然可用。',
].join('\n\n');

export function ArchiveShowcaseDetailDemo() {
  return (
    <ArchiveShowcase
      title="北岸气象档案"
      description="一九九七年的观测记录摘要。"
      author="档案整理：观测组"
      body={DETAIL_BODY}
      rotation={-16}
      zoom={1}
      initialOpen
      modelUrl={CASSETTE_URL}
    />
  );
}

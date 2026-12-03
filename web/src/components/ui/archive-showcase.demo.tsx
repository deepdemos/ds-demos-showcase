import { useState } from 'react';
import { ArchiveShowcase, type ArchiveFrameStats } from './archive-showcase';
import { Button } from './button';

export function ArchiveShowcaseDefaultDemo() {
  const [rotation, setRotation] = useState(0);
  const [zoom, setZoom] = useState(1);
  const [stats, setStats] = useState<ArchiveFrameStats>();
  return (
    <div className="flex flex-col gap-2">
      <ArchiveShowcase
        title="档案详情示例"
        description="旋转和缩放卡片，检查阅读层是否贴合卡面。停止操作后，观察静止帧复用。"
        rotation={rotation}
        zoom={zoom}
        onFrameStats={setStats}
      />
      <div className="flex flex-wrap gap-2">
        <Button onClick={() => setRotation(0)}>正面</Button>
        <Button onClick={() => setRotation(-50)}>向左旋转</Button>
        <Button onClick={() => setRotation(50)}>向右旋转</Button>
        <Button onClick={() => setZoom(0.7)}>缩小</Button>
        <Button onClick={() => setZoom(1.15)}>放大</Button>
      </div>
      {stats && (
        <output>
          重绘 {stats.rendered} 帧，复用 {stats.reused} 帧
        </output>
      )}
    </div>
  );
}

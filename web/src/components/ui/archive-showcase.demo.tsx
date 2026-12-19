import { useState } from 'react';
import {
  ArchiveShowcase,
  type ArchiveRecord,
  type ArchiveRecordInput,
  type ArchiveShowcaseProps,
} from './archive-showcase';

const EXAMPLE_RECORDS: readonly ArchiveRecordInput[] = [
  {
    id: 'example-test-archive',
    title: '档案展示示例',
    cover: import.meta.env.BASE_URL + 'archive/slide-example.svg',
    en: '示例模型甲 / 示例模型乙',
    category: '演示分类',
    department: '演示分类',
    date: '2026-12-02',
    lead: '示例作者',
    clearance: '公开',
    abstract: '用于 Dev Room 验证作品展示控件的占位内容。',
    prompt: null,
    findings: ['作品类型：web', '浏览：12 次'],
    source: 'https://example.test/demos/example-test-archive',
  },
];

function SelectableArchiveDemo({
  records,
  ...props
}: Pick<ArchiveShowcaseProps, 'reducedMotion'> & {
  records: readonly ArchiveRecordInput[];
}) {
  const [selected, setSelected] = useState('尚未选择作品');

  const selectRecord = (record: ArchiveRecord) => {
    setSelected(record.title);
  };

  return (
    <div className="flex flex-col gap-2">
      <p className="m-0 text-sm text-gray-600" aria-live="polite">
        当前选中：{selected}
      </p>
      <ArchiveShowcase
        {...props}
        records={records}
        columns={['演示分类']}
        categories={['演示分类']}
        modelVotes={null}
        onSelectRecord={selectRecord}
        containerClassName="h-[520px]"
      />
    </div>
  );
}

export function ArchiveShowcaseDefaultDemo() {
  return <SelectableArchiveDemo records={EXAMPLE_RECORDS} />;
}

export function ArchiveShowcaseEmptyDemo() {
  return <SelectableArchiveDemo records={[]} />;
}

export function ArchiveShowcaseReducedMotionDemo() {
  return <SelectableArchiveDemo records={EXAMPLE_RECORDS} reducedMotion />;
}

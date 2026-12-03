import { expect, it } from 'vitest';
import { prepareArchiveRecords } from './browse-data';

it('空作者、字面 anonymous 和真实零值分别保留语义', () => {
  const items = prepareArchiveRecords(
    [
      { id: 'a', title: '  第一份  ', author: ' ', downloads: 0 },
      { id: 'b', title: '', author: 'anonymous' },
      { id: 'c', title: '第三份', downloads: Number.NaN },
    ],
    'input',
  );
  expect(items[0]).toMatchObject({ title: '第一份', author: '未署名', downloads: 0 });
  expect(items[1]).toMatchObject({
    title: '未命名作品',
    author: 'anonymous',
    downloads: undefined,
  });
  expect(items[2].downloads).toBeUndefined();
});

it('排序不会修改输入，标题相同的记录保持输入次序', () => {
  const records = Object.freeze([
    Object.freeze({ id: 'b', title: 'B' }),
    Object.freeze({ id: 'a', title: 'A' }),
    Object.freeze({ id: 'c', title: 'A' }),
  ]);
  expect(prepareArchiveRecords(records, 'title').map((item) => item.id)).toEqual(['a', 'c', 'b']);
  expect(prepareArchiveRecords(records, 'input').map((item) => item.id)).toEqual(['b', 'a', 'c']);
});

it('拒绝空 ID 与去除空格后重复的 ID，空集合可浏览', () => {
  expect(prepareArchiveRecords([], 'input')).toEqual([]);
  expect(() => prepareArchiveRecords([{ id: ' ', title: '空' }], 'input')).toThrow('唯一');
  expect(() =>
    prepareArchiveRecords(
      [
        { id: 'x', title: '一' },
        { id: ' x ', title: '二' },
      ],
      'input',
    ),
  ).toThrow('唯一');
});

import { fireEvent, render, screen } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { FormEvent } from 'react';
import { describe, expect, test, vi } from 'vitest';
import { ArchiveSheet } from './archive-sheet';

describe('ArchiveSheet', () => {
  test('题签是 section 的可访问名称', () => {
    render(
      <ArchiveSheet ear="档案信息">
        <p>作品类型：web</p>
      </ArchiveSheet>,
    );
    expect(screen.getByRole('region', { name: '档案信息' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: '档案信息' })).toBeInTheDocument();
  });

  test('题签右侧的索引信息与题签一起读出，可用 h3 与指定 id', () => {
    render(
      <ArchiveSheet as="h3" id="rev-heading" ear="版本历史" aside="12 版">
        <p>v12</p>
      </ArchiveSheet>,
    );
    const heading = screen.getByRole('heading', { level: 3 });
    expect(heading).toHaveAttribute('id', 'rev-heading');
    // 题签与索引信息之间是一个真空格（耳是 inline-flex，空格不占宽）：
    // 读屏念成「版本历史 12 版」，而不是连成一串「版本历史12版」
    expect(heading).toHaveTextContent(/^版本历史 12 版$/);
    expect(screen.getByRole('region', { name: '版本历史 12 版' })).toBeInTheDocument();
  });

  test('表单附页：纸就是 form，提交回调落在它身上', () => {
    const onSubmit = vi.fn((event: FormEvent<HTMLFormElement>) => event.preventDefault());
    render(
      <ArchiveSheet ear="投稿内容" bodyAs="form" onSubmit={onSubmit}>
        <button type="submit">提交</button>
      </ArchiveSheet>,
    );
    const form = screen.getByRole('region', { name: '投稿内容' }).querySelector('form');
    expect(form).not.toBeNull();
    fireEvent.submit(form as HTMLFormElement);
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });
});

describe('ArchiveSheet · M-06 贴签', () => {
  const label = () => document.querySelector('.pp-filed__ear-label') as HTMLElement;

  test('题签换字时新签落下；首次挂载与无关的重渲染不播', () => {
    const { rerender } = render(
      <ArchiveSheet ear="模型目录">
        <p>一行</p>
      </ArchiveSheet>,
    );
    expect(label().className).not.toContain('is-tagged');

    // 只是纸上的内容重渲染，题签没变
    rerender(
      <ArchiveSheet ear="模型目录">
        <p>另一行</p>
      </ArchiveSheet>,
    );
    expect(label().className).not.toContain('is-tagged');

    // 筛选生效：题签换字
    rerender(
      <ArchiveSheet ear="搜索结果">
        <p>另一行</p>
      </ArchiveSheet>,
    );
    expect(label().className).toContain('is-tagged');
    expect(label().textContent).toBe('搜索结果');

    // 落下之后不再重放
    rerender(
      <ArchiveSheet ear="搜索结果">
        <p>再一行</p>
      </ArchiveSheet>,
    );
    expect(label().className).not.toContain('is-tagged');
  });

  test('耳签不截断：放得下就一行，放不下就换行（样式表口径）', () => {
    const css = readFileSync(path.resolve(import.meta.dirname, '../styles/folder.css'), 'utf8');
    const block = (selector: string) => {
      const start = css.indexOf(selector + ' {');
      expect(start, selector).toBeGreaterThan(-1);
      return css.slice(start, css.indexOf('}', start));
    };
    expect(block('.pp-filed__ear')).toMatch(/white-space: normal/);
    expect(block('.pp-filed__ear-label')).not.toMatch(/text-overflow|overflow: hidden/);
  });
});

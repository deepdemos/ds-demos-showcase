import { createRef } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import {
  DETAIL_DOM_HEIGHT,
  DETAIL_DOM_WIDTH,
  DETAIL_OVERLAY_SUPERSAMPLE,
} from '../archive/detail-card-projection';
import { DetailCardOverlay, type DetailCardOverlayHandle } from './DetailCardOverlay';

const baseProps = {
  title: '公开档案',
  description: '摘要正文',
  body: '详情正文',
  author: '档案员',
  onOpen: vi.fn(),
  onClose: vi.fn(),
};

describe('DetailCardOverlay', () => {
  it('摘要态只显示入口，点击后交给打开回调', () => {
    const onOpen = vi.fn();
    render(<DetailCardOverlay {...baseProps} detailVisible={false} onOpen={onOpen} />);

    expect(screen.getByText('摘要正文')).toBeVisible();
    expect(screen.queryByRole('group', { name: '档案正文' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '查看详情' }));
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it('详情态聚焦正文，Esc 与返回都触发关闭', () => {
    const onClose = vi.fn();
    const { rerender } = render(
      <DetailCardOverlay {...baseProps} fallback detailVisible onClose={onClose} />,
    );

    const body = screen.getByRole('group', { name: '档案正文' });
    expect(body).toHaveTextContent('详情正文');
    expect(body).toHaveFocus();

    fireEvent.keyDown(screen.getByRole('group', { name: '档案正文' }), { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: '返回' }));
    expect(onClose).toHaveBeenCalledTimes(2);

    rerender(<DetailCardOverlay {...baseProps} detailVisible={false} onClose={onClose} />);
    expect(screen.queryByRole('group', { name: '档案正文' })).toBeNull();
    expect(screen.getByRole('button', { name: '查看详情' })).toHaveFocus();
  });

  it('两个详情展开时仅关闭收到 Esc 的卡片', () => {
    const first = vi.fn();
    const second = vi.fn();
    render(
      <>
        <DetailCardOverlay {...baseProps} fallback detailVisible onClose={first} />
        <DetailCardOverlay {...baseProps} fallback detailVisible onClose={second} />
      </>,
    );
    fireEvent.keyDown(screen.getAllByRole('group')[1], { key: 'Escape' });
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });

  it('初始展开的投影层首次可见时聚焦正文', () => {
    const ref = createRef<DetailCardOverlayHandle>();
    render(<DetailCardOverlay ref={ref} {...baseProps} detailVisible />);
    const body = screen.getByRole('group');
    body.blur();
    ref.current!.applyProjection({ matrix3d: 'none', renderScale: 2, detailProgress: 1 });
    expect(body).toHaveFocus();
    body.blur();
    ref.current!.applyProjection({ matrix3d: 'none', renderScale: 2, detailProgress: 1 });
    expect(body).not.toHaveFocus();
  });

  it('把投影矩阵写到根节点，并在投影失效时清除', () => {
    const ref = createRef<DetailCardOverlayHandle>();
    const { container } = render(
      <DetailCardOverlay ref={ref} {...baseProps} detailVisible={false} />,
    );
    const root = container.querySelector('article')!;

    expect(ref.current).not.toBeNull();
    ref.current!.applyProjection({
      matrix3d: 'matrix3d(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1)',
      renderScale: DETAIL_OVERLAY_SUPERSAMPLE,
      detailProgress: 0.5,
    });
    expect(root.style.getPropertyValue('--archive-reading-transform')).toBe(
      'matrix3d(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1)',
    );
    expect(root.style.getPropertyValue('--archive-render-scale')).toBe('2');
    expect(root.style.getPropertyValue('--archive-reading-visibility')).toBe('visible');
    expect(root.style.getPropertyValue('--archive-reading-detail')).toBe('0.5');
    expect(root.style.width).toBe(`${DETAIL_DOM_WIDTH}px`);
    expect(root.style.height).toBe(`${DETAIL_DOM_HEIGHT}px`);

    ref.current!.applyProjection(null);
    for (const property of [
      '--archive-reading-transform',
      '--archive-render-scale',
      '--archive-reading-visibility',
      '--archive-reading-detail',
    ]) {
      expect(root.style.getPropertyValue(property)).toBe('');
    }
  });
});

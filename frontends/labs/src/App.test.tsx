import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { App } from './App';

describe('Labs 最小首页', () => {
  it('展示 Labs 标题与切回默认版页脚入口', () => {
    render(<App />);
    expect(screen.getByRole('heading', { name: 'DeepDemos（Labs）' })).toBeInTheDocument();
    const backLink = screen.getByRole('link', { name: '切回默认版' });
    expect(backLink).toHaveAttribute('href', '/_frontend/classic?next=/');
  });
});

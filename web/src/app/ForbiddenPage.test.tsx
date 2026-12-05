import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { expect, test } from 'vitest';
import { ForbiddenPage } from './ForbiddenPage';

test('403 是一张「无权查看」附页：说清原因，给出两条出路', () => {
  render(
    <MemoryRouter>
      <ForbiddenPage />
    </MemoryRouter>,
  );

  expect(screen.getByRole('heading', { level: 1, name: '403' })).toBeInTheDocument();
  const sheet = screen.getByRole('region', { name: '无权查看 NO.403' });
  expect(within(sheet).getByText(/持有相应管理权限的账号开放/)).toBeInTheDocument();
  expect(within(sheet).getByRole('link', { name: '回作品库' })).toHaveAttribute('href', '/demos');
  expect(within(sheet).getByRole('link', { name: '回首页' })).toHaveAttribute('href', '/');
});

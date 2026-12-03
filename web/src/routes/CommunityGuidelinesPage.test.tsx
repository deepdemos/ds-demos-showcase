import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { describe, expect, test } from 'vitest';
import { CommunityGuidelinesPage } from './CommunityGuidelinesPage';

describe('CommunityGuidelinesPage', () => {
  test('渲染规范与申诉说明', () => {
    render(
      <MemoryRouter>
        <CommunityGuidelinesPage />
      </MemoryRouter>,
    );
    expect(screen.getByRole('heading', { name: '社区规范' })).toBeInTheDocument();
    expect(screen.getByText('处置与申诉')).toBeInTheDocument();
    expect(screen.getByText(/提交一次申诉/)).toBeInTheDocument();
    // #523：这页点名的入口必须真实存在。站内反馈通道（#522）落地前指向 GitHub issues，
    // 不再承诺站内没有的「站内反馈渠道」。
    expect(screen.queryByText(/站内反馈渠道/)).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'GitHub issues' })).toHaveAttribute(
      'href',
      'https://github.com/deepdemos/ds-demos-showcase/issues',
    );
  });
});

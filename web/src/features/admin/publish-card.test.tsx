import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { PublishCard } from './publish-card';

const publishDemo = vi.hoisted(() => vi.fn());
const listAdminChannels = vi.hoisted(() => vi.fn());
const listDemoChannels = vi.hoisted(() => vi.fn());

vi.mock('@/api', () => ({ publishDemo, listAdminChannels, listDemoChannels }));

const DEFAULT_CHANNELS = {
  status: 200,
  data: {
    items: [
      { code: 'deep', name: '主站', status: 'active' },
      { code: 'astra', name: 'Astra 橱窗', status: 'active' },
    ],
  },
};

function renderCard() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/admin/reviews']}>
        <Routes>
          <Route path="/admin/reviews" element={<PublishCard slug="demo-abc" title="一个作品" />} />
          <Route path="/demos/:slug" element={<div>作品页</div>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

/** 渠道下拉是异步从主数据加载的；等默认值落到 deep 再继续。 */
async function waitForDefaultChannel() {
  await waitFor(() => expect(screen.getByLabelText('渠道')).toHaveValue('deep'));
}

beforeEach(() => {
  publishDemo.mockReset();
  listAdminChannels.mockReset();
  listAdminChannels.mockResolvedValue(DEFAULT_CHANNELS);
  listDemoChannels.mockReset();
  listDemoChannels.mockResolvedValue({ status: 200, data: { items: [] } });
});

describe('PublishCard', () => {
  test('默认按 deep / listed / zh 发布，成功后换成结果态', async () => {
    publishDemo.mockResolvedValue({ status: 200, data: {} });
    renderCard();
    await waitForDefaultChannel();

    expect(screen.getByLabelText('可见性')).toHaveValue('listed');
    expect(screen.getByLabelText('语言')).toHaveValue('zh');

    fireEvent.click(screen.getByRole('button', { name: '发布' }));

    await waitFor(() =>
      expect(publishDemo).toHaveBeenCalledWith('demo-abc', {
        channel: 'deep',
        visibility: 'listed',
        lang: 'zh',
      }),
    );
    // 发布是这条作品在这个界面上的终点，必须换成结果态并给出公开链接，
    // 否则管理员会怀疑自己到底点没点成功。
    expect(await screen.findByText(/已发布到「主站」/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '查看作品页' })).toHaveAttribute(
      'href',
      '/demos/demo-abc',
    );
  });

  test('选 astra 会把语言锁成 en——渠道规则不是用户的选择', async () => {
    renderCard();
    await waitForDefaultChannel();

    fireEvent.change(screen.getByLabelText('渠道'), { target: { value: 'astra' } });

    expect(screen.getByLabelText('语言')).toHaveValue('en');
    expect(screen.getByLabelText('语言')).toBeDisabled();
    expect(screen.getByText(/Astra 是英文橱窗/)).toBeInTheDocument();
  });

  test('astra 不收「隐藏」——这一档消失，已选的会被摆正', async () => {
    renderCard();
    await waitForDefaultChannel();

    // deep 上三档都在（主站要「隐藏」：违规作品留档但不可见）。
    expect(screen.getByRole('option', { name: '隐藏' })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('可见性'), { target: { value: 'hidden' } });
    expect(screen.getByLabelText('可见性')).toHaveValue('hidden');

    fireEvent.change(screen.getByLabelText('渠道'), { target: { value: 'astra' } });

    // 渠道规则（#508）：橱窗里「在但看不见」等价于删渠道行，后端会 400。
    // 所以这里既要把选项拿掉，也要把已经选中的值摆回一个能成立的组合。
    expect(screen.queryByRole('option', { name: '隐藏' })).not.toBeInTheDocument();
    expect(screen.getByLabelText('可见性')).toHaveValue('listed');
  });

  test('主数据新增渠道会出现在下拉里，停用渠道不可选', async () => {
    listAdminChannels.mockResolvedValue({
      status: 200,
      data: {
        items: [
          { code: 'deep', name: '主站', status: 'active' },
          { code: 'lab', name: '实验室', status: 'active' },
          { code: 'old', name: '旧渠道', status: 'deprecated' },
        ],
      },
    });
    publishDemo.mockResolvedValue({ status: 200, data: {} });
    renderCard();
    await waitForDefaultChannel();

    expect(screen.getByRole('option', { name: '实验室' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: '旧渠道' })).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('渠道'), { target: { value: 'lab' } });
    fireEvent.click(screen.getByRole('button', { name: '发布' }));

    await waitFor(() =>
      expect(publishDemo).toHaveBeenCalledWith('demo-abc', {
        channel: 'lab',
        visibility: 'listed',
        lang: 'zh',
      }),
    );
  });

  test('渠道主数据为空时说明不能发布，不发请求', async () => {
    listAdminChannels.mockResolvedValue({ status: 200, data: { items: [] } });
    renderCard();

    expect(await screen.findByText(/暂无可发布渠道/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '发布' })).not.toBeInTheDocument();
    expect(publishDemo).not.toHaveBeenCalled();
  });

  test('渠道主数据加载失败给出错误态与重试，不退回写死的渠道', async () => {
    listAdminChannels.mockResolvedValueOnce({ status: 503, data: { message: '服务暂时不可用' } });
    listAdminChannels.mockResolvedValueOnce(DEFAULT_CHANNELS);
    renderCard();

    expect(await screen.findByText('渠道读不到')).toBeInTheDocument();
    expect(screen.queryByLabelText('渠道')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /重试/ }));

    await waitFor(() => expect(screen.getByLabelText('渠道')).toHaveValue('deep'));
    expect(listAdminChannels).toHaveBeenCalledTimes(2);
  });

  test('选择后渠道被停用：后端 400 照常展示，主数据刷新后提示并改选可用渠道', async () => {
    listAdminChannels.mockResolvedValueOnce(DEFAULT_CHANNELS);
    listAdminChannels.mockResolvedValue({
      status: 200,
      data: {
        items: [
          { code: 'deep', name: '主站', status: 'active' },
          { code: 'astra', name: 'Astra 橱窗', status: 'deprecated' },
        ],
      },
    });
    publishDemo.mockResolvedValue({
      status: 400,
      data: { message: 'demo: 渠道不可用: "astra" 已停用' },
    });
    renderCard();
    await waitForDefaultChannel();

    fireEvent.change(screen.getByLabelText('渠道'), { target: { value: 'astra' } });
    fireEvent.click(screen.getByRole('button', { name: '发布' }));

    await waitFor(() =>
      expect(publishDemo).toHaveBeenCalledWith('demo-abc', {
        channel: 'astra',
        visibility: 'listed',
        lang: 'en',
      }),
    );
    expect(await screen.findByRole('alert')).toHaveTextContent('已停用');
    // 服务端保留校验；界面随后刷新主数据：旧渠道从下拉拿走，选中的退回可用渠道。
    expect(await screen.findByText(/所选渠道「Astra 橱窗」已停用/)).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'Astra 橱窗' })).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByLabelText('渠道')).toHaveValue('deep'));
  });

  test('非 2xx 要报错并带上后端 message——orval 非 2xx 不 throw', async () => {
    // 409 = 这条作品此刻不在可发布状态（例如刚被退回审核）。
    publishDemo.mockResolvedValue({ status: 409, data: { message: '作品不处于可发布状态' } });
    renderCard();
    await waitForDefaultChannel();

    fireEvent.click(screen.getByRole('button', { name: '发布' }));

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('作品不处于可发布状态');
    });
    // 失败之后不能显示成功态。
    expect(screen.queryByText(/已发布到/)).not.toBeInTheDocument();
  });
});

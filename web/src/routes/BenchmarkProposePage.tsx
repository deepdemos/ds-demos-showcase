import { useMutation } from '@tanstack/react-query';
import { useId, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import {
  submitProposal,
  type Error as ApiError,
  type ProposalSubmissionPayload,
  type ProposalSubmissionResult,
} from '@/api';
import { Page } from '@/components/layout/page';
import { Button, Input, Select, Textarea } from '@/components/ui';

const CATEGORY_OPTIONS = [
  { value: '', label: '不填写' },
  { value: 'coding', label: '编码与软件工程（coding）' },
  { value: 'math', label: '数学与推理（math）' },
  { value: 'agent', label: '工具与 agent（agent）' },
  { value: 'general', label: '通用与综合（general）' },
  { value: 'multimodal', label: '多模态（multimodal）' },
  { value: 'safety', label: '安全（safety）' },
  { value: 'other', label: '其他（other）' },
] as const;

const LOGIN_RETURN_TO = '/login?return_to=%2Fbenchmarks%2Fpropose';

type SubmitOutcome =
  | { kind: 'created'; id: number }
  | { kind: 'existing'; id: number }
  | { kind: 'unauthorized' }
  | { kind: 'error'; message: string };

function readErrorMessage(data: unknown): string | null {
  if (!data || typeof data !== 'object') return null;
  const message = (data as Partial<ApiError>).message;
  if (typeof message !== 'string') return null;
  const trimmed = message.trim();
  return trimmed === '' ? null : trimmed;
}

export function BenchmarkProposePage() {
  const categoryId = useId();

  const [name, setName] = useState('');
  const [publisher, setPublisher] = useState('');
  const [homepageUrl, setHomepageUrl] = useState('');
  const [category, setCategory] = useState('');
  const [description, setDescription] = useState('');
  const [validationError, setValidationError] = useState<string | null>(null);

  const mutation = useMutation({
    mutationFn: async (payload: ProposalSubmissionPayload): Promise<SubmitOutcome> => {
      const response = await submitProposal({
        kind: 'new_benchmark',
        payload,
      });
      const status = response.status as number;
      if (status === 202) {
        const result = response.data as ProposalSubmissionResult;
        return result.created
          ? { kind: 'created', id: result.id }
          : { kind: 'existing', id: result.id };
      }
      if (status === 401) {
        return { kind: 'unauthorized' };
      }
      const message = readErrorMessage(response.data);
      if (status === 409) {
        return { kind: 'error', message: message ?? '该基准条目已存在，请先查看基准目录。' };
      }
      if (status === 429) {
        return { kind: 'error', message: message ?? '今日提交次数已达上限，请稍后再试。' };
      }
      if (status === 400 || status === 422 || status === 503) {
        return { kind: 'error', message: message ?? '提交失败，请检查填写内容后重试。' };
      }
      return { kind: 'error', message: message ?? `提交失败（HTTP ${status}），请稍后重试。` };
    },
  });

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    const trimmedName = name.trim();
    const trimmedPublisher = publisher.trim();
    const trimmedHomepageUrl = homepageUrl.trim();
    const trimmedDescription = description.trim();

    if (trimmedName === '') {
      setValidationError('请填写基准名称');
      return;
    }
    if (trimmedHomepageUrl !== '' && !/^https?:\/\//i.test(trimmedHomepageUrl)) {
      setValidationError('官网地址只能以 http:// 或 https:// 开头');
      return;
    }

    setValidationError(null);
    mutation.mutate({
      name: trimmedName,
      ...(trimmedPublisher ? { publisher: trimmedPublisher } : {}),
      ...(trimmedHomepageUrl ? { homepage_url: trimmedHomepageUrl } : {}),
      ...(category ? { category } : {}),
      ...(trimmedDescription ? { description: trimmedDescription } : {}),
    });
  };

  const outcome = mutation.data;
  const succeeded = outcome?.kind === 'created' || outcome?.kind === 'existing';

  if (succeeded) {
    return (
      <Page title="提出基准" description="提交新条目，审核通过后进入目录。">
        <div
          className="mt-6 rounded-lg border border-green-300 bg-green-50 p-4 text-sm text-green-900"
          role="status"
        >
          <p className="m-0">
            {outcome.kind === 'created'
              ? '已提交，等待管理员审核。'
              : `这条已经在审核队列里了（提案 #${outcome.id}）。`}
          </p>
        </div>
        <p className="mt-4 text-sm">
          <Link to="/benchmarks" className="text-blue-600 underline">
            回基准目录
          </Link>
        </p>
      </Page>
    );
  }

  return (
    <Page
      title="提出基准"
      description="提交新条目，审核通过后进入目录。"
      actions={
        <Link to="/benchmarks" className="text-sm underline">
          回基准目录
        </Link>
      }
    >
      <form className="mt-6 flex flex-col gap-4" onSubmit={onSubmit}>
        <label className="flex flex-col gap-1 text-sm">
          名称
          <Input
            fullWidth
            required
            maxLength={128}
            value={name}
            onChange={(event) => {
              setName(event.target.value);
              if (validationError) setValidationError(null);
            }}
            placeholder="例如：SWE-bench Verified"
            disabled={mutation.isPending}
          />
        </label>

        <label className="flex flex-col gap-1 text-sm">
          发布方
          <Input
            fullWidth
            maxLength={64}
            value={publisher}
            onChange={(event) => setPublisher(event.target.value)}
            placeholder="例如：OpenAI / Princeton NLP（可选）"
            disabled={mutation.isPending}
          />
        </label>

        <label className="flex flex-col gap-1 text-sm">
          官网
          <Input
            fullWidth
            type="url"
            maxLength={500}
            value={homepageUrl}
            onChange={(event) => {
              setHomepageUrl(event.target.value);
              if (validationError) setValidationError(null);
            }}
            placeholder="https://example.com（可选）"
            disabled={mutation.isPending}
          />
        </label>

        <div className="flex flex-col gap-1 text-sm">
          <label htmlFor={categoryId}>方向</label>
          <Select
            id={categoryId}
            value={category}
            options={CATEGORY_OPTIONS}
            onChange={setCategory}
            ariaLabel="方向"
            disabled={mutation.isPending}
          />
        </div>

        <label className="flex flex-col gap-1 text-sm">
          简介
          <Textarea
            maxLength={2000}
            rows={4}
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            placeholder="简述该基准测什么、适用场景等（可选）"
            disabled={mutation.isPending}
          />
        </label>

        {validationError && (
          <p className="m-0 text-sm text-red-600" role="alert">
            {validationError}
          </p>
        )}

        {outcome?.kind === 'unauthorized' && (
          <p className="m-0 text-sm text-red-600" role="alert">
            请先登录后再提交。{' '}
            <Link to={LOGIN_RETURN_TO} className="underline">
              去登录
            </Link>
          </p>
        )}

        {outcome?.kind === 'error' && (
          <p className="m-0 text-sm text-red-600" role="alert">
            {outcome.message}
          </p>
        )}

        {mutation.isError && (
          <p className="m-0 text-sm text-red-600" role="alert">
            网络异常，请稍后再试
          </p>
        )}

        <div>
          <Button type="submit" primary disabled={mutation.isPending}>
            {mutation.isPending ? '提交中…' : '提交基准'}
          </Button>
        </div>
      </form>
    </Page>
  );
}

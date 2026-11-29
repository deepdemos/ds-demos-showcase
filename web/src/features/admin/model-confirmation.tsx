import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';

import {
  confirmModelCandidate,
  listModelCandidateSuggestions,
  type AdminModelRow,
  type ModelCandidateSuggestion,
  type ModelCandidateUpstreamRef,
} from '@/api';
import { Button, ErrorState, Select } from '@/components/ui';
import {
  PROFILE_COMPLETENESS_LABEL,
  profileCompleteness,
} from '@/features/models/profile-completeness';

function suggestionKey({ ref }: ModelCandidateSuggestion): string {
  return JSON.stringify([ref.source, ref.providerId, ref.externalId]);
}

function suggestionOption(item: ModelCandidateSuggestion, modelSlug: string) {
  const owner = item.ownerSlug;
  const disabled = owner !== null && owner !== modelSlug;
  const ownership = owner === null ? '' : disabled ? ` · 已由 ${owner} 认领` : ' · 当前模型已认领';
  return {
    value: suggestionKey(item),
    label: `${item.name}（${item.ref.providerId}/${item.ref.externalId}） · ${item.providerName}${item.official ? ' · 官方' : ''}${ownership}`,
    disabled,
  };
}

class ConfirmationError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

export function ModelConfirmation({
  row,
  onConfirmed,
}: {
  row: AdminModelRow;
  onConfirmed: () => void;
}) {
  const { model, specs } = row;
  const [selection, setSelection] = useState('');
  const client = useQueryClient();
  const slug = encodeURIComponent(model.slug);
  const query = useQuery({
    queryKey: ['admin', 'models', 'confirmation', model.slug],
    queryFn: async ({ signal }) => {
      const response = await listModelCandidateSuggestions(slug, { signal });
      if (response.status !== 200) throw new Error('上游建议加载失败');
      return response.data.items;
    },
    retry: false,
  });
  const items = query.data ?? [];
  const selected = items.find((item) => suggestionKey(item) === selection);
  const canLink =
    query.isSuccess &&
    selected !== undefined &&
    (selected.ownerSlug === null || selected.ownerSlug === model.slug);

  const mutation = useMutation({
    mutationFn: async (upstream: ModelCandidateUpstreamRef | null) => {
      const response = await confirmModelCandidate(slug, upstream === null ? {} : { upstream });
      if (response.status !== 204) {
        throw new ConfirmationError(response.data.message || '候选确认失败', response.status);
      }
    },
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ['admin', 'models'] });
      void client.invalidateQueries({ queryKey: ['models'] });
      onConfirmed();
    },
    onError: (error) => {
      if (error instanceof ConfirmationError && error.status === 409) void query.refetch();
    },
  });

  return (
    <section className="flex flex-col gap-2" aria-label={`确认候选模型 ${model.name}`}>
      <p>{PROFILE_COMPLETENESS_LABEL[profileCompleteness(specs)]}</p>
      {query.isPending && <p role="status">正在查询上游建议</p>}
      {query.isError && (
        <ErrorState title="上游建议加载失败" onRetry={() => void query.refetch()} />
      )}
      {query.isSuccess &&
        (items.length === 0 ? (
          <p>暂无上游建议</p>
        ) : (
          <Select
            ariaLabel="上游建议"
            placeholder="请选择上游条目"
            value={selected ? selection : ''}
            options={items.map((item) => suggestionOption(item, model.slug))}
            disabled={mutation.isPending}
            onChange={setSelection}
          />
        ))}
      <div className="flex flex-wrap gap-2">
        <Button
          disabled={mutation.isPending || !canLink}
          onClick={() => {
            if (canLink) mutation.mutate(selected.ref);
          }}
        >
          关联并确认
        </Button>
        <Button disabled={mutation.isPending} onClick={() => mutation.mutate(null)}>
          仅确认
        </Button>
      </div>
      {mutation.isPending && <p role="status">正在确认候选</p>}
      {mutation.isError && (
        <p role="alert">
          {mutation.error instanceof ConfirmationError ? mutation.error.message : '候选确认失败'}
        </p>
      )}
    </section>
  );
}

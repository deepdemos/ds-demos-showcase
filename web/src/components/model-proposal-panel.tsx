import { useId, useState, type KeyboardEvent } from 'react';
import type { UpstreamModel } from '@/api';
import { Button, Input } from '@/components/ui';
import {
  MAX_PROPOSAL_NAME_LEN,
  MAX_PROPOSAL_VENDOR_LEN,
  normalizeModelProposalName,
  type ModelProposalDraft,
} from './model-proposals';

function isImeConfirming(event: KeyboardEvent<HTMLElement>): boolean {
  // 兼顾现代浏览器 isComposing 与 Safari 旧版事件序问题（keyCode 229）。
  return event.nativeEvent.isComposing || event.keyCode === 229;
}

export type ModelProposalPanelProps = {
  trimmedQuery: string;
  debouncedQuery: string;
  upstream: {
    isPending: boolean;
    isError: boolean;
    isFetching: boolean;
    refetch: () => Promise<unknown>;
  };
  layerTwoUpstream: UpstreamModel[];
  proposals: ModelProposalDraft[];
  proposalNorms: Set<string>;
  proposalNotice: string | null;
  onClearNotice: () => void;
  onAddProposal: (draft: ModelProposalDraft) => boolean;
  onRemoveProposal: (norm: string) => void;
  disabled?: boolean;
};

/**
 * 三层模型选择器的第 ② 层（上游未收录）、第 ③ 层（纯手填）与待提交收录提案清单（#590）。
 * 拆成独立业务子组件保持 model-picker.tsx 清晰且 < 500 行；不进控件库与 Dev Room。
 */
export function ModelProposalPanel({
  trimmedQuery,
  debouncedQuery,
  upstream,
  layerTwoUpstream,
  proposals,
  proposalNorms,
  proposalNotice,
  onClearNotice,
  onAddProposal,
  onRemoveProposal,
  disabled,
}: ModelProposalPanelProps) {
  const manualNameId = useId();
  const manualVendorId = useId();
  const manualErrorId = useId();

  const [manualName, setManualName] = useState('');
  const [manualVendor, setManualVendor] = useState('');

  const submitManualProposal = () => {
    if (onAddProposal({ name: manualName, vendor: manualVendor || undefined })) {
      setManualName('');
      setManualVendor('');
    }
  };

  const handleManualKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      if (isImeConfirming(event)) return;
      submitManualProposal();
    }
  };

  return (
    <>
      {/* 第 ② 层：上游有、站内没有的条目（仅展示 slug === null） */}
      {debouncedQuery.length > 0 ? (
        <div data-layer="upstream" className="flex flex-col gap-1.5 border-t border-gray-200 pt-2">
          <span className="text-xs font-medium text-gray-700">上游目录（尚未收录）</span>
          {upstream.isPending ? (
            <span className="text-xs text-gray-500">正在搜索上游目录…</span>
          ) : upstream.isError ? (
            <div className="flex flex-wrap items-center gap-2 text-xs text-gray-500">
              <span>上游目录暂时不可用，可直接手填申请收录。</span>
              <Button
                type="button"
                inline
                onClick={() => void upstream.refetch()}
                disabled={upstream.isFetching || disabled}
              >
                {upstream.isFetching ? '重试中…' : '重试'}
              </Button>
            </div>
          ) : layerTwoUpstream.length === 0 ? (
            <span className="text-xs text-gray-500">
              上游目录没有未收录的「{debouncedQuery}」条目。
            </span>
          ) : (
            <ul className="m-0 flex list-none flex-col divide-y divide-gray-100 p-0">
              {layerTwoUpstream.map((item) => {
                const ref = `${item.providerId}/${item.externalId}`;
                const alreadyAdded = proposalNorms.has(normalizeModelProposalName(item.name));
                return (
                  <li
                    key={ref}
                    className="flex flex-wrap items-center justify-between gap-2 py-1.5"
                  >
                    <div className="min-w-0">
                      <span className="text-sm text-gray-900">{item.name}</span>
                      {item.upstreamStatus === 'deprecated' ? (
                        <span className="ml-2 text-xs text-amber-700">上游弃用</span>
                      ) : null}
                      <div className="text-xs text-gray-500">
                        {item.providerName} · {item.externalId}
                      </div>
                    </div>
                    <Button
                      type="button"
                      inline
                      disabled={disabled || alreadyAdded}
                      aria-label={
                        alreadyAdded ? `已加入提案 ${item.name}` : `申请收录 ${item.name}`
                      }
                      onClick={() =>
                        onAddProposal({
                          name: item.name,
                          vendor: item.providerName || undefined,
                          source: item.source || 'models.dev',
                          providerId: item.providerId,
                          externalId: item.externalId,
                        })
                      }
                    >
                      {alreadyAdded ? '已加入提案' : '申请收录'}
                    </Button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      ) : null}

      {/* 第 ③ 层：手填申请收录 */}
      <div data-layer="manual" className="flex flex-col gap-2 border-t border-gray-200 pt-2">
        <span className="text-xs font-medium text-gray-700">没有找到？手动申请收录新模型</span>
        {trimmedQuery !== '' ? (
          <div>
            <Button
              type="button"
              inline
              disabled={disabled || proposalNorms.has(normalizeModelProposalName(trimmedQuery))}
              onClick={() => onAddProposal({ name: trimmedQuery })}
            >
              {proposalNorms.has(normalizeModelProposalName(trimmedQuery))
                ? `「${trimmedQuery}」已在提案清单中`
                : `直接申请收录「${trimmedQuery}」`}
            </Button>
          </div>
        ) : null}
        <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
          <div className="flex flex-1 flex-col gap-1">
            <label htmlFor={manualNameId} className="text-xs text-gray-600">
              模型名称
            </label>
            <Input
              id={manualNameId}
              fullWidth
              value={manualName}
              onChange={(e) => {
                setManualName(e.target.value);
                if (proposalNotice) onClearNotice();
              }}
              onKeyDown={handleManualKeyDown}
              placeholder="例如 MyModel-7B-Preview"
              maxLength={MAX_PROPOSAL_NAME_LEN}
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              aria-invalid={proposalNotice ? true : undefined}
              aria-describedby={proposalNotice ? manualErrorId : undefined}
              disabled={disabled}
            />
          </div>
          <div className="flex flex-1 flex-col gap-1">
            <label htmlFor={manualVendorId} className="text-xs text-gray-600">
              厂商（可选）
            </label>
            <Input
              id={manualVendorId}
              fullWidth
              value={manualVendor}
              onChange={(e) => {
                setManualVendor(e.target.value);
                if (proposalNotice) onClearNotice();
              }}
              onKeyDown={handleManualKeyDown}
              placeholder="例如 DeepSeek"
              maxLength={MAX_PROPOSAL_VENDOR_LEN}
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              disabled={disabled}
            />
          </div>
          <Button type="button" onClick={submitManualProposal} disabled={disabled}>
            加入收录提案
          </Button>
        </div>
        {proposalNotice ? (
          <p id={manualErrorId} role="alert" className="m-0 text-xs text-red-600">
            {proposalNotice}
          </p>
        ) : null}
      </div>

      {proposals.length > 0 ? (
        <div
          data-section="queued-proposals"
          className="flex flex-col gap-1.5 border-t border-gray-200 pt-2"
        >
          <span className="text-xs font-medium text-gray-700">
            待随作品提交的收录提案（{proposals.length}）
          </span>
          <ul className="m-0 flex list-none flex-col gap-1 p-0 text-xs">
            {proposals.map((item) => {
              const norm = normalizeModelProposalName(item.name);
              return (
                <li key={norm} className="flex flex-wrap items-center justify-between gap-2">
                  <span>
                    {item.name}
                    {item.vendor ? `（${item.vendor}）` : ''} ·{' '}
                    {item.providerId && item.externalId
                      ? `上游目录 ${item.providerId}/${item.externalId}`
                      : '手动填写'}
                  </span>
                  <Button
                    type="button"
                    inline
                    disabled={disabled}
                    aria-label={`移除 ${item.name}`}
                    onClick={() => onRemoveProposal(norm)}
                  >
                    移除
                  </Button>
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}
    </>
  );
}

import { useCallback, useEffect, useState } from 'react';
import { ArchiveSheet } from '@/components/archive-sheet';
import { Button, ErrorState, Skeleton } from '@/components/ui';
import {
  listDemoRevisions,
  restoreDemoRevision,
  type DemoRevision,
  type Error as ApiError,
} from '@/api';
import styles from '@/routes/detail-pages.module.css';

const SOURCE_LABEL: Record<string, string> = {
  upload: '上传',
  url_import: '链接导入',
  rollback: '回滚',
};

type Loaded =
  { kind: 'ok'; items: DemoRevision[] } | { kind: 'missing' } | { kind: 'error'; message: string };

async function load(slug: string): Promise<Loaded> {
  const response = await listDemoRevisions(slug);
  if (response.status === 200) return { kind: 'ok', items: response.data.items };
  if (response.status === 404) return { kind: 'missing' };
  const body = response.data as ApiError;
  return { kind: 'error', message: body.message ?? `读取版本失败：HTTP ${response.status}` };
}

export function RevisionHistory({ slug }: { slug: string }) {
  const [state, setState] = useState<Loaded | null>(null);
  const [busyRevNo, setBusyRevNo] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  const fetchList = useCallback(async () => {
    setState(null);
    setState(await load(slug));
  }, [slug]);

  useEffect(() => {
    void fetchList();
  }, [fetchList]);

  const onRestore = async (revNo: number) => {
    setBusyRevNo(revNo);
    setError(null);
    try {
      const response = await restoreDemoRevision(slug, revNo);
      if (response.status === 200) {
        window.location.reload();
        return;
      }
      const body = response.data as ApiError;
      setError(body.message ?? `回滚失败：HTTP ${response.status}`);
    } catch {
      setError('回滚失败，请检查网络后重试');
    } finally {
      setBusyRevNo(null);
    }
  };

  const sheetBody = (() => {
    if (!state) {
      return <Skeleton variant="lines" lines={3} lineHeight="h-6" />;
    }
    if (state.kind === 'error') {
      return (
        <ErrorState
          title="读取版本失败"
          description={state.message}
          onRetry={() => void fetchList()}
        />
      );
    }
    if (state.kind === 'missing') {
      return <p className="m-0 text-sm text-[var(--ink-3)]">读不到这件作品的版本。</p>;
    }
    return (
      <>
        <p className="m-0 text-sm text-[var(--ink-4)]">
          回滚不是撤销：它会追加一个新版本，同样要过复审才会对外生效。
        </p>

        {error && (
          <p className={'mt-2 ' + styles.fieldError} role="alert">
            {error}
          </p>
        )}

        <ul className="m-0 mt-3 flex list-none flex-col p-0">
          {state.items.map((rev) => (
            <li key={rev.revNo} className={styles.revisionRow}>
              <span className="font-medium text-[var(--ink-1)]">第 {rev.revNo} 版</span>
              {rev.isCurrent && (
                <span className={styles.badge + ' ' + styles.badgeInfo}>当前版本</span>
              )}
              {rev.isPublished && (
                <span className={styles.badge + ' ' + styles.badgeSuccess}>对外版本</span>
              )}
              {rev.deleted && (
                <span className={styles.badge + ' ' + styles.badgeNeutral}>已删除</span>
              )}
              {rev.erased && (
                <span className={styles.badge + ' ' + styles.badgeNeutral}>已擦除</span>
              )}
              <span className="text-[var(--ink-2)]">{rev.title || '（无标题）'}</span>
              <span className={styles.revMeta}>
                {SOURCE_LABEL[rev.source] ?? rev.source} ·{' '}
                {new Date(rev.createdAt).toLocaleString('zh-CN')}
              </span>
              {!rev.isCurrent && !rev.erased && (
                <span className="ml-auto">
                  <Button
                    type="button"
                    disabled={busyRevNo !== null}
                    onClick={() => void onRestore(rev.revNo)}
                  >
                    {busyRevNo === rev.revNo ? '回滚中…' : '回滚到这一版'}
                  </Button>
                </span>
              )}
            </li>
          ))}
        </ul>
      </>
    );
  })();

  return (
    <ArchiveSheet
      ear="版本历史"
      aside={state?.kind === 'ok' ? `${state.items.length} 版` : undefined}
    >
      {sheetBody}
    </ArchiveSheet>
  );
}

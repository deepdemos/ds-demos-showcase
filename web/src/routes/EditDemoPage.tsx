import { FolderMark } from '@/components/folder-mark';
import { useEffect, useState, type FormEvent } from 'react';
import { Link, Navigate, useParams } from 'react-router';
import { ArchiveSheet } from '@/components/archive-sheet';
import { Button, ErrorState, FileInput, Input, Select, Skeleton, Textarea } from '@/components/ui';
import { Page } from '@/components/layout/page';
import { ClassificationPicker } from '@/components/classification-picker';
import {
  ModelPicker,
  serializeModelProposals,
  type ModelProposalDraft,
} from '@/components/model-picker';
import { getDemo, updateDemo, type DemoDetail, type Error as ApiError } from '@/api';
import { useAuth } from '@/features/auth/AuthContext';
import { RevisionHistory } from '@/features/demo/revision-history';
import shared from './detail-pages.module.css';

const MAX_PACKAGE_BYTES = 200 * 1024 * 1024;

const DEMO_TYPES = [
  { value: 'web', label: '网页作品（单个 HTML/SVG，或一个有网页入口的 zip）' },
  { value: 'zip', label: '压缩包作品（zip）' },
  { value: 'godot', label: 'Godot 游戏（zip）' },
];

function acceptFor(demoType: string): string {
  return demoType === 'zip' || demoType === 'godot'
    ? '.zip,application/zip'
    : '.zip,.html,.htm,.svg,text/html,image/svg+xml';
}

type Loaded = { kind: 'ok'; demo: DemoDetail } | { kind: 'missing' };

async function load(slug: string): Promise<Loaded> {
  const response = await getDemo(slug);
  if (response.status === 200) {
    return { kind: 'ok', demo: response.data };
  }
  if (response.status === 404) return { kind: 'missing' };
  throw new Error(`读取作品失败：HTTP ${response.status}`);
}

export function EditDemoPage() {
  const { slug = '' } = useParams();
  const { me, isLoading: authLoading } = useAuth();

  const [state, setState] = useState<Loaded | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [demoType, setDemoType] = useState('web');
  const [modelSlugs, setModelSlugs] = useState<string[]>([]);
  const [modelProposals, setModelProposals] = useState<ModelProposalDraft[]>([]);
  const [classificationSlugs, setClassificationSlugs] = useState<string[]>([]);
  const [file, setFile] = useState<File | null>(null);
  const [entryPath, setEntryPath] = useState('');
  const [fileError, setFileError] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{
    revisionNo: number;
    proposalCount: number;
    downloadOnly: boolean;
  } | null>(null);

  useEffect(() => {
    if (authLoading || !me || slug === '') return;
    let cancelled = false;
    void (async () => {
      try {
        const next = await load(slug);
        if (cancelled) return;
        setState(next);
        if (next.kind === 'ok') {
          setFile(null);
          setEntryPath('');
          setTitle(next.demo.title ?? '');
          setDescription(next.demo.description ?? '');
          setDemoType(next.demo.demoType === '' ? 'web' : next.demo.demoType);
          setModelSlugs(next.demo.models.map((m) => m.slug));
          // 路由直接切换 :slug 时清空上一件作品未提交的收录提案，避免挂错来源作品。
          setModelProposals([]);
          // 分类同样要预填。但注意语义差异：服务端把「不传」当作「不改」，
          // 所以这里的预填是「让勾选状态如实反映现状」，而不是「必须交回」。
          setClassificationSlugs(next.demo.classifications.map((c) => c.slug));
        }
      } catch (e) {
        if (!cancelled) setLoadError(e instanceof Error ? e.message : '读取作品失败');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [authLoading, me, slug]);

  if (!authLoading && !me) {
    return <Navigate to={`/login?return_to=/demos/${encodeURIComponent(slug)}/edit`} replace />;
  }

  if (loadError) {
    return (
      <Page title="编辑作品">
        <ErrorState
          title="读取作品失败"
          description={loadError}
          onRetry={() => window.location.reload()}
        />
      </Page>
    );
  }

  if (!state) {
    return (
      <Page title="编辑作品">
        <Skeleton lines={4} lineHeight="h-8" />
      </Page>
    );
  }

  if (state.kind === 'missing') {
    return (
      <Page title="作品不存在" description="可能链接有误，或者它已经被删除了。">
        <p className="mt-6">
          <Link className={shared.pillLink} to="/demos">
            回作品库
          </Link>
        </p>
      </Page>
    );
  }

  if (state.kind === 'ok' && !state.demo.canEdit) {
    return (
      <Page
        title="不能编辑这条作品"
        description="只有作者本人能编辑。如果你确实需要修改，请联系站点管理员。"
      >
        <p className="mt-6">
          <Link to={`/demos/${encodeURIComponent(slug)}`} className={shared.pillLink}>
            回到作品页
          </Link>
        </p>
      </Page>
    );
  }

  const onSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const serializedProposals = serializeModelProposals(modelProposals);
      const response = await updateDemo(slug, {
        title,
        description: description === '' ? undefined : description,
        demoType: file ? demoType : undefined,
        modelSlugs: modelSlugs,
        ...(serializedProposals.length > 0 ? { modelProposals: serializedProposals } : {}),
        // 分类：总是交回当前勾选。**一个都没勾时不传**——服务端把空数组
        // 与不传都当「不改」，真要清空得另开路径（见松点 48）。
        ...(classificationSlugs.length > 0 ? { classificationSlugs: classificationSlugs } : {}),
        entryPath: entryPath || undefined,
        package: file ?? undefined,
      });
      if (response.status === 200) {
        setDone({
          downloadOnly: response.data.downloadOnly === true,
          revisionNo: response.data.revisionNo,
          proposalCount: response.data.modelProposalIds?.length ?? 0,
        });
        return;
      }
      const body = response.data as ApiError;
      setError(body.message);
    } catch {
      setError('保存失败，请检查网络后重试');
    } finally {
      setBusy(false);
    }
  };

  if (done) {
    return (
      <Page
        title="已提交新版"
        description={
          '第 ' +
          done.revisionNo +
          ' 版已提交，正在等复审。复审期间线上仍然是上一个通过审核的版本，读者看到的内容不会因为你在改稿而中断。'
        }
      >
        <div className={'mt-6 ' + shared.receipt}>
          <FolderMark className="mx-auto mb-4" />
          {done.proposalCount > 0 ? (
            <p className={'mb-4 m-0 ' + shared.fieldHint}>
              同时提交了 {done.proposalCount} 条模型收录提案，待管理员审核通过后进入候选模型列表。
            </p>
          ) : null}
          <p className="m-0 flex flex-wrap items-center justify-center gap-3">
            {done.downloadOnly ? (
              <span>本版仅供下载，无在线预览。</span>
            ) : (
              <Link
                to={`/preview/${encodeURIComponent(slug)}/`}
                target="_blank"
                rel="noreferrer"
                className={shared.pillLinkPrimary}
              >
                预览新版
              </Link>
            )}
            <Link to={`/demos/${encodeURIComponent(slug)}`} className={shared.pillLink}>
              回到作品页
            </Link>
          </p>
        </div>
      </Page>
    );
  }

  return (
    <Page
      title="编辑作品"
      description="保存后产生新版本并进入复审。旧版本继续对外服务，复审通过才会切换。"
    >
      <ArchiveSheet
        className="mt-6"
        ear="修改内容"
        bodyAs="form"
        bodyClassName={'flex flex-col gap-5 ' + shared.formSheet}
        onSubmit={onSubmit}
      >
        <div className={'flex flex-col gap-4 ' + shared.formSection}>
          <label className={'flex flex-col gap-1.5 ' + shared.fieldLabel}>
            标题
            <Input
              fullWidth
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              maxLength={200}
              required
            />
          </label>

          <label className={'flex flex-col gap-1.5 ' + shared.fieldLabel}>
            简介（可留空）
            <Textarea
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              maxLength={5000}
              rows={4}
            />
          </label>

          <label className={'flex flex-col gap-1.5 ' + shared.fieldLabel}>
            作品类型（换类型请同时选择新文件）
            <Select
              value={demoType}
              options={DEMO_TYPES}
              onChange={setDemoType}
              ariaLabel="作品类型"
            />
          </label>
        </div>

        <div className={'flex flex-col gap-4 ' + shared.formSection}>
          <ClassificationPicker
            value={classificationSlugs}
            onChange={setClassificationSlugs}
            disabled={busy}
            extra={state.kind === 'ok' ? state.demo.classifications.map((c) => c.slug) : []}
          />
        </div>

        <div className={'flex flex-col gap-4 ' + shared.formSection}>
          <ModelPicker
            value={modelSlugs}
            onChange={setModelSlugs}
            proposals={modelProposals}
            onProposalsChange={setModelProposals}
            disabled={busy}
            extra={state.kind === 'ok' ? state.demo.models.map((m) => m.slug) : []}
          />
        </div>

        <div className={'flex flex-col gap-2 ' + shared.formSection}>
          <FileInput
            label="选择新版本文件（不选就只改文字）"
            accept={acceptFor(demoType)}
            file={file}
            onFileChange={(next) => {
              setFile(next);
              setEntryPath('');
            }}
            maxBytes={MAX_PACKAGE_BYTES}
            onReject={setFileError}
            error={fileError}
            disabled={busy}
          />
          {file?.name.toLowerCase().endsWith('.zip') && (
            <label className={'flex flex-col gap-1.5 ' + shared.fieldLabel}>
              ZIP 入口路径
              <Input
                fullWidth
                value={entryPath}
                onChange={(e) => setEntryPath(e.target.value)}
                placeholder="例如 dist/index.htm"
                maxLength={500}
                disabled={busy}
              />
              <span className={shared.fieldHint}>
                仅在唯一的 index.html 或 index.htm
                位于根目录时自动选择。子目录或多个入口请填写完整路径。
                {demoType === 'zip' && '没有选定入口的压缩包仅供下载。'}
              </span>
            </label>
          )}
        </div>

        <div className={'flex flex-col gap-3 ' + shared.formActions}>
          {error && (
            <p className={'m-0 ' + shared.fieldError} role="alert">
              {error}
            </p>
          )}

          <div>
            <Button type="submit" primary disabled={busy}>
              {busy ? '保存中…（大文件需要一点时间）' : '保存并提交复审'}
            </Button>
          </div>
        </div>
      </ArchiveSheet>

      <RevisionHistory slug={slug} />
    </Page>
  );
}

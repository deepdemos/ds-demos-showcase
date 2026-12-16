import { FolderMark } from '@/components/folder-mark';
import { useQuery } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Link, Navigate } from 'react-router';
import { ArchiveSheet } from '@/components/archive-sheet';
import { Button, FileInput, Input, Select, Textarea } from '@/components/ui';
import { Page } from '@/components/layout/page';
import { ClassificationPicker } from '@/components/classification-picker';
import {
  ModelPicker,
  serializeModelProposals,
  type ModelProposalDraft,
} from '@/components/model-picker';
import { listDemoTypes, submitDemo, type DemoType, type Error as ApiError } from '@/api';
import { useAuth } from '@/features/auth/AuthContext';
import shared from './detail-pages.module.css';

const MAX_PACKAGE_BYTES = 200 * 1024 * 1024;

/** 目录读不到时的退路：只留最常用的两种，别让投稿页整页不可用。 */
const FALLBACK_TYPES: DemoType[] = [
  { code: 'web', name: '网页作品', formats: ['single:html', 'single:svg', 'zip:html'] },
  { code: 'zip', name: '压缩包作品', formats: ['zip:html', 'zip:download'] },
];

const FORMAT_INFO: Record<string, { text: string; accept: string[] }> = {
  'single:html': { text: 'HTML', accept: ['.html', '.htm'] },
  'single:svg': { text: 'SVG', accept: ['.svg'] },
  'single:png': { text: 'PNG', accept: ['.png'] },
  'single:jpg': { text: 'JPG', accept: ['.jpg', '.jpeg'] },
  'single:webp': { text: 'WebP', accept: ['.webp'] },
  'single:glb': { text: 'GLB 三维模型', accept: ['.glb'] },
  'zip:download': { text: '仅供下载的 zip', accept: ['.zip'] },
  'zip:html': { text: '含 index.html 或 index.htm 的 zip', accept: ['.zip'] },
  'zip:godot': { text: 'Godot 导出的 zip', accept: ['.zip'] },
  url: { text: '外部链接', accept: [] },
};

function formatsText(formats: string[]): string {
  return formats.map((f) => FORMAT_INFO[f]?.text ?? f).join(' / ');
}

function acceptFor(formats: string[]): string {
  const exts = formats.flatMap((f) => FORMAT_INFO[f]?.accept ?? []);
  return [...new Set(exts)].join(',');
}

function extensionProblem(fileName: string, formats: string[]): string | null {
  const exts = formats.flatMap((f) => FORMAT_INFO[f]?.accept ?? []);
  if (exts.length === 0) return null;
  const dot = fileName.lastIndexOf('.');
  const ext = dot >= 0 ? fileName.slice(dot).toLowerCase() : '';
  if (exts.includes(ext)) return null;
  return `这个类型收 ${formatsText(formats)}，你选的是 ${ext || '没有扩展名的文件'}`;
}

async function fetchDemoTypes(): Promise<DemoType[]> {
  const response = await listDemoTypes();
  if (response.status !== 200) {
    throw new Error(`类型目录加载失败（HTTP ${response.status}）`);
  }
  return response.data.items;
}

export function SubmitPage() {
  const { me, isLoading } = useAuth();

  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [demoType, setDemoType] = useState('web');
  const typesQuery = useQuery({
    queryKey: ['demo-types'],
    queryFn: fetchDemoTypes,
    staleTime: 10 * 60 * 1000,
    retry: false,
  });
  const types = typesQuery.data ?? FALLBACK_TYPES;
  const usableTypes = types.filter((t) => t.formats.length > 0);
  const closedTypes = types.filter((t) => t.formats.length === 0);
  const current = usableTypes.find((t) => t.code === demoType) ?? usableTypes[0];
  const currentFormats = current?.formats ?? [];
  const urlOnly = currentFormats.length === 1 && currentFormats[0] === 'url';
  const [modelSlugs, setModelSlugs] = useState<string[]>([]);
  const [modelProposals, setModelProposals] = useState<ModelProposalDraft[]>([]);
  const [classificationSlugs, setClassificationSlugs] = useState<string[]>([]);
  const [file, setFile] = useState<File | null>(null);
  const [externalUrl, setExternalUrl] = useState('');
  const [entryPath, setEntryPath] = useState('');
  const [fileError, setFileError] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{
    slug: string;
    proposalCount: number;
    downloadOnly: boolean;
  } | null>(null);

  if (!done && !isLoading && !me) {
    return <Navigate to="/login?return_to=/submit" replace />;
  }

  const onSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (urlOnly) {
      const trimmed = externalUrl.trim();
      if (trimmed === '') {
        setFileError('请填写作品地址');
        return;
      }
      if (!/^https?:\/\//i.test(trimmed)) {
        setFileError('作品地址只能以 http:// 或 https:// 开头');
        return;
      }
    } else {
      if (!file) {
        setFileError('请选择要上传的作品文件');
        return;
      }
      const problem = extensionProblem(file.name, currentFormats);
      if (problem) {
        setFileError(problem);
        return;
      }
    }
    setFileError(undefined);
    setBusy(true);
    setError(null);
    try {
      const serializedProposals = serializeModelProposals(modelProposals);
      const response = await submitDemo({
        title,
        description: description === '' ? undefined : description,
        demoType,
        entryPath: entryPath || undefined,
        ...(modelSlugs.length > 0 ? { modelSlugs: modelSlugs } : {}),
        ...(serializedProposals.length > 0 ? { modelProposals: serializedProposals } : {}),
        // 分类同理：空数组与不传在服务端都是「没打分类」，省略少一个字段。
        ...(classificationSlugs.length > 0 ? { classificationSlugs: classificationSlugs } : {}),
        ...(urlOnly ? { externalUrl: externalUrl.trim() } : { package: file as File }),
      });
      if (response.status === 201 || response.status === 200) {
        setDone({
          downloadOnly: response.data.downloadOnly === true,
          slug: response.data.slug,
          proposalCount: response.data.modelProposalIds?.length ?? 0,
        });
        return;
      }
      const body = response.data as ApiError;
      setError(body.message);
    } catch {
      setError('上传失败，请检查网络后重试');
    } finally {
      setBusy(false);
    }
  };

  if (done) {
    return (
      <SubmitReceipt
        downloadOnly={done.downloadOnly}
        slug={done.slug}
        signedIn={me !== null}
        proposalCount={done.proposalCount}
      />
    );
  }

  return (
    <Page title="投稿" description="提交后进入待审核队列，审核通过并能发布时才会出现在作品库。">
      <ArchiveSheet
        className="mt-6"
        ear="投稿内容"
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
            作品类型
            <Select
              value={current?.code ?? demoType}
              options={usableTypes.map((t) => ({
                value: t.code,
                label: `${t.name}（收 ${formatsText(t.formats)}）`,
              }))}
              onChange={(code) => {
                setDemoType(code);
                setFile(null);
                setEntryPath('');
                setExternalUrl('');
                setFileError(undefined);
              }}
              ariaLabel="作品类型"
              disabled={busy}
            />
          </label>

          {current && (
            <p className={'m-0 ' + shared.fieldHint}>
              这一类收 {formatsText(current.formats)}
              {current.code === 'image' || current.code === 'model'
                ? '；不收压缩包，一张图或一个模型就是一个作品'
                : ''}
            </p>
          )}
          {closedTypes.length > 0 && (
            <p className={'m-0 ' + shared.fieldHint}>
              暂未开放投稿：
              {closedTypes.map((t) => t.name).join('、')}
            </p>
          )}
          {typesQuery.isError && (
            <p className={'m-0 ' + shared.banner + ' ' + shared.bannerWarn}>
              类型目录暂时读不到，先按常用的两种显示。
            </p>
          )}
        </div>

        <div className={'flex flex-col gap-4 ' + shared.formSection}>
          <ClassificationPicker
            value={classificationSlugs}
            onChange={setClassificationSlugs}
            disabled={busy}
          />
        </div>

        <div className={'flex flex-col gap-4 ' + shared.formSection}>
          <ModelPicker
            value={modelSlugs}
            onChange={setModelSlugs}
            proposals={modelProposals}
            onProposalsChange={setModelProposals}
            disabled={busy}
          />
        </div>

        <div className={'flex flex-col gap-2 ' + shared.formSection}>
          {urlOnly ? (
            <>
              <label className={'flex flex-col gap-1.5 ' + shared.fieldLabel}>
                作品地址（http:// 或 https://）
                <Input
                  fullWidth
                  type="url"
                  value={externalUrl}
                  onChange={(e) => setExternalUrl(e.target.value)}
                  placeholder="https://example.com/your-demo"
                  disabled={busy}
                />
              </label>
              {fileError && (
                <p className={'m-0 ' + shared.fieldError} role="alert">
                  {fileError}
                </p>
              )}
            </>
          ) : (
            <FileInput
              label={`选择作品文件（收 ${formatsText(currentFormats)}）`}
              accept={acceptFor(currentFormats)}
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
          )}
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
              {busy ? '提交中…（大文件需要一点时间）' : '提交投稿'}
            </Button>
          </div>
        </div>
      </ArchiveSheet>
    </Page>
  );
}

/**
 * 投稿回执。
 *
 * # 为什么单独抽出来
 *
 * 回执要在「会话刚过期」时仍然可用：三个出口里只有「我的作品」依赖会话，
 * 少了它预览与作品库照样能点。抽成组件才测得了这两个状态（#459）。
 */
export function SubmitReceipt({
  slug,
  signedIn,
  downloadOnly = false,
  proposalCount = 0,
}: {
  slug: string;
  signedIn: boolean;
  downloadOnly?: boolean;
  proposalCount?: number;
}) {
  return (
    <Page
      title="投稿已提交"
      description="作品处于待审核状态，审核通过并发布前，只有你自己能看到这件作品。"
    >
      <div className={'mt-6 ' + shared.receipt}>
        <FolderMark className="mx-auto mb-4" />
        {proposalCount > 0 ? (
          <p className={'mb-4 m-0 ' + shared.fieldHint}>
            同时提交了 {proposalCount} 条模型收录提案，待管理员审核通过后进入候选模型列表。
          </p>
        ) : null}
        <p className="m-0 flex flex-wrap items-center justify-center gap-3">
          {downloadOnly ? (
            <span>本版仅供下载，无在线预览。</span>
          ) : (
            <Link
              to={`/preview/${encodeURIComponent(slug)}/`}
              target="_blank"
              rel="noreferrer"
              className={shared.pillLinkPrimary}
            >
              预览这条作品
            </Link>
          )}
          {signedIn ? (
            <Link to="/me/demos" className={shared.pillLink}>
              我的作品
            </Link>
          ) : null}
          <Link to="/demos" className={shared.pillLink}>
            去作品库
          </Link>
        </p>
      </div>
    </Page>
  );
}

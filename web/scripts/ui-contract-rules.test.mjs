import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';

import {
  collectArchiveDynamicImportErrors,
  findRestrictedArchiveDynamicImports,
  isRestrictedArchiveSpecifier,
} from './ui-contract-rules.mjs';

test('isRestrictedArchiveSpecifier 识别 three 与 ui/archive 各形态', () => {
  assert.equal(isRestrictedArchiveSpecifier('three'), true);
  assert.equal(isRestrictedArchiveSpecifier('three/examples/jsm/controls/OrbitControls'), true);
  assert.equal(isRestrictedArchiveSpecifier('@/components/ui/archive/scene'), true);
  assert.equal(isRestrictedArchiveSpecifier('@/components/ui/archive'), true);
  assert.equal(
    isRestrictedArchiveSpecifier('../components/ui/archive/render-state', 'src/routes/Demo.tsx'),
    true,
  );
  assert.equal(
    isRestrictedArchiveSpecifier('./ui/archive/scene', 'src/components/Viewer.tsx'),
    true,
  );
  assert.equal(
    isRestrictedArchiveSpecifier('../components/ui/./archive/scene', 'src/routes/Demo.tsx'),
    true,
  );
  assert.equal(
    isRestrictedArchiveSpecifier('@/components/ui/sub/../archive/scene', 'src/routes/Demo.tsx'),
    true,
  );

  // 允许公开控件库入口、无关包与非 ui/archive 的同名目录
  assert.equal(isRestrictedArchiveSpecifier('@/components/ui'), false);
  assert.equal(isRestrictedArchiveSpecifier('@/components/ui/button'), false);
  assert.equal(isRestrictedArchiveSpecifier('@/components/ui/archive-note'), false);
  assert.equal(isRestrictedArchiveSpecifier('three-stdlib'), false);
  assert.equal(
    isRestrictedArchiveSpecifier('./archive/helper', 'src/features/demo/view.ts'),
    false,
  );
});

test('findRestrictedArchiveDynamicImports 拦截各类动态 import() 并定位行号', () => {
  const source = [
    "import 'three';", // 静态导入由 ESLint 负责，此处不重复报
    'const label = "import(\'three\')";', // 字符串字面量不误报
    "// import('three')", // 注释不误报
    "export const a = () => import('three');",
    "export const b = async () => await import('three/examples/jsm/loaders/GLTFLoader');",
    'export const c = () => import(`@/components/ui/archive/scene`);',
    'export const d = (name: string) => import(`../components/ui/archive/${name}`);',
    "export const e = () => import('@/components/ui');",
    "export type T = typeof import('three');",
  ].join('\n');

  const violations = findRestrictedArchiveDynamicImports(source, 'src/routes/DemoPage.tsx');
  assert.deepEqual(violations, [
    { line: 4, specifier: 'three' },
    { line: 5, specifier: 'three/examples/jsm/loaders/GLTFLoader' },
    { line: 6, specifier: '@/components/ui/archive/scene' },
    { line: 7, specifier: '../components/ui/archive/' },
  ]);
});

test('collectArchiveDynamicImportErrors 放行控件库内部并向业务代码报中文错误', () => {
  const webRoot = path.resolve('/repo/web');
  const uiRoot = path.join(webRoot, 'src', 'components', 'ui');
  const files = new Map([
    [path.join(uiRoot, 'archive', 'scene.ts'), "export const loadThree = () => import('three');"],
    [path.join(uiRoot, 'ModelPreview.tsx'), "export const load = () => import('./archive/scene');"],
    [path.join(webRoot, 'src', 'features', 'probe.ts'), "export const p = () => import('three');"],
    [
      path.join(webRoot, 'src', 'routes', 'DemoPage.tsx'),
      "export const view = () => import('@/components/ui/archive/render-state');",
    ],
  ]);

  const errors = collectArchiveDynamicImportErrors([...files.keys()], {
    uiRoot,
    webRoot,
    readFile: (file) => files.get(file),
  });

  assert.equal(errors.length, 2);
  assert.match(errors[0], /^src\/features\/probe\.ts:1 不得动态 import\('three'\)/);
  assert.match(
    errors[1],
    /^src\/routes\/DemoPage\.tsx:1 不得动态 import\('@\/components\/ui\/archive\/render-state'\)/,
  );
});

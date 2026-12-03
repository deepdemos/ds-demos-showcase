import js from '@eslint/js';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  // src/api/gen 是契约生成物，不参与 lint：那套规则是约束人写代码的
  { ignores: ['dist/**', 'src/api/gen/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['**/*.{ts,tsx}'],
    languageOptions: { globals: { ...globals.browser } },
    plugins: { 'react-hooks': reactHooks },
    rules: {
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'warn',
    },
  },
  {
    files: ['src/**/*.{ts,tsx}'],
    ignores: ['src/components/ui/**'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: [
                '@jetbrains/ring-ui-built',
                '@jetbrains/ring-ui-built/*',
                '@jetbrains/ring-ui',
                '@jetbrains/ring-ui/*',
              ],
              message: '页面只能从 @/components/ui 使用控件；Ring UI 只能在控件库内导入。',
            },
            {
              regex: '^(?:three(?:/|$)|(?:.*?/)?ui/archive(?:/|$))',
              message: '档案渲染由控件库封装，页面和业务代码请使用 @/components/ui 的公开入口。',
            },
          ],
        },
      ],
    },
  },
  {
    files: ['vite.config.ts'],
    languageOptions: { globals: { ...globals.node } },
  },
  {
    files: ['scripts/**/*.mjs'],
    languageOptions: { globals: { ...globals.node } },
  },
);

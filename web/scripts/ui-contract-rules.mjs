import path from 'node:path';
import ts from 'typescript';

export const toPosixPath = (filePath) => filePath.split(path.sep).join('/');

export const isInsideDir = (file, dir) => {
  const relative = path.relative(dir, file);
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
};

const ARCHIVE_SPECIFIER_RE = /(?:^|\/)ui\/archive(?:\/|$)/;

/**
 * 判断动态 import 的模块说明符是否触及 `three` 或 `ui/archive` 内部实现。
 * 相对路径与 `@/` 别名会做 POSIX 归一化，避免 `./` / `..` 绕过路径匹配。
 */
export function isRestrictedArchiveSpecifier(specifier, filePath = '') {
  if (!specifier) return false;
  if (specifier === 'three' || specifier.startsWith('three/')) return true;
  if (ARCHIVE_SPECIFIER_RE.test(specifier)) return true;

  if (specifier.startsWith('@/')) {
    const normalizedAlias = path.posix.normalize(specifier.slice(2));
    if (ARCHIVE_SPECIFIER_RE.test(normalizedAlias)) return true;
  }

  if (filePath && (specifier.startsWith('./') || specifier.startsWith('../'))) {
    const normalizedRelative = path.posix.normalize(
      path.posix.join(path.posix.dirname(toPosixPath(filePath)), specifier),
    );
    if (ARCHIVE_SPECIFIER_RE.test(normalizedRelative)) return true;
  }

  return false;
}

/**
 * 扫描单个 TypeScript AST，返回所有违规动态 `import()` 的行号与模块说明符。
 * 静态 `import` 边界由 ESLint `no-restricted-imports` 负责，这里不重复检查。
 */
export function findRestrictedArchiveDynamicImportsInSourceFile(sf, filePath = sf.fileName) {
  const violations = [];

  const visit = (node) => {
    if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments.length > 0
    ) {
      const arg = node.arguments[0];
      let specifier = null;
      if (ts.isStringLiteralLike(arg)) {
        specifier = arg.text;
      } else if (ts.isTemplateExpression(arg)) {
        specifier = arg.head.text;
      }

      if (specifier !== null && isRestrictedArchiveSpecifier(specifier, filePath)) {
        const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
        violations.push({ line, specifier });
      }
    }
    ts.forEachChild(node, visit);
  };

  visit(sf);
  return violations;
}

/**
 * 解析源码文本并扫描违规动态 `import()`（纯函数，不依赖模块解析或文件系统）。
 */
export function findRestrictedArchiveDynamicImports(sourceText, filePath = 'input.ts') {
  const sf = ts.createSourceFile(
    filePath,
    sourceText,
    ts.ScriptTarget.Latest,
    true,
    filePath.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  return findRestrictedArchiveDynamicImportsInSourceFile(sf, filePath);
}

export function formatArchiveDynamicImportError(relFile, { line, specifier }) {
  return `${relFile}:${line} 不得动态 import('${specifier}')，档案渲染由控件库封装，请从 @/components/ui 的公开入口使用`;
}

/**
 * 批量检查文件列表中的动态 `import()` 越界；`uiRoot` 内部文件允许导入 `three` 与 `ui/archive`。
 */
export function collectArchiveDynamicImportErrors(files, { uiRoot, webRoot, readFile }) {
  const errors = [];
  for (const file of files) {
    if (isInsideDir(file, uiRoot)) continue;
    const relFile = toPosixPath(path.relative(webRoot, file));
    for (const violation of findRestrictedArchiveDynamicImports(readFile(file), file)) {
      errors.push(formatArchiveDynamicImportError(relFile, violation));
    }
  }
  return errors;
}

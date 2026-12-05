/// <reference types="node" />
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';

// app/ 里的系统页（403 / 500 兜底）也是产品页面：曾经漏在门禁外，带着 dark: 变体上线过
const ROOTS = ['src/app', 'src/routes', 'src/features', 'src/components'];

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (path.replaceAll('\\', '/').includes('components/ui')) return [];
      return files(path);
    }
    return entry.name.endsWith('.tsx') ? [path] : [];
  });
}

describe('产品页面暗色约束', () => {
  test('产品页面不包含 dark: 变体', () => {
    const offenders = ROOTS.flatMap((root) => files(root))
      .filter((path) => readFileSync(path, 'utf8').includes('dark:'))
      .map((path) => path.replaceAll('\\', '/'));
    expect(offenders).toEqual([]);
  });
});

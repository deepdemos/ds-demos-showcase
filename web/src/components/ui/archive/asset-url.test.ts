import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { assetUrl, resolveArchiveAssetUrl } from './asset-url';

const publicArchiveFile = (path: string) => resolve(process.cwd(), 'public', 'archive', path);

describe('archive asset URLs', () => {
  it('maps the cassette model at the origin root', () => {
    expect(assetUrl('assets/archive-cassette.glb')).toBe('/archive/assets/archive-cassette.glb');
    expect(existsSync(publicArchiveFile('assets/archive-cassette.glb'))).toBe(true);
  });

  it('maps provider icons below a deployed subpath once', () => {
    expect(resolveArchiveAssetUrl('/archive/assets/model-providers/openai.svg', '/showcase/')).toBe(
      '/showcase/archive/assets/model-providers/openai.svg',
    );
  });

  it('normalizes separators and traversal without leaving the archive prefix', () => {
    expect(
      resolveArchiveAssetUrl(String.raw`..\..\assets\archive-cassette.glb?v=1`, '/showcase'),
    ).toBe('/showcase/archive/assets/archive-cassette.glb?v=1');
  });
});

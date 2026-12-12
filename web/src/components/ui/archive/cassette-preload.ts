import { assetUrl } from './asset-url';

export const CASSETTE_PATH = 'assets/archive-cassette.glb';
let pending: Promise<ArrayBuffer | undefined> | undefined;

// 只保留默认模型的一份原始字节，场景接手后由 Three.js 管理解析产物。
export function warmCassette(priority: 'low' | 'high' = 'low') {
  pending ??= fetch(assetUrl(CASSETTE_PATH), {
    priority,
    signal: AbortSignal.timeout(20000),
  })
    .then((response) => (response.ok ? response.arrayBuffer() : undefined))
    .catch(() => undefined);
  return pending;
}

export function takeCassette(url: string) {
  if (url !== assetUrl(CASSETTE_PATH)) return undefined;
  const bytes = pending;
  pending = undefined;
  return bytes;
}

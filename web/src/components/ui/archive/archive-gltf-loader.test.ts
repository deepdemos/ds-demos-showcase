import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { assetUrl } from './asset-url';
import { CASSETTE_PATH, forgetCassette, warmCassette } from './cassette-preload';
import { createArchiveGltfLoader, hasBakedCardSurface, loadGltfWithRetry } from './scene-fields';

const GLB_PATH = resolve(
  import.meta.dirname,
  '../../../../public/archive/assets/archive-cassette.glb',
);
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function readGlb(): ArrayBuffer {
  const bytes = readFileSync(GLB_PATH);
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

function cardPrintMaterial(root: THREE.Object3D): THREE.MeshStandardMaterial {
  let found: THREE.MeshStandardMaterial | undefined;
  root.traverse((object) => {
    if (found || !(object instanceof THREE.Mesh)) return;
    const material = object.material as THREE.Material;
    if (material.name === 'REF_CardPrint') {
      found = material as THREE.MeshStandardMaterial;
    }
  });
  if (!found) throw new Error('REF_CardPrint material not found in real GLB');
  return found;
}

/** 破坏内嵌 PNG 字节，同时保持 GLB 头部、JSON 与各 chunk 长度不变。 */
function corruptEmbeddedPng(glb: ArrayBuffer): ArrayBuffer {
  const bytes = new Uint8Array(glb.slice(0));
  const view = new DataView(bytes.buffer);
  const jsonLength = view.getUint32(12, true);
  const jsonStart = 20;
  const json = JSON.parse(
    new TextDecoder().decode(bytes.subarray(jsonStart, jsonStart + jsonLength)),
  ) as {
    images: Array<{ bufferView?: number }>;
    bufferViews: Array<{ byteOffset?: number; byteLength: number }>;
  };
  const image = json.images.find((entry) => entry.bufferView !== undefined);
  if (!image || image.bufferView === undefined) {
    throw new Error('GLB has no embedded image bufferView');
  }
  const bufferView = json.bufferViews[image.bufferView];
  const binDataStart = jsonStart + jsonLength + 8 + (bufferView.byteOffset ?? 0);
  for (let index = 0; index < Math.min(16, bufferView.byteLength); index += 1) {
    bytes[binDataStart + index] = 0;
  }
  return bytes.buffer;
}

describe('archive GLB baked card texture loading', () => {
  let objectUrls: Map<string, Blob>;
  let fetchMock: ReturnType<typeof vi.fn>;
  let originalCreateObjectURL: PropertyDescriptor | undefined;
  let originalRevokeObjectURL: PropertyDescriptor | undefined;

  beforeEach(() => {
    forgetCassette(assetUrl(CASSETTE_PATH));
    objectUrls = new Map();
    originalCreateObjectURL = Object.getOwnPropertyDescriptor(URL, 'createObjectURL');
    originalRevokeObjectURL = Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL');
    let urlSeq = 0;
    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      writable: true,
      value: vi.fn((blob: Blob) => {
        const url = `blob:archive-test/${++urlSeq}`;
        objectUrls.set(url, blob);
        return url;
      }),
    });
    Object.defineProperty(URL, 'revokeObjectURL', {
      configurable: true,
      writable: true,
      value: vi.fn((url: string) => {
        objectUrls.delete(url);
      }),
    });
    // 浏览器里存在 createImageBitmap，旧 GLTFLoader 会因此选择 ImageBitmapLoader。
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(async () => ({ width: 1, height: 1, close: () => {} })),
    );
    // 严格 CSP connect-src 'self' 会拦截 ImageBitmapLoader 对 blob: 的 fetch。
    fetchMock = vi.fn(async () => {
      throw new TypeError('Failed to fetch (blocked by connect-src)');
    });
    vi.stubGlobal('fetch', fetchMock);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    THREE.Cache.clear();
  });

  afterEach(() => {
    vi.useRealTimers();
    forgetCassette(assetUrl(CASSETTE_PATH));
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    if (originalCreateObjectURL) {
      Object.defineProperty(URL, 'createObjectURL', originalCreateObjectURL);
    } else {
      Reflect.deleteProperty(URL, 'createObjectURL');
    }
    if (originalRevokeObjectURL) {
      Object.defineProperty(URL, 'revokeObjectURL', originalRevokeObjectURL);
    } else {
      Reflect.deleteProperty(URL, 'revokeObjectURL');
    }
  });

  /** 用真实 PNG 签名模拟浏览器解码结果：合法字节交给 TextureLoader，损坏字节触发 error。 */
  function stubImageDecoding() {
    return vi.spyOn(THREE.ImageLoader.prototype, 'load').mockImplementation(function (
      this: THREE.ImageLoader,
      url: string,
      onLoad?: (data: HTMLImageElement) => void,
      _onProgress?: (event: ProgressEvent) => void,
      onError?: (error: unknown) => void,
    ) {
      const blob = objectUrls.get(url);
      void blob?.arrayBuffer().then((buffer) => {
        const bytes = new Uint8Array(buffer);
        const decoded = PNG_SIGNATURE.every((value, index) => bytes[index] === value);
        if (!decoded) {
          onError?.(new Error('PNG decode failed'));
          return;
        }
        onLoad?.({ width: 1, height: 1 } as HTMLImageElement);
      });
      return document.createElement('img');
    });
  }

  it('reproduces the old failure: default GLTFLoader loses REF_CardPrint under connect-src self', async () => {
    stubImageDecoding();
    const gltf = await new GLTFLoader().parseAsync(readGlb(), '');
    const material = cardPrintMaterial(gltf.scene);
    expect(material.map).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toMatch(/^blob:/);
    expect(hasBakedCardSurface(gltf.scene)).toBe(true);
  });

  it('loads REF_CardPrint through TextureLoader from the real GLB without fetching blob:', async () => {
    const imageLoad = stubImageDecoding();
    const gltf = await createArchiveGltfLoader().parseAsync(readGlb(), '');
    const material = cardPrintMaterial(gltf.scene);
    expect(material.map).toBeInstanceOf(THREE.Texture);
    expect(material.map?.image).toBeTruthy();
    expect(imageLoad).toHaveBeenCalledTimes(1);
    expect(String(imageLoad.mock.calls[0][0])).toMatch(/^blob:/);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(hasBakedCardSurface(gltf.scene)).toBe(true);
  });

  it('keeps the card-role pool flag even when the embedded PNG fails to decode', async () => {
    stubImageDecoding();
    const original = readGlb();
    const corrupted = corruptEmbeddedPng(original);
    expect(corrupted.byteLength).toBe(original.byteLength);
    const gltf = await createArchiveGltfLoader().parseAsync(corrupted, '');
    const material = cardPrintMaterial(gltf.scene);
    expect(material.map).toBeNull();
    expect(hasBakedCardSurface(gltf.scene)).toBe(true);
  });

  it('does not treat legacy label-only models as baked card surfaces', () => {
    const legacy = new THREE.Group();
    legacy.add(
      new THREE.Mesh(
        new THREE.PlaneGeometry(1, 1),
        new THREE.MeshBasicMaterial({ name: 'Printed_Label' }),
      ),
    );
    expect(hasBakedCardSurface(legacy)).toBe(false);
  });

  function requestUrl(input: RequestInfo | URL): string {
    if (typeof input === 'string') return input;
    return input instanceof URL ? input.href : input.url;
  }

  // jsdom 下 Three 的 FileLoader 会对 response.body 建流；测试只提供它实际读取的字段。
  function glbResponse(buffer: ArrayBuffer) {
    return {
      ok: true,
      status: 200,
      headers: new Headers(),
      body: undefined,
      arrayBuffer: async () => buffer,
    } as unknown as Response;
  }

  // jsdom 的 Request 不接受相对地址；浏览器会按文档地址解析，这里补上同样的解析。
  function stubRequestUrlResolution() {
    const NativeRequest = globalThis.Request;
    vi.stubGlobal(
      'Request',
      class extends NativeRequest {
        constructor(input: RequestInfo | URL, init?: RequestInit) {
          super(
            typeof input === 'string' && input.startsWith('/')
              ? new URL(input, window.location.href).href
              : input,
            init,
          );
        }
      },
    );
  }

  it('loads preloaded cassette bytes through the CSP-safe loader without fetch(blob:)', async () => {
    stubImageDecoding();
    const cassetteUrl = assetUrl(CASSETTE_PATH);
    const glb = readGlb();
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      if (requestUrl(input).endsWith(cassetteUrl)) return glbResponse(glb.slice(0));
      throw new TypeError('Failed to fetch (blocked by connect-src)');
    });

    const bytes = await warmCassette('low');
    expect(bytes?.byteLength).toBeGreaterThan(1_000_000);

    const gltf = await loadGltfWithRetry(cassetteUrl);
    const material = cardPrintMaterial(gltf.scene);
    expect(material.map).toBeInstanceOf(THREE.Texture);
    expect(material.map?.image).toBeTruthy();
    expect(hasBakedCardSurface(gltf.scene)).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(requestUrl(fetchMock.mock.calls[0][0])).toBe(cassetteUrl);
    expect(fetchMock.mock.calls.some(([url]) => requestUrl(url).startsWith('blob:'))).toBe(false);
  });

  it('falls back to the CSP-safe loader when preloaded bytes are unusable and clears the bad cache', async () => {
    stubImageDecoding();
    const cassetteUrl = assetUrl(CASSETTE_PATH);
    const glb = readGlb();
    let requests = 0;
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      if (!requestUrl(input).endsWith(cassetteUrl)) {
        throw new TypeError('Failed to fetch (blocked by connect-src)');
      }
      requests += 1;
      return requests === 1
        ? glbResponse(new Uint8Array([1, 2, 3, 4]).buffer)
        : glbResponse(glb.slice(0));
    });
    stubRequestUrlResolution();

    const preloaded = await warmCassette('low');
    expect(preloaded?.byteLength).toBe(4);

    const gltf = await loadGltfWithRetry(cassetteUrl);
    const material = cardPrintMaterial(gltf.scene);
    expect(material.map).toBeInstanceOf(THREE.Texture);
    expect(hasBakedCardSurface(gltf.scene)).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls.every(([url]) => requestUrl(url).endsWith(cassetteUrl))).toBe(true);
    expect(fetchMock.mock.calls.some(([url]) => requestUrl(url).startsWith('blob:'))).toBe(false);
  });

  it('falls back to the CSP-safe loader when a preloaded fetch fails and does not cache the failure', async () => {
    stubImageDecoding();
    const cassetteUrl = assetUrl(CASSETTE_PATH);
    const glb = readGlb();
    let requests = 0;
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      if (!requestUrl(input).endsWith(cassetteUrl)) {
        throw new TypeError('Failed to fetch (blocked by connect-src)');
      }
      requests += 1;
      if (requests === 1) throw new TypeError('Failed to fetch (offline)');
      return glbResponse(glb.slice(0));
    });
    stubRequestUrlResolution();

    const gltf = await loadGltfWithRetry(cassetteUrl);
    const material = cardPrintMaterial(gltf.scene);
    expect(material.map).toBeInstanceOf(THREE.Texture);
    expect(hasBakedCardSurface(gltf.scene)).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls.every(([url]) => requestUrl(url).endsWith(cassetteUrl))).toBe(true);
    expect(fetchMock.mock.calls.some(([url]) => requestUrl(url).startsWith('blob:'))).toBe(false);
  });

  it.each([
    ['后台页签', true, { onLine: true }],
    ['离线', false, { onLine: false }],
    ['Save-Data', false, { onLine: true, connection: { saveData: true } }],
    ['slow-2g', false, { onLine: true, connection: { effectiveType: 'slow-2g' } }],
    ['2g', false, { onLine: true, connection: { effectiveType: '2g' } }],
    ['3g', false, { onLine: true, connection: { effectiveType: '3g' } }],
  ])(
    '守卫受限（%s）时不加载模型也不缓存失败，恢复后用户重试可正常加载',
    async (_label, hiddenValue, navigatorValue) => {
      stubImageDecoding();
      const cassetteUrl = assetUrl(CASSETTE_PATH);
      const glb = readGlb();
      fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
        if (requestUrl(input).endsWith(cassetteUrl)) return glbResponse(glb.slice(0));
        throw new TypeError('Failed to fetch (blocked by connect-src)');
      });
      const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(hiddenValue);
      vi.stubGlobal('navigator', navigatorValue);

      await expect(loadGltfWithRetry(cassetteUrl)).rejects.toThrow('已暂停探索模型自动加载');
      expect(fetchMock).not.toHaveBeenCalled();

      hidden.mockReturnValue(false);
      vi.stubGlobal('navigator', { onLine: true });
      const gltf = await loadGltfWithRetry(cassetteUrl);
      expect(hasBakedCardSurface(gltf.scene)).toBe(true);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    },
  );

  it('失败后守卫变为受限时停止自动重试，恢复后再次调用可成功', async () => {
    stubImageDecoding();
    const cassetteUrl = assetUrl(CASSETTE_PATH);
    const glb = readGlb();
    let hiddenNow = false;
    let requests = 0;
    const hidden = vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hiddenNow);
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      if (!requestUrl(input).endsWith(cassetteUrl)) {
        throw new TypeError('Failed to fetch (blocked by connect-src)');
      }
      requests += 1;
      if (requests === 1) {
        hiddenNow = true;
        throw new TypeError('Failed to fetch (network)');
      }
      return glbResponse(glb.slice(0));
    });

    await expect(loadGltfWithRetry(cassetteUrl)).rejects.toThrow('已暂停探索模型自动加载');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    hiddenNow = false;
    const gltf = await loadGltfWithRetry(cassetteUrl);
    expect(hasBakedCardSurface(gltf.scene)).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(hidden).toHaveBeenCalled();
  });

  it('受限时定制 URL 的 loadGltfWithRetry 仍会中止未被接管的默认投机预加载', async () => {
    vi.useFakeTimers();
    let aborted = false;
    fetchMock.mockImplementation(
      (_input: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            aborted = true;
            reject(new Error('aborted'));
          });
        }),
    );
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
    const pending = warmCassette('low');
    expect(fetchMock).toHaveBeenCalledOnce();

    hidden.mockReturnValue(true);
    await expect(loadGltfWithRetry('/custom.glb')).rejects.toThrow('已暂停探索模型自动加载');
    expect(aborted).toBe(true);
    expect(await pending).toBeUndefined();
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });
});

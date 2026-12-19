import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createArchiveGltfLoader, hasBakedCardSurface } from './scene-fields';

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
});

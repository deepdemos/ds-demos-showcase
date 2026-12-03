import { readFileSync } from 'node:fs';
import { BoxGeometry, Group, Mesh, MeshBasicMaterial, Texture, Vector3, Box3 } from 'three';
import { GLTFLoader, type GLTF } from 'three/addons/loaders/GLTFLoader.js';
import { afterEach, expect, it, vi } from 'vitest';
import { loadCassette } from './cassette-model';
import { CARD_HEIGHT, CARD_WIDTH } from './scene-runtime/frame-render';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function fixture() {
  const root = new Group();
  const bitmap = { close: vi.fn() };
  const texture = new Texture(bitmap);
  const material = new MeshBasicMaterial({ map: texture });
  material.alphaMap = new Texture(bitmap);
  const geometry = new BoxGeometry(5, 3.7, 0.1);
  const paper = new Mesh(geometry, material);
  paper.name = 'REF_card';
  paper.position.set(-4.5, 1.85, 0.14);
  root.add(paper);
  root.add(new Mesh(geometry, material));
  vi.spyOn(GLTFLoader.prototype, 'loadAsync').mockResolvedValue({ scene: root } as GLTF);
  return { root, paper, texture, material, geometry, bitmap };
}

it('真实 GLB 保留阅读卡面和内嵌资源，格式与尺寸有效', () => {
  const bytes = readFileSync('public/archive/assets/archive-cassette.glb');
  expect(bytes.readUInt32LE(0)).toBe(0x46546c67);
  expect(bytes.readUInt32LE(4)).toBe(2);
  expect(bytes.readUInt32LE(8)).toBe(bytes.length);
  const data = JSON.parse(bytes.subarray(20, 20 + bytes.readUInt32LE(12)).toString());
  expect(data.nodes.some((node: { name: string }) => node.name === 'REF_card')).toBe(true);
  expect(data.buffers.every((buffer: { uri?: string }) => !buffer.uri)).toBe(true);
  expect(
    data.images.every((image: { bufferView?: number }) => image.bufferView !== undefined),
  ).toBe(true);
});

it('加载模型保持比例、投影实际纸面并只释放一次共享资源', async () => {
  const data = fixture();
  const geometryDispose = vi.spyOn(data.geometry, 'dispose');
  const materialDispose = vi.spyOn(data.material, 'dispose');
  const textureDispose = vi.spyOn(data.texture, 'dispose');
  const model = await loadCassette('/archive/assets/archive-cassette.glb');
  model.group.updateMatrixWorld(true);
  const bounds = new Box3().setFromObject(model.group);
  const size = bounds.getSize(new Vector3());
  expect(size.x).toBeLessThanOrEqual(CARD_WIDTH + 1e-6);
  expect(size.y).toBeLessThanOrEqual(CARD_HEIGHT + 1e-6);
  expect(model.paper.width).toBeGreaterThan(0);
  expect(model.paper.height).toBeGreaterThan(0);
  expect(data.material.map).toBeNull();
  model.dispose();
  expect(geometryDispose).toHaveBeenCalledTimes(1);
  expect(materialDispose).toHaveBeenCalledTimes(1);
  expect(textureDispose).toHaveBeenCalledTimes(1);
  expect(data.bitmap.close).toHaveBeenCalledTimes(1);
});

it('模型缺少阅读卡面时失败并释放已解码资源', async () => {
  const data = fixture();
  data.paper.name = '其他部件';
  const geometryDispose = vi.spyOn(data.geometry, 'dispose');
  await expect(loadCassette('/archive/assets/archive-cassette.glb')).rejects.toThrow(
    '缺少阅读卡面',
  );
  expect(geometryDispose).toHaveBeenCalledTimes(1);
  expect(data.bitmap.close).toHaveBeenCalledTimes(1);
});

it('请求失败会传递到场景回退路径', async () => {
  vi.spyOn(GLTFLoader.prototype, 'loadAsync').mockRejectedValue(new Error('HTTP 404'));
  await expect(loadCassette('/missing.glb')).rejects.toThrow('HTTP 404');
});

it('真实 GLB 经加载器释放内嵌位图', async () => {
  const bytes = readFileSync('public/archive/assets/archive-cassette.glb');
  const input = new Uint8Array(bytes).buffer;
  const images = new Map<string, Blob>();
  vi.stubGlobal('URL', {
    createObjectURL(blob: Blob) {
      const url = `blob:archive-test-${images.size}`;
      images.set(url, blob);
      return url;
    },
    revokeObjectURL: vi.fn(),
  });
  vi.stubGlobal('fetch', async (url: string) => ({ blob: async () => images.get(url) }));
  const close = vi.fn();
  const decode = vi.fn(async (blob: Blob) => {
    expect(blob.size).toBeGreaterThan(0);
    return { width: 1, height: 1, close };
  });
  vi.stubGlobal('createImageBitmap', decode);
  const loader = new GLTFLoader();
  vi.spyOn(GLTFLoader.prototype, 'loadAsync').mockImplementation(() =>
    loader.parseAsync(input, ''),
  );
  const model = await loadCassette('/archive/assets/archive-cassette.glb');
  expect(decode).toHaveBeenCalledTimes(1);
  model.dispose();
  expect(close).toHaveBeenCalledTimes(1);
});

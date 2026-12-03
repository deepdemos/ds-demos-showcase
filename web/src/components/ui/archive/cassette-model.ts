import { Box3, Group, Material, Mesh, Texture, Vector3 } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { CARD_HEIGHT, CARD_WIDTH } from './scene-runtime/frame-render';

export const CASSETTE_URL = `${import.meta.env.BASE_URL}archive/assets/archive-cassette.glb`;

export function disposeCassette(root: Group, detachedTextures: Texture[] = []) {
  const geometries = new Set<Mesh['geometry']>();
  const materials = new Set<Material>();
  const textures = new Set<Texture>(detachedTextures);
  const bitmaps = new Set<ImageBitmap>();
  root.traverse((node) => {
    if (!(node instanceof Mesh)) return;
    geometries.add(node.geometry);
    const entries = Array.isArray(node.material) ? node.material : [node.material];
    for (const material of entries) {
      // 多个网格共享材质与贴图，卸载只释放一次。
      for (const value of Object.values(material)) {
        if (value instanceof Texture) textures.add(value);
      }
      materials.add(material);
    }
  });
  for (const geometry of geometries) geometry.dispose();
  for (const material of materials) material.dispose();
  for (const texture of textures) {
    const image = texture.source.data as ImageBitmap | undefined;
    if (typeof image?.close === 'function') bitmaps.add(image);
    texture.dispose();
  }
  // Texture.dispose 只清理 GPU 资源，共享的解码位图也要单独关闭。
  for (const bitmap of bitmaps) bitmap.close();
}

export async function loadCassette(url: string) {
  const { scene: root } = await new GLTFLoader().loadAsync(url);
  try {
    root.updateMatrixWorld(true);
    const bounds = new Box3().setFromObject(root);
    const size = bounds.getSize(new Vector3());
    if (
      bounds.isEmpty() ||
      ![size.x, size.y, size.z].every(Number.isFinite) ||
      size.x <= 0 ||
      size.y <= 0
    ) {
      throw new Error('卡匣模型尺寸无效');
    }
    const paper = root.getObjectByName('REF_card');
    if (!(paper instanceof Mesh)) throw new Error('卡匣缺少阅读卡面');
    const paperBounds = new Box3().setFromObject(paper);
    const center = bounds.getCenter(new Vector3());
    const scale = Math.min(CARD_WIDTH / size.x, CARD_HEIGHT / size.y);
    root.position.sub(center);
    const group = new Group();
    group.add(root);
    group.scale.setScalar(scale);

    // 原贴纸带烘焙文字，动态档案使用 DOM 正文，清空共用贴纸材质的文字纹理。
    const detachedTextures: Texture[] = [];
    const paperMaterials = Array.isArray(paper.material) ? paper.material : [paper.material];
    for (const material of paperMaterials) {
      if ('map' in material) {
        const texture = material.map as Texture | null;
        material.map = null;
        if (texture) detachedTextures.push(texture);
        material.needsUpdate = true;
      }
    }
    return {
      group,
      paper: {
        x: (paperBounds.getCenter(new Vector3()).x - center.x) * scale,
        y: (paperBounds.getCenter(new Vector3()).y - center.y) * scale,
        z: (paperBounds.max.z - center.z) * scale,
        width: (paperBounds.max.x - paperBounds.min.x) * scale,
        height: (paperBounds.max.y - paperBounds.min.y) * scale,
      },
      dispose() {
        group.removeFromParent();
        disposeCassette(root, detachedTextures);
      },
    };
  } catch (error) {
    disposeCassette(root);
    throw error;
  }
}

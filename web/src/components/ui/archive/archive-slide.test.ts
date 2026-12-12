import { afterEach, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import {
  ArchiveSlide,
  SLIDE_ENTER_DURATION_MS,
  SLIDE_EXIT_DURATION_MS,
  SLIDE_SWITCH_DURATION_MS,
} from './archive-slide';
import { COLUMN_SPACING } from './archive-loop';
import { OVERVIEW_LIFT } from './scene-fields';

const MAX_WIDTH = COLUMN_SPACING - 0.46;
const SLIDE_HEIGHT = 1.78;
const CASSETTE_HALF_WIDTH = 2.502;
const CASSETTE_HEIGHT = 3.7066;

afterEach(() => {
  vi.restoreAllMocks();
});

function setup() {
  const drawImage = vi.fn();
  const roundRect = vi.fn();
  const context = {
    clearRect: vi.fn(),
    save: vi.fn(),
    restore: vi.fn(),
    beginPath: vi.fn(),
    roundRect,
    clip: vi.fn(),
    fillRect: vi.fn(),
    drawImage,
  };
  vi.spyOn(
    HTMLCanvasElement.prototype as { getContext(type: '2d'): CanvasRenderingContext2D | null },
    'getContext',
  ).mockReturnValue(context as unknown as CanvasRenderingContext2D);
  const slide = new ArchiveSlide();
  const model = new THREE.Group();
  model.position.set(1, -3, 2);
  model.rotation.x = 0.01;
  const image = { naturalWidth: 1280, naturalHeight: 720 } as HTMLImageElement;
  return { slide, model, image, drawImage, roundRect };
}

it('投影片仅在卡匣完全抬起时入场，右沿零间隙贴死卡匣侧壁且顶沿不超出卡匣高度', () => {
  const { slide, model, image, drawImage } = setup();
  expect(SLIDE_ENTER_DURATION_MS).toBe(720);
  expect(SLIDE_SWITCH_DURATION_MS).toBe(520);
  expect(SLIDE_EXIT_DURATION_MS).toBe(820);

  expect(slide.update(image, model, 0, 0, 1)).toBe(false);
  expect(slide.update(image, model, OVERVIEW_LIFT / 2, 0, 1)).toBe(false);
  expect(slide.update(image, model, OVERVIEW_LIFT - 0.05, 0, 1)).toBe(false);
  expect(slide.update(image, model, OVERVIEW_LIFT + 0.1, 0, 1)).toBe(false);
  expect(slide.mesh.visible).toBe(false);
  expect(drawImage).not.toHaveBeenCalled();

  expect(slide.update(image, model, OVERVIEW_LIFT, 0, 1)).toBe(true);
  expect(slide.mesh.visible).toBe(true);
  const slideWidth = MAX_WIDTH * (977 / 1024);
  const doorX = model.position.x - CASSETTE_HALF_WIDTH;
  expect(slide.mesh.position.x + slideWidth / 2).toBeCloseTo(doorX, 4);
  const topRelative =
    slide.mesh.position.y - model.position.y + (SLIDE_HEIGHT * slide.mesh.scale.y) / 2;
  expect(topRelative).toBeLessThan(CASSETTE_HEIGHT);
  expect(slide.mesh.position.z).toBe(model.position.z);
  expect(slide.mesh.quaternion.equals(model.quaternion)).toBe(true);
  expect(drawImage).toHaveBeenCalledTimes(1);

  expect(slide.update(null, model, OVERVIEW_LIFT, 0, 1)).toBe(true);
  expect(slide.mesh.visible).toBe(false);
  slide.update({ ...image }, model, OVERVIEW_LIFT, 0, 1);
  expect(drawImage).toHaveBeenCalledTimes(2);
  slide.update(image, model, OVERVIEW_LIFT, 1, 1);
  expect(slide.mesh.visible).toBe(false);
  slide.dispose();
});

it('按图片真实比例缩放平面与画布，左圆右直贴死侧槽，四周等宽 12px 白边且下沿对齐', () => {
  const { slide, model, drawImage, roundRect } = setup();
  const doorX = model.position.x - CASSETTE_HALF_WIDTH;

  const fourByThree = { naturalWidth: 1200, naturalHeight: 900 } as HTMLImageElement;
  slide.update(fourByThree, model, OVERVIEW_LIFT, 0, 1);
  expect(roundRect).toHaveBeenLastCalledWith(0, 0, 739, 560, [16, 0, 0, 16]);
  expect(drawImage).toHaveBeenLastCalledWith(fourByThree, 12, 12, 715, 536);
  expect(slide.mesh.scale.x).toBeCloseTo(739 / 1024);
  expect(slide.mesh.scale.y).toBeCloseTo(1);
  expect(slide.mesh.position.x + (MAX_WIDTH * slide.mesh.scale.x) / 2).toBeCloseTo(doorX, 4);
  const standardBottom = slide.mesh.position.y - (SLIDE_HEIGHT * slide.mesh.scale.y) / 2;

  const ultrawide = { naturalWidth: 2560, naturalHeight: 1080 } as HTMLImageElement;
  const versionBeforeResize = slide.mesh.material.version;
  expect(slide.mesh.material.customProgramCacheKey()).toBe('archive-slide-side-door-v1');
  slide.update(ultrawide, model, OVERVIEW_LIFT, 0, 1);
  expect(slide.mesh.material.version).toBe(versionBeforeResize);
  expect(roundRect).toHaveBeenLastCalledWith(0, 0, 1024, 446, [16, 0, 0, 16]);
  expect(drawImage).toHaveBeenLastCalledWith(ultrawide, 12, 12, 1000, 422);
  expect(slide.mesh.scale.x).toBeCloseTo(1);
  expect(slide.mesh.scale.y).toBeCloseTo(446 / 560);
  expect(slide.mesh.position.x + (MAX_WIDTH * slide.mesh.scale.x) / 2).toBeCloseTo(doorX, 4);
  const ultrawideBottom = slide.mesh.position.y - (SLIDE_HEIGHT * slide.mesh.scale.y) / 2;
  expect(ultrawideBottom).toBeCloseTo(standardBottom, 4);

  slide.dispose();
});

it('投影片射线命中，卸载时释放纹理、材质和几何体', () => {
  const { slide, model, image } = setup();
  const scene = new THREE.Scene();
  scene.add(slide.group);
  slide.update(image, model, OVERVIEW_LIFT, 0, 1);
  scene.updateMatrixWorld();
  const ray = new THREE.Raycaster(
    slide.mesh.position.clone().add(new THREE.Vector3(0, 0, 2)),
    new THREE.Vector3(0, 0, -1),
  );
  expect(ray.intersectObject(slide.mesh)[0]?.object).toBe(slide.mesh);
  const released = vi.fn();
  slide.mesh.geometry.addEventListener('dispose', released);
  slide.mesh.material.addEventListener('dispose', released);
  slide.mesh.material.map!.addEventListener('dispose', released);
  slide.dispose();
  expect(released).toHaveBeenCalledTimes(3);
  expect(scene.children).toHaveLength(0);
});

it('沿用文档 720ms 滑出入场后可点，离场在 820ms 内缩回原侧门', () => {
  const { slide, model, image } = setup();
  const step = (ms: number, detail = 0) =>
    slide.update(image, model, OVERVIEW_LIFT, detail, 1, ms, 0, false);

  step(0);
  const startX = slide.mesh.position.x;
  expect(slide.mesh.material.opacity).toBe(0);
  expect(slide.interactive).toBe(false);

  step(360);
  expect(slide.mesh.position.x).toBeLessThan(startX);
  expect(slide.interactive).toBe(false);

  step(720);
  const restX = slide.mesh.position.x;
  expect(restX).toBeLessThan(startX);
  expect(slide.interactive).toBe(true);
  expect(slide.mesh.scale.x).toBeCloseTo(977 / 1024);
  expect(slide.mesh.scale.y).toBeCloseTo(1);

  const old = slide.mesh;
  const oldY = old.position.y;
  step(800, 1);
  expect(slide.interactive).toBe(false);
  model.position.y += 5;
  step(1210, 1);
  expect(old.visible).toBe(true);
  expect(old.position.x).toBeGreaterThan(restX);
  expect(old.position.y).toBeCloseTo(oldY, 4);

  step(1620, 1);
  expect(old.visible).toBe(false);
  slide.dispose();
});

it('切档时旧投影片在前 62% 缩回侧门，新卡匣完全抬起后再按 720ms 滑出', () => {
  const { slide, model, image } = setup();
  const next = { ...image };
  slide.update(image, model, OVERVIEW_LIFT, 0, 1, 0, 0, true);
  const old = slide.mesh;
  const oldRestX = old.position.x;
  expect(old.visible).toBe(true);

  slide.update(next, model, 0, 0, 1, 100, 1, false);
  expect(old.visible).toBe(true);
  expect(slide.mesh.visible).toBe(false);

  slide.update(next, model, OVERVIEW_LIFT * 0.8, 0, 1, 260, 1, false);
  expect(old.position.x).toBeGreaterThan(oldRestX);
  expect(slide.mesh.visible).toBe(false);

  // 520ms * 0.62 = 322ms 后旧投影片收回完毕
  slide.update(next, model, OVERVIEW_LIFT * 0.9, 0, 1, 425, 1, false);
  expect(old.visible).toBe(false);

  // 新卡匣完全抬起后按 720ms 滑出入场
  slide.update(next, model, OVERVIEW_LIFT, 0, 1, 650, 1, false);
  expect(slide.mesh.visible).toBe(true);
  expect(slide.interactive).toBe(false);
  slide.update(next, model, OVERVIEW_LIFT, 0, 1, 1370, 1, false);
  expect(slide.interactive).toBe(true);

  // 后台切回 finish() 立即落定
  slide.update(image, model, OVERVIEW_LIFT, 0, 1, 1500, 0, false);
  slide.finish();
  expect(slide.interactive).toBe(true);
  expect(slide.group.children.filter((m) => m.visible)).toHaveLength(1);
  expect(slide.mesh.material.opacity).toBeCloseTo(0.97);
  slide.dispose();
});

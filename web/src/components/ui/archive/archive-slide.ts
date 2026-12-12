import {
  clamp01,
  easeOutCubic,
  easeOutQuad,
  MIST_HIDE_DURATION_MS,
  MIST_RETURN_DURATION_MS,
  MIST_SWITCH_DURATION_MS,
} from './mist-etch-dissolve';
import * as THREE from 'three';
import { COLUMN_SPACING } from './archive-loop';
import { OVERVIEW_LIFT } from './scene-fields';

const WIDTH = COLUMN_SPACING - 0.46;
// 顶沿收在卡匣高度（3.7066）以内，底沿保持在 1.91 贴合槽口灯带。
const HEIGHT = 1.78;
const BOTTOM_Y = 1.91;
const MAX_CANVAS_WIDTH = 1024;
const MAX_CANVAS_HEIGHT = 560;
const BORDER_PX = 12;
const CORNER_RADIUS = 16;
// 卡匣外包围盒宽约 5.004 且 X 轴归中，左侧门缝位于 model.position.x - 2.502；零间隙贴死不漏光。
const CASSETTE_HALF_WIDTH = 2.502;
const DOOR_CLIP_FEATHER = 0.015;
export const SLIDE_ENTER_DURATION_MS = MIST_RETURN_DURATION_MS;
export const SLIDE_SWITCH_DURATION_MS = MIST_SWITCH_DURATION_MS;
export const SLIDE_EXIT_DURATION_MS = MIST_HIDE_DURATION_MS;
const switchExit = Math.round(MIST_SWITCH_DURATION_MS * 0.62);
// 仅在卡匣完全抬升至总览停驻高度时允许投影片入场，避免抬升中途或从详情回落中途提前显现。
const FULL_LIFT_MIN = OVERVIEW_LIFT - 0.015;
const FULL_LIFT_MAX = OVERVIEW_LIFT + 0.02;

// 在卡匣局部平面构图，补偿总览斜视造成的横向压缩。
class SlideLayer {
  private doorX = 0;
  private restX = 0;
  private open = 0;
  private fullOpacity = 0;
  private baseDoorX = 0;
  private baseRestX = 0;
  private baseY = 0;
  private baseOpen = 0;
  private baseOpacity = 0;
  private fitScaleX = 1;
  private fitScaleY = 1;
  // x: 侧门裁切 UV（<=x 完全实显，>x 在门缝内侧渐隐并丢弃，零缝隙贴死且绝不压过卡匣正面）
  private readonly clip = { value: new THREE.Vector4(2, DOOR_CLIP_FEATHER, 0, 1) };
  readonly mesh = new THREE.Mesh(
    new THREE.PlaneGeometry(WIDTH, HEIGHT),
    new THREE.MeshBasicMaterial({
      transparent: true,
      depthWrite: false,
      toneMapped: false,
      fog: false,
    }),
  );
  private image: HTMLImageElement | null = null;
  private readonly canvas = document.createElement('canvas');
  private texture: THREE.CanvasTexture;

  private readonly light = { value: 0 };

  constructor() {
    this.canvas.width = MAX_CANVAS_WIDTH;
    this.canvas.height = MAX_CANVAS_HEIGHT;
    this.texture = this.createTexture();
    this.mesh.name = 'archive-slide';
    this.mesh.material.map = this.texture;
    this.mesh.material.customProgramCacheKey = () => 'archive-slide-side-door-v1';
    // 在卡匣左侧门缝处按 UV 裁切并引入下沿灯带暖光，使投影片从卡匣侧壁无缝滑出而不压过卡匣正面。
    this.mesh.material.onBeforeCompile = (shader) => {
      shader.uniforms.slideLight = this.light;
      shader.uniforms.slideClip = this.clip;
      shader.fragmentShader =
        'uniform float slideLight; uniform vec4 slideClip;\n' +
        shader.fragmentShader.replace(
          '#include <map_fragment>',
          `
        float doorMask = 1.0 - smoothstep(slideClip.x, slideClip.x + slideClip.y, vMapUv.x);
        if (doorMask <= 0.001) discard;
        if (slideClip.z <= 0.001) {
          diffuseColor *= texture2D(map, vMapUv);
        } else {
          diffuseColor *= texture2D(map, vMapUv, log2(1.0 + slideClip.z));
        }
        diffuseColor.a *= doorMask;
        diffuseColor.rgb *= slideClip.w;
        float edgeLight = (1.0 - smoothstep(0.0, 0.15, vMapUv.y)) * slideLight;
        diffuseColor.rgb += vec3(0.42, 0.19, 0.035) * edgeLight;
      `,
        );
    };
    this.mesh.visible = false;
  }

  private get slideWidth() {
    return WIDTH * this.fitScaleX;
  }

  private createTexture() {
    const texture = new THREE.CanvasTexture(this.canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = 4;
    return texture;
  }

  private paint(image: HTMLImageElement) {
    const maxInnerW = MAX_CANVAS_WIDTH - BORDER_PX * 2;
    const maxInnerH = MAX_CANVAS_HEIGHT - BORDER_PX * 2;
    const fit = Math.min(maxInnerW / image.naturalWidth, maxInnerH / image.naturalHeight);
    const width = Math.max(1, Math.round(image.naturalWidth * fit));
    const height = Math.max(1, Math.round(image.naturalHeight * fit));
    const canvasW = Math.min(MAX_CANVAS_WIDTH, width + BORDER_PX * 2);
    const canvasH = Math.min(MAX_CANVAS_HEIGHT, height + BORDER_PX * 2);
    const resized = this.canvas.width !== canvasW || this.canvas.height !== canvasH;
    if (resized) {
      this.canvas.width = canvasW;
      this.canvas.height = canvasH;
    }
    this.fitScaleX = canvasW / MAX_CANVAS_WIDTH;
    this.fitScaleY = canvasH / MAX_CANVAS_HEIGHT;

    const ctx = this.canvas.getContext('2d')!;
    ctx.clearRect(0, 0, canvasW, canvasH);
    ctx.save();
    ctx.beginPath();
    // 左侧外沿保持圆角，右侧直边无缝嵌合进卡匣侧槽。
    ctx.roundRect(0, 0, canvasW, canvasH, [CORNER_RADIUS, 0, 0, CORNER_RADIUS]);
    ctx.clip();
    ctx.fillStyle = 'rgba(252,244,226,0.68)';
    ctx.fillRect(0, 0, canvasW, canvasH);
    ctx.drawImage(image, (canvasW - width) / 2, (canvasH - height) / 2, width, height);
    ctx.restore();

    if (resized) {
      // WebGL2 texStorage2D 分配的纹理尺寸不可变，画布尺寸变化时重建纹理避免驱动报错。
      // map 始终非空，不改着色器宏定义，无需触发 material.needsUpdate 重建管线。
      this.texture.dispose();
      this.texture = this.createTexture();
      this.mesh.material.map = this.texture;
    }
    this.texture.needsUpdate = true;
  }

  private applySlidePose(doorX: number, restX: number, open: number, baseOpacity: number) {
    const slideW = this.slideWidth;
    const closedOffset = slideW * (1 + DOOR_CLIP_FEATHER);
    const clampedOpen = clamp01(open);
    this.open = clampedOpen;
    const centerX = restX + (1 - clampedOpen) * closedOffset;
    this.mesh.position.x = centerX;
    const leftEdge = centerX - slideW * 0.5;
    // clipU 精确对应卡匣左侧门缝在投影片上的 UV 位置：open=0 时完全藏入卡匣，open=1 时整张实显并零间隙贴壁。
    const clipU = (doorX - leftEdge) / slideW;
    const blur = (1 - clampedOpen) * 2.2;
    const bloom = 1 + Math.sin(clampedOpen * Math.PI) * 0.09;
    this.clip.value.set(clipU, DOOR_CLIP_FEATHER, blur, bloom);
    this.mesh.material.opacity = baseOpacity * clamp01(clampedOpen * 2.2);
  }

  bind(photo: HTMLImageElement) {
    if (this.image !== photo) this.paint(photo);
    this.image = photo;
    this.mesh.visible = true;
  }

  place(model: THREE.Group, lift: number, light: number) {
    this.light.value = THREE.MathUtils.clamp(light, 0, 1);
    const progress = THREE.MathUtils.smoothstep(lift, 0, OVERVIEW_LIFT);
    const slideW = this.slideWidth;
    this.doorX = model.position.x - CASSETTE_HALF_WIDTH;
    // 右沿直接贴死卡匣左侧壁（零间隙），消除漏光空缝。
    this.restX = this.doorX - slideW * 0.5;
    this.mesh.position.copy(model.position);
    this.mesh.position.x = this.restX;
    // 下沿固定在 BOTTOM_Y（1.91）贴合槽口灯带，顶沿不超过卡匣顶缘（3.7066）。
    this.mesh.position.y += BOTTOM_Y + HEIGHT * this.fitScaleY * 0.5 - (1 - progress) * 1.08;
    this.mesh.quaternion.copy(model.quaternion);
    this.mesh.scale.set(this.fitScaleX, this.fitScaleY, 1);
    this.open = 1;
    this.fullOpacity = 0.97 * progress;
    this.clip.value.set(1, DOOR_CLIP_FEATHER, 0, 1);
    this.mesh.material.opacity = this.fullOpacity;
  }

  settle() {
    this.mesh.position.x = this.restX;
    this.mesh.position.y = this.baseY;
    this.mesh.material.opacity = this.fullOpacity;
    this.mesh.scale.set(this.fitScaleX, this.fitScaleY, 1);
    this.open = 1;
    this.clip.value.set(1, DOOR_CLIP_FEATHER, 0, 1);
  }

  reveal(t: number) {
    const open = easeOutCubic(clamp01(t));
    this.applySlidePose(this.doorX, this.restX, open, this.fullOpacity);
  }

  // 保留中断瞬间的门缝与抽出进度，收回时按原路缩回旧卡匣侧门，不再追随下一张卡或详情镜头。
  freeze() {
    this.baseDoorX = this.doorX;
    this.baseRestX = this.restX;
    this.baseY = this.mesh.position.y;
    this.baseOpen = this.open;
    this.baseOpacity = this.fullOpacity;
  }

  hide(t: number) {
    const clampedT = clamp01(t);
    const open = this.baseOpen * (1 - easeOutQuad(clampedT));
    this.mesh.position.y = this.baseY;
    this.applySlidePose(this.baseDoorX, this.baseRestX, open, this.baseOpacity);
    this.mesh.visible = clampedT < 1 && open > 0.001;
  }

  dispose() {
    this.mesh.removeFromParent();
    this.texture.dispose();
    this.mesh.material.dispose();
    this.mesh.geometry.dispose();
    this.image = null;
  }
}

export class ArchiveSlide {
  readonly group = new THREE.Group();
  private current = new SlideLayer();
  private outgoing = new SlideLayer();
  private photo: HTMLImageElement | null = null;
  private index = -1;
  private exitStart = 0;
  private exitSwitch = false;
  private enterStart = 0;
  private enterSwitch = false;
  private entering = false;
  private switchAt = -Infinity;

  constructor() {
    this.group.add(this.current.mesh, this.outgoing.mesh);
  }

  get mesh() {
    return this.current.mesh;
  }
  get interactive() {
    return this.mesh.visible && !this.entering && this.mesh.material.opacity > 0.5;
  }

  update(
    photo: HTMLImageElement | null | undefined,
    model: THREE.Group,
    lift: number,
    detail: number,
    light: number,
    now = 0,
    index = 0,
    immediate = true,
  ) {
    const changedIndex = this.index !== index;
    const valid =
      photo && photo.naturalWidth > 0 && photo.naturalHeight > 0 && detail < 0.24 ? photo : null;
    const fullyLifted = lift >= FULL_LIFT_MIN && lift <= FULL_LIFT_MAX;
    const next = fullyLifted ? valid : null;
    let dirty = false;
    if (this.photo && (this.photo !== next || changedIndex)) {
      const switching = detail < 0.24 && (changedIndex || !!valid);
      this.switchAt = switching ? now : -Infinity;
      if (!immediate && this.mesh.material.opacity > 0.01) {
        this.current.freeze();
        [this.current, this.outgoing] = [this.outgoing, this.current];
        this.exitStart = now;
        this.exitSwitch = switching;
      }
      this.mesh.visible = false;
      this.photo = null;
      this.entering = false;
      dirty = true;
    }
    this.index = index;
    if (this.outgoing.mesh.visible) {
      this.outgoing.hide(
        immediate
          ? 1
          : clamp01(
              (now - this.exitStart) / (this.exitSwitch ? switchExit : SLIDE_EXIT_DURATION_MS),
            ),
      );
      dirty = true;
    }
    if (!next) return dirty;
    if (this.photo !== next) {
      this.photo = next;
      this.current.bind(next);
      this.enterSwitch = now - this.switchAt < SLIDE_SWITCH_DURATION_MS;
      this.enterStart = now;
      this.entering = true;
      this.switchAt = -Infinity;
    }
    this.current.place(model, lift, light);
    if (this.entering) {
      this.current.freeze();
      const duration = this.enterSwitch ? SLIDE_SWITCH_DURATION_MS : SLIDE_ENTER_DURATION_MS;
      const t = immediate ? 1 : clamp01((now - this.enterStart) / duration);
      this.current.reveal(t);
      this.entering = t < 1;
      dirty = true;
    }
    return dirty;
  }

  finish() {
    this.outgoing.mesh.visible = false;
    if (this.entering) this.current.settle();
    this.entering = false;
    this.switchAt = -Infinity;
  }

  dispose() {
    this.current.dispose();
    this.outgoing.dispose();
    this.group.removeFromParent();
    this.photo = null;
  }
}

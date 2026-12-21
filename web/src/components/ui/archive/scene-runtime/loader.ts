import * as THREE from 'three';
import { ArchiveShadowCoverage } from '../archive-draw-coverage';
import { ARRAY_ROLES, surfaceName, surfaceRole } from '../archive-surfaces';
import { poolCell, LOOP_COLUMNS, LOOP_ROWS } from '../archive-loop';
import { labelMarkSvg } from '../brand';
import { hasBakedCardSurface, loadGltfWithRetry, normalizeArchiveScene } from '../scene-fields';
import {
  LABEL_HEIGHT,
  LABEL_SCALE,
  LABEL_WIDTH,
  OVERVIEW_BADGE_HEIGHT,
  OVERVIEW_BADGE_SCALE,
  OVERVIEW_BADGE_WIDTH,
} from '../scene-card-painting';
import {
  configureArraySurfaceMaterial,
  configureSelectedSurfaceMaterial,
  selectArrayShadowSource,
} from '../scene-materials';
import type { ArchiveSceneRuntime } from './runtime-types';

export const loaderSceneMethods = {
  async load(
    this: ArchiveSceneRuntime,
    assetUrl = this.resolveAssetUrl('assets/archive-cassette.glb'),
  ) {
    // The label mark and the model download share one wait: decoding the tiny
    // SVG before the multi-hundred-KB GLB used to be pure added latency.
    this.labelMark.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(labelMarkSvg)}`;
    const [, gltf] = await Promise.all([
      // A failed decode leaves the mark out of the label; the archive still loads.
      this.labelMark.decode().catch((error) => console.warn('[label] mark decode failed', error)),
      loadGltfWithRetry(assetUrl),
    ]);
    if (this.disposed) return;
    gltf.scene.updateMatrixWorld(true);
    const normalized = normalizeArchiveScene(gltf.scene);
    // 退场池与着色器预热只取决于模型是否含 card 卡面层，不看烘焙贴图本次是否解码成功。
    // 解码失败时卡面退化为纯色、且不挂旧版铭牌平面，属于可接受的视觉降级；
    // 但 hasBakedCardTexture 仍必须为 true，否则会回退无池路径并在退场时同步重编译卡死。
    this.hasBakedCardTexture = hasBakedCardSurface(gltf.scene);
    const meshes: THREE.Mesh[] = [];
    gltf.scene.traverse((o) => {
      if (o instanceof THREE.Mesh) meshes.push(o);
    });
    const poolCount = LOOP_COLUMNS * LOOP_ROWS;
    const capacity = this.instanceCapacity;
    for (let index = 0; index < poolCount; index++) {
      const cell = poolCell(index);
      this.cells.push(cell);
    }
    // 新模型把整张卡面印在贴纸上，旧模型把铭牌单独做成一块小板。
    // 有卡面角色时不再叠加独立标签平面，否则两层文字会互相盖住。
    let hasCardSurface = false;
    let cardPlaneZ = -Infinity;
    let glassFrontZ = -Infinity;
    for (const mesh of meshes) {
      const geom = mesh.geometry
        .clone()
        .applyMatrix4(mesh.matrixWorld)
        .translate(normalized.offset.x, normalized.offset.y, normalized.offset.z)
        .scale(1, 1, 1);
      const source = mesh.material as THREE.MeshStandardMaterial;
      const name = surfaceName(source.name);
      const role = surfaceRole(name);
      if (role === 'glass') {
        if (!geom.boundingBox) geom.computeBoundingBox();
        if (geom.boundingBox) {
          glassFrontZ = Math.max(glassFrontZ, geom.boundingBox.max.z);
        }
      }
      if (role === 'card') {
        geom.computeBoundingBox();
        if (geom.boundingBox) cardPlaneZ = Math.max(cardPlaneZ, geom.boundingBox.max.z);
      }
      const mat = source.clone() as THREE.MeshPhysicalMaterial;
      if (configureSelectedSurfaceMaterial(mat, name, role)) {
        hasCardSurface = true;
      }
      if (this.softwareWebGL && mat.transmission > 0) {
        // 软件光栅化下关闭透射二次全场景 pass，改用轻量半透明避免阻塞主线程。
        mat.transmission = 0;
        mat.transparent = true;
        mat.opacity = role === 'edge' ? 0.85 : 0.35;
        mat.depthWrite = false;
      }
      if (role === 'ink') continue;
      const selectedMesh = new THREE.Mesh(geom, mat);
      selectedMesh.userData.surface = name;
      selectedMesh.castShadow = role === 'diffuser' || role === 'shell' || role === 'frame';
      selectedMesh.receiveShadow =
        role === 'shell' || role === 'frame' || role === 'card' || role === 'seal';
      if (mat.transmission === 0) selectedMesh.renderOrder = -5;
      this.model.add(selectedMesh);
      // Keep the readable shell, frame, optical edge, card, seal and fastener
      // layers in tightly packed rows. Sub-millimetre typography stays selected.
      if (!ARRAY_ROLES.has(role)) {
        this.appearance.register(name, mat);
        continue;
      }
      if (!geom.boundingBox) geom.computeBoundingBox();
      // Stacked overview cards completely occlude background printed card faces and rear shells/frames.
      // Register mat as both high & low so CardAppearance keeps these non-instanced exterior parts opaque.
      if (
        role === 'card' ||
        ((role === 'shell' || role === 'frame') && geom.boundingBox && geom.boundingBox.max.z < 0)
      ) {
        this.appearance.register(name, mat, mat);
        continue;
      }
      const arrayMat = mat.clone();
      configureArraySurfaceMaterial(arrayMat, role, this.lightingLook);
      if (this.softwareWebGL && arrayMat.transmission > 0) {
        arrayMat.transmission = 0;
        arrayMat.transparent = true;
        arrayMat.opacity = 0.35;
        arrayMat.depthWrite = false;
      }
      this.appearance.register(name, mat, arrayMat);
      this.slotLightAttribute ??= new THREE.InstancedBufferAttribute(
        new Float32Array(capacity),
        1,
      ).setUsage(THREE.DynamicDrawUsage);
      this.neighborLightAttribute ??= new THREE.InstancedBufferAttribute(
        new Float32Array(capacity),
        1,
      ).setUsage(THREE.DynamicDrawUsage);
      this.lateralLightAttribute ??= new THREE.InstancedBufferAttribute(
        new Float32Array(capacity),
        1,
      ).setUsage(THREE.DynamicDrawUsage);
      this.topRailLightAttribute ??= new THREE.InstancedBufferAttribute(
        new Float32Array(capacity),
        1,
      ).setUsage(THREE.DynamicDrawUsage);
      geom.setAttribute('archiveSlotLight', this.slotLightAttribute);
      geom.setAttribute('archiveSlotReflection', this.neighborLightAttribute);
      geom.setAttribute('archiveSlotLateral', this.lateralLightAttribute);
      geom.setAttribute('archiveSlotTopRail', this.topRailLightAttribute);
      this.installOverviewUnderlight(arrayMat, role, 'neighbor', true);
      const inst = new THREE.InstancedMesh(geom, arrayMat, capacity);
      // All surfaces move rigidly together; share the transform buffer on the GPU.
      inst.instanceMatrix =
        this.instances[0]?.instanceMatrix ?? inst.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      inst.castShadow = role === 'diffuser' || role === 'shell' || role === 'frame';
      inst.receiveShadow = role === 'shell' || role === 'frame' || role === 'seal';
      inst.frustumCulled = false;
      inst.userData.surfaceRole = role;
      inst.renderOrder =
        arrayMat.transmission > 0
          ? 0
          : role === 'frame' || role === 'seal'
            ? -4
            : role === 'shell'
              ? -3
              : -2;
      this.instances.push(inst);
      this.scene.add(inst);
    }
    this.glassFrontZ = Number.isFinite(glassFrontZ) ? glassFrontZ : 0.0505;
    this.cardPlaneZ = Number.isFinite(cardPlaneZ) ? cardPlaneZ : 0.255;
    // 投影来源按角色兜底：旧模型用 diffuser，新模型没有这个件，退到主体或卡面。
    // 旧代码用非空断言取第一个 castShadow 网格，换模型会直接抛错。
    const shadowSource = selectArrayShadowSource(this.instances);
    if (shadowSource) {
      this.shadowCoverage = new ArchiveShadowCoverage(shadowSource);
      this.scene.add(this.shadowCoverage.mesh);
      for (const inst of this.instances) inst.castShadow = false;
    } else {
      console.warn('[archive] asset has no array surface; shadows skipped');
    }
    this.appearance.prepare(this.model);
    this.applyOverviewUnderlight(this.model, 'selected');
    this.appearance.apply(this.model, 0);
    // 铭牌画布始终准备好：供无烘焙卡面模型与渲染失效校验使用。
    // 2x the authored layout: the label plane is sampled at roughly a fifth of
    // its texture width in the detail shot, so 1024 px read as a smudge.
    this.labelCanvas.width = LABEL_WIDTH * LABEL_SCALE;
    this.labelCanvas.height = LABEL_HEIGHT * LABEL_SCALE;
    this.labelTexture = new THREE.CanvasTexture(this.labelCanvas);
    this.labelTexture.colorSpace = THREE.SRGBColorSpace;
    this.labelTexture.anisotropy = this.renderer.capabilities.getMaxAnisotropy();
    this.overviewBadgeCanvas.width = OVERVIEW_BADGE_WIDTH * OVERVIEW_BADGE_SCALE;
    this.overviewBadgeCanvas.height = OVERVIEW_BADGE_HEIGHT * OVERVIEW_BADGE_SCALE;
    this.overviewBadgeTexture = new THREE.CanvasTexture(this.overviewBadgeCanvas);
    // Hardware sRGB decoding keeps badge filtering in linear light.
    this.overviewBadgeTexture.colorSpace = THREE.SRGBColorSpace;
    this.overviewBadgeTexture.anisotropy = this.renderer.capabilities.getMaxAnisotropy();
    this.overviewBadgeUniform.value = this.overviewBadgeTexture;
    const hoverFallbackCanvas = document.createElement('canvas');
    hoverFallbackCanvas.width = 4;
    hoverFallbackCanvas.height = 4;
    const hoverBadge = new THREE.CanvasTexture(hoverFallbackCanvas);
    hoverBadge.colorSpace = THREE.SRGBColorSpace;
    hoverBadge.anisotropy = this.overviewBadgeTexture.anisotropy;
    this.hoverBadgeFallback = hoverBadge;
    this.hoverBadgeUniform.value = hoverBadge;
    if (hasCardSurface) {
      // 总览与离场副本共享 GLB 的烘焙卡面（不挂载旧版独立铭牌平面），跳过冗余的 2048×880 铭牌绘制。
      this.drawFullOverviewBadge(0);
    } else {
      // 旧模型：单独一块铭牌平面，贴在盖板前面。
      const label = new THREE.Mesh(
        new THREE.PlaneGeometry(0.99, 0.46),
        new THREE.MeshBasicMaterial({
          map: this.labelTexture,
          toneMapped: false,
          transparent: true,
          depthWrite: false,
        }),
      );
      label.position.set(-1.36, 3.04, 0.255);
      this.model.add(label);
      this.drawLabel(0);
      this.drawFullOverviewBadge(0);
    }
    this.model.updateMatrixWorld(true);
    this.modelBounds.setFromObject(this.model);
    this.initDetailStickerMesh();
    this.initDetailCoverMesh();
    this.initHoverStickerMesh();
    this.initDetailToggleMesh();
    this.scene.add(this.model);
    this.model.position.copy(this.cellPosition(this.selectedCell));
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    if (this.disposed) return;
    await this.prewarmOutgoingPrograms();
    if (this.disposed) return;
    this.loaded = true;
    this.redrawDetailSticker();
    this.flushDetailCover();
  },
};

export type LoaderSceneMethods = typeof loaderSceneMethods;

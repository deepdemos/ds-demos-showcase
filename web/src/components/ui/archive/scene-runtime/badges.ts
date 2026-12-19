import * as THREE from 'three';
import { InstanceUpdates } from '../instance-updates';
import { drawDetailToggleTrigger } from '../detail-card-surface';
import { modelProvider } from '../model-provider';
import {
  MAX_OVERVIEW_FULL_CACHE,
  MAX_OVERVIEW_HEADER_CACHE,
  OVERVIEW_BADGE_HEIGHT,
  OVERVIEW_BADGE_SCALE,
  OVERVIEW_BADGE_WIDTH,
  OVERVIEW_HEADER_FRACTION,
  OVERVIEW_HEADER_HEIGHT,
  OVERVIEW_HEADER_SCALE,
  OVERVIEW_SETTLE_SCALE,
  paintFullBadgeCanvas,
} from '../scene-card-painting';
import type { ArchiveSceneRuntime } from './runtime-types';

export const badgesSceneMethods = {
  bindOverviewHeaderBadge(this: ArchiveSceneRuntime, index: number) {
    if (!this.overviewBadgeTexture) return;
    const record = this.data.records[index];
    const cover = this.data.resolveRecordCover(record, index);
    if (cover && !this.cardPhotoSrc.has(index)) {
      this.loadCardPhoto(cover, index, false);
    }
    const provider = modelProvider(record?.en ?? '');
    const providerReady = !provider || Boolean(this.getModelProviderLogo(record?.en ?? ''));
    let entry = this.overviewHeaderCache.get(index);
    if (entry && (!provider || entry.providerLoaded || !providerReady)) {
      this.overviewHeaderCache.delete(index);
      this.overviewHeaderCache.set(index, entry);
      this.overviewBadgeUniform.value = entry.texture;
      this.overviewBadgeHeightFraction.value = OVERVIEW_HEADER_FRACTION;
      this.overviewBadgeHeadingEdge.value = entry.headingEdge;
      return;
    }
    if (!entry) {
      if (this.overviewHeaderCache.size >= MAX_OVERVIEW_HEADER_CACHE) {
        const oldestKey = this.overviewHeaderCache.keys().next().value;
        if (oldestKey !== undefined) {
          const oldest = this.overviewHeaderCache.get(oldestKey);
          this.overviewHeaderCache.delete(oldestKey);
          if (oldest) entry = oldest;
        }
      }
      if (!entry) {
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(OVERVIEW_BADGE_WIDTH * OVERVIEW_HEADER_SCALE);
        canvas.height = Math.round(OVERVIEW_HEADER_HEIGHT * OVERVIEW_HEADER_SCALE);
        const texture = new THREE.CanvasTexture(canvas);
        texture.colorSpace = THREE.SRGBColorSpace;
        texture.anisotropy = this.badgeAnisotropy();
        entry = {
          canvas,
          texture,
          headingEdge: 1,
          providerLoaded: false,
        };
      }
    } else {
      this.overviewHeaderCache.delete(index);
    }
    const c = entry.canvas.getContext('2d', { willReadFrequently: true });
    if (!c) {
      if (this.overviewBadgeUniform.value === entry.texture) {
        this.overviewBadgeUniform.value = this.overviewBadgeTexture;
        this.overviewBadgeHeightFraction.value = 1;
      }
      entry.texture.dispose();
      return;
    }
    c.save();
    c.setTransform(OVERVIEW_HEADER_SCALE, 0, 0, OVERVIEW_HEADER_SCALE, 0, 0);
    c.clearRect(0, 0, OVERVIEW_BADGE_WIDTH, OVERVIEW_HEADER_HEIGHT);
    const headingBottom = this.drawOverviewHeading(c, index, true);
    const noteBottom = drawDetailToggleTrigger(c, this.currentDetailSurfaceState(false));
    c.restore();
    const headingEdge = Math.min(
      OVERVIEW_HEADER_HEIGHT - 2,
      Math.max(headingBottom + 20, noteBottom + 16),
    );
    entry.headingEdge = 1 - headingEdge / OVERVIEW_BADGE_HEIGHT;
    entry.providerLoaded = providerReady;
    entry.texture.needsUpdate = true;
    this.overviewHeaderCache.set(index, entry);
    this.overviewBadgeUniform.value = entry.texture;
    this.overviewBadgeHeightFraction.value = OVERVIEW_HEADER_FRACTION;
    this.overviewBadgeHeadingEdge.value = entry.headingEdge;
  },
  bindOverviewFullBadge(this: ArchiveSceneRuntime, index: number) {
    if (!this.overviewBadgeTexture) return;
    const record = this.data.records[index];
    const cover = this.data.resolveRecordCover(record, index);
    if (cover && !this.cardPhotoSrc.has(index)) {
      this.loadCardPhoto(cover, index, false);
    }
    const provider = modelProvider(record?.en ?? '');
    const providerReady = !provider || Boolean(this.getModelProviderLogo(record?.en ?? ''));
    const photo = this.cardPhotos.get(index);
    const hasPhoto = Boolean(photo?.naturalWidth && photo.naturalHeight);
    let entry = this.overviewFullCache.get(index);
    if (
      entry &&
      entry.hasPhoto === hasPhoto &&
      (!provider || entry.providerLoaded || !providerReady)
    ) {
      this.overviewFullCache.delete(index);
      this.overviewFullCache.set(index, entry);
      this.overviewBadgeUniform.value = entry.texture;
      this.overviewBadgeHeightFraction.value = 1;
      this.overviewBadgeHeadingEdge.value = entry.headingEdge;
      return;
    }
    if (!entry) {
      if (this.overviewFullCache.size >= MAX_OVERVIEW_FULL_CACHE) {
        const oldestKey = this.overviewFullCache.keys().next().value;
        if (oldestKey !== undefined) {
          const oldest = this.overviewFullCache.get(oldestKey);
          this.overviewFullCache.delete(oldestKey);
          if (oldest) entry = oldest;
        }
      }
      if (!entry) {
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(OVERVIEW_BADGE_WIDTH * OVERVIEW_SETTLE_SCALE);
        canvas.height = Math.round(OVERVIEW_BADGE_HEIGHT * OVERVIEW_SETTLE_SCALE);
        const texture = new THREE.CanvasTexture(canvas);
        texture.colorSpace = THREE.SRGBColorSpace;
        texture.anisotropy = this.badgeAnisotropy();
        entry = {
          canvas,
          texture,
          headingEdge: 1,
          providerLoaded: false,
          hasPhoto: false,
        };
      }
    } else {
      this.overviewFullCache.delete(index);
    }
    const headingEdgeNormalized = this.renderFullBadgeCanvas(
      entry.canvas,
      index,
      OVERVIEW_SETTLE_SCALE,
    );
    if (headingEdgeNormalized === null) {
      if (this.overviewBadgeUniform.value === entry.texture) {
        this.overviewBadgeUniform.value = this.overviewBadgeTexture;
        this.overviewBadgeHeightFraction.value = 1;
      }
      entry.texture.dispose();
      return;
    }
    entry.headingEdge = headingEdgeNormalized;
    entry.providerLoaded = providerReady;
    entry.hasPhoto = hasPhoto;
    entry.texture.needsUpdate = true;
    this.overviewFullCache.set(index, entry);
    this.overviewBadgeUniform.value = entry.texture;
    this.overviewBadgeHeightFraction.value = 1;
    this.overviewBadgeHeadingEdge.value = headingEdgeNormalized;
  },
  ensureFullOverviewBadge(this: ArchiveSceneRuntime, index: number) {
    if (
      this.overviewBadgeFullIndex === index &&
      !this.overviewBadgeFullDirty &&
      this.overviewBadgeTexture
    ) {
      this.overviewBadgeUniform.value = this.overviewBadgeTexture;
      this.overviewBadgeHeightFraction.value = 1;
      this.overviewBadgeHeadingEdge.value = this.overviewBadgeFullHeadingEdge;
      return;
    }
    this.drawFullOverviewBadge(index);
  },
  flushOverviewBadge(this: ArchiveSceneRuntime) {
    if (
      this.intro ||
      (this.rearrange && this.rearrange.swapStage < 3) ||
      !this.overviewBadgeTexture
    )
      return;
    if (this.isDetailBadgeActive()) {
      if (
        !this.overviewBadgeDirty &&
        !this.overviewBadgeFullDirty &&
        this.overviewBadgeFullIndex === this.selectedIndex &&
        this.overviewBadgeUniform.value === this.overviewBadgeTexture
      )
        return;
      this.overviewBadgeDirty = false;
      this.ensureFullOverviewBadge(this.selectedIndex);
      return;
    }
    // Keep the cached header during a burst/drag and bind the cached settled card once idle.
    if (
      !this.holdingArchive &&
      !this.archiveMomentum &&
      this.clock >= this.overviewBadgeFullAfter
    ) {
      const cachedFull = this.overviewFullCache.get(this.selectedIndex);
      if (
        !this.overviewBadgeDirty &&
        cachedFull &&
        this.overviewBadgeUniform.value === cachedFull.texture
      ) {
        return;
      }
      this.overviewBadgeDirty = false;
      this.bindOverviewFullBadge(this.selectedIndex);
    } else if (this.overviewBadgeDirty) {
      this.overviewBadgeDirty = false;
      this.bindOverviewHeaderBadge(this.selectedIndex);
    }
  },
  renderFullBadgeCanvas(
    this: ArchiveSceneRuntime,
    canvas: HTMLCanvasElement,
    index: number,
    scale: number,
  ): number | null {
    const record = this.data.records[index];
    const cover = this.data.resolveRecordCover(record, index);
    if (cover && !this.cardPhotoSrc.has(index)) {
      this.loadCardPhoto(cover, index, false);
    }
    const interactive = canvas === this.overviewBadgeCanvas && this.isDetailBadgeActive();
    const painted = paintFullBadgeCanvas({
      canvas,
      record,
      scale,
      surfaceState: this.currentDetailSurfaceState(interactive),
      getProviderLogo: (model) => this.getModelProviderLogo(model),
    });
    if (!painted) return null;
    return painted.headingEdgeNormalized;
  },
  drawFullOverviewBadge(this: ArchiveSceneRuntime, index: number) {
    if (!this.overviewBadgeTexture) return;
    if (index === this.selectedIndex) this.pendingOverviewBadgeRefresh = false;
    const headingEdgeNormalized = this.renderFullBadgeCanvas(
      this.overviewBadgeCanvas,
      index,
      OVERVIEW_BADGE_SCALE,
    );
    if (headingEdgeNormalized === null) return;
    this.overviewBadgeFullHeadingEdge = headingEdgeNormalized;
    this.overviewBadgeHeadingEdge.value = headingEdgeNormalized;
    this.overviewBadgeFullIndex = index;
    this.overviewBadgeFullDirty = false;
    this.overviewBadgeUniform.value = this.overviewBadgeTexture;
    this.overviewBadgeHeightFraction.value = 1;
    this.overviewBadgeTexture.needsUpdate = true;
  },
  ensureInstanceCapacity(this: ArchiveSceneRuntime, required: number) {
    if (!this.instances.length || required <= this.instanceCapacity) return;
    const capacity = Math.max(required, this.instanceCapacity * 2);
    const matrix = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 16), 16).setUsage(
      THREE.DynamicDrawUsage,
    );
    matrix.array.set(this.instances[0].instanceMatrix.array);
    for (const inst of this.instances) {
      inst.dispose();
      inst.instanceMatrix = matrix;
    }
    const previousSlotLight = this.slotLightAttribute;
    this.slotLightAttribute = new THREE.InstancedBufferAttribute(
      new Float32Array(capacity),
      1,
    ).setUsage(THREE.DynamicDrawUsage);
    if (previousSlotLight) this.slotLightAttribute.array.set(previousSlotLight.array);
    const previousNeighborLight = this.neighborLightAttribute;
    this.neighborLightAttribute = new THREE.InstancedBufferAttribute(
      new Float32Array(capacity),
      1,
    ).setUsage(THREE.DynamicDrawUsage);
    if (previousNeighborLight) this.neighborLightAttribute.array.set(previousNeighborLight.array);
    const previousLateralLight = this.lateralLightAttribute;
    this.lateralLightAttribute = new THREE.InstancedBufferAttribute(
      new Float32Array(capacity),
      1,
    ).setUsage(THREE.DynamicDrawUsage);
    if (previousLateralLight) this.lateralLightAttribute.array.set(previousLateralLight.array);
    const previousTopRailLight = this.topRailLightAttribute;
    this.topRailLightAttribute = new THREE.InstancedBufferAttribute(
      new Float32Array(capacity),
      1,
    ).setUsage(THREE.DynamicDrawUsage);
    if (previousTopRailLight) this.topRailLightAttribute.array.set(previousTopRailLight.array);
    for (const inst of this.instances) {
      inst.geometry.setAttribute('archiveSlotLight', this.slotLightAttribute);
      inst.geometry.setAttribute('archiveSlotReflection', this.neighborLightAttribute);
      inst.geometry.setAttribute('archiveSlotLateral', this.lateralLightAttribute);
      inst.geometry.setAttribute('archiveSlotTopRail', this.topRailLightAttribute);
    }
    this.matrixUpdates = new InstanceUpdates(matrix);
    this.slotLightUpdates = new InstanceUpdates(this.slotLightAttribute);
    this.neighborLightUpdates = new InstanceUpdates(this.neighborLightAttribute);
    this.lateralLightUpdates = new InstanceUpdates(this.lateralLightAttribute);
    this.topRailLightUpdates = new InstanceUpdates(this.topRailLightAttribute);
    this.instanceCapacity = capacity;
  },
};

export type BadgesSceneMethods = typeof badgesSceneMethods;

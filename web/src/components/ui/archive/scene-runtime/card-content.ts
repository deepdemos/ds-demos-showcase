import * as THREE from 'three';
import { isDirectCoverUrl, isHttpUrl, sanitizeCoverUrl } from '../url';
import { type ArchiveCardStats } from '../data';
import { modelProvider, modelProviderAssetPath } from '../model-provider';
import { type ArchiveCell } from '../archive-loop';
import { MAX_FROZEN_SELECTION_PULSES, MAX_OUTGOING_POOL } from '../scene-fields';
import {
  HOVER_BADGE_HEIGHT,
  HOVER_BADGE_SCALE,
  MAX_HOVER_BADGE_CACHE,
  OVERVIEW_BADGE_WIDTH,
  paintCassetteLabel,
  paintOverviewHeading,
} from '../scene-card-painting';
import type { ArchiveSceneRuntime } from './runtime-types';

export const cardContentSceneMethods = {
  emitPulse(this: ArchiveSceneRuntime, cell: ArchiveCell) {
    this.pulses.push({ ...cell, time: this.pulseClock });
    this.pulses = this.pulses.slice(-6);
  },
  freezePulses(this: ArchiveSceneRuntime) {
    if (!this.pulses.length) return;
    const stoppedAt = this.pulseClock;
    this.frozenPulses.push(...this.pulses.map((pulse) => ({ ...pulse, stoppedAt })));
    this.frozenPulses = this.frozenPulses.slice(-MAX_FROZEN_SELECTION_PULSES);
    this.pulses = [];
  },
  createOutgoingGroup(this: ArchiveSceneRuntime) {
    const group = this.model.clone(true);
    if (!this.hasBakedCardTexture) {
      const label = group.children[group.children.length - 1] as THREE.Mesh | undefined;
      if (label && !label.userData.surface) {
        const canvas = document.createElement('canvas');
        canvas.width = this.labelCanvas.width;
        canvas.height = this.labelCanvas.height;
        canvas.getContext('2d')?.drawImage(this.labelCanvas, 0, 0);
        const map = new THREE.CanvasTexture(canvas);
        map.colorSpace = THREE.SRGBColorSpace;
        label.material = new THREE.MeshBasicMaterial({
          map,
          toneMapped: false,
          transparent: true,
          depthWrite: false,
        });
      }
    }
    // Clone carries the selected material by reference. Replace it before
    // installing appearance shaders, so they are not appended to the
    // original material again on every selection.
    this.appearance.prepare(group);
    this.applyOverviewUnderlight(group, 'neighbor');
    return group;
  },
  acquireOutgoingGroup(this: ArchiveSceneRuntime) {
    const pooled = this.hasBakedCardTexture ? this.outgoingPool.pop() : undefined;
    if (pooled) {
      pooled.visible = true;
      pooled.position.copy(this.model.position);
      pooled.rotation.copy(this.model.rotation);
      pooled.scale.copy(this.model.scale);
      return pooled;
    }
    return this.createOutgoingGroup();
  },
  releaseOutgoingGroup(this: ArchiveSceneRuntime, group: THREE.Group) {
    this.scene.remove(group);
    if (this.hasBakedCardTexture && this.outgoingPool.length < MAX_OUTGOING_POOL) {
      group.visible = false;
      this.outgoingPool.push(group);
      return;
    }
    this.disposeOutgoing(group);
    group.clear();
  },
  disposeOutgoing(this: ArchiveSceneRuntime, group: THREE.Group) {
    this.appearance.dispose(group);
  },
  drawLabel(this: ArchiveSceneRuntime, index: number) {
    if (!this.labelTexture) return;
    if (paintCassetteLabel(this.labelCanvas, this.data.records[index], index, this.labelMark)) {
      this.labelTexture.needsUpdate = true;
    }
  },
  refreshSelectedBadge(this: ArchiveSceneRuntime, index: number, forceFull = false) {
    if (index === this.overviewBadgeFullIndex) {
      this.overviewBadgeFullDirty = true;
    }
    if (index === this.detailCoverFullIndex) {
      this.detailCoverFullDirty = true;
    }
    if (index !== this.selectedIndex) return;
    if (this.intro || (this.rearrange && this.rearrange.swapStage < 3)) {
      this.pendingOverviewBadgeRefresh = true;
      return;
    }
    if (this.isDetailBadgeActive()) {
      this.drawFullOverviewBadge(index);
      this.drawFullDetailCover(index);
      if (this.detailDrawerOpen || this.detailCoverDissolveMode !== 'visible') {
        this.redrawDetailUnderlayCard();
      }
      this.overviewBadgeDirty = false;
      this.renderState.invalidate();
    } else if (forceFull || this.clock >= this.overviewBadgeFullAfter) {
      this.bindOverviewFullBadge(index);
      this.bindOverviewCover(index);
      this.overviewBadgeDirty = false;
      this.renderState.invalidate();
    } else {
      this.detailCoverDirty = true;
    }
  },
  loadCardPhoto(
    this: ArchiveSceneRuntime,
    src: string | null,
    index = this.selectedIndex,
    refreshBadge = true,
  ) {
    const target = Math.max(0, Math.min(this.data.records.length - 1, Math.floor(index)));
    if (!src) {
      const token = ++this.cardPhotoSeq;
      this.cardPhotoTokens.set(target, token);
      // Keep an empty-string sentinel so explicit rhine.setCardPhoto(null) clearing
      // prevents render paths from immediately re-fetching record.cover.
      this.cardPhotoSrc.set(target, '');
      this.cardPhotos.delete(target);
      this.invalidateOverviewFullCache(target);
      this.invalidateOverviewCoverCache(target);
      if (refreshBadge) this.refreshSelectedBadge(target, true);
      return;
    }
    const safeSrc = sanitizeCoverUrl(src);
    if (!safeSrc) return;
    const token = ++this.cardPhotoSeq;
    this.cardPhotoTokens.set(target, token);
    const resolved = isDirectCoverUrl(safeSrc) ? safeSrc : this.resolveAssetUrl(safeSrc);
    this.cardPhotoSrc.set(target, resolved);
    this.cardPhotos.set(target, null);
    const img = new Image();
    if (isHttpUrl(resolved)) img.crossOrigin = 'anonymous';
    img.onload = () => {
      void img
        .decode()
        .catch(() => {})
        .then(() => {
          if (this.disposed || this.cardPhotoTokens.get(target) !== token) {
            return;
          }
          this.cardPhotos.set(target, img);
          this.invalidateOverviewFullCache(target);
          this.invalidateOverviewCoverCache(target);
          this.refreshSelectedBadge(target, refreshBadge);
        });
    };
    img.onerror = () => {
      if (!this.disposed && this.cardPhotoTokens.get(target) === token) {
        this.cardPhotoSrc.delete(target);
      }
    };
    img.src = resolved;
    if (refreshBadge) {
      this.invalidateOverviewFullCache(target);
      this.invalidateOverviewCoverCache(target);
      this.refreshSelectedBadge(target, true);
    }
  },
  setCardPhoto(this: ArchiveSceneRuntime, src: string | null, index = this.selectedIndex) {
    if (this.rearrange && !this.rearrange.swapped) {
      const target = Math.max(0, Math.min(this.data.records.length - 1, Math.floor(index)));
      this.rearrange.overrides.photos.set(target, src);
      return;
    }
    this.loadCardPhoto(src, index, true);
  },
  setCardStats(
    this: ArchiveSceneRuntime,
    stats: ArchiveCardStats | null,
    index = this.selectedIndex,
  ) {
    const target = Math.max(0, Math.min(this.data.records.length - 1, Math.floor(index)));
    if (this.rearrange && !this.rearrange.swapped) {
      this.rearrange.overrides.stats.set(
        target,
        stats
          ? {
              ...this.rearrange.overrides.stats.get(target),
              ...stats,
            }
          : null,
      );
      return;
    }
    if (!stats) {
      this.cardStatsOverrides.delete(target);
    } else {
      this.cardStatsOverrides.set(target, {
        ...this.cardStatsOverrides.get(target),
        ...stats,
      });
    }
    this.invalidateOverviewFullCache(target);
    this.invalidateOverviewCoverCache(target);
    this.refreshSelectedBadge(target, true);
  },
  getModelProviderLogo(this: ArchiveSceneRuntime, model: string) {
    const provider = modelProvider(model);
    if (!provider) return;
    const cached = this.modelProviderImages.get(provider);
    if (cached) return cached.complete && cached.naturalWidth > 0 ? cached : undefined;
    const image = new Image();
    this.modelProviderImages.set(provider, image);
    image.onload = () => {
      if (this.disposed) return;
      for (const entry of this.overviewHeaderCache.entries()) {
        if (modelProvider(this.data.records[entry[0]]?.en ?? '') === provider) {
          entry[1].providerLoaded = false;
        }
      }
      for (const entry of this.overviewFullCache.entries()) {
        if (modelProvider(this.data.records[entry[0]]?.en ?? '') === provider) {
          entry[1].providerLoaded = false;
        }
      }
      for (const [hoverIndex, entry] of this.hoverBadgeCache) {
        if (modelProvider(this.data.records[hoverIndex]?.en ?? '') !== provider) continue;
        this.hoverBadgeCache.delete(hoverIndex);
        if (this.hoverBadgeUniform.value === entry.texture) {
          this.hoverBadgeUniform.value = this.hoverBadgeFallback;
          this.hoverBadgeInstance.value = -1;
        }
        entry.texture.dispose();
        if (this.hoverBadgeIndex === hoverIndex) this.hoverBadgeIndex = -1;
      }
      if (modelProvider(this.data.records[this.selectedIndex]?.en ?? '') !== provider) {
        return;
      }
      if (this.selectedIndex === this.overviewBadgeFullIndex) {
        this.overviewBadgeFullDirty = true;
      }
      if (this.intro || (this.rearrange && this.rearrange.swapStage < 3)) {
        this.pendingOverviewBadgeRefresh = true;
      } else if (this.isDetailBadgeActive()) {
        this.drawFullOverviewBadge(this.selectedIndex);
        if (this.detailDrawerOpen || this.detailCoverDissolveMode !== 'visible') {
          this.redrawDetailUnderlayCard();
        }
        this.overviewBadgeDirty = false;
        this.renderState.invalidate();
      } else {
        this.overviewBadgeDirty = true;
        this.renderState.invalidate();
      }
    };
    image.src = this.resolveAssetUrl(modelProviderAssetPath(provider));
  },
  drawOverviewHeading(
    this: ArchiveSceneRuntime,
    c: CanvasRenderingContext2D,
    index: number,
    showModel: boolean,
  ) {
    return paintOverviewHeading(c, this.data.records[index], showModel, (model) =>
      this.getModelProviderLogo(model),
    );
  },
  drawHoverBadge(this: ArchiveSceneRuntime, index: number) {
    if (index === this.hoverBadgeIndex) return;
    let entry = this.hoverBadgeCache.get(index);
    if (entry) {
      this.hoverBadgeCache.delete(index);
      this.hoverBadgeCache.set(index, entry);
      this.hoverBadgeUniform.value = entry.texture;
      this.hoverBadgeIndex = index;
      return;
    }
    if (this.hoverBadgeCache.size >= MAX_HOVER_BADGE_CACHE) {
      const oldestKey = this.hoverBadgeCache.keys().next().value;
      if (oldestKey !== undefined) {
        const oldest = this.hoverBadgeCache.get(oldestKey);
        this.hoverBadgeCache.delete(oldestKey);
        if (oldest) entry = oldest;
      }
    }
    if (!entry) {
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(OVERVIEW_BADGE_WIDTH * HOVER_BADGE_SCALE);
      canvas.height = Math.round(HOVER_BADGE_HEIGHT * HOVER_BADGE_SCALE);
      const texture = new THREE.CanvasTexture(canvas);
      texture.colorSpace = THREE.SRGBColorSpace;
      texture.anisotropy = this.badgeAnisotropy();
      entry = { canvas, texture };
    }
    const c = entry.canvas.getContext('2d', { willReadFrequently: true });
    if (!c) {
      if (this.hoverBadgeUniform.value === entry.texture) {
        this.hoverBadgeUniform.value = this.hoverBadgeFallback;
        this.hoverBadgeInstance.value = -1;
      }
      entry.texture.dispose();
      return;
    }
    c.save();
    c.setTransform(HOVER_BADGE_SCALE, 0, 0, HOVER_BADGE_SCALE, 0, 0);
    c.clearRect(0, 0, OVERVIEW_BADGE_WIDTH, HOVER_BADGE_HEIGHT);
    this.drawOverviewHeading(c, index, true);
    c.restore();
    entry.texture.needsUpdate = true;
    this.hoverBadgeCache.set(index, entry);
    this.hoverBadgeUniform.value = entry.texture;
    this.hoverBadgeIndex = index;
  },
};

export type CardContentSceneMethods = typeof cardContentSceneMethods;

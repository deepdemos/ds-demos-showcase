import * as THREE from 'three';
import { disposeThreeTree } from '../three-resources';
import { surfaceName, surfaceRole, type SurfaceRole } from '../archive-surfaces';
import { modelProvider } from '../model-provider';
import { fileAtCell } from '../archive-loop';
import {
  INTRO_BAR_START_OFFSET,
  INTRO_LIGHT_START,
  INTRO_TOTAL_DURATION,
  OVERVIEW_LIFT,
  OVERVIEW_WARMUP_BUDGET_MS,
  REARRANGE_FOLD_START,
  REARRANGE_LIGHT_EXIT_DURATION,
  REARRANGE_LIGHT_START,
  REARRANGE_RELEASE_DURATION,
  REARRANGE_SWAP_START,
  REARRANGE_TOTAL_DURATION,
  SELECTED_ROW_ANCHOR_Z,
  ease,
  rearrangeSwapOffset,
} from '../scene-fields';
import {
  applyOverviewUnderlight as applyOverviewUnderlightToGroup,
  installOverviewFloorLight as installOverviewFloorLightShader,
  installOverviewUnderlight as installOverviewUnderlightShader,
  setGroupSlotLight as setGroupSlotLightUniforms,
  type OverviewUnderlightContext,
} from '../scene-underlight-shaders';
import type { ArchiveSceneRuntime } from './runtime-types';
import { compileSceneAsync } from './compile-prewarm';
import { runSequentialWhileActive } from './lifecycle';

export const overviewSceneMethods = {
  revealImmediately(this: ArchiveSceneRuntime) {
    this.reveal = this.targetReveal;
  },
  playIntro(this: ArchiveSceneRuntime) {
    this.finishRearrange(true, false);
    this.rearrangeRelease = null;
    if (
      !this.motion.selectionTransition ||
      !this.motion.selectionWave ||
      this.targetDetail > 0 ||
      this.detail > 0.01 ||
      this.fixedDetailCameraHeld ||
      this.returnY !== null ||
      this.rotation !== 0
    ) {
      this.finishIntro();
      if (
        this.targetDetail <= 0 &&
        this.detail <= 0.01 &&
        !this.fixedDetailCameraHeld &&
        this.returnY === null &&
        this.rotation === 0
      ) {
        const chosen = this.cellPosition(this.selectedCell);
        this.columnCamera = { value: chosen.x, velocity: 0 };
        this.rail = { value: SELECTED_ROW_ANCHOR_Z - chosen.z, velocity: 0 };
        this.shoulder = { value: this.selectedCell.row, velocity: 0 };
        this.laneFocus = { value: this.selectedCell.lane, velocity: 0 };
        if (!this.motion.selectionTransition) {
          this.lift = {
            value: OVERVIEW_LIFT * this.targetReveal,
            velocity: 0,
          };
        }
        this.renderState.invalidate();
      }
      return;
    }
    this.cancelPointer();
    for (const { group } of this.outgoing) {
      this.releaseOutgoingGroup(group);
    }
    this.outgoing.length = 0;
    this.introRelease = null;
    const chosen = this.cellPosition(this.selectedCell);
    this.columnCamera = { value: chosen.x, velocity: 0 };
    this.rail = { value: SELECTED_ROW_ANCHOR_Z - chosen.z, velocity: 0 };
    this.shoulder = { value: this.selectedCell.row, velocity: 0 };
    this.laneFocus = { value: this.selectedCell.lane, velocity: 0 };
    this.lift = { value: 0, velocity: 0 };
    this.pulses = [];
    this.frozenPulses = [];
    this.pendingPulse = null;
    this.slotUnderlights.select(this.selectedCell, true);
    this.slotUnderlights.setBarRow(this.selectedCell.row - INTRO_BAR_START_OFFSET);
    this.slotUnderlights.setIntroGain(0);
    // If a cover finished decoding before intro starts (e.g. while waiting on
    // the startup button), sync the overview cover once before freezing intro
    // redraws so the rising card never displays a blank cover plate.
    if (
      this.loaded &&
      !this.warmingUp &&
      (this.detailCoverBoundIndex !== this.selectedIndex ||
        this.overviewCoverCache.get(this.selectedIndex)?.stale ||
        this.pendingOverviewBadgeRefresh)
    ) {
      this.bindOverviewCover(this.selectedIndex);
    }
    this.intro = { elapsed: 0, fullLiftUnlocked: false, started: false };
    this.pendingOverviewBadgeRefresh = false;
    this.cameraInitialized = false;
    this.idleGain = 0;
    this.lastInteraction = this.clock;
    this.renderState.invalidate();
    this.onIntroChange?.(true);
  },
  finishIntro(this: ArchiveSceneRuntime, snapBar = false, skipBadgeRefresh = false) {
    if (!this.intro) return;
    const barHidden = this.intro.elapsed < INTRO_LIGHT_START;
    if (this.intro.started && this.intro.elapsed < INTRO_TOTAL_DURATION) {
      this.introRelease = {
        elapsed: this.intro.elapsed,
        age: 0,
        cell: { ...this.selectedCell },
      };
    }
    this.intro = null;
    this.slotUnderlights.setIntroGain(1);
    if (snapBar || barHidden) {
      this.slotUnderlights.select(this.selectedCell, true);
    }
    if (this.pendingOverviewBadgeRefresh) {
      this.pendingOverviewBadgeRefresh = false;
      if (!skipBadgeRefresh) {
        if (this.isDetailBadgeActive()) {
          this.drawFullOverviewBadge(this.selectedIndex);
          this.drawFullDetailCover(this.selectedIndex);
        } else {
          this.bindOverviewFullBadge(this.selectedIndex);
          this.bindOverviewCover(this.selectedIndex);
        }
      }
    }
    this.renderState.invalidate();
    this.onIntroChange?.(false);
  },
  finishRearrange(this: ArchiveSceneRuntime, snapBar = false, skipBadgeRefresh = false) {
    if (!this.rearrange) return;
    const prev = this.rearrange;
    this.rearrange = null;
    if (!prev.swapped) {
      this.applyReloadStateAndOverrides(prev.overrides);
      this.disposeReloadCaches();
      if (!skipBadgeRefresh) this.bindReloadSelectedBadge(this.selectedIndex);
    } else if (prev.swapStage === 1) {
      this.disposeReloadCaches();
      if (!skipBadgeRefresh) this.bindReloadSelectedBadge(this.selectedIndex);
    } else if (prev.swapStage === 2 && !skipBadgeRefresh) {
      this.bindReloadSelectedBadge(this.selectedIndex);
    }
    if (prev.started && prev.elapsed < REARRANGE_TOTAL_DURATION) {
      this.rearrangeRelease = {
        elapsed: prev.elapsed,
        startElapsed: prev.startElapsed,
        startTerrace: prev.startTerrace,
        startSwapElapsed: prev.startSwapElapsed,
        startSwapOriginRow: prev.startSwapOriginRow,
        startSwapScale: prev.startSwapScale,
        prevField: prev.prevField,
        prevFieldBlend: ease((prev.elapsed - prev.startElapsed) / REARRANGE_FOLD_START),
        age: 0,
        cell: { ...this.selectedCell },
      };
    }
    this.slotUnderlights.setIntroGain(1);
    if (snapBar || prev.elapsed < REARRANGE_LIGHT_START) {
      this.slotUnderlights.select(this.selectedCell, true);
    }
    this.renderState.invalidate();
  },
  async waitInitialProviderLogo(this: ArchiveSceneRuntime, timeoutMs = 300) {
    const modelName = this.data.records[this.selectedIndex]?.en ?? '';
    this.getModelProviderLogo(modelName);
    const provider = modelProvider(modelName);
    const img = provider ? this.modelProviderImages.get(provider) : undefined;
    if (!img || img.complete) return;
    await new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        img.removeEventListener('load', done);
        img.removeEventListener('error', done);
        resolve();
      };
      const timer = setTimeout(done, timeoutMs);
      img.addEventListener('load', done);
      img.addEventListener('error', done);
    });
  },
  async warmUpOverview(this: ArchiveSceneRuntime) {
    if (
      this.softwareWebGL ||
      !this.loaded ||
      this.disposed ||
      this.container.clientWidth <= 0 ||
      this.container.clientHeight <= 0
    ) {
      return;
    }
    await this.waitInitialProviderLogo();
    if (
      !this.loaded ||
      this.disposed ||
      this.container.clientWidth <= 0 ||
      this.container.clientHeight <= 0
    ) {
      return;
    }
    // Pass 1: warm up the active overview state (lifted selected card with
    // clearcoat/transmission and visible underlight strip) behind #loading so
    // no shader programs compile mid-intro.
    this.targetReveal = 1;
    this.reveal = 1;
    this.finishIntro(true);
    this.introRelease = null;
    this.finishRearrange(true, false);
    this.rearrangeRelease = null;
    const chosen = this.cellPosition(this.selectedCell);
    this.columnCamera = { value: chosen.x, velocity: 0 };
    this.rail = { value: SELECTED_ROW_ANCHOR_Z - chosen.z, velocity: 0 };
    this.shoulder = { value: this.selectedCell.row, velocity: 0 };
    this.laneFocus = { value: this.selectedCell.lane, velocity: 0 };
    this.lift = {
      value: OVERVIEW_LIFT,
      velocity: 0,
    };
    this.slotUnderlights.select(this.selectedCell, true);
    this.slotUnderlights.setIntroGain(1);
    this.cameraInitialized = false;
    this.last = null;
    this.renderState.invalidate();
    const warmCell = {
      lane: this.selectedCell.lane + 1,
      row: this.selectedCell.row,
    };
    const warmOutgoing = this.hasBakedCardTexture ? this.acquireOutgoingGroup() : null;
    if (warmOutgoing) {
      this.appearance.apply(
        warmOutgoing,
        this.appearanceInSlot(OVERVIEW_LIFT * 0.5, this.slotUnderlights.directFor(warmCell)),
      );
      this.appearance.setClarity(warmOutgoing, 0);
      this.scene.add(warmOutgoing);
      this.outgoing.push({
        group: warmOutgoing,
        slot: this.data.fileLocation(fileAtCell(warmCell, this.coordinateOrigin.row, this.data))
          .slot,
        cell: warmCell,
        lift: { value: OVERVIEW_LIFT * 0.5, velocity: 0 },
        returnY: null,
      });
    }
    this.warmingUp = true;
    try {
      // 先用 KHR_parallel_shader_compile 异步并行编译主场景着色器，
      // 避免首次同步 composer.render() 在 ANGLE/D3D11 上长时间阻塞主线程。
      this.scene.updateMatrixWorld(true);
      try {
        await compileSceneAsync(
          this.renderer,
          this.scene,
          this.camera,
          this.scene,
          this.composer.readBuffer,
          this.deferredDispose,
        );
      } catch (error) {
        if (!this.disposed) {
          console.warn('[archive] main scene async compile prewarm failed', error);
        }
      }
      if (this.disposed) return;
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      if (this.disposed) return;
      this.update(performance.now() / 1000);
    } finally {
      this.warmingUp = false;
      // 若在异步编译或让出主线程期间已 dispose，dispose finalizer 已清理 scene 与 outgoingPool，
      // 不可再把已释放的 warmOutgoing 放回对象池。
      if (warmOutgoing && !this.disposed) {
        const idx = this.outgoing.findIndex((o) => o.group === warmOutgoing);
        if (idx >= 0) this.outgoing.splice(idx, 1);
        this.releaseOutgoingGroup(warmOutgoing);
      }
    }
    if (this.disposed) return;
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    if (this.disposed) return;
    // Pass 2: reset back to the flat intro frame 0 before revealing the stage.
    this.playIntro();
    this.last = null;
    this.update(performance.now() / 1000);
    const gl = this.renderer.getContext();
    if ('fenceSync' in gl && typeof gl.fenceSync === 'function') {
      try {
        const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
        if (sync) {
          try {
            gl.flush();
            const deadline = performance.now() + OVERVIEW_WARMUP_BUDGET_MS;
            while (
              !this.disposed &&
              performance.now() < deadline &&
              gl.clientWaitSync(sync, 0, 0) === gl.TIMEOUT_EXPIRED
            ) {
              await new Promise<void>((resolve) => setTimeout(resolve, 16));
            }
          } finally {
            gl.deleteSync(sync);
          }
        }
      } catch (error) {
        console.warn('Overview GPU warm-up wait failed', error);
      }
    }
    if (this.disposed) return;
    this.last = null;
    if (this.intro) {
      this.intro.elapsed = 0;
      this.intro.fullLiftUnlocked = false;
      this.intro.started = false;
    }
  },
  dispose(this: ArchiveSceneRuntime) {
    if (this.disposed) return;
    this.disposed = true;
    this.loaded = false;
    this.intro = null;
    this.introRelease = null;
    this.rearrange = null;
    this.rearrangeRelease = null;
    if (this.detailCopiedTimer) {
      window.clearTimeout(this.detailCopiedTimer);
      this.detailCopiedTimer = 0;
    }
    this.clearDetailTextSelectionState(false);
    this.inputEvents.abort();
    this.cancelPointer();
    this.renderer.domElement.remove();
    this.setContextLostNotice(false);
    this.deferredDispose.defer(() => {
      this.slide.dispose();
      this.detailUnderlayTexture?.dispose();
      this.detailUnderlayTexture = undefined;
      this.detailPulloutLayout = null;
      this.detailStickerTexture = undefined;
      this.detailStickerBackTexture = undefined;
      this.detailStickerShadowTexture = undefined;
      this.detailStickerShadowPeel.value.set(0, 0.24, 0, 0);
      this.detailStickerHoverCorner = -1;
      this.detailStickerGroup = undefined;
      this.detailStickerGeom = undefined;
      this.detailStickerBasePos = undefined;
      this.detailStickerFrontMat = undefined;
      this.detailStickerBackMat = undefined;
      this.detailStickerShadowMat = undefined;
      for (const entry of this.overviewCoverCache.values()) {
        if (entry.texture !== this.detailCoverFrontMat?.map) {
          entry.texture.dispose();
        }
      }
      this.overviewCoverCache.clear();
      if (this.detailCoverTexture && this.detailCoverTexture !== this.detailCoverFrontMat?.map) {
        this.detailCoverTexture.dispose();
      }
      this.detailCoverTexture = undefined;
      this.detailCoverBackTexture = undefined;
      this.detailCoverShadowTexture = undefined;
      this.detailCoverGroup = undefined;
      this.detailCoverFrontMat = undefined;
      this.detailCoverBackMat = undefined;
      this.detailCoverShadowMat = undefined;
      this.resetCoverDissolveToVisible();
      this.detailCoverBoundIndex = -1;
      this.detailCoverFullIndex = -1;
      this.detailCoverFullDirty = true;
      this.detailCoverDirty = true;
      for (const entry of this.hoverStickerCache.values()) {
        if (entry.texture !== this.hoverStickerFrontMat?.map) entry.texture.dispose();
      }
      this.hoverStickerCache.clear();
      this.hoverStickerIndex = -1;
      this.hoverStickerCell = null;
      this.hoverStickerGroup = undefined;
      this.hoverStickerFrontMat = undefined;
      this.hoverStickerShadowMat = undefined;
      this.detailToggleInTexture = undefined;
      this.detailToggleOutTexture = undefined;
      this.detailToggleGroup = undefined;
      this.detailToggleInMesh = undefined;
      this.detailToggleOutMesh = undefined;
      this.detailToggleInUniforms = undefined;
      this.detailToggleOutUniforms = undefined;
      for (const prewarm of this.outgoingPrewarm) {
        this.appearance.dispose(prewarm);
        prewarm.clear();
      }
      this.outgoingPrewarm = [];
      for (const pooled of this.outgoingPool) {
        this.appearance.dispose(pooled);
        pooled.clear();
      }
      this.outgoingPool = [];
      disposeThreeTree(this.scene);
      this.overviewBadgeTexture?.dispose();
      this.overviewBadgeTexture = undefined;
      this.labelTexture?.dispose();
      this.labelTexture = undefined;
      for (const entry of this.overviewHeaderCache.values()) {
        entry.texture.dispose();
      }
      this.overviewHeaderCache.clear();
      for (const entry of this.overviewFullCache.values()) {
        entry.texture.dispose();
      }
      this.overviewFullCache.clear();
      this.overviewBadgeUniform.value = undefined;
      for (const entry of this.hoverBadgeCache.values()) {
        entry.texture.dispose();
      }
      this.hoverBadgeCache.clear();
      this.hoverBadgeFallback?.dispose();
      this.hoverBadgeFallback = undefined;
      this.hoverBadgeUniform.value = undefined;
      for (const image of this.modelProviderImages.values()) image.onload = null;
      this.modelProviderImages.clear();
      this.cardPhotos.clear();
      this.cardPhotoSrc.clear();
      this.cardPhotoTokens.clear();
      this.cardStatsOverrides.clear();
      this.appearance.disposeSources();
      this.model.clear();
      this.outgoing = [];
      this.instances = [];
      this.light.shadow.map?.dispose();
      for (const pass of this.composer.passes) pass.dispose();
      this.composer.dispose();
      this.renderer.dispose();
      this.renderer.forceContextLoss();
    });
  },
  setSuperPerformance(this: ArchiveSceneRuntime, enabled: boolean) {
    const next = Boolean(enabled || this.softwareWebGL);
    if (this.superPerformance === next) return;
    this.superPerformance = next;
    for (const inst of this.instances) {
      const original = (inst.userData.fullMaterial ??= inst.material) as THREE.MeshPhysicalMaterial;
      if (next && !inst.userData.fastMaterial) {
        const fast = original.clone();
        fast.onBeforeCompile = original.onBeforeCompile;
        fast.customProgramCacheKey = original.customProgramCacheKey.bind(original);
        fast.transmission = 0;
        fast.clearcoat = 0;
        fast.roughness = Math.max(0.45, original.roughness);
        inst.userData.fastMaterial = fast;
      }
      inst.material = next ? inst.userData.fastMaterial : original;
      inst.visible = !next || surfaceRole(surfaceName(original.name)) !== 'fastener';
    }
    this.resize();
  },
  overviewUnderlightContext(this: ArchiveSceneRuntime): OverviewUnderlightContext {
    return {
      overviewBottomLight: this.overviewBottomLight,
      arrayBottomLight: this.arrayBottomLight,
      overviewSelectedSlotProximity: this.overviewSelectedSlotProximity,
      overviewSlotLightGain: this.overviewSlotLightGain,
      hoverBadgeInstance: this.hoverBadgeInstance,
      hoverBadgeUniform: this.hoverBadgeUniform,
      overviewBadgeUniform: this.overviewBadgeUniform,
      overviewBadgeHeadingEdge: this.overviewBadgeHeadingEdge,
      overviewBadgeHeightFraction: this.overviewBadgeHeightFraction,
    };
  },
  installOverviewFloorLight(this: ArchiveSceneRuntime, material: THREE.MeshStandardMaterial) {
    installOverviewFloorLightShader(material, {
      arrayBottomLight: this.arrayBottomLight,
      overviewTrackOffset: this.overviewTrackOffset,
      overviewSlotLightGain: this.overviewSlotLightGain,
      overviewSlotLightsUniform: this.overviewSlotLightsUniform,
    });
  },
  installOverviewUnderlight(
    this: ArchiveSceneRuntime,
    material: THREE.MeshStandardMaterial,
    role: SurfaceRole,
    mode: 'selected' | 'neighbor',
    instanced = false,
  ) {
    return installOverviewUnderlightShader(
      material,
      role,
      mode,
      this.overviewUnderlightContext(),
      instanced,
    );
  },
  applyOverviewUnderlight(
    this: ArchiveSceneRuntime,
    group: THREE.Group,
    mode: 'selected' | 'neighbor',
  ) {
    applyOverviewUnderlightToGroup(group, mode, this.overviewUnderlightContext());
  },
  setGroupSlotLight(
    this: ArchiveSceneRuntime,
    group: THREE.Group,
    direct: number,
    reflection: number,
    lateral: number,
    topRail: number,
  ) {
    setGroupSlotLightUniforms(group, direct, reflection, lateral, topRail);
  },
  prepareOutgoingPrewarm(this: ArchiveSceneRuntime, name: string) {
    const prewarm = this.model.clone(true);
    prewarm.name = name;
    prewarm.visible = false;
    this.appearance.prepare(prewarm);
    this.applyOverviewUnderlight(prewarm, 'neighbor');
    this.appearance.apply(prewarm, 1);
    this.appearance.setClarity(prewarm, 0);
    prewarm.updateMatrixWorld(true);
    return prewarm;
  },
  async prewarmOutgoingPrograms(this: ArchiveSceneRuntime) {
    if (this.softwareWebGL || !this.hasBakedCardTexture || this.outgoingPrewarm.length) return;
    // The first departing card uses a non-instanced neighbor material graph
    // that the visible array never compiles. Compiling it during load keeps the
    // first row navigation from blocking on shader compilation.
    const front = this.prepareOutgoingPrewarm('archive-outgoing-prewarm-front');
    const back = this.prepareOutgoingPrewarm('archive-outgoing-prewarm-back');
    // Three renders double-sided transmissive materials a second time with
    // BackSide during its transmission prepass. Those FLIP_SIDED programs are
    // otherwise first created by the departing card on the input frame.
    back.traverse((child) => {
      if (!(child instanceof THREE.Mesh)) return;
      const material = child.material;
      if (
        material instanceof THREE.MeshPhysicalMaterial &&
        material.side === THREE.DoubleSide &&
        material.transmission > 0
      ) {
        material.side = THREE.BackSide;
        material.needsUpdate = true;
      }
    });
    const pool = new THREE.Group();
    pool.name = 'archive-outgoing-prewarm';
    pool.visible = false;
    pool.add(front, back);
    this.scene.add(pool);
    const compileQuality = async (quality: number) => {
      this.appearance.apply(front, quality);
      this.appearance.apply(back, quality);
      try {
        await compileSceneAsync(
          this.renderer,
          pool,
          this.camera,
          this.scene,
          this.composer.readBuffer,
          this.deferredDispose,
        );
      } catch (error) {
        if (!this.disposed) {
          console.warn(`[archive] outgoing shader prewarm failed at quality ${quality}`, error);
        }
        throw error;
      }
    };
    let retained = false;
    try {
      // REF_Glass has clearcoat=0 at the fully extracted endpoint and a
      // nonzero clearcoat while returning. Applying both values to the same
      // retained materials keeps both boolean program variants alive.
      const completed = await runSequentialWhileActive(
        [() => compileQuality(1), () => compileQuality(0.5)],
        () => this.disposed,
      );
      if (!completed) return;
      this.outgoingPrewarm = [front, back];
      retained = true;
    } catch {
      // 正常 dispose 会等待当前轮询结束后清理；其余编译错误不阻断场景加载。
    } finally {
      this.scene.remove(pool);
      if (!retained) {
        for (const prewarm of [front, back]) {
          this.appearance.dispose(prewarm);
          prewarm.clear();
        }
      }
      pool.clear();
    }
  },
  /** Override the moving slot highlight only. The constant low underlight
   *  remains visible for same-camera A/B acceptance. */
  setOverviewSlotLightGain(this: ArchiveSceneRuntime, gain: number) {
    const value = THREE.MathUtils.clamp(Number.isFinite(gain) ? gain : 1, 0, 2);
    this.overviewSlotLightGain.value = value;
    this.renderState.invalidate();
    return value;
  },
  appearanceInSlot(this: ArchiveSceneRuntime, lift: number, directLight: number) {
    const illuminated = THREE.MathUtils.smoothstep(
      directLight * this.overviewSlotLightGain.value,
      0,
      1,
    );
    return ease(lift / OVERVIEW_LIFT) * illuminated;
  },
  syncOverviewSlotLights(this: ArchiveSceneRuntime) {
    const bar = this.slotUnderlights.barPosition;
    const barIntensity = this.slotUnderlights.barIntensity;
    for (let i = 0; i < this.overviewSlotLightsUniform.value.length; i++) {
      const target = this.overviewSlotLightsUniform.value[i];
      if (i === 0 && barIntensity > 0.001) {
        target.set(bar.lane, bar.row, barIntensity);
      } else {
        target.set(0, 0, 0);
      }
    }
  },
  currentRearrangeShiftX(this: ArchiveSceneRuntime, row: number): number {
    if (this.rearrange) {
      if (this.rearrange.elapsed < REARRANGE_SWAP_START) {
        if (this.rearrange.startSwapElapsed === null || this.rearrange.startSwapScale <= 0) {
          return 0;
        }
        const decay =
          this.rearrange.startSwapScale *
          (1 -
            ease(
              (this.rearrange.elapsed - this.rearrange.startElapsed) /
                REARRANGE_LIGHT_EXIT_DURATION,
            ));
        return (
          rearrangeSwapOffset(
            row,
            this.rearrange.startSwapOriginRow,
            this.rearrange.startSwapElapsed,
          ) * decay
        );
      }
      return rearrangeSwapOffset(row, this.selectedCell.row, this.rearrange.elapsed);
    }
    if (this.rearrangeRelease) {
      const releaseT = ease(this.rearrangeRelease.age / REARRANGE_RELEASE_DURATION);
      const decay = 1 - releaseT;
      if (
        this.rearrangeRelease.elapsed < REARRANGE_SWAP_START &&
        this.rearrangeRelease.startSwapElapsed !== null &&
        this.rearrangeRelease.startSwapScale > 0
      ) {
        const pressDecay =
          this.rearrangeRelease.startSwapScale *
          (1 -
            ease(
              (this.rearrangeRelease.elapsed - this.rearrangeRelease.startElapsed) /
                REARRANGE_LIGHT_EXIT_DURATION,
            ));
        return (
          rearrangeSwapOffset(
            row,
            this.rearrangeRelease.startSwapOriginRow,
            this.rearrangeRelease.startSwapElapsed,
          ) *
          pressDecay *
          decay
        );
      }
      return (
        rearrangeSwapOffset(row, this.rearrangeRelease.cell.row, this.rearrangeRelease.elapsed) *
        decay
      );
    }
    return 0;
  },
};

export type OverviewSceneMethods = typeof overviewSceneMethods;

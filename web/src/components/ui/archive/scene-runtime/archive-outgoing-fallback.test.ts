import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { cardContentSceneMethods } from './card-content';
import { DeferredDispose } from './lifecycle';
import { detailMeshesSceneMethods } from './detail-meshes';
import { overviewSceneMethods } from './overview';
import type { ArchiveSceneRuntime } from './runtime-types';

describe('archive outgoing fallback and texture binding', () => {
  it('does not overwrite a GLB surface mesh when creating an outgoing group', () => {
    const material = new THREE.MeshPhysicalMaterial({ name: 'REF_CardPrint' });
    const surfaceMesh = new THREE.Mesh(new THREE.BoxGeometry(), material);
    surfaceMesh.userData.surface = 'REF_CardPrint';
    const model = new THREE.Group();
    model.add(surfaceMesh);
    const prepare = vi.fn();
    const applyOverviewUnderlight = vi.fn();
    const runtime = {
      model,
      hasBakedCardTexture: false,
      labelCanvas: document.createElement('canvas'),
      appearance: { prepare },
      applyOverviewUnderlight,
    } as unknown as ArchiveSceneRuntime;

    const outgoing = cardContentSceneMethods.createOutgoingGroup.call(runtime);
    const copy = outgoing.children[0] as THREE.Mesh;
    expect(copy.material).toBe(material);
    expect(copy.material).not.toBeInstanceOf(THREE.MeshBasicMaterial);
    expect(prepare).toHaveBeenCalledWith(outgoing);
    expect(applyOverviewUnderlight).toHaveBeenCalledWith(outgoing, 'neighbor');
  });

  it('still paints the legacy label plane on models without a baked card surface', () => {
    const label = new THREE.Mesh(
      new THREE.PlaneGeometry(0.99, 0.46),
      new THREE.MeshBasicMaterial(),
    );
    const model = new THREE.Group();
    model.add(label);
    const runtime = {
      model,
      hasBakedCardTexture: false,
      labelCanvas: document.createElement('canvas'),
      appearance: { prepare: vi.fn() },
      applyOverviewUnderlight: vi.fn(),
    } as unknown as ArchiveSceneRuntime;

    const outgoing = cardContentSceneMethods.createOutgoingGroup.call(runtime);
    const copy = outgoing.children[0] as THREE.Mesh;
    expect(copy.material).toBeInstanceOf(THREE.MeshBasicMaterial);
    expect((copy.material as THREE.MeshBasicMaterial).map).toBeInstanceOf(THREE.CanvasTexture);
  });

  it('acquires and releases outgoing groups through the pool when the baked card flag is true', () => {
    const scene = new THREE.Scene();
    const pooled = new THREE.Group();
    pooled.visible = false;
    scene.add(pooled);
    const model = new THREE.Group();
    model.position.set(1, 2, 3);
    model.rotation.y = 0.5;
    model.scale.setScalar(1.5);
    const createOutgoingGroup = vi.fn();
    const disposeOutgoing = vi.fn();
    const runtime = {
      scene,
      model,
      hasBakedCardTexture: true,
      outgoingPool: [pooled],
      createOutgoingGroup,
      disposeOutgoing,
    } as unknown as ArchiveSceneRuntime;

    const acquired = cardContentSceneMethods.acquireOutgoingGroup.call(runtime);
    expect(acquired).toBe(pooled);
    expect(acquired.visible).toBe(true);
    expect(acquired.position.equals(model.position)).toBe(true);
    expect(acquired.rotation.y).toBeCloseTo(0.5);
    expect(acquired.scale.equals(model.scale)).toBe(true);
    expect(createOutgoingGroup).not.toHaveBeenCalled();
    expect(runtime.outgoingPool).toHaveLength(0);

    cardContentSceneMethods.releaseOutgoingGroup.call(runtime, acquired);
    expect(scene.children).not.toContain(acquired);
    expect(acquired.visible).toBe(false);
    expect(runtime.outgoingPool).toEqual([pooled]);
    expect(disposeOutgoing).not.toHaveBeenCalled();
  });

  it('bypasses the outgoing pool when the baked card flag is false', () => {
    const scene = new THREE.Scene();
    const pooled = new THREE.Group();
    const fresh = new THREE.Group();
    scene.add(pooled);
    const createOutgoingGroup = vi.fn(() => fresh);
    const disposeOutgoing = vi.fn();
    const runtime = {
      scene,
      model: new THREE.Group(),
      hasBakedCardTexture: false,
      outgoingPool: [pooled],
      createOutgoingGroup,
      disposeOutgoing,
    } as unknown as ArchiveSceneRuntime;

    expect(cardContentSceneMethods.acquireOutgoingGroup.call(runtime)).toBe(fresh);
    expect(createOutgoingGroup).toHaveBeenCalledTimes(1);
    expect(runtime.outgoingPool).toEqual([pooled]);

    cardContentSceneMethods.releaseOutgoingGroup.call(runtime, fresh);
    expect(disposeOutgoing).toHaveBeenCalledWith(fresh);
    expect(runtime.outgoingPool).toEqual([pooled]);
  });

  it('prewarms outgoing shaders when the baked card flag is true even if the card map is null', async () => {
    const model = new THREE.Group();
    const card = new THREE.Mesh(
      new THREE.PlaneGeometry(1, 1),
      new THREE.MeshPhysicalMaterial({ name: 'REF_CardPrint' }),
    );
    card.userData.surface = 'REF_CardPrint';
    model.add(card);
    expect((card.material as THREE.MeshPhysicalMaterial).map).toBeNull();
    const scene = new THREE.Scene();
    const compileAsync = vi.fn(async () => {});
    const renderer = {
      getRenderTarget: vi.fn(() => null),
      getActiveCubeFace: vi.fn(() => 0),
      getActiveMipmapLevel: vi.fn(() => 0),
      setRenderTarget: vi.fn(),
      compileAsync,
    } as unknown as THREE.WebGLRenderer;
    const appearance = {
      prepare: vi.fn(),
      apply: vi.fn(),
      setClarity: vi.fn(),
      dispose: vi.fn(),
    };
    const runtime = {
      softwareWebGL: false,
      hasBakedCardTexture: true,
      disposed: false,
      outgoingPrewarm: [],
      model,
      scene,
      camera: new THREE.PerspectiveCamera(),
      renderer,
      composer: { readBuffer: {} as THREE.WebGLRenderTarget },
      deferredDispose: new DeferredDispose(),
      appearance,
      prepareOutgoingPrewarm: overviewSceneMethods.prepareOutgoingPrewarm,
      applyOverviewUnderlight: vi.fn(),
    } as unknown as ArchiveSceneRuntime;

    await overviewSceneMethods.prewarmOutgoingPrograms.call(runtime);

    expect(appearance.prepare).toHaveBeenCalledTimes(2);
    expect(compileAsync).toHaveBeenCalledTimes(2);
    expect(runtime.outgoingPrewarm).toHaveLength(2);
  });

  it('skips outgoing shader prewarm when the baked card flag is false', async () => {
    const prepareOutgoingPrewarm = vi.fn();
    const runtime = {
      softwareWebGL: false,
      hasBakedCardTexture: false,
      outgoingPrewarm: [],
      prepareOutgoingPrewarm,
    } as unknown as ArchiveSceneRuntime;
    await overviewSceneMethods.prewarmOutgoingPrograms.call(runtime);
    expect(prepareOutgoingPrewarm).not.toHaveBeenCalled();
  });

  it('takes an outgoing group during warmUpOverview only when the baked card flag is true', async () => {
    async function runWarmUp(hasBakedCardTexture: boolean) {
      const warmOutgoing = new THREE.Group();
      const acquireOutgoingGroup = vi.fn(() => warmOutgoing);
      const releaseOutgoingGroup = vi.fn();
      const runtime = {
        loaded: true,
        disposed: false,
        softwareWebGL: false,
        warmingUp: false,
        container: { clientWidth: 1280, clientHeight: 720 },
        selectedCell: { lane: 2, row: 12 },
        coordinateOrigin: { lane: 0, row: 0 },
        hasBakedCardTexture,
        outgoing: [] as Array<{ group: THREE.Group }>,
        outgoingPool: [] as THREE.Group[],
        scene: new THREE.Scene(),
        camera: new THREE.PerspectiveCamera(),
        renderer: {
          getRenderTarget: vi.fn(() => null),
          getActiveCubeFace: vi.fn(() => 0),
          getActiveMipmapLevel: vi.fn(() => 0),
          setRenderTarget: vi.fn(),
          compileAsync: vi.fn(async () => {
            throw new Error('compile failed');
          }),
          getContext: vi.fn(() => ({})),
        } as unknown as THREE.WebGLRenderer,
        composer: { readBuffer: {} as THREE.WebGLRenderTarget },
        deferredDispose: new DeferredDispose(),
        data: {
          archiveColumns: ['a', 'b', 'c', 'd', 'e'],
          columnFiles: () => [0, 1, 2],
          fileLocation: () => ({ lane: 3, row: 12, slot: 0 }),
        },
        appearance: { apply: vi.fn(), setClarity: vi.fn() },
        slotUnderlights: {
          select: vi.fn(),
          setIntroGain: vi.fn(),
          directFor: vi.fn(() => 1),
        },
        renderState: { invalidate: vi.fn() },
        waitInitialProviderLogo: vi.fn(async () => {}),
        finishIntro: vi.fn(),
        finishRearrange: vi.fn(),
        cellPosition: vi.fn(() => new THREE.Vector3()),
        acquireOutgoingGroup,
        appearanceInSlot: vi.fn(() => 0.5),
        releaseOutgoingGroup,
        update: vi.fn(),
        playIntro: vi.fn(),
      } as unknown as ArchiveSceneRuntime;
      await overviewSceneMethods.warmUpOverview.call(runtime);
      return { runtime, acquireOutgoingGroup, releaseOutgoingGroup };
    }

    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const disabled = await runWarmUp(false);
    expect(disabled.acquireOutgoingGroup).not.toHaveBeenCalled();
    expect(disabled.runtime.outgoing).toHaveLength(0);
    const enabled = await runWarmUp(true);
    expect(enabled.acquireOutgoingGroup).toHaveBeenCalledTimes(1);
    expect(enabled.releaseOutgoingGroup).toHaveBeenCalledTimes(1);
  });

  it('primes cover textures unless both map and emissiveMap are already bound', () => {
    const texA = new THREE.CanvasTexture(document.createElement('canvas'));
    const texB = new THREE.CanvasTexture(document.createElement('canvas'));
    const cases = [
      { label: 'both null', map: null, emissiveMap: null, needsUpdate: true },
      { label: 'map only', map: texA, emissiveMap: null, needsUpdate: true },
      { label: 'emissiveMap only', map: null, emissiveMap: texA, needsUpdate: true },
      { label: 'both bound', map: texA, emissiveMap: texA, needsUpdate: false },
    ] as const;
    for (const entry of cases) {
      const material = new THREE.MeshPhysicalMaterial({
        map: entry.map,
        emissiveMap: entry.emissiveMap,
      });
      const initialVersion = material.version;
      detailMeshesSceneMethods.bindCoverFrontTexture.call(
        { detailCoverFrontMat: material } as unknown as ArchiveSceneRuntime,
        texB,
      );
      expect(material.map, entry.label).toBe(texB);
      expect(material.emissiveMap, entry.label).toBe(texB);
      if (entry.needsUpdate) {
        expect(material.version, entry.label).toBeGreaterThan(initialVersion);
      } else {
        expect(material.version, entry.label).toBe(initialVersion);
      }
      material.dispose();
    }
    texA.dispose();
    texB.dispose();
  });

  it('primes the hover sticker material on first non-empty maps and only swaps afterwards', () => {
    const canvas = document.createElement('canvas');
    const texA = new THREE.CanvasTexture(canvas);
    const texB = new THREE.CanvasTexture(canvas);
    const frontMat = new THREE.MeshPhysicalMaterial();
    const cache = new Map([[0, { canvas, texture: texA }]]);
    const runtime = {
      hoverStickerFrontMat: frontMat,
      hoverStickerIndex: -1,
      hoverStickerCache: cache,
      data: { records: [] },
      currentDetailSurfaceState: vi.fn(() => ({})),
      badgeAnisotropy: vi.fn(() => 1),
    } as unknown as ArchiveSceneRuntime;

    const initialVersion = frontMat.version;
    detailMeshesSceneMethods.bindHoverStickerTexture.call(runtime, 0);
    expect(frontMat.map).toBe(texA);
    expect(frontMat.emissiveMap).toBe(texA);
    expect(frontMat.version).toBeGreaterThan(initialVersion);
    expect(runtime.hoverStickerIndex).toBe(0);

    cache.set(1, { canvas, texture: texB });
    const primedVersion = frontMat.version;
    detailMeshesSceneMethods.bindHoverStickerTexture.call(runtime, 1);
    expect(frontMat.map).toBe(texB);
    expect(frontMat.emissiveMap).toBe(texB);
    expect(frontMat.version).toBe(primedVersion);
    expect(runtime.hoverStickerIndex).toBe(1);

    frontMat.emissiveMap = null;
    cache.set(2, { canvas, texture: texA });
    const halfVersion = frontMat.version;
    detailMeshesSceneMethods.bindHoverStickerTexture.call(runtime, 2);
    expect(frontMat.map).toBe(texA);
    expect(frontMat.emissiveMap).toBe(texA);
    expect(frontMat.version).toBeGreaterThan(halfVersion);

    frontMat.dispose();
    texA.dispose();
    texB.dispose();
  });

  it('primes the hover sticker material when creating a cache entry on demand', () => {
    const frontMat = new THREE.MeshPhysicalMaterial();
    const runtime = {
      hoverStickerFrontMat: frontMat,
      hoverStickerIndex: -1,
      hoverStickerCache: new Map(),
      data: { records: [] },
      currentDetailSurfaceState: vi.fn(() => ({})),
      badgeAnisotropy: vi.fn(() => 1),
    } as unknown as ArchiveSceneRuntime;

    const initialVersion = frontMat.version;
    detailMeshesSceneMethods.bindHoverStickerTexture.call(runtime, 0);
    expect(frontMat.map).toBeInstanceOf(THREE.CanvasTexture);
    expect(frontMat.emissiveMap).toBe(frontMat.map);
    expect(frontMat.version).toBeGreaterThan(initialVersion);
    expect(runtime.hoverStickerIndex).toBe(0);

    frontMat.map?.dispose();
    frontMat.dispose();
  });
});

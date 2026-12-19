import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { compileSceneAsync } from './compile-prewarm';
import { DeferredDispose, runSequentialWhileActive } from './lifecycle';
import { overviewSceneMethods } from './overview';
import type { ArchiveSceneRuntime } from './runtime-types';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function compileHarness(compileAsync: () => Promise<THREE.Object3D>) {
  const readBuffer = {} as THREE.WebGLRenderTarget;
  const previousTarget = {} as THREE.WebGLRenderTarget;
  const setRenderTarget = vi.fn();
  const renderer = {
    getRenderTarget: vi.fn(() => previousTarget),
    getActiveCubeFace: vi.fn(() => 0),
    getActiveMipmapLevel: vi.fn(() => 0),
    setRenderTarget,
    compileAsync: vi.fn(compileAsync),
  } as unknown as THREE.WebGLRenderer;
  const scene = {} as THREE.Scene;
  return {
    compile: (lifecycle: DeferredDispose) =>
      compileSceneAsync(
        renderer,
        {} as THREE.Object3D,
        {} as THREE.Camera,
        scene,
        readBuffer,
        lifecycle,
      ),
    compileAsync: renderer.compileAsync,
    scene,
    setRenderTarget,
    readBuffer,
    previousTarget,
  };
}

describe('archive scene dispose lifecycle', () => {
  it('finalizes immediately when no compile is pending and only once', () => {
    const lifecycle = new DeferredDispose();
    const finalize = vi.fn();

    lifecycle.defer(finalize);
    lifecycle.defer(finalize);
    expect(finalize).toHaveBeenCalledTimes(1);
  });

  it('restores the render target before deferring GPU cleanup until compile settles', async () => {
    const compile = deferred<THREE.Object3D>();
    const harness = compileHarness(() => compile.promise);
    const lifecycle = new DeferredDispose();
    const finalize = vi.fn();

    const compiling = harness.compile(lifecycle);
    expect(harness.setRenderTarget).toHaveBeenNthCalledWith(1, harness.readBuffer);
    expect(harness.setRenderTarget).toHaveBeenNthCalledWith(2, harness.previousTarget, 0, 0);

    lifecycle.defer(finalize);
    expect(finalize).not.toHaveBeenCalled();
    compile.resolve(harness.scene);
    await compiling;
    expect(finalize).toHaveBeenCalledTimes(1);
  });

  it('ends the compile lifecycle when the official promise rejects', async () => {
    const failure = new Error('compile rejected');
    const compile = deferred<THREE.Object3D>();
    const harness = compileHarness(() => compile.promise);
    const lifecycle = new DeferredDispose();
    const finalize = vi.fn();

    const compiling = harness.compile(lifecycle);
    lifecycle.defer(finalize);
    compile.reject(failure);
    await expect(compiling).rejects.toBe(failure);
    expect(finalize).toHaveBeenCalledTimes(1);
  });

  it('ends the compile lifecycle when compileAsync throws synchronously', async () => {
    const failure = new Error('compile threw');
    const harness = compileHarness(() => {
      throw failure;
    });
    const lifecycle = new DeferredDispose();
    const finalize = vi.fn();

    const compiling = harness.compile(lifecycle);
    lifecycle.defer(finalize);
    await expect(compiling).rejects.toBe(failure);
    expect(finalize).toHaveBeenCalledTimes(1);
    expect(harness.setRenderTarget).toHaveBeenLastCalledWith(harness.previousTarget, 0, 0);
  });

  it('does not start the second quality compile after disposal', async () => {
    const compile = deferred<THREE.Object3D>();
    const harness = compileHarness(() => compile.promise);
    const lifecycle = new DeferredDispose();
    const finalize = vi.fn();
    let disposed = false;

    const sequence = runSequentialWhileActive(
      [() => harness.compile(lifecycle), () => harness.compile(lifecycle)],
      () => disposed,
    );
    disposed = true;
    lifecycle.defer(finalize);
    expect(finalize).not.toHaveBeenCalled();

    compile.resolve(harness.scene);
    await expect(sequence).resolves.toBe(false);
    expect(harness.compileAsync).toHaveBeenCalledTimes(1);
    expect(finalize).toHaveBeenCalledTimes(1);
  });

  it('does not re-pool warmOutgoing when disposed during warmUpOverview async compile', async () => {
    const compile = deferred<THREE.Object3D>();
    const lifecycle = new DeferredDispose();
    const warmOutgoing = new THREE.Group();
    const scene = new THREE.Scene();
    const releaseOutgoingGroup = vi.fn();
    const update = vi.fn();
    const renderer = {
      getRenderTarget: vi.fn(() => null),
      getActiveCubeFace: vi.fn(() => 0),
      getActiveMipmapLevel: vi.fn(() => 0),
      setRenderTarget: vi.fn(),
      compileAsync: vi.fn(() => compile.promise),
    } as unknown as THREE.WebGLRenderer;
    const runtime = {
      loaded: true,
      disposed: false,
      warmingUp: false,
      container: { clientWidth: 1280, clientHeight: 720 },
      selectedCell: { lane: 2, row: 12 },
      coordinateOrigin: { lane: 0, row: 0 },
      hasBakedCardTexture: true,
      outgoing: [] as Array<{ group: THREE.Group }>,
      outgoingPool: [] as THREE.Group[],
      scene,
      camera: new THREE.PerspectiveCamera(),
      renderer,
      composer: { readBuffer: {} as THREE.WebGLRenderTarget },
      deferredDispose: lifecycle,
      data: {
        archiveColumns: ['a', 'b', 'c', 'd', 'e'],
        columnFiles: () => [0, 1, 2],
        fileLocation: () => ({ lane: 3, row: 12, slot: 0 }),
      },
      appearance: {
        apply: vi.fn(),
        setClarity: vi.fn(),
      },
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
      acquireOutgoingGroup: vi.fn(() => warmOutgoing),
      appearanceInSlot: vi.fn(() => 0.5),
      releaseOutgoingGroup,
      update,
      playIntro: vi.fn(),
    } as unknown as ArchiveSceneRuntime;

    const warmup = overviewSceneMethods.warmUpOverview.call(runtime);
    await vi.waitFor(() => expect(renderer.compileAsync).toHaveBeenCalledTimes(1));
    expect(scene.children).toContain(warmOutgoing);

    // 模拟在异步着色器预热期间组件卸载触发 dispose。
    runtime.disposed = true;
    const finalize = vi.fn(() => {
      runtime.outgoing.length = 0;
      runtime.outgoingPool.length = 0;
      scene.clear();
    });
    lifecycle.defer(finalize);
    expect(finalize).not.toHaveBeenCalled();

    compile.resolve(scene);
    await warmup;

    expect(finalize).toHaveBeenCalledTimes(1);
    expect(runtime.warmingUp).toBe(false);
    expect(releaseOutgoingGroup).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
    expect(runtime.outgoingPool).toHaveLength(0);
  });

  it('skips warmUpOverview when running on software WebGL', async () => {
    const waitInitialProviderLogo = vi.fn(async () => {});
    const runtime = {
      loaded: true,
      disposed: false,
      softwareWebGL: true,
      container: { clientWidth: 1280, clientHeight: 720 },
      waitInitialProviderLogo,
    } as unknown as ArchiveSceneRuntime;
    await overviewSceneMethods.warmUpOverview.call(runtime);
    expect(waitInitialProviderLogo).not.toHaveBeenCalled();
  });

  it('skips prewarmOutgoingPrograms when running on software WebGL', async () => {
    const prepareOutgoingPrewarm = vi.fn();
    const runtime = {
      softwareWebGL: true,
      hasBakedCardTexture: true,
      outgoingPrewarm: [],
      prepareOutgoingPrewarm,
    } as unknown as ArchiveSceneRuntime;
    await overviewSceneMethods.prewarmOutgoingPrograms.call(runtime);
    expect(prepareOutgoingPrewarm).not.toHaveBeenCalled();
  });
});

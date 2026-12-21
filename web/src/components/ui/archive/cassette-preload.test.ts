import { afterEach, describe, expect, it, vi } from 'vitest';

async function loadModules() {
  vi.resetModules();
  const [{ assetUrl }, cassette] = await Promise.all([
    import('./asset-url'),
    import('./cassette-preload'),
  ]);
  return { cassette, url: assetUrl(cassette.CASSETTE_PATH) };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('探索模型预加载', () => {
  it('场景接手进行中的默认模型预加载，复用同一请求且定制地址不消费，推进超过 20 秒不中止', async () => {
    const { cassette, url } = await loadModules();
    vi.useFakeTimers();
    const response = deferred<Response>();
    let aborted = false;
    const fetcher = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
      init?.signal?.addEventListener('abort', () => {
        aborted = true;
      });
      return response.promise;
    });
    vi.stubGlobal('fetch', fetcher);

    const warm = cassette.warmCassette('low');
    expect(fetcher).toHaveBeenCalledOnce();
    expect(fetcher).toHaveBeenCalledWith(url, expect.objectContaining({ priority: 'low' }));
    expect(cassette.warmCassette('high')).toBe(warm);
    expect(cassette.claimCassette('/custom.glb')).toBeUndefined();
    const claim = cassette.claimCassette(url);
    expect(claim).toBe(warm);

    await vi.advanceTimersByTimeAsync(cassette.CASSETTE_SPECULATIVE_TIMEOUT_MS + 1);
    expect(aborted).toBe(false);
    expect(fetcher).toHaveBeenCalledOnce();

    response.resolve(new Response(new Uint8Array([1, 2, 3])));
    expect((await warm)?.byteLength).toBe(3);
    expect((await claim)?.byteLength).toBe(3);
    expect(fetcher).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);

    // 完成后仍复用已取回的字节：重复预加载与场景再次加载都不再发请求。
    expect((await cassette.warmCassette('low'))?.byteLength).toBe(3);
    expect((await cassette.claimCassette(url))?.byteLength).toBe(3);
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it('直达探索页的非投机预加载接管首页任务并清除超时，推进超过 20 秒不中止', async () => {
    const { cassette, url } = await loadModules();
    vi.useFakeTimers();
    const response = deferred<Response>();
    let aborted = false;
    const fetcher = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
      init?.signal?.addEventListener('abort', () => {
        aborted = true;
      });
      return response.promise;
    });
    vi.stubGlobal('fetch', fetcher);
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);

    const homeIntent = cassette.warmCassette('low');
    expect(fetcher).toHaveBeenCalledOnce();
    const directVisit = cassette.warmCassette('high', { speculative: false });
    expect(directVisit).toBe(homeIntent);

    // 接管后守卫翻转为受限：已接管的在途请求不再被视为投机，不得被后续受限调用中止。
    hidden.mockReturnValue(true);
    expect(await cassette.warmCassette('low')).toBeUndefined();
    expect(cassette.claimCassette(url)).toBeUndefined();
    expect(aborted).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    hidden.mockReturnValue(false);

    await vi.advanceTimersByTimeAsync(cassette.CASSETTE_SPECULATIVE_TIMEOUT_MS + 1);
    expect(aborted).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    expect(fetcher).toHaveBeenCalledOnce();

    response.resolve(new Response(new Uint8Array([4, 5])));
    expect((await directVisit)?.byteLength).toBe(2);
    expect((await cassette.claimCassette(url))?.byteLength).toBe(2);
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it('claimCassette 接管首页投机请求后翻转守卫不中止在途请求，恢复后直接复用字节', async () => {
    const { cassette, url } = await loadModules();
    vi.useFakeTimers();
    const response = deferred<Response>();
    let aborted = false;
    const fetcher = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
      init?.signal?.addEventListener('abort', () => {
        aborted = true;
        response.reject(new Error('aborted'));
      });
      return response.promise;
    });
    vi.stubGlobal('fetch', fetcher);
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);

    const homeIntent = cassette.warmCassette('low');
    const claim = cassette.claimCassette(url);
    expect(claim).toBe(homeIntent);
    expect(fetcher).toHaveBeenCalledOnce();

    hidden.mockReturnValue(true);
    expect(await cassette.warmCassette('low')).toBeUndefined();
    expect(cassette.claimCassette(url)).toBeUndefined();
    expect(aborted).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    expect(fetcher).toHaveBeenCalledOnce();

    hidden.mockReturnValue(false);
    response.resolve(new Response(new Uint8Array([1, 2, 3])));
    expect((await claim)?.byteLength).toBe(3);
    expect((await cassette.claimCassette(url))?.byteLength).toBe(3);
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it('场景先发起默认模型请求时不带投机超时，推进超过 20 秒后预加载仍复用同一高优先级任务', async () => {
    const { cassette, url } = await loadModules();
    vi.useFakeTimers();
    const response = deferred<Response>();
    let aborted = false;
    const fetcher = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
      init?.signal?.addEventListener('abort', () => {
        aborted = true;
      });
      return response.promise;
    });
    vi.stubGlobal('fetch', fetcher);

    const claim = cassette.claimCassette(url);
    expect(claim).toBeInstanceOf(Promise);
    expect(fetcher).toHaveBeenCalledOnce();
    expect(fetcher).toHaveBeenCalledWith(url, expect.objectContaining({ priority: 'high' }));
    expect(fetcher.mock.calls[0][1]?.signal).toBeUndefined();
    expect(cassette.warmCassette('low')).toBe(claim);

    await vi.advanceTimersByTimeAsync(cassette.CASSETTE_SPECULATIVE_TIMEOUT_MS + 1);
    expect(aborted).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    expect(fetcher).toHaveBeenCalledOnce();

    response.resolve(new Response(new Uint8Array([4, 5, 6, 7])));
    expect((await claim)?.byteLength).toBe(4);
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it('无人接管的投机预加载 20 秒后中止并清空进行中状态，后续意图可重新请求', async () => {
    const { cassette } = await loadModules();
    vi.useFakeTimers();
    let aborted = false;
    const fetcher = vi.fn(
      (_input: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            aborted = true;
            reject(new Error('aborted'));
          });
        }),
    );
    vi.stubGlobal('fetch', fetcher);

    const pending = cassette.warmCassette('low');
    expect(fetcher).toHaveBeenCalledOnce();
    expect(fetcher.mock.calls[0][1]?.signal).toBeInstanceOf(AbortSignal);
    expect(vi.getTimerCount()).toBe(1);

    await vi.advanceTimersByTimeAsync(cassette.CASSETTE_SPECULATIVE_TIMEOUT_MS - 1);
    expect(aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(aborted).toBe(true);
    expect(await pending).toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);

    fetcher.mockResolvedValueOnce(new Response(new Uint8Array([7, 8])));
    expect((await cassette.warmCassette('low'))?.byteLength).toBe(2);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('缺少 AbortController 时退化为不带投机超时的预加载，正常下载不受影响', async () => {
    const { cassette } = await loadModules();
    vi.useFakeTimers();
    const originalAbortController = globalThis.AbortController;
    vi.stubGlobal('AbortController', undefined);
    try {
      const fetcher = vi.fn().mockResolvedValue(new Response(new Uint8Array([3, 4])));
      vi.stubGlobal('fetch', fetcher);

      const pending = cassette.warmCassette('low');
      expect(fetcher).toHaveBeenCalledOnce();
      expect(fetcher.mock.calls[0][1]?.signal).toBeUndefined();
      expect(vi.getTimerCount()).toBe(0);
      expect((await pending)?.byteLength).toBe(2);
      expect(fetcher).toHaveBeenCalledOnce();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.stubGlobal('AbortController', originalAbortController);
      vi.useRealTimers();
    }
  });

  it('请求失败或非 2xx 不缓存失败状态，后续预加载重新请求', async () => {
    const { cassette, url } = await loadModules();
    const fetcher = vi
      .fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(new Response(new Uint8Array([9, 8])));
    vi.stubGlobal('fetch', fetcher);

    expect(await cassette.warmCassette('low')).toBeUndefined();
    expect(fetcher).toHaveBeenCalledTimes(1);
    const afterBadStatus = cassette.claimCassette(url);
    expect(afterBadStatus).toBeInstanceOf(Promise);
    expect(await afterBadStatus).toBeUndefined();
    expect(fetcher).toHaveBeenCalledTimes(2);

    const recovered = await cassette.warmCassette('low');
    expect(recovered?.byteLength).toBe(2);
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(await cassette.warmCassette('low')).toBe(recovered);
  });

  it('响应体读取异常时清空任务与计时器，后续预加载可重试', async () => {
    const { cassette } = await loadModules();
    vi.useFakeTimers();
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        arrayBuffer: async () => {
          throw new Error('body failed');
        },
      })
      .mockResolvedValueOnce(new Response(new Uint8Array([5, 6])));
    vi.stubGlobal('fetch', fetcher);

    expect(await cassette.warmCassette('low')).toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
    expect((await cassette.warmCassette('low'))?.byteLength).toBe(2);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('forgetCassette 丢弃已缓存字节，下一次请求重新下载；定制地址不影响默认缓存', async () => {
    const { cassette, url } = await loadModules();
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(new Response(new Uint8Array([1])))
      .mockResolvedValueOnce(new Response(new Uint8Array([1, 2])));
    vi.stubGlobal('fetch', fetcher);

    expect((await cassette.warmCassette())?.byteLength).toBe(1);
    cassette.forgetCassette('/custom.glb');
    expect((await cassette.warmCassette())?.byteLength).toBe(1);
    expect(fetcher).toHaveBeenCalledTimes(1);

    cassette.forgetCassette(url);
    expect((await cassette.warmCassette())?.byteLength).toBe(2);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['后台页签', true, { onLine: true }],
    ['离线', false, { onLine: false }],
    ['Save-Data', false, { onLine: true, connection: { saveData: true } }],
    ['slow-2g', false, { onLine: true, connection: { effectiveType: 'slow-2g' } }],
    ['2g', false, { onLine: true, connection: { effectiveType: '2g' } }],
    ['3g', false, { onLine: true, connection: { effectiveType: '3g' } }],
  ])(
    '守卫覆盖预加载与场景接管：%s 时不启动/不复用请求，恢复后按路径继续',
    async (_label, hiddenValue, navigatorValue) => {
      const { cassette, url } = await loadModules();
      const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(hiddenValue);
      vi.stubGlobal('navigator', navigatorValue);
      const fetcher = vi.fn().mockResolvedValue(new Response(new Uint8Array([1, 2])));
      vi.stubGlobal('fetch', fetcher);

      expect(await cassette.warmCassette('low')).toBeUndefined();
      expect(cassette.claimCassette(url)).toBeUndefined();
      expect(fetcher).not.toHaveBeenCalled();

      hidden.mockReturnValue(false);
      vi.stubGlobal('navigator', { onLine: true });
      const claim = cassette.claimCassette(url);
      expect(claim).toBeInstanceOf(Promise);
      expect((await claim)?.byteLength).toBe(2);
      expect(fetcher).toHaveBeenCalledOnce();
    },
  );

  it('受限时不复用已取回的缓存字节，恢复后复用缓存不再请求', async () => {
    const { cassette, url } = await loadModules();
    const fetcher = vi.fn().mockResolvedValue(new Response(new Uint8Array([3, 4])));
    vi.stubGlobal('fetch', fetcher);
    expect((await cassette.warmCassette('low'))?.byteLength).toBe(2);

    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    expect(await cassette.warmCassette('low')).toBeUndefined();
    expect(cassette.claimCassette(url)).toBeUndefined();
    expect(fetcher).toHaveBeenCalledOnce();

    hidden.mockReturnValue(false);
    expect((await cassette.claimCassette(url))?.byteLength).toBe(2);
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it('受限时定制 URL 的 claimCassette 也会中止未被接管的默认投机预加载且不复用', async () => {
    const { cassette, url } = await loadModules();
    vi.useFakeTimers();
    let aborted = false;
    const fetcher = vi.fn(
      (_input: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            aborted = true;
            reject(new Error('aborted'));
          });
        }),
    );
    vi.stubGlobal('fetch', fetcher);
    const pending = cassette.warmCassette('low');
    expect(fetcher).toHaveBeenCalledOnce();

    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    expect(cassette.claimCassette('/custom.glb')).toBeUndefined();
    expect(aborted).toBe(true);
    expect(await pending).toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
    expect(fetcher).toHaveBeenCalledOnce();
    expect(await cassette.warmCassette('low')).toBeUndefined();
    expect(cassette.claimCassette(url)).toBeUndefined();

    hidden.mockReturnValue(false);
    fetcher.mockResolvedValueOnce(new Response(new Uint8Array([7, 8, 9])));
    const recovered = cassette.claimCassette(url);
    expect(recovered).toBeInstanceOf(Promise);
    expect((await recovered)?.byteLength).toBe(3);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('visibilitychange 在受限时立即中止未被接管的投机预加载并清理计时器', async () => {
    const { cassette } = await loadModules();
    vi.useFakeTimers();
    let aborted = false;
    const fetcher = vi.fn(
      (_input: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            aborted = true;
            reject(new Error('aborted'));
          });
        }),
    );
    vi.stubGlobal('fetch', fetcher);
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
    const pending = cassette.warmCassette('low');
    expect(fetcher).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(1);

    hidden.mockReturnValue(true);
    document.dispatchEvent(new Event('visibilitychange'));
    expect(aborted).toBe(true);
    expect(await pending).toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('offline 与 connection.change 事件在受限时立即中止未被接管的投机预加载', async () => {
    const { cassette } = await loadModules();
    vi.useFakeTimers();
    let aborted = false;
    const connection = new EventTarget();
    const fetcher = vi.fn(
      (_input: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            aborted = true;
            reject(new Error('aborted'));
          });
        }),
    );
    vi.stubGlobal('fetch', fetcher);
    vi.stubGlobal('navigator', { onLine: true, connection });
    const pending = cassette.warmCassette('low');
    expect(fetcher).toHaveBeenCalledOnce();

    connection.dispatchEvent(new Event('change'));
    expect(aborted).toBe(false);
    vi.stubGlobal('navigator', { onLine: false, connection });
    window.dispatchEvent(new Event('offline'));
    expect(aborted).toBe(true);
    expect(await pending).toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('受限入口显式中止未被接管的投机预加载（abortSpeculativeCassette）', async () => {
    const { cassette } = await loadModules();
    vi.useFakeTimers();
    let aborted = false;
    const fetcher = vi.fn(
      (_input: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            aborted = true;
            reject(new Error('aborted'));
          });
        }),
    );
    vi.stubGlobal('fetch', fetcher);
    const pending = cassette.warmCassette('low');
    expect(fetcher).toHaveBeenCalledOnce();

    cassette.abortSpeculativeCassette();
    expect(aborted).toBe(true);
    expect(await pending).toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
    expect(fetcher).toHaveBeenCalledOnce();
  });
});

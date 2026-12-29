import { assetUrl } from './asset-url';

export const CASSETTE_PATH = 'assets/archive-cassette.glb';
export const CASSETTE_SPECULATIVE_TIMEOUT_MS = 20_000;
export type CassettePriority = 'low' | 'high';

export type CassetteWarmOptions = {
  /** 首页明确意图的无人接管投机预加载为 true（带 20 秒超时）；直达探索页与场景接管为 false（清除超时并使在途请求不再被视为投机）。 */
  speculative?: boolean;
};

type NetworkInformationLike = { saveData?: boolean; effectiveType?: string };
type CassetteEntry = {
  promise: Promise<ArrayBuffer | undefined>;
  speculative: boolean;
  controller?: AbortController;
  timer?: ReturnType<typeof setTimeout>;
  detachGuard?: () => void;
  timedOut?: boolean;
  cancelled?: boolean;
};

let inflight: CassetteEntry | undefined;
let loaded: ArrayBuffer | undefined;

/**
 * 统一自动加载守卫：后台页签、离线、省流或弱网时不发起探索模块/模型的投机预加载、场景接管与自动重试。
 * 不支持 Network Information API 时保留 onLine 与 hidden 降级；正常可见、在线、非省流时返回 true。
 */
export function canAutoLoadExploreMedia(): boolean {
  if (typeof document !== 'undefined' && document.hidden) return false;
  if (typeof navigator === 'undefined' || navigator.onLine === false) return false;
  const connection = (navigator as Navigator & { connection?: NetworkInformationLike }).connection;
  if (connection?.saveData) return false;
  return !['slow-2g', '2g', '3g'].includes(connection?.effectiveType ?? '');
}

function defaultCassetteUrl() {
  return assetUrl(CASSETTE_PATH);
}

function clearEntryTimeout(entry: CassetteEntry) {
  if (entry.timer === undefined) return;
  clearTimeout(entry.timer);
  entry.timer = undefined;
}

function armSpeculativeTimeout(entry: CassetteEntry) {
  if (typeof AbortController === 'undefined' || typeof setTimeout !== 'function') return;
  const controller = new AbortController();
  entry.controller = controller;
  entry.timer = setTimeout(() => {
    entry.timer = undefined;
    if (inflight !== entry) return;
    entry.timedOut = true;
    inflight = undefined;
    controller.abort();
  }, CASSETTE_SPECULATIVE_TIMEOUT_MS);
}

function detachGuardListeners(entry: CassetteEntry) {
  entry.detachGuard?.();
  entry.detachGuard = undefined;
}

function attachGuardListeners(entry: CassetteEntry) {
  if (typeof document === 'undefined' || typeof window === 'undefined') return;
  const onGuardChange = () => {
    if (!canAutoLoadExploreMedia()) abortSpeculativeInflight();
  };
  const connection =
    typeof navigator !== 'undefined'
      ? (navigator as Navigator & { connection?: EventTarget }).connection
      : undefined;
  document.addEventListener('visibilitychange', onGuardChange);
  window.addEventListener('online', onGuardChange);
  window.addEventListener('offline', onGuardChange);
  connection?.addEventListener?.('change', onGuardChange);
  entry.detachGuard = () => {
    document.removeEventListener('visibilitychange', onGuardChange);
    window.removeEventListener('online', onGuardChange);
    window.removeEventListener('offline', onGuardChange);
    connection?.removeEventListener?.('change', onGuardChange);
  };
}

function abortSpeculativeInflight() {
  const entry = inflight;
  if (!entry || !entry.speculative) return;
  inflight = undefined;
  clearEntryTimeout(entry);
  detachGuardListeners(entry);
  entry.cancelled = true;
  entry.controller?.abort();
}

/** 受限入口（首页/直达预加载、场景回退）显式中止未被接管的投机预加载请求，避免后台/省流/弱网继续下载。 */
export function abortSpeculativeCassette() {
  abortSpeculativeInflight();
}

function start(url: string, priority: CassettePriority, speculative: boolean) {
  const entry = { speculative } as CassetteEntry;
  inflight = entry;
  if (speculative) {
    armSpeculativeTimeout(entry);
    attachGuardListeners(entry);
  }
  const init: RequestInit & { priority: CassettePriority } = { priority };
  if (entry.controller) init.signal = entry.controller.signal;
  entry.promise = (async () => {
    try {
      const response = await fetch(url, init);
      if (!response.ok) return undefined;
      const bytes = await response.arrayBuffer();
      if (entry.timedOut || entry.cancelled) return undefined;
      loaded = bytes;
      return bytes;
    } catch {
      // 失败不保留任务：后续明确意图、直达页或场景加载可以重新发起请求，避免一次性失败锁死预加载。
      return undefined;
    } finally {
      clearEntryTimeout(entry);
      detachGuardListeners(entry);
      if (inflight === entry) inflight = undefined;
    }
  })();
  return entry.promise;
}

/**
 * 预取默认探索模型的原始字节。同一次页面生命周期内正常状态下复用进行中或已完成的请求；
 * 成功字节常驻内存（约 1.1 MB）供慢网接管与场景重试复用。
 * 后台页签、省流、离线或弱网时不复用/不启动任务，并中止未被接管的投机请求。
 * 仅 `speculative: true` 的投机预加载在无人接管时受 20 秒上限约束；
 * 直达探索页或场景接管（`speculative: false`）会清除该上限，正常状态下慢网下载不被中止或重复发起。
 */
export function warmCassette(
  priority: CassettePriority = 'low',
  { speculative = true }: CassetteWarmOptions = {},
): Promise<ArrayBuffer | undefined> {
  if (!canAutoLoadExploreMedia()) {
    abortSpeculativeInflight();
    return Promise.resolve(undefined);
  }
  if (loaded !== undefined) return Promise.resolve(loaded);
  if (inflight) {
    if (!speculative) {
      // 接管即视为非投机：清超时/状态监听，后续受限调用不得再中止已接管的在途请求。
      inflight.speculative = false;
      clearEntryTimeout(inflight);
      detachGuardListeners(inflight);
    }
    return inflight.promise;
  }
  return start(defaultCassetteUrl(), priority, speculative);
}

/**
 * 场景加载入口：正常状态下默认模型接上预加载任务（包括仍在进行的慢网请求）并清除投机超时；
 * 没有预加载时由场景按高优先级直接发起（不带投机超时并登记），让随后调用复用同一任务。
 * 守卫受限时先中止未被接管的默认投机请求（定制 URL 也执行），不复用、不启动；定制资源地址不消费默认预加载。
 */
export function claimCassette(url: string): Promise<ArrayBuffer | undefined> | undefined {
  if (!canAutoLoadExploreMedia()) {
    abortSpeculativeInflight();
    return undefined;
  }
  if (url !== defaultCassetteUrl()) return undefined;
  return warmCassette('high', { speculative: false });
}

/** 已取回的字节解析失败时丢弃缓存，下一次重试重新下载而不是反复解析坏数据。 */
export function forgetCassette(url: string) {
  if (url !== defaultCassetteUrl()) return;
  loaded = undefined;
}

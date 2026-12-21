// 传输压力与限速：源/目标负载、可用内存、磁盘余量和错误率任一异常就暂停等待恢复。
//
// 阈值均可由 CLI 参数覆盖；默认值来自 #841 预演约定：2 MiB/s、1 分钟负载 0.8×核数、
// 可用内存不足 10% 或 256 MiB、剩余磁盘不足 10% 或 1 GiB、连续 3 错或窗口错误率 >5%、
// 最长暂停 10 分钟后保留进度退出，下次运行从已收分块继续。
import fs from 'node:fs';
import os from 'node:os';

export const MIB = 1024 * 1024;
export const DEFAULT_RATE_BYTES_PER_SEC = 2 * MIB;

export const DEFAULT_PRESSURE_THRESHOLDS = Object.freeze({
  maxLoadPerCore: 0.8,
  minAvailableMemoryRatio: 0.1,
  minAvailableMemoryBytes: 256 * MIB,
  minFreeDiskRatio: 0.1,
  minFreeDiskBytes: 1024 * MIB,
  maxErrorRate: 0.05,
  minErrorWindow: 20,
  maxConsecutiveErrors: 3,
  maxPauseMs: 10 * 60 * 1000,
  initialBackoffMs: 5000,
  maxBackoffMs: 60 * 1000,
});

export function mergeThresholds(overrides = {}) {
  const out = { ...DEFAULT_PRESSURE_THRESHOLDS };
  for (const [key, value] of Object.entries(overrides)) {
    if (value !== undefined && value !== null && key in out) out[key] = Number(value);
  }
  return out;
}

function linuxAvailableMemoryBytes() {
  try {
    const text = fs.readFileSync('/proc/meminfo', 'utf8');
    const match = text.match(/^MemAvailable:\s+(\d+)\s+kB$/m);
    if (match) return Number(match[1]) * 1024;
  } catch {
    // 非 Linux 或受限环境退回 os.freemem。
  }
  return null;
}

/** 本机当前压力指标；失败字段返回 null，避免因某个平台缺指标而误停。 */
export function probeLocalMetrics(diskPath) {
  let diskFreeBytes = null;
  let diskTotalBytes = null;
  try {
    const stat = fs.statfsSync(diskPath);
    diskFreeBytes = Number(stat.bavail) * Number(stat.bsize);
    diskTotalBytes = Number(stat.blocks) * Number(stat.bsize);
  } catch {
    // 磁盘指标不可得时留空，由其它指标继续判定。
  }
  const totalMemoryBytes = os.totalmem();
  return {
    load1: os.loadavg()[0] ?? 0,
    cpuCount: Math.max(1, os.cpus().length),
    availableMemoryBytes: linuxAvailableMemoryBytes() ?? os.freemem(),
    totalMemoryBytes,
    diskFreeBytes,
    diskTotalBytes,
  };
}

function evaluateMetrics(label, metrics, thresholds) {
  const reasons = [];
  if (!metrics) return reasons;
  if (
    typeof metrics.load1 === 'number' &&
    typeof metrics.cpuCount === 'number' &&
    metrics.cpuCount > 0 &&
    metrics.load1 / metrics.cpuCount > thresholds.maxLoadPerCore
  ) {
    reasons.push({
      kind: 'load',
      scope: label,
      value: metrics.load1,
      limit: thresholds.maxLoadPerCore,
    });
  }
  if (
    typeof metrics.availableMemoryBytes === 'number' &&
    typeof metrics.totalMemoryBytes === 'number' &&
    metrics.totalMemoryBytes > 0
  ) {
    const ratio = metrics.availableMemoryBytes / metrics.totalMemoryBytes;
    if (
      metrics.availableMemoryBytes < thresholds.minAvailableMemoryBytes ||
      ratio < thresholds.minAvailableMemoryRatio
    ) {
      reasons.push({
        kind: 'memory',
        scope: label,
        value: metrics.availableMemoryBytes,
        limit: thresholds.minAvailableMemoryBytes,
      });
    }
  }
  if (typeof metrics.diskFreeBytes === 'number') {
    const ratioOk =
      typeof metrics.diskTotalBytes === 'number' && metrics.diskTotalBytes > 0
        ? metrics.diskFreeBytes / metrics.diskTotalBytes >= thresholds.minFreeDiskRatio
        : true;
    if (metrics.diskFreeBytes < thresholds.minFreeDiskBytes || !ratioOk) {
      reasons.push({
        kind: 'disk',
        scope: label,
        value: metrics.diskFreeBytes,
        limit: thresholds.minFreeDiskBytes,
      });
    }
  }
  return reasons;
}

/**
 * 综合源端/目标端指标与滑动窗口错误率；返回非空数组表示需要暂停。
 * errorState: {consecutiveErrors, window: boolean[]}（true=失败）。
 */
export function evaluatePressure({ source, target, errorState, thresholds }) {
  const reasons = [];
  reasons.push(...evaluateMetrics('source', source, thresholds));
  reasons.push(...evaluateMetrics('target', target, thresholds));
  if (errorState) {
    const failures = errorState.window.filter(Boolean).length;
    const samples = errorState.window.length;
    if (errorState.consecutiveErrors >= thresholds.maxConsecutiveErrors) {
      reasons.push({
        kind: 'error-rate',
        scope: 'transfer',
        value: errorState.consecutiveErrors,
        limit: thresholds.maxConsecutiveErrors,
        detail: 'consecutive-errors',
      });
    } else if (samples >= thresholds.minErrorWindow && failures / samples > thresholds.maxErrorRate) {
      reasons.push({
        kind: 'error-rate',
        scope: 'transfer',
        value: failures / samples,
        limit: thresholds.maxErrorRate,
        detail: 'window-error-rate',
      });
    }
  }
  return reasons;
}

/** 固定速率发送器：按已发送密文字节计算下一次可发送时刻，默认 2 MiB/s。 */
export class RateLimiter {
  constructor({ rateBytesPerSec = DEFAULT_RATE_BYTES_PER_SEC, now = () => Date.now(), sleep } = {}) {
    if (!(rateBytesPerSec > 0)) throw new Error('限速必须大于 0');
    this.rateBytesPerSec = rateBytesPerSec;
    this.now = now;
    this.sleep = sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.nextAt = this.now();
  }

  /** 在真正发送 bytes 之前等待到允许的时刻；每块按自身字节数占用发送时间片。 */
  async consume(bytes) {
    if (!(bytes > 0)) return;
    const duration = (bytes * 1000) / this.rateBytesPerSec;
    const now = this.now();
    const sendAt = Math.max(this.nextAt, now) + duration;
    this.nextAt = sendAt;
    if (sendAt > now) await this.sleep(sendAt - now);
  }
}

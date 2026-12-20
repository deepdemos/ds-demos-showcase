#!/usr/bin/env node
// 旧站低负载导出与可续传隔离传输 CLI（#841）。
//
// 命令：
//   node scripts/legacy-export.mjs inventory --sqlite <旧站.sqlite> --works <旧站存储根> --batch <批次>
//   node scripts/legacy-export.mjs export --sqlite <...> --works <...> --batch <批次> --out <私有目录> --key-file <密钥>
//   node scripts/legacy-export.mjs receive --root <新机隔离区> --token <令牌> --key-file <密钥> --tls-cert <证书> --tls-key <私钥>
//   node scripts/legacy-export.mjs send --package <批次包目录> --url <https://接收端> --token <令牌>
//
// 只使用合成测试数据演练；真实生产执行另行审批。密钥/令牌也可用环境变量
// LEGACY_EXPORT_KEY / LEGACY_EXPORT_TOKEN 提供，不写进命令行历史与日志。
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { loadKey } from './legacy-export/bundle.mjs';
import { runExport } from './legacy-export/export.mjs';
import { DEFAULT_RATE_BYTES_PER_SEC, MIB, mergeThresholds } from './legacy-export/pressure.mjs';
import { startReceiver } from './legacy-export/receiver.mjs';
import { sendPackage } from './legacy-export/sender.mjs';

const USAGE = `用法：
  inventory --sqlite <file> --works <dir> --batch <id> [--temp-dir <dir>]
  export    --sqlite <file> --works <dir> --batch <id> --out <dir> (--key-file <file> | $LEGACY_EXPORT_KEY) [--temp-dir <dir>]
  receive   --root <dir> (--token <t> | $LEGACY_EXPORT_TOKEN) (--key-file <file> | $LEGACY_EXPORT_KEY) [--host 127.0.0.1] [--port 8443] (--tls-cert <file> --tls-key <file> | --insecure-loopback)
  send      --package <dir> --url <url> (--token <t> | $LEGACY_EXPORT_TOKEN) [--rate-bytes-per-sec <n>] [--max-pause-ms <n>] [--allow-insecure-loopback]`;

function parseNumber(value, flag) {
  if (value === undefined) return undefined;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) throw new Error(`${flag} 必须是数字`);
  return parsed;
}

function buildThresholds(values) {
  return mergeThresholds({
    maxLoadPerCore: parseNumber(values['max-load-per-core'], '--max-load-per-core'),
    minAvailableMemoryBytes:
      values['min-available-memory-mib'] === undefined
        ? undefined
        : parseNumber(values['min-available-memory-mib'], '--min-available-memory-mib') * MIB,
    minFreeDiskBytes:
      values['min-free-disk-mib'] === undefined
        ? undefined
        : parseNumber(values['min-free-disk-mib'], '--min-free-disk-mib') * MIB,
    maxErrorRate: parseNumber(values['max-error-rate'], '--max-error-rate'),
    maxConsecutiveErrors: parseNumber(values['max-consecutive-errors'], '--max-consecutive-errors'),
    maxPauseMs: parseNumber(values['max-pause-ms'], '--max-pause-ms'),
    initialBackoffMs: parseNumber(values['initial-backoff-ms'], '--initial-backoff-ms'),
    maxBackoffMs: parseNumber(values['max-backoff-ms'], '--max-backoff-ms'),
  });
}

async function cmdInventory(values) {
  const result = await runExport({
    sqlitePath: values.sqlite,
    worksRoot: values.works,
    batch: values.batch,
    tempRoot: values['temp-dir'],
    inventoryOnly: true,
  });
  outputReport(result.report, result);
  return 0;
}

async function cmdExport(values) {
  if (!values.out) throw new Error('export 需要 --out <私有输出目录>');
  const key = await loadKey({ keyFile: values['key-file'], envKey: process.env.LEGACY_EXPORT_KEY });
  const result = await runExport({
    sqlitePath: values.sqlite,
    worksRoot: values.works,
    batch: values.batch,
    outDir: values.out,
    key,
    tempRoot: values['temp-dir'],
  });
  outputReport(result.report, result, { packageDir: result.packageDir });
  return 0;
}

function outputReport(report, result, extra = {}) {
  const payload = {
    status: result.status,
    batch: result.batch,
    summary: report.summary,
    cleanup: report.cleanup,
    ...extra,
  };
  console.log(JSON.stringify(payload, null, 2));
}

async function cmdReceive(values) {
  const token = values.token ?? process.env.LEGACY_EXPORT_TOKEN;
  const key = await loadKey({ keyFile: values['key-file'], envKey: process.env.LEGACY_EXPORT_KEY });
  let tls;
  if (values['tls-cert'] && values['tls-key']) {
    tls = {
      cert: await fs.readFile(values['tls-cert']),
      key: await fs.readFile(values['tls-key']),
    };
  }
  const allowInsecureLoopback = Boolean(values['insecure-loopback']);
  const receiver = await startReceiver({
    rootDir: values.root,
    token,
    key,
    tls,
    allowInsecureLoopback,
    host: values.host ?? '127.0.0.1',
    port: parseNumber(values.port, '--port') ?? 8443,
  });
  console.log(
    JSON.stringify({ status: 'listening', url: receiver.url, root: path.resolve(values.root) }),
  );
  let closing = false;
  const shutdown = async () => {
    if (closing) return;
    closing = true;
    await receiver.close();
  };
  process.once('SIGINT', () => void shutdown());
  process.once('SIGTERM', () => void shutdown());
  await new Promise((resolve) => receiver.server.once('close', resolve));
  return 0;
}

async function cmdSend(values) {
  if (!values.url) throw new Error('send 需要 --url <接收端地址>');
  const token = values.token ?? process.env.LEGACY_EXPORT_TOKEN;
  const thresholds = buildThresholds(values);
  const result = await sendPackage({
    packageDir: values.package,
    url: values.url,
    token,
    rateBytesPerSec:
      parseNumber(values['rate-bytes-per-sec'], '--rate-bytes-per-sec') ??
      DEFAULT_RATE_BYTES_PER_SEC,
    thresholds,
    allowInsecureLoopback: Boolean(values['allow-insecure-loopback']),
    sourceDiskPath: values['source-disk'],
  });
  console.log(JSON.stringify(result, null, 2));
  return result.status === 'paused' ? 3 : 0;
}

const COMMON_VALUES = {
  sqlite: { type: 'string' },
  works: { type: 'string' },
  batch: { type: 'string' },
  out: { type: 'string' },
  'temp-dir': { type: 'string' },
  'key-file': { type: 'string' },
  root: { type: 'string' },
  host: { type: 'string' },
  port: { type: 'string' },
  token: { type: 'string' },
  'tls-cert': { type: 'string' },
  'tls-key': { type: 'string' },
  'insecure-loopback': { type: 'boolean' },
  package: { type: 'string' },
  url: { type: 'string' },
  'allow-insecure-loopback': { type: 'boolean' },
  'rate-bytes-per-sec': { type: 'string' },
  'source-disk': { type: 'string' },
  'max-load-per-core': { type: 'string' },
  'min-available-memory-mib': { type: 'string' },
  'min-free-disk-mib': { type: 'string' },
  'max-error-rate': { type: 'string' },
  'max-consecutive-errors': { type: 'string' },
  'max-pause-ms': { type: 'string' },
  'initial-backoff-ms': { type: 'string' },
  'max-backoff-ms': { type: 'string' },
  help: { type: 'boolean', short: 'h' },
};

export async function cli(argv, stdout = process.stdout, stderr = process.stderr) {
  let parsed;
  try {
    parsed = parseArgs({ args: argv, options: COMMON_VALUES, allowPositionals: true, strict: true });
  } catch (err) {
    stderr.write(`${err.message}\n${USAGE}\n`);
    return 1;
  }
  const { values, positionals } = parsed;
  if (values.help || positionals.length === 0) {
    stdout.write(`${USAGE}\n`);
    return values.help ? 0 : 1;
  }
  if (positionals.length > 1) {
    stderr.write(`只接受一个子命令，收到：${positionals.join(' ')}\n`);
    return 1;
  }
  const command = positionals[0];
  for (const [label, required] of [
    ['sqlite', command === 'inventory' || command === 'export'],
    ['works', command === 'inventory' || command === 'export'],
    ['batch', command === 'inventory' || command === 'export'],
    ['root', command === 'receive'],
    ['package', command === 'send'],
  ]) {
    if (required && !values[label]) {
      stderr.write(`缺少必需参数 --${label}\n${USAGE}\n`);
      return 1;
    }
  }
  // 各子命令的 stdout 统一是 JSON，便于测试脚本解析；须在调用前记录原 writer。
  const write = (text) => stdout.write(text);
  const log = console.log;
  console.log = (...args) => write(`${args.join(' ')}\n`);
  try {
    switch (command) {
      case 'inventory':
        return await cmdInventory(values);
      case 'export':
        return await cmdExport(values);
      case 'receive':
        return await cmdReceive(values);
      case 'send':
        return await cmdSend(values);
      default:
        stderr.write(`未知子命令：${command}\n${USAGE}\n`);
        return 1;
    }
  } catch (err) {
    stderr.write(`legacy-export 失败：${err?.message ?? err}\n`);
    return 1;
  } finally {
    console.log = log;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const code = await cli(process.argv.slice(2));
  if (code !== 0) process.exitCode = code;
}

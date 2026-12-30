#!/usr/bin/env node
// F1 · EE.log 增量监听（零政策风险：只读一个纯文本文件，不碰游戏进程）。
//
//   node collector/eelog-tail.mjs --once            读一次增量，写 collector/state/eelog-summary.json
//   node collector/eelog-tail.mjs --watch           持续监听（默认 2s 轮询文件大小）
//   node collector/eelog-tail.mjs --once --print    顺便把 summary 打到 stdout
//
// 选项：
//   --log=<path>        默认 %LOCALAPPDATA%\Warframe\EE.log
//   --state-dir=<dir>   默认 collector/state
//   --interval=<ms>     watch 轮询间隔，默认 2000
//   --per-kind=<n>      每类记录上限，默认 2000
//   --reset             清空已累积的记录后重新开始
//   --no-write          只解析、不写盘（调试用）
//
// 落盘前一律走 sanitize 白名单 + assertClean 兜底；断言失败 ⇒ 拒绝写盘。
// 日志路径本身含 Windows 用户名，所以**不落盘路径**，只存它的哈希。

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { StringDecoder } from 'node:string_decoder';

import { createParser } from './eelog-parse.mjs';
import { assertClean, pick, RECORD_SHAPE, TRADE_SHAPE } from './sanitize.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const STATE_VERSION = 1;
const READ_CHUNK = 1 << 20;

export function defaultLogPath(env = process.env) {
  const base = env.LOCALAPPDATA || env.USERPROFILE || '';
  return path.join(base, 'Warframe', 'EE.log');
}

export function defaultStateDir() {
  return path.join(HERE, 'state');
}

function hashPath(p) {
  return crypto.createHash('sha1').update(String(p)).digest('hex').slice(0, 16);
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function writeJsonAtomic(file, obj) {
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, `${JSON.stringify(obj, null, 2)}\n`, 'utf8');
  fs.renameSync(tmp, file);
}

/**
 * 文件头签名：只取"第一行"（到第一个换行为止），这样文件追加内容时签名不变，
 * 只有日志被整体重写（游戏重启）才会变。第一行还没写完时返回 null（不做判定）。
 */
function headSignature(fd) {
  const buf = Buffer.alloc(512);
  const n = fs.readSync(fd, buf, 0, buf.length, 0);
  const head = buf.subarray(0, n);
  const nl = head.indexOf(0x0a);
  if (nl < 0) return null;
  return crypto.createHash('sha1').update(head.subarray(0, nl + 1)).digest('hex').slice(0, 16);
}

function shapeRecords(list, shape) {
  if (!Array.isArray(list)) return [];
  return list.map((r) => pick(r, shape));
}

/** 把解析器里的东西整理成契约 §2 /api/eelog/summary 的形状（+ 扩展字段） */
export function buildSummary(parser, extra = {}) {
  const { records, stats, state } = parser;
  const summary = {
    version: STATE_VERSION,
    since: extra.since ?? state.sessionStart ?? null,
    updatedAt: extra.updatedAt ?? new Date().toISOString(),
    build: state.build ?? null,
    session: state.sessionStart ?? null,
    foundry: shapeRecords(records.foundry, RECORD_SHAPE),
    trades: shapeRecords(records.trades, TRADE_SHAPE),
    purchases: shapeRecords(records.purchases, RECORD_SHAPE),
    credits: shapeRecords(records.credits, RECORD_SHAPE),
    rewards: shapeRecords(records.rewards, RECORD_SHAPE),
    stats: JSON.parse(JSON.stringify(stats)),
  };
  return summary;
}

export function tailOnce(options = {}) {
  const logPath = options.logPath ?? defaultLogPath();
  const stateDir = options.stateDir ?? defaultStateDir();
  const perKind = Number.isFinite(options.perKind) ? options.perKind : 2000;
  const write = options.write !== false;
  const reset = options.reset === true;

  const stateFile = path.join(stateDir, 'eelog-state.json');
  const summaryFile = path.join(stateDir, 'eelog-summary.json');

  const result = {
    ok: false,
    reason: null,
    logPathHash: hashPath(logPath),
    newLines: 0,
    rotated: false,
    summaryFile: null,
  };

  if (!fs.existsSync(logPath)) {
    result.reason = 'log-not-found';
    return result;
  }

  const parser = createParser({ limits: { perKind } });
  const prev = reset ? null : readJson(stateFile);
  const prevSummary = reset ? null : readJson(summaryFile);

  if (prev && prev.version === STATE_VERSION && prev.logPathHash === result.logPathHash) {
    parser.restore({ records: prevSummary?.records ?? prev.records, stats: prev.stats, state: prev.parser });
  } else if (prevSummary?.records) {
    // 换了日志路径：只保留记录，不继承断点
    parser.restore({ records: prevSummary.records, stats: prevSummary.stats });
  }

  const fd = fs.openSync(logPath, 'r');
  try {
    const st = fs.fstatSync(fd);
    const sig = headSignature(fd);
    const sameLog = Boolean(prev && prev.version === STATE_VERSION && prev.logPathHash === result.logPathHash);
    let offset = sameLog ? Number(prev.offset) || 0 : 0;
    const sigChanged = Boolean(sameLog && prev.headSig && sig && prev.headSig !== sig);

    if (offset > st.size || sigChanged) {
      // 游戏重启 ⇒ 日志被重置：保留旧记录，开一个新会话
      parser.resetSession();
      offset = 0;
      result.rotated = true;
    }

    const decoder = new StringDecoder('utf8');
    const startOffset = offset;
    let acc = ''; // 已解码但还没凑成完整行的文本
    let pos = startOffset;
    let consumed = 0; // 已经喂给解析器的字节数（按 UTF-8 重新量）
    let linesThisRun = 0;

    while (pos < st.size) {
      const want = Math.min(READ_CHUNK, st.size - pos);
      const buf = Buffer.allocUnsafe(want);
      const n = fs.readSync(fd, buf, 0, want, pos);
      if (n <= 0) break;
      pos += n;
      acc += decoder.write(buf.subarray(0, n));
      const nl = acc.lastIndexOf('\n');
      if (nl < 0) continue; // 还没有完整行，继续读
      const complete = acc.slice(0, nl + 1);
      acc = acc.slice(nl + 1);
      for (const line of complete.split('\n')) {
        if (line.length === 0) continue;
        parser.feed(line.endsWith('\r') ? line.slice(0, -1) : line);
        linesThisRun += 1;
      }
      // 只推进到"最后一个完整行"的末尾；半行 / 半个多字节字符留给下一次
      consumed += Buffer.byteLength(complete, 'utf8');
    }

    offset = startOffset + consumed;

    result.newLines = linesThisRun;
    result.ok = true;

    const summary = buildSummary(parser, {
      since: prevSummary?.since ?? parser.state.sessionStart ?? null,
    });
    assertClean(summary);

    if (write) {
      fs.mkdirSync(stateDir, { recursive: true });
      writeJsonAtomic(summaryFile, summary);
      writeJsonAtomic(stateFile, {
        version: STATE_VERSION,
        logPathHash: result.logPathHash,
        offset,
        size: st.size,
        mtimeMs: st.mtimeMs,
        headSig: sig,
        parser: parser.state,
        records: parser.records,
        stats: parser.stats,
        since: summary.since,
        updatedAt: summary.updatedAt,
      });
      result.summaryFile = summaryFile;
    }
    result.summary = summary;
    return result;
  } finally {
    fs.closeSync(fd);
  }
}

function parseArgs(argv) {
  const out = { watch: false, once: false, print: false, reset: false, write: true };
  for (const a of argv) {
    if (a === '--watch') out.watch = true;
    else if (a === '--once') out.once = true;
    else if (a === '--print') out.print = true;
    else if (a === '--reset') out.reset = true;
    else if (a === '--no-write') out.write = false;
    else if (a.startsWith('--log=')) out.logPath = a.slice(6);
    else if (a.startsWith('--state-dir=')) out.stateDir = a.slice(12);
    else if (a.startsWith('--interval=')) out.interval = Number(a.slice(11));
    else if (a.startsWith('--per-kind=')) out.perKind = Number(a.slice(11));
    else if (a === '--help' || a === '-h') out.help = true;
  }
  return out;
}

function usage() {
  process.stdout.write(
    [
      'F1 · EE.log 增量监听（只读文本文件，不碰游戏进程）',
      '',
      '  node collector/eelog-tail.mjs --once [--print] [--reset] [--no-write]',
      '  node collector/eelog-tail.mjs --watch [--interval=2000]',
      '',
      '  --log=<path>       默认 %LOCALAPPDATA%\\Warframe\\EE.log',
      '  --state-dir=<dir>  默认 collector/state',
      '  --per-kind=<n>     每类记录上限（默认 2000）',
      '',
    ].join('\n'),
  );
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help || (!args.once && !args.watch)) {
    usage();
    return 0;
  }

  const runOnce = () => {
    const r = tailOnce(args);
    const status = {
      ok: r.ok,
      reason: r.reason,
      newLines: r.newLines,
      rotated: r.rotated,
      summaryFile: r.summaryFile,
      stats: r.summary?.stats ?? null,
      counts: r.summary
        ? {
            foundry: r.summary.foundry.length,
            trades: r.summary.trades.length,
            purchases: r.summary.purchases.length,
            credits: r.summary.credits.length,
            rewards: r.summary.rewards.length,
          }
        : null,
    };
    if (args.print && r.summary) {
      process.stdout.write(`${JSON.stringify(r.summary, null, 2)}\n`);
    } else {
      process.stdout.write(`${JSON.stringify(status)}\n`);
    }
    return r.ok ? 0 : 1;
  };

  if (!args.watch) return runOnce();

  const interval = Number.isFinite(args.interval) && args.interval > 0 ? args.interval : 2000;
  let stopping = false;
  process.on('SIGINT', () => {
    stopping = true;
  });
  while (!stopping) {
    const code = runOnce();
    if (code !== 0 && !args.print) process.exitCode = code;
    await new Promise((r) => setTimeout(r, interval));
  }
  return 0;
}

const invokedDirectly =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (invokedDirectly) {
  main().then(
    (code) => {
      process.exitCode = code;
    },
    (err) => {
      process.stderr.write(`eelog-tail 失败：${err?.message ?? err}\n`);
      process.exitCode = 2;
    },
  );
}

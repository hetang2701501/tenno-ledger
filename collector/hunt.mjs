// M1 签名狩猎工具（只读）。用途：在游戏运行时，定位"库存 JSON blob"在内存中的特征，
// 为 signatures.json 产出 patternHex / 偏移等字段。
//
// 安全约束与 mem-read.mjs 完全一致：
//   * 同一个只读门禁（--enable-memory + --i-accept-policy-risk + 无 kill-switch + Windows）
//   * 同一个 native 管道（readmem.ps1）：句柄只申请 PROCESS_VM_READ|PROCESS_QUERY_LIMITED_INFORMATION，
//     内核回读授权掩码断言无写位；任何写/注入 API 不存在于管道代码中
//   * 全程零网络、零游戏文件读写；产物只写 collector/state/hunt/
//
// 用法：
//   node collector/hunt.mjs --status
//   node collector/hunt.mjs --enable-memory --i-accept-policy-risk \
//        --utf16 "FoundryItem" --max 12 --out foundry-probe
//   node collector/hunt.mjs --enable-memory --i-accept-policy-risk \
//        --hex "7B2248756E744C6576656C22" --max 6 --out json-start     # {"HuntLevel"
//   node collector/hunt.mjs --enable-memory --i-accept-policy-risk \
//        --strings --address 00007FF6A8B4C2D0 --size 8192             # 转储并提取可读字符串
//
// 排查流程（ hunting 期间人工判断）：
//   1. 用游戏内物品名（如 "Lavos" 的 UTF-16LE）扫描 → 拿到若干候选地址
//   2. 对候选地址 --strings 转储周边，找 /Lotus/ 物品路径与结构化的 JSON 片段
//   3. 确认"多条记录、等距排列"的 blob 后，记录 patternHex 与 stride 进 signatures.json

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runNative, findProcesses, readGate, defaultStateDir } from './mem-read.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const HUNT_DIR = path.join(defaultStateDir(), 'hunt');

/* ---------------------------------- 纯函数 ---------------------------------- */

/** 字符串 → 十六进制字节模式。enc: utf16le | utf8 */
export function stringToPatternHex(text, enc = 'utf16le') {
  if (typeof text !== 'string' || text.length === 0) return null;
  const buf = Buffer.from(text, enc);
  return buf.toString('hex').toUpperCase();
}

/** 清理用户输入的十六进制：去 0x 前缀 / 空格 / 非法字符；奇数长度返回 null */
export function cleanHex(input) {
  const raw = String(input ?? '').replace(/^0x/i, '').replace(/[\s,]/g, '');
  if (!/^[0-9A-Fa-f]+$/.test(raw) || raw.length % 2 !== 0 || raw.length === 0) return null;
  return raw.toUpperCase();
}

/** 从字节块里提取可读字符串（UTF-16LE 与 ASCII/UTF-8 两条线），/Lotus/ 路径优先 */
export function extractStrings(bytes, { minLen = 6, maxItems = 200 } = {}) {
  const out = [];
  // UTF-16LE：字符后跟 0x00
  try {
    const u16 = new TextDecoder('utf-16le').decode(bytes);
    const re16 = /[\u0020-\u007E\u4E00-\u9FFF\u3000-\u303F]{6,}/g;
    for (const m of u16.matchAll(re16)) {
      if (out.length >= maxItems) break;
      out.push({ enc: 'u16', text: m[0].slice(0, 240), at: m.index });
    }
  } catch { /* ignore */ }
  // ASCII
  let cur = '';
  let start = -1;
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    const printable = (b >= 0x20 && b <= 0x7e) || b === 0x0a;
    if (printable) {
      if (cur.length === 0) start = i;
      cur += String.fromCharCode(b);
    } else if (cur.length >= minLen) {
      if (out.length < maxItems) out.push({ enc: 'ascii', text: cur.slice(0, 240), at: start });
      cur = '';
    } else {
      cur = '';
    }
  }
  if (cur.length >= minLen && out.length < maxItems) out.push({ enc: 'ascii', text: cur.slice(0, 240), at: start });
  // /Lotus/ 路径排最前
  return out.sort((a, b) => {
    const la = /\/Lotus\//.test(a.text) ? 0 : 1;
    const lb = /\/Lotus\//.test(b.text) ? 0 : 1;
    return la - lb || a.at - b.at;
  });
}

/** 等距性检测：给一组候选地址，推断可能的记录 stride（供签名 structSize/stride 参考） */
export function inferStride(addresses) {
  const sorted = [...addresses].sort((a, b) => a - b);
  const diffs = [];
  for (let i = 1; i < sorted.length; i++) diffs.push(sorted[i] - sorted[i - 1]);
  const counts = new Map();
  for (const d of diffs) counts.set(d, (counts.get(d) || 0) + 1);
  const best = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
  return best ? { stride: best[0], occurrences: best[1], diffs } : { stride: null, occurrences: 0, diffs };
}

/* ---------------------------------- 主流程 ---------------------------------- */

function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      if (eq > 0) { out[a.slice(2, eq)] = a.slice(eq + 1); }
      else if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) { out[a.slice(2)] = argv[++i]; }
      else { out[a.slice(2)] = true; }
    } else out._.push(a);
  }
  return out;
}

async function resolvePid(args) {
  if (args.pid) return { pid: Number(args.pid), source: 'arg' };
  for (const name of ['Warframe.x64', 'Warframe']) {
    const found = await findProcesses(name, {});
    if (found.ok && found.processes.length > 0) return { pid: found.processes[0].pid, source: `process:${name}` };
  }
  return { pid: null, source: 'GAME_NOT_RUNNING' };
}

async function main() {
  const argv = process.argv.slice(2);
  const args = parseArgs(argv);
  const stateDir = defaultStateDir();

  if (args.status) {
    const gate = readGate(argv, process.env, stateDir);
    process.stdout.write(`${JSON.stringify({ ok: true, gate, note: '狩猎工具与 mem-read 共用只读门禁' })}\n`);
    return 0;
  }

  const gate = readGate(argv, process.env, stateDir);
  if (!gate.enabled) {
    process.stdout.write(`${JSON.stringify({ ok: false, code: 'GATE_CLOSED', gate })}\n`);
    return 2;
  }

  const { pid, source } = await resolvePid(args);
  if (!pid) {
    process.stdout.write(`${JSON.stringify({ ok: false, code: 'GAME_NOT_RUNNING' })}\n`);
    return 3;
  }

  // 1) 扫描模式
  let patternHex = null;
  let patternNote = '';
  if (args.utf16) { patternHex = stringToPatternHex(String(args.utf16), 'utf16le'); patternNote = `utf16le:"${args.utf16}"`; }
  else if (args.text) { patternHex = stringToPatternHex(String(args.text), 'utf8'); patternNote = `utf8:"${args.text}"`; }
  else if (args.hex) { patternHex = cleanHex(args.hex); patternNote = 'raw hex'; }
  if (!patternHex) {
    process.stdout.write(`${JSON.stringify({ ok: false, code: 'BAD_ARGS', message: '需要 --utf16 / --text / --hex 之一' })}\n`);
    return 2;
  }

  const maxMatches = Math.min(64, Math.max(1, Number(args.max) || 12));
  const started = new Date().toISOString();
  const scan = await runNative('scan', {
    ProcessId: pid,
    PatternHex: patternHex,
    MaxMatches: maxMatches,
    ChunkSize: 2097152,
    MaxBytes: 6442450944, // 6GB 上限，防一次跑穿全部内存
  });
  if (!scan.ok) {
    process.stdout.write(`${JSON.stringify({ ok: false, code: 'SCAN_FAILED', native: scan })}\n`);
    return 3;
  }

  const addresses = (scan.matches || []).map((m) => Number(m));
  const stride = inferStride(addresses);

  const result = {
    ok: true,
    startedAt: started,
    pid,
    pidSource: source,
    pattern: { hex: patternHex, note: patternNote },
    matches: addresses.map((a) => `0x${a.toString(16).toUpperCase()}`),
    bytesScanned: scan.bytesScanned,
    regionsScanned: scan.regionsScanned,
    truncated: Boolean(scan.truncated),
    strideHint: stride.stride ? { stride: stride.stride, occurrences: stride.occurrences } : null,
    dumps: [],
  };

  // 2) 转储模式：对每个命中地址（或指定地址）读取周边字节并提取字符串
  const dumpTargets = args.strings
    ? [cleanHex(args.address)].filter(Boolean)
    : addresses.slice(0, Math.min(6, addresses.length));
  const dumpSize = Math.min(65536, Math.max(256, Number(args.size) || 4096));
  for (const addr of dumpTargets) {
    const rd = await runNative('read', { ProcessId: pid, Address: addr, Size: dumpSize });
    if (!rd.ok) { result.dumps.push({ address: `0x${addr.toString(16).toUpperCase()}`, error: rd.code || 'READ_FAILED' }); continue; }
    const bytes = Buffer.from(String(rd.hex || ''), 'hex');
    const strings = extractStrings(bytes, { maxItems: 120 });
    result.dumps.push({
      address: `0x${addr.toString(16).toUpperCase()}`,
      size: bytes.length,
      lotusPaths: strings.filter((s) => /\/Lotus\//.test(s.text)).slice(0, 40),
      stringsSample: strings.slice(0, 40),
      jsonFragments: (() => {
        // 粗找 JSON 形状（库存 blob 通常是 JSON 文本）
        const ascii = bytes.toString('utf8');
        const hits = ascii.match(/\{"[^{}]{10,200}"\}/g) || [];
        return hits.slice(0, 10);
      })(),
    });
  }

  // 3) 落盘（只进我们自己的 state 目录）
  if (!fs.existsSync(HUNT_DIR)) fs.mkdirSync(HUNT_DIR, { recursive: true });
  const name = String(args.out || 'hunt').replace(/[^A-Za-z0-9_\-]/g, '_').slice(0, 40);
  const file = path.join(HUNT_DIR, `${Date.now()}-${name}.json`);
  fs.writeFileSync(file, JSON.stringify(result, null, 2));
  result.savedTo = path.relative(process.cwd(), file);

  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  return 0;
}

const invokedDirectly =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (invokedDirectly) {
  main().then(
    (code) => { process.exitCode = code; },
    (err) => { process.stderr.write(`hunt 失败：${err?.message ?? err}\n`); process.exitCode = 2; },
  );
}

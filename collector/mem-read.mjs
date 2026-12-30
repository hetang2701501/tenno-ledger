#!/usr/bin/env node
// M1 · 只读内存采集（**默认关闭**；需要显式开启 + 显式确认风险）。
//
//   node collector/mem-read.mjs                      # 什么都不做，只打印状态（默认）
//   node collector/mem-read.mjs --status             # 同上
//   node collector/mem-read.mjs --disable            # 一键关闭：写 kill switch + 删 inventory.json
//   node collector/mem-read.mjs --selftest           # 自测：对**自己启动的靶子进程**跑通只读链路
//   node collector/mem-read.mjs --enable-memory --i-accept-policy-risk --capture
//
// 只读保证（三层，缺一不可）：
//   1. 系统层：句柄只申请 0x0010|0x1000（读内存 + 有限信息查询），不申请任何写/控制位，
//      并用 NtQueryObject 读回**实际授予**的掩码做运行时断言。
//   2. 代码层：native 辅助里只声明读/查询入口；selfcheck.mjs 逐文件扫描，命中写/注入入口直接失败。
//   3. 数据层：解码只取布局里声明的字段，输出再过 sanitize 白名单 + assertClean 兜底。
//
// 降级：找不到游戏 / 签名失效 / 读失败 ⇒ 不写 inventory.json，只更新 m1-status.json。
// 本项目**没有**任何针对游戏逆向出来的偏移（signatures.json 为空），所以 --capture 目前
// 一定会以 MEMORY_READER_NO_SIGNATURE 降级 —— 这是如实的"未验证"，不是 bug。

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { decodePointer, decodeTable, followPointerChain } from './mem-decode.mjs';
import {
  assertClean,
  pick,
  INVENTORY_ITEM_SHAPE,
  INVENTORY_FOUNDRY_SHAPE,
} from './sanitize.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const NATIVE_DIR = path.join(HERE, 'native');
const NATIVE_SCRIPT = path.join(NATIVE_DIR, 'readmem.ps1');
const NATIVE_CS = path.join(NATIVE_DIR, 'ReadOnlyMemory.cs');
const SIGNATURE_FILE = path.join(HERE, 'signatures.json');

/** 我们唯一允许的句柄权限掩码（读内存 | 有限信息查询） */
export const READ_ONLY_ACCESS = 0x1010;

/** 任何写/控制类权限位（只用于断言"没被授予"，绝不用于申请） */
export const FORBIDDEN_ACCESS_BITS = 0x0001 | 0x0002 | 0x0008 | 0x0020 | 0x0040 | 0x0200 | 0x0800 | 0x10000000;

export function defaultStateDir() {
  return path.join(HERE, 'state');
}

export function killSwitchPath(stateDir = defaultStateDir()) {
  return path.join(stateDir, 'M1_DISABLED');
}

/**
 * 门禁：默认关闭。必须同时满足
 *   - 平台是 Windows
 *   - 没有 kill switch 文件
 *   - 显式 --enable-memory（或 TENNO_M1_ENABLE=1）
 *   - 显式 --i-accept-policy-risk（或 TENNO_M1_CONSENT=1）
 * 任何一条不满足 ⇒ 不启动、不枚举进程、不读任何内存。
 */
export function readGate(argv = [], env = process.env, stateDir = defaultStateDir()) {
  const flags = new Set(argv);
  const killSwitch = fs.existsSync(killSwitchPath(stateDir));
  const wantEnable = flags.has('--enable-memory') || env.TENNO_M1_ENABLE === '1';
  const consent = flags.has('--i-accept-policy-risk') || env.TENNO_M1_CONSENT === '1';
  const platformOk = process.platform === 'win32';

  let reason = null;
  if (killSwitch) reason = 'kill-switch';
  else if (!platformOk) reason = 'not-windows';
  else if (!wantEnable) reason = 'not-requested';
  else if (!consent) reason = 'no-consent';

  return {
    enabled: reason === null,
    reason,
    killSwitch,
    wantEnable,
    consent,
    platformOk,
  };
}

export function resolvePowerShellCandidates(env = process.env) {
  const out = [];
  if (env.TENNO_POWERSHELL) out.push(env.TENNO_POWERSHELL);
  out.push('pwsh', 'powershell');
  const sys = env.SystemRoot || 'C:\\Windows';
  out.push(path.join(sys, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'));
  const pf = env.ProgramFiles || 'C:\\Program Files';
  out.push(path.join(pf, 'PowerShell', '7', 'pwsh.exe'));
  return out;
}

function runProcess(exe, args, timeoutMs = 120_000) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(exe, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    } catch (err) {
      resolve({ ok: false, code: 'SPAWN_FAILED', message: String(err?.message ?? err) });
      return;
    }
    let stdout = '';
    let stderr = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        child.kill();
      } catch {
        /* ignore */
      }
      resolve({ ok: false, code: 'TIMEOUT', message: 'native 调用超时' });
    }, timeoutMs);

    child.stdout?.on('data', (d) => {
      stdout += d.toString('utf8');
    });
    child.stderr?.on('data', (d) => {
      stderr += d.toString('utf8');
    });
    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ ok: false, code: 'SPAWN_FAILED', message: String(err?.message ?? err) });
    });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ ok: code === 0, exitCode: code, stdout, stderr });
    });
  });
}

function parseNativeJson(stdout) {
  const text = String(stdout ?? '').trim();
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
}

/** 调 native 辅助；自动挑一个可用的 PowerShell */
export async function runNative(mode, params = {}, opts = {}) {
  if (!fs.existsSync(NATIVE_SCRIPT) || !fs.existsSync(NATIVE_CS)) {
    return { ok: false, code: 'NATIVE_MISSING', message: 'native 辅助文件缺失' };
  }
  const args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', NATIVE_SCRIPT, '-Mode', mode];
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === '') continue;
    args.push(`-${k}`, String(v));
  }

  let lastError = null;
  for (const exe of resolvePowerShellCandidates(opts.env ?? process.env)) {
    const r = await runProcess(exe, args, opts.timeoutMs ?? 120_000);
    if (r.code === 'SPAWN_FAILED') {
      lastError = r;
      continue;
    }
    const json = parseNativeJson(r.stdout);
    if (!json) {
      return {
        ok: false,
        code: 'NATIVE_BAD_OUTPUT',
        message: String(r.stderr ?? '').slice(0, 300) || 'native 输出不是 JSON',
      };
    }
    return json;
  }
  return lastError ?? { ok: false, code: 'POWERSHELL_NOT_FOUND', message: '找不到可用的 PowerShell' };
}

/** 打开句柄并自证权限位；任何"被授予写权限"的情况都直接判失败 */
export async function probeProcess(pid, opts = {}) {
  const res = await runNative('probe', { ProcessId: pid }, opts);
  if (!res.ok) return res;
  const granted = Number(res.grantedAccess);
  const writeBits = (granted & FORBIDDEN_ACCESS_BITS) !== 0;
  return {
    ...res,
    grantedAccess: granted,
    accessOk: granted === READ_ONLY_ACCESS && !writeBits && res.writeBitsPresent !== true,
  };
}

export async function findProcesses(processName, opts = {}) {
  const res = await runNative('find', { ProcessName: processName }, opts);
  if (!res.ok) return res;
  const list = Array.isArray(res.processes) ? res.processes : res.processes ? [res.processes] : [];
  return { ok: true, processes: list.map((p) => ({ pid: Number(p.Id), name: String(p.ProcessName ?? '') })) };
}

export async function scanProcess(pid, patternHex, opts = {}) {
  const res = await runNative(
    'scan',
    {
      ProcessId: pid,
      PatternHex: patternHex,
      Start: opts.start ?? 0,
      End: opts.end ?? 0,
      MaxMatches: opts.maxMatches ?? 8,
      ChunkSize: opts.chunkSize ?? 1048576,
      MaxBytes: opts.maxBytes ?? 2147483648,
    },
    opts,
  );
  if (!res.ok) return res;
  const matches = Array.isArray(res.matches) ? res.matches : res.matches === undefined ? [] : [res.matches];
  return { ...res, matches: matches.map(Number).filter((n) => Number.isFinite(n) && n > 0) };
}

export async function readBytes(pid, address, size, opts = {}) {
  const res = await runNative('read', { ProcessId: pid, Address: address, Size: size }, opts);
  if (!res.ok || typeof res.hex !== 'string') return res;
  return { ...res, buffer: Buffer.from(res.hex, 'hex') };
}

function writeJsonAtomic(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, `${JSON.stringify(obj, null, 2)}\n`, 'utf8');
  fs.renameSync(tmp, file);
}

function writeStatus(stateDir, status) {
  const file = path.join(stateDir, 'm1-status.json');
  const payload = {
    updatedAt: new Date().toISOString(),
    ...status,
  };
  writeJsonAtomic(file, payload);
  return payload;
}

/** 解码结果 → 契约 §2 /api/inventory 的形状（只保留白名单字段） */
export function sanitizeInventory({ items, foundry }) {
  let droppedItems = 0;
  let droppedFoundry = 0;
  const cleanItems = [];
  for (const it of items ?? []) {
    const shaped = pick({ uniqueName: it?.uniqueName, count: it?.count, xp: it?.xp }, INVENTORY_ITEM_SHAPE);
    // uniqueName 或 count 有一个不可信就整条丢弃（宁可少报，不报脏数据）
    if (shaped.uniqueName === undefined || shaped.count === undefined) {
      droppedItems += 1;
      continue;
    }
    cleanItems.push(shaped);
  }
  const cleanFoundry = [];
  for (const f of foundry ?? []) {
    const shaped = pick({ uniqueName: f?.uniqueName, remainingSec: f?.remainingSec }, INVENTORY_FOUNDRY_SHAPE);
    if (shaped.uniqueName === undefined || shaped.remainingSec === undefined) {
      droppedFoundry += 1;
      continue;
    }
    cleanFoundry.push(shaped);
  }
  return { items: cleanItems, foundry: cleanFoundry, droppedItems, droppedFoundry };
}

export function loadSignatures(file = SIGNATURE_FILE) {
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    const list = Array.isArray(raw?.signatures) ? raw.signatures : [];
    return list.filter((s) => s && s.enabled !== false);
  } catch {
    return [];
  }
}

async function capture(stateDir, opts = {}) {
  const signatures = loadSignatures();
  if (signatures.length === 0) {
    return writeStatus(stateDir, {
      ok: false,
      code: 'MEMORY_READER_NO_SIGNATURE',
      message: 'signatures.json 里没有可用签名（未验证任何游戏内存布局）',
    });
  }
  const sig = signatures[0];

  const found = await findProcesses(sig.processName, opts);
  if (!found.ok) return writeStatus(stateDir, { ok: false, code: 'PROCESS_LOOKUP_FAILED', message: found.message ?? found.code });
  if (found.processes.length === 0) {
    return writeStatus(stateDir, { ok: false, code: 'GAME_NOT_RUNNING', message: '没有找到目标进程' });
  }

  let probe = null;
  let pid = null;
  for (const p of found.processes) {
    const r = await probeProcess(p.pid, opts);
    if (r.ok && r.accessOk) {
      probe = r;
      pid = p.pid;
      break;
    }
  }
  if (!probe) {
    return writeStatus(stateDir, { ok: false, code: 'OPEN_FAILED', message: '无法以只读权限打开目标进程' });
  }

  const module = probe.module;
  if (!module || !Number.isFinite(Number(module.base)) || !Number.isFinite(Number(module.size))) {
    return writeStatus(stateDir, { ok: false, code: 'MODULE_NOT_FOUND', message: '读不到主模块信息' });
  }

  const scan = await scanProcess(pid, sig.patternHex, {
    ...opts,
    start: Number(module.base),
    end: Number(module.base) + Number(module.size),
    maxMatches: 4,
  });
  if (!scan.ok || scan.matches.length === 0) {
    return writeStatus(stateDir, {
      ok: false,
      code: 'SIGNATURE_NOT_FOUND',
      stale: true,
      message: '签名没命中（多半是游戏更新后失效）',
    });
  }

  const matchAddr = scan.matches[0] + Number(sig.patternOffset ?? 0);
  const readPointerAt = async (addr) => {
    const r = await readBytes(pid, addr, 8, opts);
    return r.ok ? decodePointer(r.buffer, 0) : null;
  };
  const structAddr = await followPointerChain(readPointerAt, matchAddr, sig.pointerChain ?? []);
  if (structAddr === null) {
    return writeStatus(stateDir, { ok: false, code: 'POINTER_CHAIN_BROKEN', stale: true, message: '指针链解不开' });
  }

  const structSize = Number(sig.structSize ?? 4096);
  const blob = await readBytes(pid, structAddr, structSize, opts);
  if (!blob.ok) {
    return writeStatus(stateDir, { ok: false, code: 'READ_FAILED', message: '结构体读取失败' });
  }

  const items = sig.items ? decodeTable(blob.buffer, 0, sig.items) : [];
  const foundry = sig.foundry ? decodeTable(blob.buffer, 0, sig.foundry) : [];
  if (items === null || foundry === null) {
    return writeStatus(stateDir, { ok: false, code: 'DECODE_FAILED', stale: true, message: '表头计数不可信' });
  }

  const clean = sanitizeInventory({ items, foundry });
  const inventory = {
    capturedAt: new Date().toISOString(),
    items: clean.items,
    foundry: clean.foundry,
  };
  assertClean(inventory);
  writeJsonAtomic(path.join(stateDir, 'inventory.json'), inventory);
  return writeStatus(stateDir, {
    ok: true,
    code: 'OK',
    signatureId: sig.id,
    items: inventory.items.length,
    foundry: inventory.foundry.length,
    dropped: clean.droppedItems + clean.droppedFoundry,
  });
}

/** 自测布局：与 tests/fixtures/fake-target.mjs 里写的内存一一对应 */
const SELFTEST_LAYOUT = {
  structSize: 4096,
  items: {
    countOffset: 64,
    headerSize: 128,
    stride: 128,
    maxCount: 4,
    fields: {
      uniqueName: { offset: 0, type: 'utf16', max: 96 },
      count: { offset: 96, type: 'int32' },
      xp: { offset: 100, type: 'int32' },
    },
  },
  foundry: {
    countOffset: 68,
    headerSize: 640,
    stride: 128,
    maxCount: 8,
    fields: {
      uniqueName: { offset: 0, type: 'utf16', max: 96 },
      remainingSec: { offset: 96, type: 'int32' },
    },
  },
};

async function waitForFile(file, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (fs.existsSync(file)) return true;
    await new Promise((r) => setTimeout(r, 100));
  }
  return false;
}

/**
 * 自测：启动**自己的**靶子进程（不是游戏），跑通 打开→扫描→读→解码→脱敏。
 * 用来证明"只读链路真的能用"，同时证明"句柄确实没有写权限位"。
 */
export async function selftest(opts = {}) {
  const target = path.join(HERE, 'tests', 'fixtures', 'fake-target.mjs');
  if (!fs.existsSync(target)) return { ok: false, code: 'SELFTEST_TARGET_MISSING' };

  const marker = `TENNO_SELFTEST_${crypto.randomBytes(8).toString('hex').toUpperCase()}`;
  const readyFile = path.join(opts.tmpDir ?? path.join(HERE, 'state'), `selftest-ready-${process.pid}.txt`);
  fs.mkdirSync(path.dirname(readyFile), { recursive: true });
  if (fs.existsSync(readyFile)) fs.rmSync(readyFile);

  const child = spawn(process.execPath, [target, marker, readyFile], { stdio: 'ignore', windowsHide: true });
  const pid = child.pid;
  try {
    if (!pid) return { ok: false, code: 'SELFTEST_SPAWN_FAILED' };
    const ready = await waitForFile(readyFile);
    if (!ready) return { ok: false, code: 'SELFTEST_TARGET_NOT_READY' };

    const probe = await probeProcess(pid, opts);
    if (!probe.ok) return { ok: false, code: 'SELFTEST_PROBE_FAILED', detail: probe };
    if (!probe.accessOk) {
      return { ok: false, code: 'SELFTEST_ACCESS_NOT_READ_ONLY', grantedAccess: probe.grantedAccess };
    }

    const patternHex = Buffer.from(marker, 'ascii').toString('hex').toUpperCase();
    const scan = await scanProcess(pid, patternHex, { ...opts, maxMatches: 8, maxBytes: 1 << 30 });
    if (!scan.ok) return { ok: false, code: 'SELFTEST_SCAN_FAILED', detail: scan };

    let decoded = null;
    for (const addr of scan.matches) {
      const blob = await readBytes(pid, addr, SELFTEST_LAYOUT.structSize, opts);
      if (!blob.ok) continue;
      const items = decodeTable(blob.buffer, 0, SELFTEST_LAYOUT.items);
      const foundry = decodeTable(blob.buffer, 0, SELFTEST_LAYOUT.foundry);
      if (!items || !foundry) continue;
      const clean = sanitizeInventory({ items, foundry });
      if (clean.items.length > 0) {
        decoded = clean;
        break;
      }
    }
    if (!decoded) return { ok: false, code: 'SELFTEST_DECODE_FAILED', matches: scan.matches.length };

    const expectedItems = [
      { uniqueName: '/Lotus/Types/Items/MiscItems/ExampleResource', count: 25, xp: 0 },
      { uniqueName: '/Lotus/Powersuits/Example/ExampleSuit', count: 1, xp: 123456 },
    ];
    const expectedFoundry = [{ uniqueName: '/Lotus/Types/Recipes/ExampleBlueprint', remainingSec: 3600 }];

    const sameItems = JSON.stringify(decoded.items) === JSON.stringify(expectedItems);
    const sameFoundry = JSON.stringify(decoded.foundry) === JSON.stringify(expectedFoundry);
    const inventory = { capturedAt: new Date().toISOString(), items: decoded.items, foundry: decoded.foundry };
    assertClean(inventory);

    return {
      ok: sameItems && sameFoundry,
      code: sameItems && sameFoundry ? 'OK' : 'SELFTEST_MISMATCH',
      grantedAccess: probe.grantedAccess,
      writeBitsPresent: false,
      readApiAvailable: probe.readApiAvailable === true,
      matches: scan.matches.length,
      bytesScanned: scan.bytesScanned,
      items: decoded.items,
      foundry: decoded.foundry,
    };
  } finally {
    try {
      child.kill();
    } catch {
      /* ignore */
    }
    try {
      if (fs.existsSync(readyFile)) fs.rmSync(readyFile);
    } catch {
      /* ignore */
    }
  }
}

function disable(stateDir) {
  fs.mkdirSync(stateDir, { recursive: true });
  fs.writeFileSync(killSwitchPath(stateDir), 'M1 已关闭（删除本文件即可恢复默认的"未开启"状态）\n', 'utf8');
  for (const f of ['inventory.json', 'm1-status.json']) {
    const p = path.join(stateDir, f);
    if (fs.existsSync(p)) fs.rmSync(p);
  }
  return { ok: true, code: 'DISABLED', killSwitch: killSwitchPath(stateDir) };
}

function parseArgs(argv) {
  const flags = new Set();
  const out = { flags };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a.startsWith('--state-dir=')) {
      out.stateDir = a.slice(12);
      continue;
    }
    if (a === '--state-dir' && i + 1 < argv.length) {
      out.stateDir = argv[i + 1];
      i += 1;
      continue;
    }
    flags.add(a);
  }
  return out;
}

async function main() {
  const { flags, stateDir: argStateDir } = parseArgs(process.argv.slice(2));
  const stateDir = argStateDir ?? defaultStateDir();
  const gate = readGate(process.argv.slice(2), process.env, stateDir);

  if (flags.has('--disable')) {
    process.stdout.write(`${JSON.stringify(disable(stateDir))}\n`);
    return 0;
  }

  if (flags.has('--status') || flags.size === 0) {
    process.stdout.write(`${JSON.stringify({ enabled: gate.enabled, reason: gate.reason, killSwitch: gate.killSwitch })}\n`);
    return 0;
  }

  if (flags.has('--selftest')) {
    // 自测只针对自己启动的靶子进程，不需要开启 M1 开关
    if (!gate.platformOk) {
      process.stdout.write(`${JSON.stringify({ ok: false, code: 'NOT_WINDOWS' })}\n`);
      return 1;
    }
    const r = await selftest({});
    process.stdout.write(`${JSON.stringify(r)}\n`);
    return r.ok ? 0 : 1;
  }

  if (!gate.enabled) {
    // 默认路径：**不枚举进程、不读任何内存**
    process.stdout.write(
      `${JSON.stringify({
        enabled: false,
        reason: gate.reason,
        hint: 'M1 默认关闭；需要 --enable-memory 且 --i-accept-policy-risk',
      })}\n`,
    );
    return 0;
  }

  // 真正要碰目标进程之前，先跑一遍只读自检
  const selfcheck = path.join(HERE, 'selfcheck.mjs');
  const sc = await runProcess(process.execPath, [selfcheck, '--json'], 60_000);
  if (!sc.ok) {
    writeStatus(stateDir, { ok: false, code: 'SELFCHECK_FAILED', message: '启动自检未通过，拒绝采集' });
    process.stdout.write(`${JSON.stringify({ ok: false, code: 'SELFCHECK_FAILED' })}\n`);
    return 2;
  }

  if (flags.has('--capture')) {
    const status = await capture(stateDir, {});
    process.stdout.write(`${JSON.stringify(status)}\n`);
    return status.ok ? 0 : 3;
  }

  if (flags.has('--probe')) {
    const found = await findProcesses('Warframe.x64', {});
    if (!found.ok || found.processes.length === 0) {
      process.stdout.write(`${JSON.stringify({ ok: false, code: 'GAME_NOT_RUNNING' })}\n`);
      return 3;
    }
    const probe = await probeProcess(found.processes[0].pid, {});
    process.stdout.write(`${JSON.stringify(probe)}\n`);
    return probe.ok && probe.accessOk ? 0 : 3;
  }

  process.stdout.write(`${JSON.stringify({ enabled: true, hint: '用 --capture 或 --probe' })}\n`);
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
      process.stderr.write(`mem-read 失败：${err?.message ?? err}\n`);
      process.exitCode = 2;
    },
  );
}

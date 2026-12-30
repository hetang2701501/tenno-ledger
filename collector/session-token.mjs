// M1 会话令牌读取器（只读）：从运行中的游戏进程内存里读 login.php 响应，
// 提取 Nonce + id（账号 ID），用于调用 DE 官方 inventory.php 拉取完整仓库。
//
// 为什么这条路（而不是账号密码登录）：
//   * 不需要用户密码、不碰登录流程、不会踢掉游戏会话
//   * 游戏客户端自己登录后，login.php 的响应整段留在内存里整个会话
//     （WFHelper PR#18 实测：Nonce 是游戏当前会话在用的那个）
//   * 风险等级与 M1 只读内存采集相同（用户已接受），令牌短命、不能用来登录游戏
//
// 安全纪律：
//   * 同一个只读门禁（--enable-memory + --i-accept-policy-risk）
//   * Nonce / Token / id 只在进程内存里存在，**绝不落盘、不进日志、不写 status 文件**
//   * 本模块只负责"读出来"，调用方（server）拿到后立刻用、用完即丢
//
// 用法：
//   node collector/session-token.mjs --enable-memory --i-accept-policy-risk           # 输出到 stdout（仅供 server 捕获）
//   node collector/session-token.mjs --enable-memory --i-accept-policy-risk --redacted # 人看：全部打码

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runNative, findProcesses, readGate } from './mem-read.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));

/** 从一段文本里提取 login.php 响应的 Nonce / id / displayName（纯函数，可测） */
export function parseSessionToken(text) {
  if (typeof text !== 'string' || !text) return null;
  // Nonce 是大整数（超过 2^53，必须按字符串处理，不能 Number()）
  const nonce = text.match(/"Nonce"\s*:\s*"?(\d{10,})"?/);
  const id = text.match(/"id"\s*:\s*"([0-9a-fA-F]{24})"/);
  const displayName = text.match(/"DisplayName"\s*:\s*"([^"]{1,40})"/);
  const tokenTTL = text.match(/"TokenTTL"\s*:\s*(\d+)/);
  if (!nonce || !id) return null;
  return {
    nonce: nonce[1],
    accountId: id[1].toLowerCase(),
    displayName: displayName ? displayName[1] : null,
    tokenTTL: tokenTTL ? Number(tokenTTL[1]) : null,
    capturedAt: new Date().toISOString(),
  };
}

/** 脱敏视图（给人看的 / 日志用的） */
export function redactToken(t) {
  if (!t) return null;
  return {
    accountId: t.accountId ? `${t.accountId.slice(0, 4)}…${t.accountId.slice(-4)}` : null,
    displayName: t.displayName,
    nonceLen: t.nonce ? t.nonce.length : 0,
    tokenTTL: t.tokenTTL,
    capturedAt: t.capturedAt,
  };
}

/* ---------------------------------- 主流程 ---------------------------------- */

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      if (eq > 0) out[a.slice(2, eq)] = a.slice(eq + 1);
      else if (i + 1 < argv.length && !argv[i + 1].startsWith('--') && (a === '--pid')) out[a.slice(2)] = argv[++i];
      else out[a.slice(2)] = true;
    }
  }
  return out;
}

/**
 * 读会话令牌。返回 { ok, token?, code?, message? }；token 不落盘。
 * @param {{pid?:number}} [opts]
 */
export async function readSessionToken({ pid = 0 } = {}) {
  if (!pid) {
    for (const name of ['Warframe.x64', 'Warframe']) {
      const found = await findProcesses(name, {});
      if (found.ok && found.processes.length > 0) { pid = found.processes[0].pid; break; }
    }
  }
  if (!pid) return { ok: false, code: 'GAME_NOT_RUNNING', message: '游戏未运行' };

  // "Nonce": 在全堆通常只有 1 处（login.php 响应）；读它周边 16KB 取字段
  const hex = Buffer.from('"Nonce":', 'ascii').toString('hex').toUpperCase();
  const scan = await runNative('scan', { ProcessId: pid, PatternHex: hex, MaxMatches: 16, ChunkSize: 2097152, MaxBytes: 8589934592 });
  if (!scan.ok) return { ok: false, code: 'SCAN_FAILED', message: scan.code || 'scan failed' };
  const hits = (scan.matches || []).map(Number);
  if (!hits.length) return { ok: false, code: 'TOKEN_NOT_FOUND', message: '内存里没有会话令牌（游戏未登录完成，或刚重启游戏）' };

  // 可能有多份副本（旧会话残留）：逐个解析，取 TokenTTL 最大的（最新会话）
  let best = null;
  for (const a of hits.slice(0, 8)) {
    const before = 2048, after = 4096;
    const rd = await runNative('read', { ProcessId: pid, Address: Math.max(1, a - before), Size: before + after });
    if (!rd.ok) continue;
    const text = Buffer.from(String(rd.hex || ''), 'hex').toString('utf8');
    const t = parseSessionToken(text);
    if (!t) continue;
    if (!best || (t.tokenTTL ?? 0) > (best.tokenTTL ?? 0)) best = t;
  }
  if (!best) return { ok: false, code: 'TOKEN_PARSE_FAILED', message: '找到 Nonce 但解析失败（格式变化）' };
  return { ok: true, token: best };
}

async function main() {
  const argv = process.argv.slice(2);
  const args = parseArgs(argv);
  const gate = readGate(argv, process.env, path.join(HERE, 'state'));
  if (!gate.enabled) {
    process.stdout.write(`${JSON.stringify({ ok: false, code: 'GATE_CLOSED', gate })}\n`);
    return 2;
  }
  const r = await readSessionToken({ pid: Number(args.pid) || 0 });
  if (!r.ok) {
    process.stdout.write(`${JSON.stringify({ ok: false, code: r.code, message: r.message })}\n`);
    return 3;
  }
  // --redacted：给人看的；否则完整输出给 server 的 stdout 管道（server 捕获后立即用于请求，不落盘）
  process.stdout.write(`${JSON.stringify(args.redacted ? { ok: true, token: redactToken(r.token) } : r)}\n`);
  return 0;
}

const invokedDirectly =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (invokedDirectly) {
  main().then(
    (code) => { process.exitCode = code; },
    (err) => { process.stderr.write(`session-token 失败：${err?.message ?? err}\n`); process.exitCode = 2; },
  );
}

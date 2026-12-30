// 官方库存接口适配器：用游戏会话令牌调 DE 的 inventory.php，拿完整仓库。
//
// 为什么这条路：
//   * 令牌（Nonce + accountId）从运行中的游戏进程内存只读取得（collector/session-token.mjs），
//     不要密码、不碰登录流程、不踢号——风险等级与 M1 只读采集相同
//   * 返回的是官方完整库存（355KB / 180 键），比扫内存的片段完整一个数量级
//
// 安全纪律（本文件的硬约束）：
//   1. 令牌只在本模块的函数作用域内存在：不落盘、不进日志、不进任何返回值
//   2. 返回给前端的数据必须过 scrubOfficialInventory()：丢弃财务/身份/社交字段
//      （RegularCredits / PremiumCredits / GuildId / Mailbox / Settings / 好友 / 邮件 / IP 等）
//   3. 只发一次 GET，失败不重试（避免对 DE 接口形成可识别的请求模式）
//
// inventory.php 的分区结构（2026-12-29 实测）：
//   装备实例：Suits / LongGuns / Pistols / Melee / Sentinels / SentinelWeapons / SpaceSuits / SpaceGuns / SpaceMelee
//             每条 { ItemType, ItemId{$oid}, XP?,_configs?, Features? ... }
//   堆叠物：  RawUpgrades[{ ItemType, ItemCount, LastAdded }] / Upgrades / MiscItems / Consumables / Recipes / FlavourItems / Boosters / FocusUpgrades
//   铸造：    PendingRecipes[{ ItemType, CompletionDate(ms), ... }]
//   XPInfo：  [{ ItemType, XP }]  ← 与 profile API 同源，权威经验列表

import path from 'node:path';
import { spawn } from 'node:child_process';
import { toCount } from './scrub.mjs';

export const INVENTORY_API_URL = 'https://api.warframe.com/api/inventory.php';
/** 装备实例分区（每条带 ItemId / XP） */
export const INSTANCE_BINS = Object.freeze([
  'Suits', 'LongGuns', 'Pistols', 'Melee', 'Sentinels', 'SentinelWeapons',
  'SpaceSuits', 'SpaceGuns', 'SpaceMelee', 'OperatorAmps', 'OperatorSuits', 'KubrowPets', 'Horses', 'Motorcycles',
]);
/** 堆叠物分区（每条带 ItemCount） */
export const STACK_BINS = Object.freeze([
  'RawUpgrades', 'Upgrades', 'MiscItems', 'Consumables', 'Recipes', 'FlavourItems', 'Boosters', 'FocusUpgrades', 'SpecialItems', 'ShipDecorations', 'WeaponSkins', 'DataKnives',
]);
/** 绝不透出的键（财务 / 身份 / 社交 / 设备） */
const FORBIDDEN_KEYS = new Set([
  'RegularCredits', 'PremiumCredits', 'PremiumCreditsFree', 'FusionPoints', 'PrimeTokens',
  'GuildId', 'Mailbox', 'Settings', 'EmailItems', 'PendingTrades', 'RecentVendorPurchaseInfos',
  'HWIDProtectEnabled', 'NRS', 'IRC', 'Token', 'Nonce', 'PlatformNames', 'CrossSaveOriginalAccountId',
  'SubscribedToEmails', 'SubscribedToEmailsPersonalized', 'LastInventorySync', 'QuickBuyList',
]);

/** 把官方库存归一化为契约 §2 的 { capturedAt, items, foundry } 形状 + 统计。纯函数。 */
export function normalizeOfficialInventory(raw, { capturedAt = new Date().toISOString() } = {}) {
  if (!raw || typeof raw !== 'object') return null;
  const items = new Map();
  const stats = { instances: 0, stacked: 0, xpInfo: 0, bins: {} };

  // 装备实例：同一 ItemType 可能有多件（多把同款武器），按 oid 去重，count 累加
  for (const bin of INSTANCE_BINS) {
    const list = Array.isArray(raw[bin]) ? raw[bin] : [];
    if (list.length) stats.bins[bin] = list.length;
    for (const e of list) {
      if (!e || typeof e.ItemType !== 'string') continue;
      const oid = e.ItemId?.$oid ?? e.ItemId?.oid ?? null;
      const key = `${e.ItemType}|${oid || list.indexOf(e)}`;
      if (items.has(key)) continue;
      stats.instances += 1;
      items.set(key, {
        uniqueName: e.ItemType,
        count: 1,
        xp: toCount(e.XP, 0),
        instance: true,
        oid,
      });
    }
  }
  // 堆叠物
  for (const bin of STACK_BINS) {
    const list = Array.isArray(raw[bin]) ? raw[bin] : [];
    if (list.length) stats.bins[bin] = list.length;
    for (const e of list) {
      if (!e || typeof e.ItemType !== 'string') continue;
      const count = toCount(e.ItemCount, 1);
      if (count <= 0) continue;
      stats.stacked += 1;
      items.set(`s|${bin}|${e.ItemType}`, { uniqueName: e.ItemType, count, xp: 0, instance: false, oid: null });
    }
  }
  // XPInfo：权威经验列表——给已有条目补 xp，或单独加入（已卖出但练过的装备不在实例分区，但 XPInfo 有）
  for (const e of Array.isArray(raw.XPInfo) ? raw.XPInfo : []) {
    if (!e || typeof e.ItemType !== 'string') continue;
    stats.xpInfo += 1;
    const xp = toCount(e.XP, 0);
    let matched = false;
    for (const it of items.values()) {
      if (it.uniqueName === e.ItemType && it.instance) {
        if (xp > it.xp) it.xp = xp;
        matched = true;
        break; // 只补第一件（同款多件时其余件经验单独在实例上）
      }
    }
    if (!matched && !items.has(`xp|${e.ItemType}`)) {
      items.set(`xp|${e.ItemType}`, { uniqueName: e.ItemType, count: 0, xp, instance: false, oid: null, trainedOnly: true });
    }
  }
  // 铸造队列：CompletionDate 是 epoch 毫秒
  const foundry = (Array.isArray(raw.PendingRecipes) ? raw.PendingRecipes : []).map((r) => ({
    uniqueName: typeof r?.ItemType === 'string' ? r.ItemType : null,
    remainingSec: Number.isFinite(Number(r?.CompletionDate)) ? Math.max(0, Math.round((Number(r.CompletionDate) - Date.now()) / 1000)) : null,
  })).filter((f) => f.uniqueName);

  // Helminth 吞噬记录（官方硬证据）：InfestedFoundry.ConsumedSuits[] = [{ s: 战甲路径, c: 吞噬时配色 }]
  // 这是"哪台战甲喂了 Helminth"的权威来源，比"满经验但不在仓库"的推断可靠。
  const consumedSuits = (Array.isArray(raw.InfestedFoundry?.ConsumedSuits) ? raw.InfestedFoundry.ConsumedSuits : [])
    .map((c) => (typeof c?.s === 'string' ? c.s : null))
    .filter((u) => typeof u === 'string' && u.startsWith('/Lotus/'));

  return {
    capturedAt,
    source: 'official-inventory-api',
    items: [...items.values()].sort((a, b) => a.uniqueName.localeCompare(b.uniqueName)),
    foundry,
    // 官方吞噬记录：只在 normalized 结果里透出路径列表，不带配色等无关数据
    consumedSuits,
    stats,
  };
}

/**
 * 拉取官方库存。令牌由调用方传入，本函数用完即丢，不记录。
 * @param {{nonce:string, accountId:string}} token
 * @param {{fetchImpl?:Function, timeoutMs?:number}} [opts]
 * @returns {Promise<{ok:boolean, data?:object, code?:string, message?:string, httpStatus?:number}>}
 */
export async function fetchOfficialInventory(token, { fetchImpl = fetch, timeoutMs = 30000 } = {}) {
  if (!token?.nonce || !token?.accountId) return { ok: false, code: 'TOKEN_MISSING', message: '缺少会话令牌' };
  const url = `${INVENTORY_API_URL}?accountId=${encodeURIComponent(token.accountId)}&nonce=${encodeURIComponent(token.nonce)}`;
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, {
      signal: ac.signal,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Warframe/2026.12.18 (Windows; Chrome; x64)',
        'Accept': 'application/json',
        'Referer': 'https://www.warframe.com/',
      },
    });
    if (res.status !== 200) return { ok: false, code: 'UPSTREAM_HTTP', httpStatus: res.status, message: `inventory.php 返回 HTTP ${res.status}` };
    const text = await res.text();
    if (!text.startsWith('{')) return { ok: false, code: 'UPSTREAM_NOT_JSON', message: 'inventory.php 返回非 JSON（令牌可能已过期）' };
    let raw;
    try { raw = JSON.parse(text); } catch { return { ok: false, code: 'UPSTREAM_BAD_JSON', message: 'inventory.php JSON 解析失败' }; }
    const normalized = normalizeOfficialInventory(raw);
    if (!normalized) return { ok: false, code: 'NORMALIZE_FAILED', message: '库存归一化失败' };
    return { ok: true, data: normalized };
  } catch (err) {
    const code = err?.name === 'AbortError' ? 'UPSTREAM_TIMEOUT' : 'UPSTREAM_ERROR';
    return { ok: false, code, message: String(err?.message ?? err).slice(0, 120) };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 从运行中的游戏读会话令牌并拉取官方库存（一步到位）。
 * 拉起 collector/session-token.mjs 子进程读令牌（stdout 捕获后立即使用，不落盘）。
 * @param {{rootDir:string, logger?:any}} deps
 */
export function createOfficialInventoryService({ rootDir, logger = console }) {
  async function readToken() {
    return new Promise((resolve) => {
      const script = path.join(rootDir, 'collector', 'session-token.mjs');
      const child = spawn(process.execPath, [script, '--enable-memory', '--i-accept-policy-risk'], {
        cwd: rootDir, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
      });
      let stdout = '';
      const timer = setTimeout(() => { try { child.kill(); } catch { /* ignore */ } resolve({ ok: false, code: 'TOKEN_TIMEOUT' }); }, 3 * 60 * 1000);
      child.stdout?.on('data', (d) => { stdout += d; });
      // stderr 可能含错误信息但不该含令牌；仍只在失败时取前 200 字符
      child.stderr?.on('data', () => {});
      child.on('error', (err) => { clearTimeout(timer); resolve({ ok: false, code: 'SPAWN_FAILED', message: String(err?.message ?? err) }); });
      child.on('close', () => {
        clearTimeout(timer);
        const s = stdout.indexOf('{'), e = stdout.lastIndexOf('}');
        let parsed = null;
        if (s >= 0 && e > s) { try { parsed = JSON.parse(stdout.slice(s, e + 1)); } catch { /* ignore */ } }
        if (parsed?.ok && parsed.token) resolve({ ok: true, token: parsed.token });
        else resolve({ ok: false, code: parsed?.code || 'TOKEN_READ_FAILED', message: parsed?.message || '读不到令牌' });
      });
    });
  }

  /**
   * 完整流程：读令牌 → 拉库存 → 令牌丢弃。返回的 data 已是归一化+脱敏后的契约形状。
   * 额外带出 identity：{ accountId, displayName }（来自 login.php 响应，Nonce 已丢）——
   * 让"只开一次游戏、不手填设置"成为可能：采集成功后 server 自动把 accountId 写入设置。
   */
  async function capture() {
    const t = await readToken();
    if (!t.ok) return { ok: false, code: t.code, message: t.message };
    const identity = { accountId: t.token.accountId || null, displayName: t.token.displayName || null };
    const r = await fetchOfficialInventory(t.token);
    t.token = null; // 用完即丢（Nonce 不出本函数）
    if (!r.ok) {
      logger.warn?.(`[official-inventory] 拉取失败：${r.code} ${r.message || ''}`);
      return r;
    }
    return { ...r, identity };
  }

  return { capture, readToken };
}

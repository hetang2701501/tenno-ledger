// DE profile 适配层。
//
// 纪律（docs/ARCHITECTURE.md §0.3 / README 风险纪律 2）：
//   * **绝不自动请求**：只有 `?force=1`（手动刷新）才可能请求上游。冷启动、缓存过期、
//     前端轮询……任何不带 force 的请求都不会碰 DE 接口。
//   * 缓存 ≥ 1 小时（内存，进程退出即丢）；
//   * force=1 且距上次真实请求 ≥ 10 分钟才发请求；
//   * 遇 403 立即退避（不再重试），返回缓存 + stale:true，并明确记日志；
//   * **冷却 / 退避时间戳落盘**到 server/.cache/profile-guard.json（只有时间戳，没有任何账号数据），
//     所以反复重启服务也绕不过 10 分钟冷却与 6 小时 403 退避；
//   * 解析函数全部是导出的纯函数，HTTP 层与解析层分离（qa 可直接测纯函数）。
//
// ⚠️ 开发期请用 WF_PROFILE_FIXTURE=<合成 payload 路径> 或 WF_PROFILE_DISABLED=1，
//    不要拿真实账号去请求 DE 接口（DE 按客户端指纹封禁）。

import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readJsonFile } from './fsjson.mjs';
import {
  describeItem,
  isSentinelWeapon,
  masteryProgress,
} from '../shared/formulas.mjs';

/** 缓存 TTL：1 小时（契约 §2） */
export const PROFILE_TTL_MS = 60 * 60 * 1000;
/** 手动刷新冷却：10 分钟 */
export const PROFILE_COOLDOWN_MS = 10 * 60 * 1000;
/** 403 之后的退避时长（默认 6 小时；可用 WF_PROFILE_BACKOFF_MS 覆盖） */
export const PROFILE_DEFAULT_BACKOFF_MS = 6 * 60 * 60 * 1000;

/** 守卫文件默认位置：server/.cache/profile-guard.json（可用 WF_PROFILE_GUARD_FILE 覆盖） */
export const PROFILE_GUARD_FILE = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '.cache',
  'profile-guard.json',
);

function numOrNull(value) {
  const n = typeof value === 'string' ? Number(value) : value;
  return Number.isFinite(n) && n > 0 ? Math.round(n) : null;
}

/** 守卫状态 → 落盘文本。**只有时间戳**，账号 ID / 昵称 / 平台一律不写。纯函数。 */
export function serializeGuardState(state, updatedAt = Date.now()) {
  return `${JSON.stringify(
    {
      version: 1,
      lastRequestAt: numOrNull(state?.lastRequestAt),
      blockedUntil: numOrNull(state?.blockedUntil),
      updatedAt,
    },
    null,
    2,
  )}\n`;
}

/** 落盘文本 → 守卫状态。空 / 损坏 / 缺字段一律视为「没有守卫」。纯函数。 */
export function parseGuardState(text) {
  try {
    const cleaned = String(text ?? '').replace(/^\uFEFF/, '').trim();
    if (!cleaned) return { lastRequestAt: null, blockedUntil: null };
    const parsed = JSON.parse(cleaned);
    return {
      lastRequestAt: numOrNull(parsed?.lastRequestAt),
      blockedUntil: numOrNull(parsed?.blockedUntil),
    };
  } catch {
    return { lastRequestAt: null, blockedUntil: null };
  }
}

/**
 * 守卫状态落盘（只存时间戳，**绝不存账号 ID / 昵称 / 平台**）。
 * 文件缺失 / 损坏 ⇒ 视为「没有守卫」，不抛异常。
 * @param {string} [filePath]
 */
export function createFileGuardStore(filePath = PROFILE_GUARD_FILE) {
  return {
    kind: 'file',
    path: filePath,
    load() {
      try {
        return parseGuardState(readFileSync(filePath, 'utf8'));
      } catch {
        // 不存在或读不了：按「没有守卫」处理（最坏情况是冷却重新计时，不会多打请求）
        return { lastRequestAt: null, blockedUntil: null };
      }
    },
    save(state) {
      try {
        mkdirSync(path.dirname(filePath), { recursive: true });
        const tmp = `${filePath}.tmp`;
        writeFileSync(tmp, serializeGuardState(state), 'utf8');
        renameSync(tmp, filePath); // 原子替换，避免写一半被读到
        return true;
      } catch {
        return false;
      }
    },
  };
}

/** 内存版守卫存储（selftest 用：模拟「重启」而不写文件）。 */
export function createMemoryGuardStore(initial = {}) {
  let state = {
    lastRequestAt: numOrNull(initial.lastRequestAt),
    blockedUntil: numOrNull(initial.blockedUntil),
  };
  return {
    kind: 'memory',
    path: null,
    load: () => ({ ...state }),
    save: (next) => {
      state = {
        lastRequestAt: numOrNull(next?.lastRequestAt),
        blockedUntil: numOrNull(next?.blockedUntil),
      };
      return true;
    },
  };
}

/** 平台 → 主机。pc 用主站，其余用平台子域（lead 实测 api.warframe.com 可达）。 */
export const PROFILE_HOSTS = Object.freeze({
  pc: 'api.warframe.com',
  ps4: 'api-ps4.warframe.com',
  xbox: 'api-xb1.warframe.com',
  switch: 'api-swi.warframe.com',
  mobile: 'api-mob.warframe.com',
  android: 'api-and.warframe.com',
});

/** 构造 profile 接口 URL（纯函数）。 */
export function buildProfileUrl(platform, accountId) {
  const host = PROFILE_HOSTS[platform] || PROFILE_HOSTS.pc;
  return `https://${host}/cdn/getProfileViewingData.php?playerId=${encodeURIComponent(accountId)}`;
}

// ───────────────────────────── 纯解析函数 ─────────────────────────────

function firstResult(payload) {
  if (!payload) return null;
  if (Array.isArray(payload)) return payload[0] ?? null;
  if (Array.isArray(payload.Results)) return payload.Results[0] ?? null;
  if (payload.Results && typeof payload.Results === 'object') return payload.Results;
  return payload;
}

function pick(obj, keys) {
  if (!obj || typeof obj !== 'object') return undefined;
  for (const key of keys) {
    if (obj[key] !== undefined && obj[key] !== null) return obj[key];
  }
  return undefined;
}

function toNumber(value) {
  const n = typeof value === 'string' ? Number(value) : value;
  return Number.isFinite(n) ? n : 0;
}

/**
 * 取 LoadOutInventory.XPInfo（兼容顶层 / Results[0] / 直接给 inventory）。
 * @returns {{uniqueName:string, xp:number}[]} 已按 uniqueName 去重（取最大 xp）
 */
export function parseXpInfo(payload) {
  const result = firstResult(payload);
  const inventory =
    pick(result, ['LoadOutInventory', 'loadOutInventory', 'LoadoutInventory']) ??
    pick(payload, ['LoadOutInventory', 'loadOutInventory']) ??
    (result && Array.isArray(result.XPInfo) ? result : null) ??
    (payload && Array.isArray(payload.XPInfo) ? payload : null);
  const raw = pick(inventory, ['XPInfo', 'xpInfo', 'XpInfo']);
  const list = Array.isArray(raw) ? raw : [];
  /** @type {Map<string, number>} */
  const byName = new Map();
  for (const entry of list) {
    if (!entry || typeof entry !== 'object') continue;
    const uniqueName = pick(entry, ['ItemType', 'itemType', 'uniqueName', 'item', 'type']);
    if (typeof uniqueName !== 'string' || !uniqueName) continue;
    const xp = Math.max(0, Math.floor(toNumber(pick(entry, ['XP', 'xp', 'Xp']))));
    const prev = byName.get(uniqueName);
    if (prev === undefined || xp > prev) byName.set(uniqueName, xp);
  }
  return [...byName].map(([uniqueName, xp]) => ({ uniqueName, xp }));
}

/**
 * 取 Stats.Weapons（兼容顶层 Stats 与 Results[0].Stats）。
 * @returns {{uniqueName:string, equipTime:number}[]}
 */
export function parseWeapons(payload) {
  const result = firstResult(payload);
  const stats = pick(payload, ['Stats', 'stats']) ?? pick(result, ['Stats', 'stats']);
  const raw = pick(stats, ['Weapons', 'weapons', 'Weapon']);
  const list = Array.isArray(raw) ? raw : [];
  const out = [];
  for (const entry of list) {
    if (!entry || typeof entry !== 'object') continue;
    const uniqueName = pick(entry, ['type', 'Type', 'uniqueName', 'itemType', 'ItemType']);
    if (typeof uniqueName !== 'string' || !uniqueName) continue;
    out.push({
      uniqueName,
      equipTime: toNumber(pick(entry, ['equipTime', 'EquipTime', 'equip_time'])),
    });
  }
  return out;
}

/**
 * 从 LoadOutInventory 里兜底取「当前装备」（Stats.Weapons 里没有战甲时用）。
 * 字段名是猜的（DE 未公开文档），所以只做 best-effort，equipTime 为 null。
 * @returns {{slot:string, uniqueName:string}[]}
 */
export function parseEquipped(loadoutInventory) {
  if (!loadoutInventory || typeof loadoutInventory !== 'object') return [];
  const map = [
    ['warframe', ['powersuit', 'powersuits', 'warframe', 'powersuitunique']],
    ['primary', ['weapon', 'primary', 'primaryweapon']],
    ['secondary', ['secondary', 'secondaryweapon', 'pistol']],
    ['melee', ['heavyweapon', 'melee', 'meleeweapon']],
  ];
  const lower = new Map();
  for (const [k, v] of Object.entries(loadoutInventory)) lower.set(k.toLowerCase(), v);
  const out = [];
  for (const [slot, keys] of map) {
    for (const key of keys) {
      const value = lower.get(key);
      if (typeof value === 'string' && value.startsWith('/Lotus/')) {
        out.push({ slot, uniqueName: value });
        break;
      }
    }
  }
  return out;
}

/** data/items.json 缺失时的类别推断（仅用于「未解析物品」，一定会标 unresolved）。 */
export function inferCategory(uniqueName) {
  if (typeof uniqueName !== 'string') return 'Unknown';
  if (isSentinelWeapon(uniqueName)) return 'Sentinel';
  const u = uniqueName;
  if (u.includes('/Powersuits/') || u.includes('/PowerSuit/') || u.includes('/Lotus/Types/Game/PowerSuit')) return 'Warframe';
  if (u.includes('/Sentinels/')) return 'Sentinel';
  if (u.includes('/Types/Pets/') || u.includes('/Pets/')) return 'Pets';
  if (u.includes('/Archwing/')) return u.includes('Melee') ? 'Arch-Melee' : 'Arch-Gun';
  if (u.includes('/Melee/') || u.includes('HeavyBlade') || u.includes('Sword') || u.includes('Blade')) return 'Melee';
  if (u.includes('/Pistol/') || u.includes('Pistol') || u.includes('/Secondary/')) return 'Secondary';
  if (u.includes('/Rifle/') || u.includes('/Shotgun/') || u.includes('/Bow/') || u.includes('/Launcher/') || u.includes('/Primary/')) return 'Primary';
  return 'Unknown';
}

const SLOT_BY_CATEGORY = new Map([
  ['warframe', 'warframe'],
  ['warframes', 'warframe'],
  ['powersuit', 'warframe'],
  ['战甲', 'warframe'],
  ['primary', 'primary'],
  ['primary weapon', 'primary'],
  ['主武器', 'primary'],
  ['secondary', 'secondary'],
  ['secondary weapon', 'secondary'],
  ['副武器', 'secondary'],
  ['melee', 'melee'],
  ['melee weapon', 'melee'],
  ['近战', 'melee'],
]);

/** 类别 → 主力槽位；不是这四类就返回 null。 */
export function slotForCategory(category) {
  if (typeof category !== 'string') return null;
  return SLOT_BY_CATEGORY.get(category.trim().toLowerCase()) ?? null;
}

function lookupItem(itemIndex, uniqueName) {
  if (!itemIndex) return null;
  if (typeof itemIndex.get === 'function') return itemIndex.get(uniqueName) ?? null;
  if (typeof itemIndex === 'object') return itemIndex[uniqueName] ?? null;
  return null;
}

function categoryOf(item, uniqueName) {
  const raw = item && typeof item.category === 'string' ? item.category : null;
  return raw || inferCategory(uniqueName);
}

/**
 * 主力：按 equipTime 降序，逐个按 category 落槽，先到先得；守护武器永远不抢槽。
 * 纯函数。
 * @param {{uniqueName:string, equipTime:number}[]} weapons
 * @param {Map<string,object>|Record<string,object>} itemIndex
 * @returns {{warframe?:object, primary?:object, secondary?:object, melee?:object}}
 */
export function pickMains(weapons, itemIndex, xpInfo = []) {
  // XPInfo 是权威经验源（xp 为累计值）；Stats.Weapons 的 xp 与它一致，但可能缺件 ⇒ 两者都查
  const xpByUniqueName = new Map(xpInfo.map((e) => [e.uniqueName, e.xp]));
  const slots = {};
  const sorted = [...(weapons || [])]
    .filter((w) => w && typeof w.uniqueName === 'string' && !isSentinelWeapon(w.uniqueName))
    .sort((a, b) => toNumber(b.equipTime) - toNumber(a.equipTime));
  for (const weapon of sorted) {
    const item = lookupItem(itemIndex, weapon.uniqueName);
    const category = categoryOf(item, weapon.uniqueName);
    const slot = slotForCategory(category);
    if (!slot || slots[slot]) continue;
    slots[slot] = {
      uniqueName: weapon.uniqueName,
      name: item?.name ?? weapon.uniqueName,
      category,
      xp: xpByUniqueName.get(weapon.uniqueName) ?? toNumber(weapon.xp) ?? null,
      equipTime: toNumber(weapon.equipTime),
      unresolved: !item,
      source: 'equipTime',
    };
  }
  return slots;
}

/**
 * 归一化为契约 §3 的 ProfileView。纯函数（不读文件、不发请求）。
 * @param {any} payload DE 返回的原始 JSON
 * @param {{itemsByUniqueName?:Map<string,object>|Record<string,object>, fetchedAt?:string|number,
 *          stale?:boolean, masteryTable?:{rank:number,totalXp:number}[], warning?:{code:string,message:string}}} [opts]
 */
export function buildProfileView(payload, opts = {}) {
  const { itemsByUniqueName = null, masteryTable = null, warning } = opts;
  const fetchedAt =
    typeof opts.fetchedAt === 'number'
      ? new Date(opts.fetchedAt).toISOString()
      : typeof opts.fetchedAt === 'string'
        ? opts.fetchedAt
        : new Date().toISOString();
  const stale = opts.stale === true;

  const result = firstResult(payload);
  const displayName = pick(result, ['DisplayName', 'displayName', 'Name']);
  const masteryRank = toNumber(pick(result, ['PlayerLevel', 'playerLevel', 'MasteryRank', 'masteryRank']));
  const xpInfo = parseXpInfo(payload);
  const weapons = parseWeapons(payload);
  const loadout = pick(result, ['LoadOutInventory', 'loadOutInventory']);

  const items = [];
  const maxedItems = [];
  let totalXp = 0;
  let maxedCount = 0;
  for (const entry of xpInfo) {
    const item = lookupItem(itemsByUniqueName, entry.uniqueName);
    const category = categoryOf(item, entry.uniqueName);
    const descriptor = describeItem({ ...(item || {}), category }, entry.xp);
    if (descriptor.maxed) {
      maxedCount += 1;
      maxedItems.push({ ...(item || {}), category });
    }
    totalXp += entry.xp;
    items.push({
      uniqueName: entry.uniqueName,
      name: item?.name ?? entry.uniqueName,
      category,
      xp: entry.xp,
      rank: descriptor.rank,
      cap: descriptor.cap,
      maxed: descriptor.maxed,
      xpToNextRank: descriptor.xpToNextRank,
      xpToMax: descriptor.xpToMax,
      formaHint: descriptor.forma,
      unresolved: !item,
    });
  }

  const mains = pickMains(weapons, itemsByUniqueName, xpInfo);
  // Stats.Weapons 里没有战甲时，用 LoadOutInventory 的当前装备兜底（best-effort）。
  for (const equipped of parseEquipped(loadout)) {
    if (mains[equipped.slot]) continue;
    if (isSentinelWeapon(equipped.uniqueName)) continue;
    const item = lookupItem(itemsByUniqueName, equipped.uniqueName);
    const xpFromInfo = xpInfo.find((e) => e.uniqueName === equipped.uniqueName)?.xp ?? null;
    mains[equipped.slot] = {
      uniqueName: equipped.uniqueName,
      name: item?.name ?? equipped.uniqueName,
      category: categoryOf(item, equipped.uniqueName),
      xp: xpFromInfo,
      equipTime: null,
      unresolved: !item,
      source: 'loadout',
    };
  }

  const view = {
    displayName: typeof displayName === 'string' ? displayName : undefined,
    masteryRank,
    fetchedAt,
    stale,
    xpInfo,
    items,
    mains,
    totals: {
      totalXp,
      maxedCount,
      unmasteredOwnedCount: items.length - maxedCount,
    },
  };

  if (Array.isArray(masteryTable) && masteryTable.length) {
    const progress = masteryProgress(maxedItems, masteryTable);
    view.mastery = {
      rank: progress.rank,
      totalXp: progress.totalXp,
      nextRank: progress.nextRank,
      xpToNextRank: progress.xpToNextRank,
      maxedCount: progress.maxedCount,
      source: 'formulas.masteryProgress',
    };
  }
  if (warning) view.warning = warning;
  return view;
}

/** 空视图（上游失败 / 未配置账号 / 被限流时用）。纯函数。 */
export function emptyProfileView({ fetchedAt = null, stale = true, warning = null } = {}) {
  const view = {
    masteryRank: 0,
    fetchedAt: fetchedAt ? new Date(fetchedAt).toISOString() : null,
    stale,
    xpInfo: [],
    items: [],
    mains: {},
    totals: { totalXp: 0, maxedCount: 0, unmasteredOwnedCount: 0 },
  };
  if (warning) view.warning = warning;
  return view;
}

// ───────────────────────────── 服务层（HTTP + 缓存 + 退避） ─────────────────────────────

/**
 * @param {{settings:any, dataStore:any, fetchJson:Function, cache:import('./cache.mjs').TtlCache,
 *          logger?:any, now?:()=>number, env?:Record<string,string|undefined>,
 *          guardStore?:{kind:string, path?:string|null, load:Function, save:Function}}} deps
 *          guardStore 缺省用文件版（server/.cache/profile-guard.json）；selftest 传内存版。
 */
export function createProfileService({
  settings,
  dataStore,
  fetchJson,
  cache,
  logger = console,
  now = () => Date.now(),
  env = process.env,
  guardStore = null,
}) {
  const backoffMs = Number(env.WF_PROFILE_BACKOFF_MS) > 0 ? Number(env.WF_PROFILE_BACKOFF_MS) : PROFILE_DEFAULT_BACKOFF_MS;
  const fixturePath = env.WF_PROFILE_FIXTURE || null;
  const upstreamDisabled = env.WF_PROFILE_DISABLED === '1' || env.WF_PROFILE_DISABLED === 'true';
  const guard = guardStore ?? createFileGuardStore(env.WF_PROFILE_GUARD_FILE || PROFILE_GUARD_FILE);

  // 冷却 / 退避时间戳从磁盘恢复 ⇒ 重启服务也绕不过去。
  const persisted = guard.load() || { lastRequestAt: null, blockedUntil: null };

  const state = {
    lastRequestAt: persisted.lastRequestAt ?? null, // 上一次**真实**请求上游的时间（不管成败）
    blockedUntil: persisted.blockedUntil ?? null, // 403 退避截止
    lastStatus: null, // 上游 HTTP 状态（仅本次进程内）
    lastError: null, // {code,message}
    requestCount: 0, // 仅本次进程内的真实请求次数
    guardPersisted: true,
  };

  function persistGuard() {
    const ok = guard.save({ lastRequestAt: state.lastRequestAt, blockedUntil: state.blockedUntil });
    if (!ok && state.guardPersisted) {
      logger.warn?.('[profile] 守卫时间戳落盘失败：冷却/退避将无法跨重启保持（本次进程内仍然生效）');
    }
    state.guardPersisted = ok;
    return ok;
  }

  function status(nowMs = now()) {
    const cached = cache.read('profile', nowMs);
    return {
      cachedAt: cached ? new Date(cached.cachedAt).toISOString() : null,
      stale: cached ? !cached.fresh : true,
      fresh: cached ? cached.fresh : false,
      hasData: Boolean(cached),
      blockedUntil: state.blockedUntil && state.blockedUntil > nowMs ? new Date(state.blockedUntil).toISOString() : null,
      cooldownRemainingSec: state.lastRequestAt ? Math.max(0, Math.ceil((state.lastRequestAt + PROFILE_COOLDOWN_MS - nowMs) / 1000)) : 0,
      lastStatus: state.lastStatus,
      lastError: state.lastError,
      upstreamRequests: state.requestCount,
      accountIdSet: settings.hasAccountId(),
      fixture: fixturePath ? true : false,
      upstreamDisabled,
      guard: {
        kind: guard.kind,
        path: guard.path ?? null,
        persisted: state.guardPersisted,
        lastRequestAt: state.lastRequestAt ? new Date(state.lastRequestAt).toISOString() : null,
      },
    };
  }

  async function viewFromCache(entry, nowMs, warning, stale = true) {
    const items = await dataStore.itemsIndex();
    const masteryTable = await loadMasteryTable();
    // 缓存里存的是「原始 payload + 解析快照」，数据快照更新后可以重新归一化。
    if (entry.value?.payload) {
      return buildProfileView(entry.value.payload, {
        itemsByUniqueName: items,
        masteryTable,
        fetchedAt: entry.cachedAt,
        stale,
        warning,
      });
    }
    const cachedView = entry.value?.view;
    if (cachedView) return { ...cachedView, stale, warning: warning ?? cachedView.warning };
    void nowMs;
    return emptyProfileView({ fetchedAt: entry.cachedAt, stale, warning });
  }

  async function loadMasteryTable() {
    try {
      const r = await dataStore.load('mastery');
      if (!r.ok) return null;
      const rows = Array.isArray(r.data) ? r.data : Array.isArray(r.data?.rows) ? r.data.rows : null;
      if (!rows) return null;
      const table = rows
        .map((row) => ({ rank: toNumber(row?.rank), totalXp: toNumber(row?.totalXp ?? row?.total_xp ?? row?.xp) }))
        .filter((row) => Number.isFinite(row.rank) && Number.isFinite(row.totalXp));
      return table.length ? table : null;
    } catch {
      return null;
    }
  }

  async function readFixture() {
    const parsed = await readJsonFile(fixturePath);
    if (!parsed.ok) throw new Error(parsed.error?.message || 'fixture 不可读');
    return parsed.data;
  }

  /**
   * 降级：优先给缓存（stale=true，契约要求），没有缓存就给空视图。
   * @param {any|null} entry
   * @param {number} nowMs
   * @param {{code:string,message:string}} warning
   * @param {boolean} [stale] 默认按契约强制 true
   */
  function degrade(entry, nowMs, warning, stale = true) {
    if (entry) return viewFromCache(entry, nowMs, warning, stale);
    return Promise.resolve(emptyProfileView({ stale: true, warning }));
  }

  /**
   * @param {{force?:boolean}} [opts]
   * @returns {Promise<{status:number, body:any}>}
   */
  async function get({ force = false } = {}) {
    const nowMs = now();
    const accountId = settings.accountId;
    if (!accountId) {
      return {
        status: 400,
        body: {
          error: {
            code: 'ACCOUNT_ID_MISSING',
            message: '还没配置账号 ID：在「设置」里填入 warframe.com/api/user-data 的 user_id（24 位十六进制），或设置环境变量 WF_ACCOUNT_ID',
          },
        },
      };
    }

    const cached = cache.read('profile', nowMs);

    // 1) 新鲜缓存、且不是手动刷新：不请求上游。
    if (cached && cached.fresh && !force) {
      const view = await viewFromCache(cached, nowMs, null, false);
      delete view.warning;
      return { status: 200, body: view };
    }

    // 2) 有缓存但已过期、且不是手动刷新：**不请求上游**（禁止轮询）。
    if (cached && !force) {
      const view = await viewFromCache(cached, nowMs, {
        code: 'PROFILE_CACHE_STALE',
        message: '缓存已超过 1 小时；为保护账号不会自动请求 DE 接口，请在「设置」里手动刷新',
      });
      return { status: 200, body: view };
    }

    // 2b) **完全没有数据、且不是手动刷新：绝不请求上游**（冷启动也不请求）。
    //     缓存只在内存，服务每重启一次就丢一次；如果冷启动自动请求，
    //     「重启次数」就等于「DE 请求次数」，DE 按客户端指纹封禁 ⇒ 这个风险不能留。
    if (!cached && !force) {
      const hints = [];
      if (state.blockedUntil && nowMs < state.blockedUntil) {
        hints.push(`当前处于 403 退避期，约 ${Math.ceil((state.blockedUntil - nowMs) / 60000)} 分钟后才能刷新`);
      } else if (state.lastRequestAt && nowMs - state.lastRequestAt < PROFILE_COOLDOWN_MS) {
        hints.push(`手动刷新冷却中，还需 ${Math.ceil((state.lastRequestAt + PROFILE_COOLDOWN_MS - nowMs) / 1000)} 秒`);
      }
      return {
        status: 400,
        body: {
          error: {
            code: 'PROFILE_NOT_FETCHED',
            message: `还没有取过账号数据：server 不会自动请求 DE 接口，请到「设置」页点「手动刷新」${hints.length ? `（${hints.join('；')}）` : ''}`,
          },
        },
      };
    }

    // 3) 403 退避期内：不再重试。**先于冷却判断**——退避是更强的约束（默认 6 小时），
    //    只报「冷却 10 分钟」会误导用户以为等一会儿就能刷。
    if (state.blockedUntil && nowMs < state.blockedUntil) {
      const waitSec = Math.ceil((state.blockedUntil - nowMs) / 1000);
      const view = await degrade(cached, nowMs, {
        code: 'PROFILE_UPSTREAM_BLOCKED',
        message: `上游此前返回 403（客户端可能被 DE 限流），已退避，约 ${Math.ceil(waitSec / 60)} 分钟内不再请求（退避跨重启保持）`,
      });
      return { status: 200, body: view, headers: { 'retry-after': String(waitSec) } };
    }

    // 4) 手动刷新但还在 10 分钟冷却内：不请求上游。
    //    缓存若仍在 1 小时有效期内就照实标 stale:false（数据没过期），只挂 warning。
    if (force && state.lastRequestAt && nowMs - state.lastRequestAt < PROFILE_COOLDOWN_MS) {
      const retryAfterSec = Math.ceil((state.lastRequestAt + PROFILE_COOLDOWN_MS - nowMs) / 1000);
      const view = await degrade(
        cached,
        nowMs,
        {
          code: 'PROFILE_COOLDOWN',
          message: `手动刷新有 ${PROFILE_COOLDOWN_MS / 60000} 分钟冷却，还需等待 ${retryAfterSec} 秒`,
        },
        cached ? !cached.fresh : true,
      );
      return { status: 200, body: view, headers: { 'retry-after': String(retryAfterSec) } };
    }

    // 5) 显式禁用上游（开发/测试用）。
    if (upstreamDisabled) {
      const view = await degrade(cached, nowMs, {
        code: 'PROFILE_UPSTREAM_DISABLED',
        message: '环境变量 WF_PROFILE_DISABLED=1：上游已禁用，返回缓存/空数据',
      });
      return { status: 200, body: view };
    }

    // 6) 真的发请求（fixture 模式不发网络）。
    let payload = null;
    if (fixturePath) {
      try {
        payload = await readFixture();
        state.lastStatus = 200;
        state.lastError = null;
        logger.info?.(`[profile] 使用 fixture：${fixturePath}（未请求 DE 接口）`);
      } catch (err) {
        state.lastStatus = 0;
        state.lastError = { code: 'FIXTURE_ERROR', message: err?.message || String(err) };
        logger.warn?.(`[profile] fixture 读取失败：${err?.message || err}`);
      }
    } else {
      const url = buildProfileUrl(settings.platform, accountId);
      const result = await fetchJson(url, { timeoutMs: 20_000, headers: { accept: 'application/json' } });
      state.lastRequestAt = now();
      state.requestCount += 1;
      state.lastStatus = result.status;
      state.lastError = result.error;
      // 无论成败都立刻落盘：重启后 10 分钟冷却照常生效。
      persistGuard();

      if (result.status === 403 || (result.ok && !result.json)) {
        // DE 按客户端指纹限流：立即退避，绝不重试。
        state.blockedUntil = now() + backoffMs;
        persistGuard();
        logger.warn?.(
          `[profile] 上游返回 ${result.status || '空 body'}：客户端可能被 DE 限流。已退避 ${Math.round(backoffMs / 60000)} 分钟，期间只用缓存（退避截止时间已落盘，重启服务也不会提前重试）。`,
        );
        const view = await degrade(cached, now(), {
          code: 'PROFILE_UPSTREAM_BLOCKED',
          message: 'DE 接口返回 403/空响应：客户端可能被 DE 限流，已立即退避（不再重试），返回缓存数据',
        });
        return { status: 200, body: view };
      }

      if (!result.ok || !result.json) {
        logger.warn?.(`[profile] 上游失败 status=${result.status} error=${result.error?.code || '-'}，降级为缓存/空数据`);
        const view = await degrade(cached, now(), {
          code: 'PROFILE_UPSTREAM_FAILED',
          message: `DE 接口暂时不可用（${result.error?.message || `HTTP ${result.status}`}），返回${cached ? '缓存' : '空'}数据`,
        });
        return { status: 200, body: view };
      }
      payload = result.json;
    }

    if (!payload) {
      const view = await degrade(cached, now(), {
        code: 'PROFILE_UPSTREAM_FAILED',
        message: '没有可用的 profile 数据，返回缓存/空数据',
      });
      return { status: 200, body: view };
    }

    const items = await dataStore.itemsIndex();
    const masteryTable = await loadMasteryTable();
    const view = buildProfileView(payload, {
      itemsByUniqueName: items,
      masteryTable,
      fetchedAt: now(),
      stale: false,
    });
    cache.set('profile', { payload, view }, now());
    return { status: 200, body: view };
  }

  /**
   * 账号 / 平台变了就丢掉缓存（否则会把上一个账号的数据当成当前账号）。
   * ⚠️ **不动冷却 / 退避守卫**：换账号也绕不过 10 分钟冷却与 403 退避
   * （守卫保护的是「这个客户端」，不是「这个账号」）。
   */
  function invalidate() {
    cache.delete('profile');
    state.lastStatus = null;
    state.lastError = null;
  }

  return { get, status, invalidate, state, guard, persistGuard };
}

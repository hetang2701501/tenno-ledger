// 官方世界状态（https://api.warframe.com/cdn/worldState.php）解析：裂缝列表。
// 契约 §5：warframestat.us 不可达（403），所以自己解析官方 worldState。
// 解析函数全部是导出的纯函数；HTTP 层在文件下半部分。

import { readJsonFile } from './fsjson.mjs';

/** 裂缝纪元：worldState 的 Modifier / ActiveMissionTier → 纪元名。 */
export const ERA_BY_TIER = Object.freeze({
  VoidT1: 'Lith',
  VoidT2: 'Meso',
  VoidT3: 'Neo',
  VoidT4: 'Axi',
  VoidT5: 'Requiem',
  // VoidT6 出现在 2026-12-22 的真实 worldState 里；对应纪元名未经官方文档确认，
  // 按社区惯例标为 Omnia，若 data-eng 给出权威映射请覆盖这里。
  VoidT6: 'Omnia',
});

/** 纪元排序（前端按纪元筛选时用）。 */
export const ERA_ORDER = Object.freeze(['Lith', 'Meso', 'Neo', 'Axi', 'Requiem', 'Omnia']);

/** MT_* → 可读任务类型。未知就原样返回。 */
export const MISSION_TYPE_LABELS = Object.freeze({
  MT_EXTERMINATE: 'Exterminate',
  MT_EXTERMINATION: 'Exterminate',
  MT_SURVIVAL: 'Survival',
  MT_DEFENSE: 'Defense',
  MT_MOBILE_DEFENSE: 'Mobile Defense',
  MT_CAPTURE: 'Capture',
  MT_RESCUE: 'Rescue',
  MT_SABOTAGE: 'Sabotage',
  MT_INTEL: 'Spy',
  MT_TERRITORY: 'Interception',
  MT_THEFT: 'Hijack',
  MT_ASSAULT: 'Assault',
  MT_EVACUATION: 'Defection',
  MT_PURIFY: 'Infested Salvage',
  MT_TRIAL: 'Trial',
  MT_ARENA: 'Arena',
  MT_ALCHEMY: 'Alchemy',
  MT_ARTIFACT: 'Disruption',
  MT_CORRUPTION: 'Void Cascade',
  MT_VOID_CASCADE: 'Void Cascade',
  MT_VOID_ARMAGEDDON: 'Void Armageddon',
  MT_RAILJACK: 'Railjack',
  MT_EXCAVATE: 'Excavation',
  MT_HIVE: 'Hive',
  MT_SPY: 'Spy',
  MT_RETRIEVAL: 'Retrieval',
  MT_ENDLESS_CAPTURE: 'Endless Capture',
});

/** 任务类型代号 → 可读名。 */
export function missionTypeLabel(missionType) {
  if (typeof missionType !== 'string' || !missionType) return null;
  return MISSION_TYPE_LABELS[missionType] ?? missionType.replace(/^MT_/, '');
}

/** 纪元名：VoidT3 → Neo；未知返回 'Unknown'。 */
export function eraOf(tier) {
  if (typeof tier !== 'string') return 'Unknown';
  return ERA_BY_TIER[tier] ?? 'Unknown';
}

/**
 * worldState 的时间字段 → epoch 毫秒。
 * 兼容：{$date:{$numberLong:"…"}} / {$date:123} / "123" / 123（秒或毫秒）。
 * 无法解析返回 null。纯函数。
 */
export function toEpochMs(value) {
  let raw = value;
  let fromDate = false;
  if (raw && typeof raw === 'object') {
    if (raw.$date !== undefined) {
      raw = raw.$date;
      fromDate = true;
    } else if (raw.$numberLong !== undefined) {
      raw = raw.$numberLong;
    } else if (raw.date !== undefined) {
      raw = raw.date;
      fromDate = true;
    }
  }
  if (raw && typeof raw === 'object' && raw.$numberLong !== undefined) raw = raw.$numberLong;
  const num = typeof raw === 'string' ? Number(raw) : raw;
  if (!Number.isFinite(num) || num <= 0) return null;
  // $date / $numberLong 一定是毫秒；裸数字才猜秒（10 位）还是毫秒（13 位）。
  if (fromDate) return Math.round(num);
  return num < 1e12 ? Math.round(num * 1000) : Math.round(num);
}

function resolveNode(nodeIndex, nodeId) {
  const entry = nodeIndex && typeof nodeIndex.get === 'function' ? nodeIndex.get(nodeId) : null;
  if (entry) {
    return {
      node: entry.name,
      system: entry.systemName ?? null,
      enemy: entry.enemy ?? null,
      unresolved: false,
      localized: entry.localized !== false,
    };
  }
  return { node: nodeId ?? null, system: null, enemy: null, unresolved: true, localized: false };
}

/**
 * 解析裂缝列表。纯函数。
 * @param {any} worldState 官方 worldState.php 的 JSON
 * @param {{nodeIndex?:Map<string,any>, now?:number, includeVoidStorms?:boolean, includeExpired?:boolean}} [opts]
 * @returns {{era:string, node:string|null, nodeId:string|null, system:string|null, missionType:string|null,
 *            missionTypeId:string|null, enemy:string|null, activation:number|null, expiry:number|null,
 *            activationIso:string|null, expiryIso:string|null, expired:boolean, steelPath:boolean,
 *            railjack:boolean, unresolved:boolean}[]}
 */
export function parseFissures(worldState, opts = {}) {
  const { nodeIndex = null, now = Date.now(), includeVoidStorms = true, includeExpired = false } = opts;
  if (!worldState || typeof worldState !== 'object') return [];
  const out = [];

  const active = Array.isArray(worldState.ActiveMissions) ? worldState.ActiveMissions : [];
  for (const mission of active) {
    if (!mission || typeof mission !== 'object') continue;
    const tier = mission.Modifier;
    if (typeof tier !== 'string' || !tier.startsWith('VoidT')) continue; // 只收裂缝
    const nodeId = typeof mission.Node === 'string' ? mission.Node : null;
    const node = resolveNode(nodeIndex, nodeId);
    const activation = toEpochMs(mission.Activation);
    const expiry = toEpochMs(mission.Expiry);
    const expired = expiry != null ? expiry <= now : false;
    if (expired && !includeExpired) continue;
    out.push({
      era: eraOf(tier),
      node: node.node,
      nodeId,
      system: node.system,
      missionType: missionTypeLabel(mission.MissionType),
      missionTypeId: typeof mission.MissionType === 'string' ? mission.MissionType : null,
      enemy: node.enemy,
      activation,
      expiry,
      activationIso: activation ? new Date(activation).toISOString() : null,
      expiryIso: expiry ? new Date(expiry).toISOString() : null,
      expired,
      steelPath: mission.Hard === true,
      railjack: false,
      unresolved: node.unresolved,
      localized: node.localized,
    });
  }

  if (includeVoidStorms) {
    const storms = Array.isArray(worldState.VoidStorms) ? worldState.VoidStorms : [];
    for (const storm of storms) {
      if (!storm || typeof storm !== 'object') continue;
      const tier = storm.ActiveMissionTier;
      if (typeof tier !== 'string' || !tier.startsWith('VoidT')) continue;
      const nodeId = typeof storm.Node === 'string' ? storm.Node : null;
      const node = resolveNode(nodeIndex, nodeId);
      const activation = toEpochMs(storm.Activation);
      const expiry = toEpochMs(storm.Expiry);
      const expired = expiry != null ? expiry <= now : false;
      if (expired && !includeExpired) continue;
      out.push({
        era: eraOf(tier),
        node: node.node,
        nodeId,
        system: node.system,
        missionType: 'Railjack',
        missionTypeId: 'MT_RAILJACK',
        enemy: node.enemy,
        activation,
        expiry,
        activationIso: activation ? new Date(activation).toISOString() : null,
        expiryIso: expiry ? new Date(expiry).toISOString() : null,
        expired,
        steelPath: storm.Hard === true,
        railjack: true,
        unresolved: node.unresolved,
        localized: node.localized,
      });
    }
  }

  const eraRank = (era) => {
    const i = ERA_ORDER.indexOf(era);
    return i === -1 ? ERA_ORDER.length : i;
  };
  out.sort((a, b) => {
    if (a.expired !== b.expired) return a.expired ? 1 : -1;
    if (eraRank(a.era) !== eraRank(b.era)) return eraRank(a.era) - eraRank(b.era);
    return (a.activation ?? 0) - (b.activation ?? 0);
  });
  return out;
}

function baroKind(key) {
  if (key.includes('/Mods/')) return '模组';
  if (key.startsWith('/Lotus/Weapons/')) return '武器';
  if (key.includes('/Projections/')) return '遗物';
  if (key.includes('/ShipDecos/')) return '装饰';
  if (/\/(Skins|SuitCustomizations|AvatarImages)\//.test(key)) return '外观';
  return '其他';
}

// 预告只提供时间地点；本地快照只作字典，不能补货或补价。
export function parseBaro(world, { now = Date.now(), nodes, nodeIndex, itemIndex, relics, stock } = {}) {
  if (!Array.isArray(world?.VoidTraders)) return null;
  const visit = world.VoidTraders.map(t => ({
    trader: t, start: toEpochMs(t?.Activation), end: toEpochMs(t?.Expiry),
  })).filter(v => v.start && v.start < v.end && now < v.end && v.end <= 8.64e15)
    .sort((a, b) => a.start - b.start)[0];
  if (!visit) return null;
  const { trader, start, end } = visit;
  const id = typeof trader.Node === 'string' ? trader.Node : '';
  const relay = nodes?.[id] ?? nodeIndex?.get(id);
  const location = [relay?.systemNameZh || relay?.systemName, relay?.nameZh || relay?.name || id]
    .filter(Boolean).join(' · ') || '地点待公布';
  const items = [];
  const result = { asOf: now, start, end, location, items };
  if (start > now) return result;
  if (!Array.isArray(trader.Manifest)) return null;
  const tips = new Map(Array.isArray(stock?.items) ? stock.items.map(i => [i?.key, i]) : []);
  for (const row of trader.Manifest) {
    if (typeof row?.ItemType !== 'string') continue;
    const key = row.ItemType.replace(/^\/Lotus\/StoreItems\//, '/Lotus/');
    const { PrimePrice: ducats, RegularPrice: credits } = row;
    if (!/^\/Lotus\/(?!StoreItems\/)(?:[^/\s]+\/)*[^/\s]+$/.test(key) ||
        ![ducats, credits].every(n => Number.isSafeInteger(n) && n >= 0)) continue;
    const tip = tips.get(key);
    const local = itemIndex?.get(key) ?? (Array.isArray(relics) && key.includes('/Projections/')
      ? relics.find(r => r?.uniqueName === key) : null);
    const en = tip?.en || local?.name || key.split('/').pop();
    const name = tip?.name || local?.nameZh || en;
    const kind = tip?.kind || baroKind(key);
    const priority = tip?.priority ?? 2;
    const reason = tip?.reason || '暂无专项建议，购买前请核对游戏内说明和已有收藏。';
    const slug = tip?.slug || '';
    items.push({ key, name, en, ducats, credits, kind, priority, reason, slug });
  }
  return items.length ? result : null;
}

// ───────────────────────────── 服务层 ─────────────────────────────

export const WORLDSTATE_URL = 'https://api.warframe.com/cdn/worldState.php';
export const FISSURES_TTL_MS = 60 * 1000;

// 只取轮换区，不把常驻商品、预告或未来批次误报为当前重生。
export function resurgenceOffers(world, time = Date.now()) {
  if (!Array.isArray(world?.PrimeVaultTraders)) return null;
  const offers = [];
  for (const trader of world.PrimeVaultTraders) {
    const from = toEpochMs(trader?.Activation), until = toEpochMs(trader?.Expiry);
    if (!from || !until || time < from || time >= until || !Array.isArray(trader.Manifest)) continue;
    for (const row of trader.Manifest) {
      if (!row?.ItemType?.startsWith?.('/Lotus/StoreItems/')) continue;
      const uniqueName = row.ItemType.replace('/StoreItems/', '/');
      if (!/^\/Lotus\/(Powersuits|Weapons|Types\/(Sentinels|Game\/Projections))\//.test(uniqueName)) continue;
      offers.push({ uniqueName, from, until, aya: row.RegularPrice ?? null, regal: row.PrimePrice ?? null });
    }
  }
  return offers;
}

/**
 * @param {{dataStore:any, fetchJson:Function, cache:import('./cache.mjs').TtlCache,
 *          logger?:any, now?:()=>number}} deps
 */
export function createWorldStateService({ dataStore, fetchJson, cache, logger = console, now = () => Date.now() }) {
  const state = { lastFetchAt: null, lastStatus: null, lastError: null, failures: 0 };

  function status(nowMs = now()) {
    const cached = cache.read('fissures', nowMs);
    return {
      cachedAt: cached ? new Date(cached.cachedAt).toISOString() : null,
      stale: cached ? !cached.fresh : true,
      lastStatus: state.lastStatus,
      lastError: state.lastError,
      failures: state.failures,
    };
  }

  /**
   * @param {{envelope?:boolean, includeExpired?:boolean}} [opts]
   * @returns {Promise<{status:number, body:any, headers?:Record<string,string>}>}
   */
  async function fissures({ envelope = false, includeExpired = false } = {}) {
    const nowMs = now();
    const cached = cache.read('fissures', nowMs);
    let list;
    let stale = false;
    let source = 'upstream';
    let warning = null;
    let cachedAt = null;

    if (cached && cached.fresh) {
      list = cached.value;
      source = 'cache';
      cachedAt = cached.cachedAt;
    } else {
      let result;
      try {
        result = await fetchJson(WORLDSTATE_URL, { timeoutMs: 20_000 });
      } catch (error) {
        result = { ok: false, status: 0, error };
      }
      state.lastFetchAt = now();
      state.lastStatus = result.status;
      state.lastError = result.error;
      if (result.ok && result.json) {
        const world = result.json;
        const nodeIndex = await dataStore.nodesIndex();
        let baro = null;
        if (Array.isArray(world.VoidTraders) && world.VoidTraders.length) {
          const [stock, nodes, itemIndex, relics] = await Promise.all([
            readJsonFile(new URL('../web/baro-stock.json', import.meta.url)),
            dataStore.load?.('nodes'), dataStore.itemsIndex?.(), dataStore.load?.('relics'),
          ]);
          baro = parseBaro(world, { now: now(), nodeIndex, itemIndex,
            stock: stock.data, nodes: nodes?.data, relics: relics?.data });
        }
        cachedAt = now();
        list = parseFissures(world, { nodeIndex, now: cachedAt, includeExpired });
        state.failures = 0;
        state.resurgence = resurgenceOffers(world, cachedAt);
        state.baro = baro;
        // 到站必须重取货单，离站不能继续展示，且不延长原有 TTL。
        const boundary = baro && (baro.start > baro.asOf ? baro.start : baro.end);
        const ttl = boundary ? Math.min(cache.ttlMs ?? FISSURES_TTL_MS, boundary - cachedAt) : undefined;
        cache.set('fissures', list, cachedAt, ttl);
      } else {
        state.failures += 1;
        stale = true;
        source = cached ? 'cache-stale' : 'empty';
        warning = {
          code: 'WORLDSTATE_UPSTREAM_FAILED',
          message: `世界状态上游不可用（${result.error?.message || `HTTP ${result.status}`}），返回${cached ? '缓存' : '空'}数据`,
        };
        logger.warn?.(`[worldstate] 上游失败 status=${result.status} error=${result.error?.code || '-'} → 降级（${source}）`);
        if (cached) {
          list = cached.value;
          cachedAt = cached.cachedAt;
        } else {
          list = [];
        }
      }
    }

    const headers = {
      'x-tl-stale': stale ? '1' : '0',
      'x-tl-source': source,
    };
    if (cachedAt) headers['x-tl-cached-at'] = new Date(cachedAt).toISOString();
    if (stale) headers['x-tl-warning'] = warning?.code || 'STALE';

    if (envelope) {
      return {
        status: 200,
        headers,
        body: {
          fissures: list,
          // 重生窗口是 42 天长周期：上游 stale 时缓存依然有效（只过滤已过期的），
          // 不能像裂缝（15 分钟周期）那样 stale 就置 null —— 之前导致页面只显示一两个重生。
          resurgence: state.resurgence?.filter(o=>o.until > now()) ?? null,
          baro: !stale && state.baro?.end > now() ? state.baro : null,
          count: list.length,
          stale,
          source,
          fetchedAt: cachedAt ? new Date(cachedAt).toISOString() : null,
          ...(warning ? { warning } : {}),
        },
      };
    }
    // 契约 §2：默认直接返回数组；降级信息走响应头（见 server/README.md 与给 lead 的报告）。
    return { status: 200, headers, body: list };
  }

  return { fissures, status, state };
}

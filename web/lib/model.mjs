// 领域模型：把「快照 + profile + 本地库存」变成各页面要展示的结构。
// 纯函数、不碰 DOM、不碰存储 —— 便于 node 里直接自测。
// 等级 / 经验 / 段位一律 import shared/formulas.mjs（唯一实现），这里禁止重复实现。

import { describeItem, masteryProgress, isSentinelWeapon, xpForMax } from '../../shared/formulas.mjs';
import { num, tailName } from './format.mjs';

/* ---------------------------------- 字典 ---------------------------------- */

export const KIND_LABEL = Object.freeze({
  credits: '现金',
  plat: '白金',
  trade: '交易',
  relic: '遗物',
  lich: '玄骸',
  sister: '姊妹',
  coda: 'Coda',
  baro: '虚空商人',
  dojo: '氏族',
  quest: '任务',
  boss: 'Boss',
  arbitration: '仲裁',
  syndicate: '集团',
  event: '活动',
});

export const CATEGORY_LABEL = Object.freeze({
  Warframe: '战甲',
  Archwing: 'Archwing',
  Sentinel: '守护',
  SentinelWeapon: '守护武器',
  'Sentinel Weapon': '守护武器',
  Pets: '宠物',
  Pet: '宠物',
  Companion: '同伴',
  Primary: '主武器',
  Secondary: '副武器',
  Melee: '近战',
  'Arch-Gun': 'Arch 枪',
  'Arch-Melee': 'Arch 近战',
  Railjack: 'Railjack',
  Gear: '装备',
  Mod: 'Mod',
  Misc: '杂项',
  Resource: '资源',
  Component: '部件',
});

export const RARITY_LABEL = Object.freeze({ Common: '普通', Uncommon: '罕见', Rare: '稀有' });
const RARITY_ORDER = { Rare: 0, Uncommon: 1, Common: 2 };

/** 只能打（按获取难度从易到难） */
export const HARD_KINDS = Object.freeze([
  'relic', 'lich', 'sister', 'coda', 'baro', 'dojo', 'quest', 'boss', 'arbitration', 'syndicate', 'event',
]);

/**
 * 未拥有装备的分级体系（呈现层）：固定 4+1 级，按获取成本从低到高。
 * 数据源的细粒度 kind 仍保留在行内的 kindLabels 徽标里。
 *   Ⅰ 现金直购：有现金购买记录，注意区分蓝图与成品
 *   Ⅱ 可刷：打就能有——活跃遗物 / Boss / 任务 / 玄骸 / 姊妹 / Coda
 *   Ⅲ 周期·条件限定：Baro / 氏族 / 仲裁 / 集团 / 活动
 *   Ⅳ 仅交易：遗物已入库或绝版，找玩家买
 *   ∅ 未收录：快照里没有来源记录
 */
export const TIER_ORDER = Object.freeze(['tier1', 'tier2', 'tier3', 'tier4', 'unknown']);

const TIER2_KINDS = new Set(['relic', 'boss', 'quest', 'lich', 'sister', 'coda']);
const TIER3_KINDS = new Set(['baro', 'dojo', 'arbitration', 'syndicate', 'event']);

export const TIER_META = Object.freeze({
  tier1: { label: 'Ⅰ · 现金可买', desc: '有现金购买记录，注意区分蓝图与成品' },
  tier2: { label: 'Ⅱ · 可刷', desc: '打就能有：活跃遗物 / Boss / 任务 / 玄骸 / 姊妹 / Coda' },
  tier3: { label: 'Ⅲ · 周期·条件限定', desc: 'Baro / 氏族 / 仲裁 / 集团 / 活动，等窗口' },
  tier4: { label: 'Ⅳ · 交易 / 白金', desc: '有交易或白金记录，不排除其他来源' },
  unknown: { label: '∅ · 未收录', desc: '数据快照里没有它的来源记录' },
});

/** 兼容旧导出名（视图层用 GROUP_ORDER / GROUP_META 渲染分组） */
export const GROUP_ORDER = TIER_ORDER;
export const GROUP_META = TIER_META;

export function kindLabel(kind) {
  return KIND_LABEL[kind] || String(kind || '未知');
}

export function categoryLabel(category) {
  const c = String(category ?? '');
  return CATEGORY_LABEL[c] || c || '未分类';
}

export function rarityLabel(rarity) {
  return RARITY_LABEL[rarity] || String(rarity || '—');
}

/** 数据里的中文名（契约 Item 目前没有中文字段，这里对几个候选键做兼容读取） */
export function zhOf(obj) {
  if (!obj || typeof obj !== 'object') return '';
  for (const k of ['nameZh', 'nameCN', 'zhName', 'zh', 'nameCn']) {
    const v = obj[k];
    if (typeof v === 'string' && v.trim()) return v.trim();
  }
  return '';
}

/* ---------------------------------- 索引 ---------------------------------- */

export function buildIndex(items) {
  const byName = new Map();
  const comps = new Map();
  for (const it of items || []) {
    if (!it || typeof it.uniqueName !== 'string') continue;
    byName.set(it.uniqueName, it);
    for (const c of Array.isArray(it.components) ? it.components : []) {
      if (c && typeof c.uniqueName === 'string' && !comps.has(c.uniqueName)) {
        comps.set(c.uniqueName, { uniqueName: c.uniqueName, name: c.name, nameZh: zhOf(c), count: num(c.count, 1) });
      }
    }
  }
  return { byName, comps, list: [...byName.values()] };
}

/** 物品显示名：优先数据里的中文名 → 英文名 → uniqueName 末段 */
export function displayName(index, uniqueName, fallbackEn) {
  const it = index?.byName?.get(uniqueName);
  if (it) return zhOf(it) || it.name || tailName(uniqueName);
  const c = index?.comps?.get(uniqueName);
  if (c) return zhOf(c) || c.name || tailName(uniqueName);
  return fallbackEn || tailName(uniqueName);
}

export function buildRelicIndex(relics) {
  const byName = new Map();
  const byReward = new Map();
  for (const r of relics || []) {
    if (!r || typeof r.name !== 'string') continue;
    byName.set(r.name, r);
    for (const w of Array.isArray(r.rewards) ? r.rewards : []) {
      if (!w || typeof w.uniqueName !== 'string') continue;
      if (!byReward.has(w.uniqueName)) byReward.set(w.uniqueName, []);
      byReward.get(w.uniqueName).push(r);
    }
  }
  return { byName, byReward, list: [...byName.values()] };
}

export function buildSourceMap(sources) {
  const map = new Map();
  for (const s of sources || []) {
    if (!s || typeof s.uniqueName !== 'string') continue;
    if (!map.has(s.uniqueName)) map.set(s.uniqueName, []);
    map.get(s.uniqueName).push(s);
  }
  return map;
}

/**
 * 成品来源推导：数据快照只登记部件的来源（SicarusPrimeBarrel 有记录，成品 SicarusPrime 没有）。
 * 成品的获取途径 = 其部件途径的并集（部件能刷 ⇒ 成品能造）。
 * 返回与 Source[] 同形状的聚合数组；没有任何部件来源时返回 []。
 */
function deriveSourcesFromComponents(item, srcMap) {
  const comps = Array.isArray(item?.components) ? item.components : [];
  const merged = [];
  for (const c of comps) {
    if (!c || typeof c.uniqueName !== 'string') continue;
    for (const s of srcMap.get(c.uniqueName) || []) merged.push(s);
  }
  // 同一条 Source 可能被多个部件共享：按 (uniqueName, kind, note) 去重
  const seen = new Set();
  return merged.filter((s) => {
    const key = `${s.uniqueName}|${s.kind}|${s.note || ''}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/* ---------------------------------- 装备视图 ---------------------------------- */

/** 每局亲和估值的分组（战甲/Archwing、守护/宠物、其余武器） */
export function perRunGroup(category) {
  const c = String(category ?? '');
  if (c === 'Warframe' || c === 'Archwing') return 'warframe';
  if (c === 'Sentinel' || c === 'Pets' || c === 'Pet' || c === 'Companion') return 'companion';
  return 'weapon';
}

export function runsFor(xpToMax, perRun) {
  const p = num(perRun, 0);
  return p > 0 ? Math.ceil(num(xpToMax) / p) : null;
}

/**
 * 账号已拥有装备的完整视图。
 * 索引缺失时降级用 profile.items 自带字段，但等级/上限仍走 shared 公式。
 */
export function buildOwnedViews({ index, profile, settings }) {
  const xpMap = new Map();
  for (const e of profile?.xpInfo ?? []) {
    if (e && typeof e.uniqueName === 'string') xpMap.set(e.uniqueName, num(e.xp));
  }
  const profileItems = new Map();
  for (const it of profile?.items ?? []) {
    if (it && typeof it.uniqueName === 'string') profileItems.set(it.uniqueName, it);
  }

  const out = [];
  for (const uniqueName of new Set([...xpMap.keys(), ...profileItems.keys()])) {
    const item = index?.byName?.get(uniqueName) || null;
    const pv = profileItems.get(uniqueName);
    const xp = xpMap.has(uniqueName) ? xpMap.get(uniqueName) : num(pv?.xp);
    const category = item?.category || pv?.category || '';
    // 索引缺失 ⇒ 用 profile 的字段拼一个"合成物品"，公式照旧走 shared 实现
    const base = item || { category, maxLevelCap: num(pv?.cap, undefined) || undefined };
    const d = describeItem(base, xp);
    const group = perRunGroup(category);
    const perRun = num(settings?.xpPerRun?.[group], 0);
    const maxXp = xpForMax(d.k, d.cap);
    out.push({
      uniqueName,
      item,
      fromIndex: Boolean(item),
      name: displayName(index, uniqueName, pv?.name || item?.name),
      nameEn: item?.name || pv?.name || tailName(uniqueName),
      category,
      categoryLabel: categoryLabel(category),
      masteryReq: num(item?.masteryReq, 0),
      xp,
      ...d,
      ratio: maxXp > 0 ? Math.min(1, xp / maxXp) : 0,
      sentinelWeapon: isSentinelWeapon(uniqueName),
      group,
      perRun,
      runs: runsFor(d.xpToMax, perRun),
    });
  }
  return out;
}

/* ---------------------------------- 水经验规划 ---------------------------------- */

export function classify(item, srcs, relicIndex) {
  // 真实快照的一条 Source 带 kinds[]（全部途径），kind 只是主途径；mock 只有 kind
  const kinds = [...new Set((srcs || []).flatMap((s) => {
    const list = Array.isArray(s?.kinds) && s.kinds.length ? s.kinds : [s?.kind];
    return list.map((k) => String(k || '')).filter(Boolean);
  }))];
  const kindSet = new Set(kinds);
  const relicNames = [...new Set((srcs || []).flatMap((s) => (Array.isArray(s?.relics) ? s.relics : [])))];
  const relicInfo = relicNames.map((n) => ({
    name: n,
    known: Boolean(relicIndex?.byName?.has(n)),
    vaulted: Boolean(relicIndex?.byName?.get(n)?.vaulted),
  }));
  const liveRelics = relicInfo.filter((r) => r.known && !r.vaulted);
  const notes = [...new Set((srcs || []).map((s) => s?.note).filter((n) => typeof n === 'string' && n))];

  let group;
  if (kindSet.has('credits')) group = 'tier1';
  else if (liveRelics.length || [...TIER2_KINDS].some((k) => k !== 'relic' && kindSet.has(k))) group = 'tier2';
  else if (TIER3_KINDS.size && [...TIER3_KINDS].some((k) => kindSet.has(k))) group = 'tier3';
  else if (kindSet.has('trade') || kindSet.has('plat') || item?.tradable) group = 'tier4';
  else group = 'unknown';

  return {
    group,
    kinds,
    kindLabels: kinds.map(kindLabel),
    relicInfo,
    liveRelics,
    notes,
    vaultedOnly: relicNames.length > 0 && liveRelics.length === 0,
    relicDataMissing: relicInfo.some((r) => !r.known),
  };
}

/**
 * 水经验规划的全部数据。
 * @returns {{owned:Array, maxed:Array, unmaxed:Array, unowned:Array, groups:Array, totals:object}}
 */
export function xpPlan({ index, profile, settings, sources, relicIndex, masteryRank }) {
  const owned = buildOwnedViews({ index, profile, settings });
  const ownedSet = new Set(owned.map((v) => v.uniqueName));
  const maxed = owned.filter((v) => v.maxed);
  const unmaxed = owned.filter((v) => !v.maxed);
  const srcMap = buildSourceMap(sources);

  const unowned = [];
  for (const it of index?.list ?? []) {
    if (!it.masterable || ownedSet.has(it.uniqueName)) continue;
    // 优先直接来源；成品没有登记时从部件推导（部件能刷 ⇒ 成品能造）
    const direct = srcMap.get(it.uniqueName) || [];
    const srcs = direct.length ? direct : deriveSourcesFromComponents(it, srcMap);
    const cls = classify(it, srcs, relicIndex);
    const masteryReq = num(it.masteryReq, 0);
    unowned.push({
      uniqueName: it.uniqueName,
      name: displayName(index, it.uniqueName, it.name),
      nameEn: it.name || tailName(it.uniqueName),
      category: it.category || '',
      categoryLabel: categoryLabel(it.category),
      masteryReq,
      rankOk: masteryRank === null || masteryRank === undefined ? true : masteryReq <= masteryRank,
      tradable: Boolean(it.tradable),
      creditsCost: Number.isFinite(Number(it.creditsCost)) ? Number(it.creditsCost) : null,
      platCost: Number.isFinite(Number(it.platCost)) ? Number(it.platCost) : null,
      derivedFromParts: direct.length === 0 && srcs.length > 0,
      ...cls,
    });
  }

  const groups = GROUP_ORDER
    .map((key) => ({
      key,
      label: GROUP_META[key].label,
      desc: GROUP_META[key].desc,
      items: unowned
        .filter((u) => u.group === key)
        .sort((a, b) => a.masteryReq - b.masteryReq || a.name.localeCompare(b.name, 'zh-Hans-CN')),
    }))
    .filter((g) => g.items.length > 0);

  const xpRemaining = unmaxed.reduce((s, v) => s + v.xpToMax, 0);
  const runsRemaining = unmaxed.reduce((s, v) => s + (v.runs ?? 0), 0);

  return {
    owned,
    maxed,
    unmaxed,
    unowned,
    groups,
    totals: {
      ownedCount: owned.length,
      maxedCount: maxed.length,
      unmaxedCount: unmaxed.length,
      unownedCount: unowned.length,
      xpRemaining,
      runsRemaining,
      rank: masteryRank ?? null,
    },
  };
}

/** 未满级排序：好水优先（预估场次少 → 剩余 XP 少） */
export function sortUnmaxed(list, sortKey = 'runs') {
  const arr = [...list];
  const byName = (a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN');
  switch (sortKey) {
    case 'xp':
      return arr.sort((a, b) => a.xpToMax - b.xpToMax || byName(a, b));
    case 'rank':
      return arr.sort((a, b) => a.rank / a.cap - b.rank / b.cap || byName(a, b));
    case 'name':
      return arr.sort(byName);
    case 'runs':
    default:
      return arr.sort((a, b) => (a.runs ?? 1e9) - (b.runs ?? 1e9) || a.xpToMax - b.xpToMax || byName(a, b));
  }
}

/* ---------------------------------- 段位 ---------------------------------- */

export function masterySummary({ index, profile, masteryTable }) {
  const owned = buildOwnedViews({ index, profile, settings: null });
  const maxedItems = owned.filter((v) => v.maxed).map((v) => v.item || { category: v.category, maxLevelCap: v.cap });
  const hasTable = Boolean(masteryTable?.length);
  const progress = hasTable ? masteryProgress(maxedItems, masteryTable) : null;
  return {
    hasTable,
    progress,
    declaredRank: Number.isFinite(Number(profile?.masteryRank)) ? Number(profile.masteryRank) : null,
    maxedCount: maxedItems.length,
  };
}

/** 页面显示用的段位：优先 profile 声明值；没有 profile 就是"未知"，不要显示成 MR0 */
export function effectiveRank({ profile, mastery }) {
  if (!profile) return null;
  if (Number.isFinite(Number(profile.masteryRank))) return Number(profile.masteryRank);
  return mastery?.progress?.rank ?? null;
}

/* ---------------------------------- 主力 ---------------------------------- */

const MAIN_SLOTS = [['warframe', '战甲'], ['primary', '主武器'], ['secondary', '副武器'], ['melee', '近战']];

export function mainsView({ index, profile }) {
  // 旧版 profile 缓存的 mains 没有 xp 字段（服务端 v0.1.0 的缺陷）：从 items 里同名条目兜底
  const itemsXp = new Map((profile?.items || []).map((it) => [it.uniqueName, it.xp]));
  return MAIN_SLOTS.map(([key, label]) => {
    const m = profile?.mains?.[key];
    if (!m || typeof m.uniqueName !== 'string') return { key, label, empty: true };
    const item = index?.byName?.get(m.uniqueName) || null;
    const base = item || { category: m.category, maxLevelCap: num(m.cap, undefined) || undefined };
    const xp = num(m.xp) || num(itemsXp.get(m.uniqueName)) || 0;
    const d = describeItem(base, xp);
    const maxXp = xpForMax(d.k, d.cap);
    // 名称兜底：profile 缓存里的 unresolved 条目 name 是原始内部路径（如 /Lotus/Types/...），
    // 比直接展示路径更好的是截取末段并标记"名称未解析"。
    const rawName = String(m.name || '');
    const pathLike = /\/Lotus\//.test(rawName);
    return {
      key,
      label,
      empty: false,
      uniqueName: m.uniqueName,
      unresolved: !item,
      name: item ? displayName(index, m.uniqueName, m.name) : (pathLike ? tailName(m.uniqueName) : (rawName || tailName(m.uniqueName))),
      rawName: pathLike ? '' : rawName,
      categoryLabel: categoryLabel(item?.category || m.category),
      xp,
      ...d,
      ratio: maxXp > 0 ? Math.min(1, xp / maxXp) : 0,
      equipTime: Number.isFinite(Number(m.equipTime)) ? Number(m.equipTime) : null,
      sentinelWeapon: isSentinelWeapon(m.uniqueName),
    };
  });
}

/* ---------------------------------- 遗物 / 裂缝 ---------------------------------- */

/**
 * chance 单位在契约里没定义：真实快照用百分数（11 / 25.33），mock 用比例（0.2533）。
 * 按"这一批里的最大值"判断：max ≤ 1 ⇒ 当比例（×100），否则当百分数。返回百分数数组。
 */
export function scalePercent(values) {
  const nums = values.map((v) => Number(v)).filter((n) => Number.isFinite(n) && n > 0);
  const max = nums.length ? Math.max(...nums) : 0;
  const k = max > 0 && max <= 1 ? 100 : 1;
  return values.map((v) => {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? n * k : 0;
  });
}

export function bestSpots(relic, n = 3) {
  const drops = [...(relic?.drops ?? [])];
  const chances = relic?.uniqueName ? drops.map(d=>num(d.chance)) : scalePercent(drops.map((d) => d?.chance));
  return drops
    .map((d, i) => ({
      location: String(d?.location ?? '未知地点'),
      // 真实数据里活动 / Faceoff / 突袭类来源没有任务类型（null），如实显示而不是 undefined
      missionType: d?.missionType === null || d?.missionType === undefined || d?.missionType === '' ? '—' : String(d.missionType),
      rotation: d?.rotation ? String(d.rotation) : null,
      chance: chances[i],
      rarity: d?.rarity ? String(d.rarity) : null,
    }))
    .sort((a, b) => b.chance - a.chance)
    .slice(0, n);
}

export function rewardsOf(relic, index) {
  const rewards = [...(relic?.rewards ?? [])];
  const chances = scalePercent(rewards.map((w) => w?.chance));
  return rewards
    .map((w, i) => ({
      uniqueName: w.uniqueName,
      // 快照的 rewards 自带英文 name：索引里查不到时用它兜底（比 uniqueName 末段可读）
      name: displayName(index, w.uniqueName, w.name),
      rarity: String(w.rarity ?? ''),
      rarityLabel: rarityLabel(w.rarity),
      chance: chances[i],
    }))
    .sort((a, b) => (RARITY_ORDER[a.rarity] ?? 9) - (RARITY_ORDER[b.rarity] ?? 9) || b.chance - a.chance);
}

/** /api/data/drops 的扁平掉落表：uniqueName → [{location, missionType, rotation, chance}] */
export function buildDropIndex(drops) {
  const map = new Map();
  const list = Array.isArray(drops) ? drops : [];
  for (const d of list) {
    if (!d || typeof d.uniqueName !== 'string') continue;
    if (!map.has(d.uniqueName)) map.set(d.uniqueName, []);
    map.get(d.uniqueName).push(d);
  }
  return map;
}

/** 某个物品 / 部件的最佳掉落点（按概率降序） */
export function dropsFor(dropIndex, uniqueName, n = 3) {
  const entries = dropIndex?.get(uniqueName) || [];
  const chances = scalePercent(entries.map((d) => d?.chance));
  return entries
    .map((d, i) => ({
      location: String(d?.location ?? '未知地点'),
      missionType: d?.missionType === null || d?.missionType === undefined || d?.missionType === '' ? '—' : String(d.missionType),
      rotation: d?.rotation ? String(d.rotation) : null,
      chance: chances[i],
      rarity: d?.rarity ? String(d.rarity) : null,
      name: d?.name ? String(d.name) : null,
    }))
    .sort((a, b) => b.chance - a.chance)
    .slice(0, n);
}

export function liveFissures(fissures, now = Date.now()) {
  return (fissures || []).filter((f) => {
    if (!f || f.expired) return false;
    const exp = toMs(f.expiry);
    return !Number.isFinite(exp) || exp > now;
  });
}

export function fissuresForEra(fissures, era, now = Date.now()) {
  const want = String(era ?? '');
  return liveFissures(fissures, now).filter((f) => String(f.era ?? '') === want);
}

/** 裂缝时间可能是 ISO 字符串或 epoch 毫秒（server 两种都给），统一成毫秒 */
function toMs(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : NaN;
  const t = Date.parse(value);
  return Number.isFinite(t) ? t : NaN;
}

/* ---------------------------------- 收藏图鉴 ---------------------------------- */

/** 收藏分类（固定顺序）：战甲 → 主/副/近战 → 守护 → Archwing */
export const COLLECTION_CATS = Object.freeze([
  ['warframe', '战甲'],
  ['primary', '主武器'],
  ['secondary', '副武器'],
  ['melee', '近战'],
  ['sentinel', '守护'],
  ['archwing', 'Archwing'],
]);

const CAT_OF_SLOT = {
  Warframe: 'warframe',
  Primary: 'primary',
  Secondary: 'secondary',
  Melee: 'melee',
  Sentinel: 'sentinel',
  'Sentinel Weapon': 'sentinel',
  SentinelWeapon: 'sentinel',
  Pets: 'sentinel',
  Pet: 'sentinel',
  Companion: 'sentinel',
  Archwing: 'archwing',
  'Arch-Gun': 'archwing',
  'Arch-Melee': 'archwing',
};

const COLLECTION_ICON_BASE = './icons/';

function countOf(inventory, key) {
  return Math.max(0, Math.floor(num(inventory?.[key]?.count, 0)));
}

function collectionRecipe(item, index, reverse = null, relicIndex = null) {
  // 精简快照里 Prime 成品常没有 components；从部件条目的 uniqueName/名称反向归属到成品。
  const comps = Array.isArray(item.components) && item.components.length
    ? item.components
    : reverse?.get(item.uniqueName)?.map(c => ({ ...c, count: 1 })) || [];
  const recipe = new Map();
  for (const c of comps) {
    const key = c?.uniqueName;
    if (!key || typeof key !== 'string') continue;
    const ref = index.byName?.get(key);
    const category = ref?.category || c.category;
    // 过滤消耗性资源（Orokin Cell 等），但保留"非标准部件"：
    // 机甲零件 / Zaw 部件 / K 式滑板部件在索引里是 Resource 或 Misc，却真实属于配方——
    // 判定依据是"部件名以成品名开头"（Voidrig Casing ∈ Voidrig）。之前 Voidrig 只认了总蓝图就判整套已拥有。
    const productStem = String(item.name || '').split(/\s+/)[0].toLowerCase();
    const compStem = String(c.name || ref?.name || '').split(/\s+/)[0].toLowerCase();
    const looksLikePart = productStem && compStem === productStem;
    if (category && category !== 'Component' && !CAT_OF_SLOT[category] && !looksLikePart) continue;
    // 精简快照可能没有部件独立条目，此时才按配方和武器路径兜底。
    // 成品自己的部件路径（/Lotus/Powersuits/Ash/AshPrimeChassis 等，无 index 类别）也必须保留。
    if (!category && key.startsWith('/Lotus/') && !/\/Recipes\/|^\/Lotus\/Weapons\/|Blueprint$/.test(key) && !key.startsWith(item.uniqueName)) continue;
    const need = Math.max(1, Math.floor(num(c.count, 1)));
    if (recipe.has(key)) {
      recipe.get(key).need += need;
      continue;
    }
    const nameEn = c.name || ref?.name || tailName(key);
    const isPrimeKit = /Prime/i.test(item.name || '') || /Prime/i.test(item.uniqueName || '');
    // 遗物奖励的实际路径是权威：Loki 用 LokiPrimeSystemsBlueprint，武器部件用 WeaponParts/PrimeXxxYyy。
    // 普通战甲的 Component 英文名也可能写着 Blueprint；以路径区分两种库存。
    // 背包里部件可能是实物（Component），也可能是蓝图（Blueprint）——
    // 普通战甲（Chroma 等）不走遗物，也必须把蓝图路径算进拥有数（Chroma 2/5 → 4/5 事故）。
    const blueprintKey = key.endsWith('Component') && relicIndex?.byReward?.has(key.replace(/Component$/, 'Blueprint'))
      ? key.replace(/Component$/, 'Blueprint')
      : key.endsWith('Component') && relicIndex?.byReward?.has(key.replace(/Component$/, 'PrimeBlueprint'))
        ? key.replace(/Component$/, 'PrimeBlueprint')
        : key.endsWith('Component') ? key.replace(/Component$/, 'Blueprint')
        : /Blueprint$/i.test(key) || / Blueprint$/i.test(nameEn) ? key : null;
    const slotName = /Helmet(Component|Blueprint)$/.test(key) ? '头部神经光元'
      : /Chassis(Component|Blueprint)$/.test(key) ? '机体'
      : /Systems(Component|Blueprint)$/.test(key) ? '系统'
      : blueprintKey === key ? '总蓝图'
      : /Component$/.test(key) ? tailName(key)
      : looksLikePart ? (zhOf(ref) || zhOf(c) || nameEn)   // 非标准部件用真名（Voidrig Casing → 虚空锐将 外壳）
      : '部件蓝图';
    recipe.set(key, { uniqueName: key, name: slotName || zhOf(c) || zhOf(ref) || nameEn, nameEn, need, blueprintKey });
  }
  return [...recipe.values()];
}

/** 反向索引：Prime 部件/蓝图路径 → 成品。部件名去掉 Prime 部件词根后与成品名对齐。 */
function buildReverseRecipes(index) {
  const map = new Map();
  for (const item of index?.list ?? []) {
    if (!/Prime/i.test(item.name || '') && !item.isPrime) continue;
    map.set(item.uniqueName, item);
  }
  if (!map.size) return map;
  const reverse = new Map();
  // 部件条目按 uniqueName 拆解："WarframeRecipes/ExcaliburPrimeSystemsBlueprint"
  // → 成品内部名 ExcaliburPrime + 槽位 Systems。
  const slots = ['Systems', 'Chassis', 'Helmet', 'Barrel', 'Receiver', 'Stock', 'Blade', 'Blades', 'Handle', 'Head', 'UpperLimb', 'LowerLimb', 'String', 'Grip', 'Pouch', 'Ornament', 'Link', 'Band', 'Shell', 'Hilt', 'Carapace', 'Wings', 'Harness'];
  for (const [key, part] of index?.byName?.entries() ?? []) {
    if (!key.startsWith('/Lotus/Types/Recipes/') || !/(Component|Blueprint)$/.test(key)) continue;
    const m = /\/(\w+?)(Prime)?(Systems|Chassis|Helmet|Barrel|Receiver|Stock|Blades|Blade|Handle|Head|UpperLimb|LowerLimb|String|Grip|Pouch|Ornament|Link|Band|Shell|Hilt|Carapace|Wings|Harness)(?:Component|Blueprint)$/.exec(key);
    if (!m) continue;
    const internal = m[1], product = map.get('/Lotus/Powersuits/'.concat(internal, '/', internal, 'Prime')) || [...map.values()].find(x => x.uniqueName.endsWith('/' + internal + (m[2] || '')));
    if (product) {
      if (!reverse.has(product.uniqueName)) reverse.set(product.uniqueName, []);
      reverse.get(product.uniqueName).push({ uniqueName: key, name: part.name });
    }
  }
  return reverse;
}

// 图鉴的掉落快照已经是百分数，即使最高概率不足 1% 也不能再放大。
function collectionSpots(rows, limit = 3) {
  return [...(rows || [])].sort((a, b) => b.chance - a.chance).slice(0, limit).map((d) => ({
    location: d.location || '未知地点', missionType: d.missionType || '—', rotation: d.rotation || null,
    chance: num(d.chance, 0), rarity: d.rarity || null, name: d.name || null,
  }));
}

function collectionPart(part, count, relicIndex, dropIndex) {
  const { uniqueName, blueprintKey, need } = part;
  const craftedCount = uniqueName === blueprintKey ? 0 : count(uniqueName);
  const blueprintCount = blueprintKey ? count(blueprintKey) : 0;
  const have = craftedCount + blueprintCount;
  const relics = new Map();
  const drops = [];
  // 普通部件掉落表常登记 Component，Prime 遗物奖励则登记 Blueprint。
  const keys = blueprintKey && blueprintKey !== uniqueName ? [uniqueName, blueprintKey] : [uniqueName];
  for (const key of keys) {
    for (const r of relicIndex?.byReward?.get(key) || []) {
      relics.set(r.name, {
        name: r.name, era: r.era, vaulted: Boolean(r.vaulted),
        spots: collectionSpots(r.drops, 2), isBlueprint: key === blueprintKey,
      });
    }
    drops.push(...(dropIndex?.get(key) || []));
  }
  return {
    ...part, craftedCount, blueprintCount, have, owned: have >= need,
    missingCount: Math.max(0, need - have), auto: false,
    relics: [...relics.values()], drops: collectionSpots(drops),
  };
}

/** 收藏图鉴：XP 仅作历史；同一路径的手动数量（包括 0）替代自动库存。 */
export function buildCollection({ index, profile, inventoryM1 = [], inventoryManual = {}, relicIndex, sourceMapRaw, dropIndex, consumedSuits = [] }) {
  const history = new Map();
  // 官方 Helminth 吞噬记录（只来自库存接口的 consumedSuits，绝不由"已掌握但仓库没有"推断）
  const consumedSet = new Set((consumedSuits || []).map((s) => (typeof s === 'string' ? s : s?.uniqueName)).filter(Boolean));
  // 经验来源：DE profile（xpInfo/items）+ 官方库存（装备实例 XP、XPInfo 含已卖出但练过的）。两者取最大。
  for (const list of [profile?.items, profile?.xpInfo, inventoryM1]) {
    for (const e of list || []) if (e?.uniqueName && e.xp != null) history.set(e.uniqueName, Math.max(history.get(e.uniqueName) || 0, num(e.xp)));
  }
  const stock = new Map();
  for (const it of inventoryM1 || []) {
    if (!it?.uniqueName) continue;
    stock.set(it.uniqueName, Math.max(stock.get(it.uniqueName) || 0, Math.floor(num(it.count, 0))));
  }
  const count = (key) => inventoryManual?.[key]?.count != null ? countOf(inventoryManual, key) : stock.get(key) || 0;

  const reverse = buildReverseRecipes(index);
  const cats = new Map(COLLECTION_CATS.map(([k, label]) => [k, { key: k, label, entries: [] }]));

  for (const it of index?.list ?? []) {
    // 导出中 Helminth 能力集合归在 Warframe，但并非可收集的战甲。
    if (it.uniqueName === '/Lotus/Powersuits/PowersuitAbilities/Helminth') continue;
    const catKey = CAT_OF_SLOT[it.category];
    if (!catKey) continue;
    const bucket = cats.get(catKey);
    if (!bucket) continue;

    const parts = collectionRecipe(it, index, reverse, relicIndex).map((p) => collectionPart(p, count, relicIndex, dropIndex));
    const finishedCount = count(it.uniqueName);
    const setCount = parts.length ? Math.min(...parts.map((p) => Math.floor(p.have / p.need))) : 0;
    const name = zhOf(it) || it.name || tailName(it.uniqueName);
    const missing = parts.filter((p) => !p.owned);
    if (!parts.length && !finishedCount) {
      missing.push({ uniqueName: it.uniqueName, name, need: 1, have: 0, missingCount: 1, relics: [], drops: collectionSpots(dropIndex?.get(it.uniqueName)) });
    }
    const relics = parts.flatMap((p) => p.relics);
    const direct = sourceMapRaw?.get(it.uniqueName);
    const sources = direct?.length ? direct : parts.flatMap((p) => {
      const keys = new Set([p.uniqueName, p.blueprintKey].filter(Boolean));
      return [...keys].flatMap((key) => sourceMapRaw?.get(key) || []);
    });
    const kinds = new Set(sources.flatMap((s) => s.kinds?.length ? s.kinds : [s.kind]).filter(Boolean));
    bucket.entries.push({
      uniqueName: it.uniqueName, name, nameEn: it.name, category: it.category,
      icon: COLLECTION_ICON_BASE + iconFileSafe(it.uniqueName),
      // Proboscis Cernos 内部路径含 Prime，优先使用实物英文名。
      prime: Boolean(it.isPrime || (it.name ? /\bPrime\b/i.test(it.name) : /Prime/i.test(it.uniqueName))),
      state: finishedCount || setCount ? 'owned' : parts.some((p) => p.have > 0) ? 'partial' : 'missing',
      trained: history.has(it.uniqueName), xp: history.get(it.uniqueName) ?? null,
      devoured: consumedSet.has(it.uniqueName),
      // 已掌握 = 累计经验达到等级上限（30 或 40 级装备按 shared/formulas 判定；含已卖出但练满的）
      mastered: (() => {
        const xp = history.get(it.uniqueName);
        if (xp == null) return false;
        const d = describeItem(it, xp);
        return d.maxed;
      })(),
      count: finishedCount, finishedCount, setCount, parts, missing,
      partCount: parts.length || 1,
      haveParts: parts.length ? parts.length - missing.length : Number(finishedCount > 0),
      missingCount: missing.reduce((sum, p) => sum + p.missingCount, 0),
      farmable: missing.some((p) => p.drops.length || p.relics.some((r) => !r.vaulted)),
      buyableWithCredits: Boolean(it.creditsCost),
      creditsCost: Number.isFinite(Number(it.creditsCost)) ? Number(it.creditsCost) : null,
      vaulted: relics.length > 0 && relics.every((r) => r.vaulted),
      kinds: [...kinds],
    });
  }

  const order = ['partial', 'owned', 'missing'];
  for (const bucket of cats.values()) {
    bucket.entries.sort((a, b) => {
      if (a.state !== b.state) return order.indexOf(a.state) - order.indexOf(b.state);
      if (a.state !== 'owned' && a.missingCount !== b.missingCount) return a.missingCount - b.missingCount;
      if (a.vaulted !== b.vaulted) return a.vaulted ? 1 : -1;
      return a.name.localeCompare(b.name, 'zh-Hans-CN');
    });
    bucket.ownedCount = bucket.entries.filter((e) => e.state === 'owned').length;
    bucket.partialCount = bucket.entries.filter((e) => e.state === 'partial').length;
    bucket.missingCount = bucket.entries.filter((e) => e.state === 'missing' && !e.vaulted).length;
    bucket.vaultedCount = bucket.entries.filter((e) => e.state === 'missing' && e.vaulted).length;
  }
  return COLLECTION_CATS.map(([k]) => cats.get(k));
}

function iconFileSafe(uniqueName) {
  return `${String(uniqueName).replace(/\//g, '_')}.png`;
}
/** 库存键 → 可显示的名字（物品 / 套装部件 / 遗物 / 未知键兜底） */
export function describeKey(index, relicIndex, key) {
  const k = String(key ?? '');
  if (k.startsWith('relic:')) {
    const name = k.slice('relic:'.length);
    const r = relicIndex?.byName?.get(name);
    return { key: k, kind: 'relic', name, nameEn: name, category: r ? `遗物 · ${r.era}` : '遗物' };
  }
  const it = index?.byName?.get(k);
  if (it) {
    return {
      key: k,
      kind: 'item',
      name: displayName(index, k, it.name),
      nameEn: it.name || tailName(k),
      category: categoryLabel(it.category),
    };
  }
  const c = index?.comps?.get(k);
  if (c) {
    return { key: k, kind: 'part', name: zhOf(c) || c.name || tailName(k), nameEn: c.name || tailName(k), category: '套装部件' };
  }
  return { key: k, kind: 'unknown', name: tailName(k), nameEn: tailName(k), category: '未知（索引里没有）' };
}

/* ---------------------------------- profile 结果判定 ---------------------------------- */

const GUIDE_CODES = {
  ACCOUNT_ID_MISSING: '服务端还没配置账号 ID：到「设置」填 account id 并保存。',
  ACCOUNT_ID_INVALID: 'account id 格式不对（应为 24 位十六进制）。',
  PLATFORM_INVALID: '平台不对：到「设置」重新选择平台。',
  PROFILE_NOT_FETCHED: '服务端还没取过 profile（冷启动不会自动请求 DE）：点「手动刷新 profile」。',
};

const SOFT_CODES = new Set(['PROFILE_COOLDOWN', 'PROFILE_UPSTREAM_BLOCKED', 'PROFILE_UPSTREAM_DISABLED', 'PROFILE_CACHE_STALE', 'PROFILE_UPSTREAM_FAILED']);

/**
 * 手动刷新 profile 的结果判定（纯函数）。
 * server 语义：400 ACCOUNT_ID_MISSING / ACCOUNT_ID_INVALID / PLATFORM_INVALID / PROFILE_NOT_FETCHED
 *   ⇒ 引导（不是报错）；200 + warning（冷却 / 403 退避 / 禁用 / 缓存过期）⇒ 提示 warning.message。
 * @param {{source:string, data:?object, error:?string, retryAfter?:number}} result
 * @returns {{kind:'ok'|'guide'|'warn', code:string, message:string, hasData:boolean}}
 */
export function profileOutcome(result) {
  const data = result?.data || null;
  const warn = data?.warning || null;
  const err = String(result?.error || '');
  const code = warn?.code
    || (/(ACCOUNT_ID_MISSING|ACCOUNT_ID_INVALID|PLATFORM_INVALID|PROFILE_NOT_FETCHED)/.exec(err)?.[1] ?? '');
  const hasData = Boolean(result?.source === 'api' && data && data.hasData);

  if (hasData) {
    return warn
      ? { kind: 'warn', code, message: warn.message || '服务端返回了降级说明', hasData }
      : { kind: 'ok', code: '', message: 'profile 已刷新。', hasData };
  }
  if (code && GUIDE_CODES[code]) {
    return { kind: 'guide', code, message: warn?.message || GUIDE_CODES[code], hasData };
  }
  if (code && SOFT_CODES.has(code)) {
    return { kind: 'warn', code, message: warn?.message || code, hasData };
  }
  return { kind: 'warn', code: code || 'ERROR', message: warn?.message || err || '未知错误', hasData };
}

/* ---------------------------------- 清单搜索 ---------------------------------- */

/** 清单页的搜索：物品 + 套装部件 + 遗物，统一成 { key, kind, name, nameEn, category } */
export function searchCatalog({ index, relicIndex, query, limit = 40 }) {
  const q = String(query ?? '').trim().toLowerCase();
  const hit = (...fields) => !q || fields.some((f) => String(f ?? '').toLowerCase().includes(q));
  const out = [];
  for (const it of index?.list ?? []) {
    const name = displayName(index, it.uniqueName, it.name);
    if (hit(name, it.name, it.uniqueName)) {
      out.push({ key: it.uniqueName, kind: 'item', name, nameEn: it.name, category: categoryLabel(it.category), masterable: Boolean(it.masterable) });
    }
  }
  for (const c of index?.comps?.values() ?? []) {
    const name = zhOf(c) || c.name || tailName(c.uniqueName);
    if (hit(name, c.name, c.uniqueName)) {
      out.push({ key: c.uniqueName, kind: 'part', name, nameEn: c.name, category: '套装部件', masterable: false });
    }
  }
  for (const r of relicIndex?.list ?? []) {
    if (hit(r.name, r.code, r.era)) {
      out.push({ key: `relic:${r.name}`, kind: 'relic', name: r.name, nameEn: r.name, category: `遗物 · ${r.era}`, masterable: false });
    }
  }
  return out.slice(0, limit);
}

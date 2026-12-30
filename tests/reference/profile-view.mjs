// 契约参考实现（**仅测试用**，不参与生产）：profile payload → ProfileView。
// 依据 docs/ARCHITECTURE.md §3（数据模型）与 §4（主力判定 / 守护武器排除）。
//
// 重要：等级 / 经验 / Forma 的数学**一律调用 shared/formulas.mjs**（契约 §4 的唯一实现），
// 这里只做"映射与聚合"，不重复实现任何公式。
//
// 契约缺口（实现时必须做出选择，选择结果写进 golden，详见 tests/README.md 与给 lead 的报告）：
//   1. §3 未定义 `mains` 槽位的值类型 —— 这里用 { uniqueName, equipTime, xp, kills }。
//   2. §3 未说明快照里查不到的 uniqueName 怎么办 —— 这里跳过（并计数）。
//   3. §3 未说明非可水装备（masterable=false）是否进 items[] —— 这里不进。
//   4. §3 的 `formaHint` 与 formulas.describeItem 的 `forma` 不同名 —— 这里用 formaCount 的数值。
//   5. §4 只说"按 category 分槽"，但 mains 只有 4 个槽 —— Arch-Gun / Arch-Melee 无槽，这里排除。
//   6. §4 未定义 equipTime 相同或缺失时的次序 —— 这里 equipTime 相同按原数组顺序，缺失按 -Infinity。

import {
  capOf,
  formaCount,
  isMaxed,
  isSentinelWeapon,
  kFor,
  rankOf,
  xpToMax,
  xpToNextRank,
} from '../../shared/formulas.mjs';

/** §3 ProfileView.items[] 的字段（顺序即契约书写顺序） */
export const PROFILE_VIEW_ITEM_KEYS = [
  'uniqueName', 'name', 'category', 'xp', 'rank', 'cap', 'maxed', 'xpToMax', 'xpToNextRank', 'formaHint',
];

/** §3 ProfileView 的顶层字段 */
export const PROFILE_VIEW_KEYS = [
  'displayName', 'masteryRank', 'fetchedAt', 'stale', 'xpInfo', 'items', 'mains', 'totals',
];

/** §3 mains 的四个槽位 */
export const MAIN_SLOTS = ['warframe', 'primary', 'secondary', 'melee'];

/** category → 主力槽位；只有这四类能进 mains */
export const SLOT_BY_CATEGORY = {
  Warframe: 'warframe',
  Primary: 'primary',
  Secondary: 'secondary',
  Melee: 'melee',
};

/** 与 formulas 内部一致的数值清洗：非有限值 / 负数一律按 0 */
function toCount(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

/** 把各种形状的物品索引统一成 uniqueName → item 的查找函数 */
export function indexByUniqueName(index) {
  if (!index) return () => undefined;
  if (typeof index.get === 'function') return (uniqueName) => index.get(uniqueName);
  const list = Array.isArray(index) ? index : Array.isArray(index.items) ? index.items : null;
  if (list) {
    const map = new Map();
    for (const item of list) {
      if (item && typeof item.uniqueName === 'string') map.set(item.uniqueName, item);
    }
    return (uniqueName) => map.get(uniqueName);
  }
  return (uniqueName) => index[uniqueName];
}

/** profile 里的 Stats：lead 任务描述说在顶层；DE 实际 payload 可能在 Results[0] 内，两种都容忍 */
export function statsOf(profile) {
  return profile?.Stats ?? profile?.Results?.[0]?.Stats ?? null;
}

/** profile 里的 XPInfo：Results[0].LoadOutInventory.XPInfo[] */
export function xpInfoOf(profile) {
  const list = profile?.Results?.[0]?.LoadOutInventory?.XPInfo;
  return Array.isArray(list) ? list : [];
}

/**
 * 主力判定（§4）：Stats.Weapons[] 按 equipTime 降序，再按 category 分槽；
 * 守护武器（/Lotus/Types/Sentinels/SentinelWeapons/）不属于玩家，必须排除。
 */
export function pickMains(weapons, itemIndex) {
  const lookup = indexByUniqueName(itemIndex);
  const mains = {};
  if (!Array.isArray(weapons)) return { mains, excludedSentinel: 0, unknown: 0, noSlot: 0 };

  let excludedSentinel = 0;
  let unknown = 0;
  let noSlot = 0;

  const rows = [];
  weapons.forEach((weapon, index) => {
    const type = typeof weapon?.type === 'string' ? weapon.type : '';
    if (isSentinelWeapon(type)) {
      excludedSentinel += 1; // 守护武器不抢槽位
      return;
    }
    const def = lookup(type);
    if (!def) {
      unknown += 1;
      return;
    }
    const slot = SLOT_BY_CATEGORY[def.category];
    if (!slot) {
      noSlot += 1; // Arch-Gun / Arch-Melee 等没有主力槽
      return;
    }
    const equipTime = Number(weapon?.equipTime);
    rows.push({
      index,
      slot,
      type,
      equipTime: Number.isFinite(equipTime) ? equipTime : -Infinity,
      xp: toCount(weapon?.xp),
      kills: toCount(weapon?.kills),
    });
  });

  rows.sort((a, b) => (b.equipTime - a.equipTime) || (a.index - b.index));

  for (const row of rows) {
    if (row.slot in mains) continue;
    mains[row.slot] = {
      uniqueName: row.type,
      equipTime: row.equipTime === -Infinity ? null : row.equipTime,
      xp: row.xp,
      kills: row.kills,
    };
  }
  return { mains, excludedSentinel, unknown, noSlot };
}

/**
 * profile payload → ProfileView（§3）。
 * @param {object} profile DE profile payload（合成 fixture）
 * @param {object|Array|Map} itemIndex 物品索引
 * @param {{fetchedAt?:number, stale?:boolean, displayName?:string|null, masteryRank?:number|null}} opts
 */
export function buildProfileView(profile, itemIndex, opts = {}) {
  const lookup = indexByUniqueName(itemIndex);
  const xpInfo = xpInfoOf(profile).map((entry) => ({
    uniqueName: typeof entry?.ItemType === 'string' ? entry.ItemType : '',
    xp: toCount(entry?.XP),
  }));

  const items = [];
  let unknownItems = 0;
  let nonMasterable = 0;
  for (const entry of xpInfo) {
    const def = lookup(entry.uniqueName);
    if (!def) {
      unknownItems += 1;
      continue;
    }
    if (def.masterable === false) {
      nonMasterable += 1;
      continue;
    }
    const k = kFor(def);
    const cap = capOf(def);
    items.push({
      uniqueName: entry.uniqueName,
      name: def.name,
      category: def.category,
      xp: entry.xp,
      rank: rankOf(entry.xp, k, cap),
      cap,
      maxed: isMaxed(entry.xp, k, cap),
      xpToMax: xpToMax(entry.xp, k, cap),
      xpToNextRank: xpToNextRank(entry.xp, k, cap),
      formaHint: formaCount(entry.xp, k, cap),
    });
  }

  const { mains, excludedSentinel, unknown: unknownWeapons, noSlot } = pickMains(
    statsOf(profile)?.Weapons,
    itemIndex,
  );

  const totals = {
    totalXp: items.reduce((sum, item) => sum + item.xp, 0),
    maxedCount: items.filter((item) => item.maxed).length,
    unmasteredOwnedCount: items.filter((item) => !item.maxed).length,
  };

  const view = {
    // displayName 显式传 null 表示"不要昵称"；只有未传时才回落到 payload 里的 DisplayName
    displayName: 'displayName' in opts ? opts.displayName : (profile?.Results?.[0]?.DisplayName ?? null),
    masteryRank: opts.masteryRank ?? null,
    fetchedAt: opts.fetchedAt ?? 0,
    stale: opts.stale ?? false,
    xpInfo,
    items,
    mains,
    totals,
  };

  return { view, diagnostics: { unknownItems, nonMasterable, excludedSentinel, unknownWeapons, noSlot } };
}

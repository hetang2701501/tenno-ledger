// 唯一实现：等级 / 经验 / 段位相关公式。前后端、测试都 import 这个文件。
// 禁止在任何其他文件里重复实现这些计算。修改前必须同步 docs/ARCHITECTURE.md §4。

/** 战甲 / Archwing / 守护 / 宠物 每级亲和系数 */
export const K_WARFRAME = 1000;
/** 其余（主/副/近战/Arch 枪/Arch 近战/杂项）每级亲和系数 */
export const K_WEAPON = 500;

/** 默认等级上限。注意：约 52 件装备 maxLevelCap = 40，30 级 ≠ 满级 */
export const DEFAULT_CAP = 30;

const WARFRAME_LIKE = new Set(['Warframe', 'Archwing', 'Sentinel', 'Pets', 'Pet', 'Companion']);

/**
 * 该物品的亲和系数 K。
 * @param {{category?: string, xpK?: number}} item 数据快照里的物品对象
 */
export function kFor(item) {
  if (Number.isFinite(item?.xpK) && item.xpK > 0) return item.xpK;
  return WARFRAME_LIKE.has(item?.category) ? K_WARFRAME : K_WEAPON;
}

/** 等级上限，缺省 30 */
export function capOf(item) {
  const cap = Number(item?.maxLevelCap);
  return Number.isFinite(cap) && cap > 0 ? cap : DEFAULT_CAP;
}

/** 升到 n 级所需累计亲和 = K·n² */
export function xpForRank(n, k) {
  return k * n * n;
}

/** 满级所需累计亲和 */
export function xpForMax(k, cap) {
  return k * cap * cap;
}

/** 整数平方根（避免浮点误差） */
export function isqrt(n) {
  if (n < 0) return 0;
  let x = Math.floor(Math.sqrt(n));
  while ((x + 1) * (x + 1) <= n) x += 1;
  while (x * x > n) x -= 1;
  return x;
}

/** 当前等级 = min(isqrt(xp / K), cap) */
export function rankOf(xp, k, cap = DEFAULT_CAP) {
  const safeXp = Number.isFinite(xp) && xp > 0 ? Math.floor(xp) : 0;
  return Math.min(isqrt(Math.floor(safeXp / k)), cap);
}

/** 是否已满级（可水经验已榨干） */
export function isMaxed(xp, k, cap = DEFAULT_CAP) {
  return rankOf(xp, k, cap) >= cap;
}

/** 距离下一级还差多少亲和；已满级返回 0 */
export function xpToNextRank(xp, k, cap = DEFAULT_CAP) {
  const rank = rankOf(xp, k, cap);
  if (rank >= cap) return 0;
  return xpForRank(rank + 1, k) - Math.max(0, Math.floor(xp));
}

/** 距离满级还差多少亲和；已满级返回 0 */
export function xpToMax(xp, k, cap = DEFAULT_CAP) {
  const max = xpForMax(k, cap);
  const safeXp = Number.isFinite(xp) && xp > 0 ? Math.floor(xp) : 0;
  return Math.max(0, max - safeXp);
}

/**
 * 推断已 Forma 次数（profile 的 xp 是累计值，不会因 Forma 清零）。
 * xp == 满级值 ⇒ 0 次；xp 超过满级值 ⇒ ceil(xp/max) - 1
 */
export function formaCount(xp, k, cap = DEFAULT_CAP) {
  const max = xpForMax(k, cap);
  const safeXp = Number.isFinite(xp) && xp > 0 ? Math.floor(xp) : 0;
  if (safeXp <= max) return 0;
  return Math.max(0, Math.ceil(safeXp / max) - 1);
}

/** 满级后为段位贡献的经验。暂按 6·K（战甲 6000 / 武器 3000），需用真实数据校验 */
export function masteryXpFor(item) {
  return 6 * kFor(item);
}

/** 守护武器属于守护，不属于玩家——不能进"主力"槽位 */
export function isSentinelWeapon(uniqueName) {
  return typeof uniqueName === 'string' && uniqueName.includes('/Lotus/Types/Sentinels/SentinelWeapons/');
}

/**
 * 汇总一个物品的等级状态。
 * @returns {{rank:number, cap:number, k:number, maxed:boolean, xpToNextRank:number, xpToMax:number, forma:number}}
 */
export function describeItem(item, xp = 0) {
  const k = kFor(item);
  const cap = capOf(item);
  return {
    k,
    cap,
    rank: rankOf(xp, k, cap),
    maxed: isMaxed(xp, k, cap),
    xpToNextRank: xpToNextRank(xp, k, cap),
    xpToMax: xpToMax(xp, k, cap),
    forma: formaCount(xp, k, cap),
  };
}

/**
 * 段位进度：给定已满级物品列表与段位表，算当前段位与下一段位还差多少。
 * @param {Array<object>} maxedItems 已满级物品（快照对象）
 * @param {Array<{rank:number,totalXp:number}>} masteryTable 升序
 */
export function masteryProgress(maxedItems, masteryTable) {
  const total = maxedItems.reduce((sum, it) => sum + masteryXpFor(it), 0);
  const table = [...masteryTable].sort((a, b) => a.rank - b.rank);
  let current = table.length ? table[0] : { rank: 0, totalXp: 0 };
  let next = null;
  for (const row of table) {
    if (total >= row.totalXp) current = row;
    else { next = row; break; }
  }
  return {
    totalXp: total,
    rank: current.rank,
    nextRank: next ? next.rank : null,
    xpToNextRank: next ? next.totalXp - total : 0,
    maxedCount: maxedItems.length,
  };
}

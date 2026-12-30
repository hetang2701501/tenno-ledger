// 拥有状态（唯一真源）：从收藏条目推断"已掌握 / 持有 / 吞噬 / 未收集"。
//
// 语义（docs/ARCHITECTURE.md §6.3）：
//   已掌握     = 累计经验达等级上限（buildCollection 已算好 e.mastered）
//   持有       = 成品数量 ≥ 1（finishedCount）或 部件齐套（setCount）—— "在库里能拿出来"，供 derived/today 用
//   成品       = finishedCount ≥ 1 —— 已铸好、能直接装备（收藏页「持有」签只看这个）
//   蓝图齐套   = setCount ≥ 1 —— 部件+蓝图齐了，待铸造（收藏页「蓝图」签）
//   两者独立：有 1 台成品 + 又攒了 10 套部件 ⇒ 成品 1、蓝图 10 同时成立
//   吞噬       = 官方 Helminth 记录里有（e.devoured，来自 InfestedFoundry.ConsumedSuits）—— 硬证据
//   未收集·掌握 = 已掌握 + 成品 0 + 不是吞噬（卖/消耗）
//   成品数量   = finishedCount（>1 时卡片角标 ×N）
//
// 之前这些判定散在 collection.mjs / derived.mjs / xp.mjs / today.mjs / shopping.mjs 各写一遍，
// 改一个字段要追五个文件。**所有调用点一律 import 这里，不要就地重算。**

/** 持有：成品 ≥ 1 或部件齐套（"在仓库里能拿出来"） */
export const isHeld = (e) => (e.finishedCount || 0) > 0 || (e.setCount || 0) > 0;

/** 成品：已铸好、能直接装备（不含待铸造的齐套部件） */
export const hasProduct = (e) => (e.finishedCount || 0) > 0;

/** 蓝图齐套：部件 + 蓝图齐了，可以去铸造（不含成品） */
export const hasKit = (e) => (e.setCount || 0) > 0;

/** 已掌握：满经验 */
export const isMastered = (e) => Boolean(e.mastered);

/** 吞噬：官方记录确认 */
export const isDevoured = (e) => Boolean(e.devoured);

/** 未收集·已掌握：练满了但仓库里没了，且不是吞噬 */
export const isCollected = (e) => isMastered(e) && !isHeld(e) && !isDevoured(e);

/** 成品数量（库存实例条数） */
export const productCount = (e) => e.finishedCount || 0;

/** 卡片右上角徽标（同一位置只放一个；优先级：吞噬 > 未收集 > ×N > 重生 > 入库） */
export function cornerBadge(e) {
  if (isDevoured(e)) return 'devoured';
  if (isCollected(e)) return 'collected';
  if (productCount(e) > 1) return 'count';
  if (e.offer) return 'resurgence';
  if (e.vaulted) return 'vaulted';
  return null;
}

/** 状态机：一个条目处于哪种拥有状态（给筛选签/统计用） */
export function ownershipKind(e) {
  if (isDevoured(e)) return 'devoured';
  if (isCollected(e)) return 'collected';
  if (isHeld(e)) return isMastered(e) ? 'held-mastered' : 'held';
  return isMastered(e) ? 'mastered-only' : 'none';
}

/** 批量统计（分类标签 / 总览用） */
export function summarizeOwnership(entries) {
  const s = { held: 0, set: 0, mastered: 0, devoured: 0, collected: 0, multi: 0, partial: 0, total: entries.length };
  for (const e of entries) {
    if (isHeld(e)) s.held++;
    if ((e.setCount || 0) > 0) s.set++;
    if (isMastered(e)) s.mastered++;
    if (isDevoured(e)) s.devoured++;
    if (isCollected(e)) s.collected++;
    if (productCount(e) > 1) s.multi++;
    if (e.state === 'partial') s.partial++;
  }
  return s;
}

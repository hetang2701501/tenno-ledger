// 派生计算（纯函数）：从 state 的原始数据算出所有视图共用的结构。
// 从 app.mjs 的 derived() 抽出；app 层只负责缓存与传参，不在这里碰 DOM / state / ctx。
import * as M from './model.mjs';

/**
 * @param {{items:object[], ducats?:object[], resurgence?:object[]|null, rotation?:object|null,
 *          relics:object[], profile:object|null, mastery:object[], settings:object, sources:object[],
 *          stock?:object|null, inventory:object, drops:object[], now:number, _M?:any}} input   （_M 覆盖注入，测试用）
 */
export function computeDerived({ items, ducats = [], resurgence = null, rotation = null, relics = [], profile = null, mastery: masteryTable = [],
  settings, sources = [], stock = null, inventory = {}, drops = [], now = Date.now(), _M = M }) {
  const index = _M.buildIndex(items);
  for (const part of ducats) if (!index.byName.has(part.key)) {
    index.byName.set(part.key, { uniqueName: part.key, name: part.en, nameZh: part.name, category: 'Component' });
  }
  // 重生来源：实时接口 > 本地轮换快照（web/rotation.json）。两者都是 42 天窗口的长周期数据，
  // fissures 整体 stale 不影响它的有效性，只要 from/until 覆盖现在就能用。
  const current = resurgence;
  const offers = new Map((Array.isArray(current) && current.length ? current : rotation?.offers || [])
    .filter((o) => o.from <= now && o.until > now).map((o) => [o.uniqueName, o]));
  const relicIndex = _M.buildRelicIndex(relics.map((r) => ({ ...r, offer: offers.get(r.uniqueName) })));
  const rotationInfo = Array.isArray(current) && current.length ? '世界状态' : offers.size ? '轮换快照' : '轮换未确认';
  const mastery = _M.masterySummary({ index, profile, masteryTable });
  const rank = _M.effectiveRank({ profile, mastery });
  const plan = _M.xpPlan({ index, profile, settings, sources, relicIndex, masteryRank: rank });
  const mains = _M.mainsView({ index, profile });
  const collection = _M.buildCollection({
    // 直接喂库存条目（含 xp / instance / trainedOnly），不要从 baseCounts 反向构造——
    // baseCounts 只有 count，会丢 xp ⇒ 已掌握判定失效、成套/持有统计失真。
    index, profile, inventoryM1: stock?.items || [], inventoryManual: inventory,
    consumedSuits: stock?.consumedSuits || [],
    relicIndex, sourceMapRaw: _M.buildSourceMap(sources), dropIndex: _M.buildDropIndex(drops),
  });
  for (const bucket of collection) for (const entry of bucket.entries) {
    entry.offer = offers.get(entry.uniqueName);
    for (const part of entry.parts) for (const relic of part.relics) {
      relic.offer = relicIndex.byName.get(relic.name)?.offer;
    }
  }
  return { index, relicIndex, mastery, plan, mains, rank, collection, rotationInfo };
}

/** 带缓存的派生器：version 变了才重算。app 层用这个。 */
export function createDerived(getInput) {
  let cache = { version: -1, value: null };
  return {
    get(version) {
      if (cache.version === version) return cache.value;
      cache = { version, value: computeDerived(getInput()) };
      return cache.value;
    },
    invalidate() { cache = { version: -1, value: null }; },
  };
}

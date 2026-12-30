// 只投影库存字段。不遍历未知对象，也不在错误信息中回显输入。
export const MAX_STOCK_BYTES = 2 * 1024 * 1024;

function field(row, keys, fallback) {
  for (const key of keys) if (Object.hasOwn(row, key)) return row[key];
  return fallback;
}

function integer(value, label) {
  if (typeof value === 'string' && /^\d+$/.test(value)) value = Number(value);
  if (!Number.isSafeInteger(value) || value < 0 || value > 0xffffffff) {
    throw new Error(`${label}应为 0 到 4294967295 之间的整数。`);
  }
  return value;
}

function entry(row, i, queue) {
  const label = `${queue ? '铸造' : '物品'}第 ${i + 1} 条：`;
  if (!row || typeof row !== 'object' || Array.isArray(row)) throw new Error(`${label}需要对象。`);
  const uniqueName = field(row, ['uniqueName', 'UniqueName', 'ItemType', 'itemType', 'item', 'type']);
  if (typeof uniqueName !== 'string' || uniqueName.length > 512 || !/^\/Lotus\/(?:[\w.-]+\/)*[\w.-]+$/.test(uniqueName) || /\/\.{1,2}(\/|$)/.test(uniqueName)) {
    throw new Error(`${label}需要 /Lotus/ 开头的物品标识（uniqueName 或 ItemType）。`);
  }
  if (queue) {
    const sec = field(row, ['remainingSec', 'RemainingSec', 'remaining', 'secondsLeft'], null);
    return { uniqueName, remainingSec: sec === null ? null : integer(sec, `${label}剩余秒数`) };
  }
  return {
    uniqueName,
    count: integer(field(row, ['count', 'ItemCount', 'itemCount', 'Count', 'quantity'], 1), `${label}数量`),
    xp: integer(field(row, ['xp', 'XP', 'Xp', 'ItemXP'], 0), `${label}经验`),
  };
}

function timestamp(value) {
  if (value == null) return null; // 缺失采集时间不代表刚刚采集，不能直接进入兑换建议。
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) {
    value = value < 1e11 ? value * 1000 : value;
  } else if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\d(?:T[\d:.+Z-]+)?$/.test(value)) {
    throw new Error('快照时间应为 ISO 日期或时间戳。');
  }
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) throw new Error('快照时间无效。');
  return date.toISOString();
}

export function normalizeStock(value) {
  const raw = Array.isArray(value) ? { items: value } : value;
  if (!raw || typeof raw !== 'object') throw new Error('请提供库存对象或物品数组。');
  // 兼容已有导出把蓝图和材料分开的情况。只读取明确的库存分区，不能把 XPInfo 当作持有清单。
  const buckets = ['Recipes','MiscItems','RawUpgrades','Suits','LongGuns','Pistols','Melee','Sentinels','SentinelWeapons'];
  const nested = field(raw,['Inventory','inventory']);
  const sources = nested && typeof nested === 'object' && !Array.isArray(nested) ? [raw,nested] : [raw];
  const foundry = field(raw, ['foundry','Foundry']) ?? field(sources.at(-1),['foundry','Foundry'],[]);
  if (!Array.isArray(foundry)) throw new Error('foundry 必须是数组。');
  // 总表与分区可同时存在。总表优先；同一层内的重复行仍按实例计数，不把不同视图重复相加。
  const items = [], seen = new Set();
  const allRows = new Map();   // uniqueName → 原始行（用于透传 instance / trainedOnly）
  let scanned = foundry.length;
  for (const grouped of [false,true]) for (const source of sources) {
    const fields = grouped ? buckets : ['items'];
    const added = new Set();
    for (const key of fields) {
      const list = field(source, grouped ? [key,key[0].toLowerCase()+key.slice(1)] : ['items','Items'], []);
      if (!Array.isArray(list)) throw new Error(`${key} 分区必须是数组。`);
      scanned += list.length;
      if (scanned > 20000) throw new Error('单次最多导入 20,000 条记录。');
      for (const [i,row] of list.entries()) {
        const item=entry(row,scanned-list.length+i,false);
        if (row && typeof row === 'object' && (row.instance || row.trainedOnly)) allRows.set(item.uniqueName, row);
        if (seen.has(item.uniqueName)) continue;
        items.push(item); added.add(item.uniqueName);
      }
    }
    for (const key of added) seen.add(key);
  }
  if (!items.length && !foundry.length) throw new Error('没有可导入的物品或铸造记录。');
  // 透传判定字段（不改变形状，只保留）：instance / trainedOnly 标记，以及官方 Helminth 吞噬记录。
  // 之前归一化会丢掉它们 ⇒ 导入后"已掌握/吞噬/持有"判定全部失效。
  const tagged = items.map((it) => {
    const src = allRows.get(it.uniqueName);
    const out = { ...it };
    if (src?.instance) out.instance = true;
    if (src?.trainedOnly) out.trainedOnly = true;
    return out;
  });
  const consumedSuits = Array.isArray(raw.consumedSuits) ? raw.consumedSuits.filter((u) => typeof u === 'string' && u.startsWith('/Lotus/')) : [];
  return { items: tagged, foundry: foundry.map((row, i) => entry(row, i, true)), capturedAt: timestamp(raw.capturedAt ?? sources.at(-1).capturedAt), ...(consumedSuits.length ? { consumedSuits } : {}) };
}

export function parseStock(text) {
  if (typeof text !== 'string' || !text.trim()) throw new Error('请先选择文件或粘贴 JSON。');
  if (text.length > MAX_STOCK_BYTES || new TextEncoder().encode(text).length > MAX_STOCK_BYTES) throw new Error('库存 JSON 不能超过 2 MiB。');
  let value;
  try { value = JSON.parse(text.trim()); }
  catch { throw new Error('JSON 格式错误，请检查引号、逗号和括号。'); }
  return normalizeStock(value);
}

/**
 * 库存来源选择（纯函数）。
 * 优先级（2026-12-30 修订）：**官方采集快照 > AlecaFrame 本机缓存 > 导入快照**。
 * 之前导入最高：用户只要存过一份 tl_stock（哪怕一条），官方采集的 1479 条就被整个盖掉 ⇒
 * 全部分类显示 0/xxx（"我没有任何物品"事故）。导入现在只在没有任何采集/同步数据时兜底。
 * 返回选中的库存、来源标签、按 uniqueName 聚合的数量表（含遗物别名）。
 * @param {{official?:object|null, importedStock?:object|null, aleca?:object|null, ignoreSnapshot?:boolean,
 *          serverSnapshot?:object|null, relics?:object[], mode?:string, overrides?:number, syncIssue?:string}} input
 *   official 与 serverSnapshot 同义（都指 /api/inventory 的返回），任一非空即视为有官方数据。
 */
export function selectStock({ importedStock = null, aleca = null, ignoreSnapshot = false, serverSnapshot = null, official = null, relics = [], mode = 'auto', overrides = 0, syncIssue = '' }) {
  const local = (official?.available && Array.isArray(official.items)) ? official
    : (serverSnapshot?.available && Array.isArray(serverSnapshot.items)) ? serverSnapshot : null;
  const alecaLive = aleca?.available && !ignoreSnapshot;
  const stock = local || (alecaLive
    ? { items: aleca.items, foundry: aleca.foundry, capturedAt: aleca.capturedAt }
    : importedStock);
  const source = local ? '官方库存' : alecaLive ? 'AlecaFrame 同步' : importedStock ? '导入快照' : null;
  const at = Date.parse(stock?.capturedAt);
  let info = mode === 'mock' ? '示例模式' : stock
    ? source + ' · ' + stock.items.length + ' 条' + (Number.isFinite(at) ? ' · ' + new Date(at).toLocaleString('zh-CN', { hour12: false }) : '')
    : '未接入库存 · 可在库存页导入或手动标记';
  if (mode !== 'mock' && !local && !ignoreSnapshot) {
    if (syncIssue) info += ' · ' + syncIssue;
    else if (importedStock) info += ' · 导入快照（点「采集库存」用官方数据覆盖）';
  }
  if (overrides) info += ' · 手动校对 ' + overrides + ' 项';
  // 数量表：物品按 uniqueName 求和；遗物把各精炼档的路径都归到 relic:<name>
  const baseCounts = new Map();
  for (const it of stock?.items || []) baseCounts.set(it.uniqueName, (baseCounts.get(it.uniqueName) || 0) + it.count);
  for (const r of relics || []) {
    const keys = new Set([r.uniqueName, ...Object.values(r.uniqueNames || {})].filter(Boolean));
    const count = [...keys].reduce((n, k) => n + (baseCounts.get(k) || 0), 0);
    if (count) baseCounts.set('relic:' + r.name, count);
  }
  return { stock, source, info, baseCounts, serverSnapshot: local };
}

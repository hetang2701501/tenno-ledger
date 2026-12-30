// 数据快照校验（零依赖）。双用途：
//   1) CLI：node tools/validate-data.mjs [dataDir]   —— 退出码 0=全绿 / 1=有失败
//   2) 模块：import { validateAll } from './validate-data.mjs'
//
// 契约依据：docs/ARCHITECTURE.md §3。
// 已知数据现实（不要把这两条写成失败）：
//   - relic drops 的 missionType / rotation 允许为 null（活动 / Faceoff / 突袭类来源没有任务类型）
//   - vaulted ⇔ drops 为空（当前掉落表无活跃来源）

import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const ERAS = new Set(['Lith', 'Meso', 'Neo', 'Axi', 'Requiem', 'Vanguard']);
const SOURCE_KINDS = new Set([
  'credits', 'plat', 'trade', 'relic', 'lich', 'sister', 'coda', 'baro',
  'dojo', 'quest', 'boss', 'arbitration', 'syndicate', 'event',
]);

function readJson(dataDir, name) {
  const p = join(dataDir, name);
  if (!existsSync(p)) return { err: `缺少文件 ${name}` };
  try {
    const text = readFileSync(p, 'utf8').replace(/^\uFEFF/, '');
    return { data: JSON.parse(text) };
  } catch (e) {
    return { err: `${name} 不是合法 JSON：${e.message}` };
  }
}

const isStr = (v) => typeof v === 'string' && v.length > 0;
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

/**
 * @param {string} dataDir 默认 'data'
 * @returns {{ ok: boolean, fails: string[], warns: string[], stats: Record<string, number> }}
 */
export function validateAll(dataDir = 'data') {
  const fails = [];
  const warns = [];
  const stats = {};
  const F = (msg) => fails.push(msg);
  const W = (msg) => warns.push(msg);

  // ---------- manifest ----------
  const man = readJson(dataDir, 'manifest.json');
  if (man.err) F(man.err);
  const manifest = man.data ?? {};
  stats.generatedAt = isStr(manifest.generatedAt) ? 1 : 0;
  if (!isStr(manifest.version)) F('manifest.version 必须是非空字符串');
  if (manifest.degraded === true) W('manifest.degraded=true：本次快照是降级产出（部分来源失败）');

  // ---------- items ----------
  const it = readJson(dataDir, 'items.json');
  if (it.err) F(it.err);
  const items = Array.isArray(it.data) ? it.data : [];
  stats.items = items.length;
  const seenNames = new Set();
  let masterable = 0;
  let cap40 = 0;
  let noCategory = 0;
  for (const i of items) {
    if (!isStr(i.uniqueName)) { F(`item 缺 uniqueName：${JSON.stringify(i).slice(0, 80)}`); continue; }
    if (seenNames.has(i.uniqueName)) F(`item uniqueName 重复：${i.uniqueName}`);
    seenNames.add(i.uniqueName);
    if (!isStr(i.name)) W(`item 名字缺失：${i.uniqueName}`);
    if (i.masterable) {
      masterable += 1;
      if (!isStr(i.category)) { noCategory += 1; F(`masterable 物品缺 category：${i.uniqueName}`); }
      if (i.maxLevelCap === 40) cap40 += 1;
      else if (i.maxLevelCap != null && i.maxLevelCap !== 30) W(`异常 maxLevelCap=${i.maxLevelCap}：${i.uniqueName}`);
    }
  }
  stats.masterable = masterable;
  stats.cap40 = cap40;
  if (masterable < 800) F(`masterable 物品只有 ${masterable} 件（契约要求 ≥ 800）`);
  if (cap40 === 0) F('没有任何 maxLevelCap=40 的物品（30 级≠满级这条数据链断了）');

  // ---------- relics ----------
  const rl = readJson(dataDir, 'relics.json');
  if (rl.err) F(rl.err);
  const relics = Array.isArray(rl.data) ? rl.data : [];
  stats.relics = relics.length;
  let vaulted = 0;
  let dropRows = 0;
  let nullMissionType = 0;
  let vaultedMismatch = 0;
  for (const r of relics) {
    if (!isStr(r.name)) { F(`relic 缺 name：${JSON.stringify(r).slice(0, 80)}`); continue; }
    if (!ERAS.has(r.era)) F(`relic ${r.name} 的 era 非法：${r.era}`);
    const drops = Array.isArray(r.drops) ? r.drops : [];
    for (const d of drops) {
      dropRows += 1;
      if (!isStr(d.location)) F(`relic ${r.name} 有一条 drop 缺 location`);
      if (!isNum(d.chance) || d.chance <= 0 || d.chance > 100) F(`relic ${r.name} 有一条 drop 的 chance 非法：${d.chance}`);
      if (!('missionType' in d)) F(`relic ${r.name} 的 drop 缺 missionType 键（可为 null，但键必须在）`);
      else if (d.missionType === null) nullMissionType += 1;
      if (!('rotation' in d)) F(`relic ${r.name} 的 drop 缺 rotation 键（可为 null，但键必须在）`);
    }
    const shouldBeVaulted = drops.length === 0;
    if (Boolean(r.vaulted) !== shouldBeVaulted) vaultedMismatch += 1;
    if (r.vaulted) vaulted += 1;
  }
  stats.relicDropRows = dropRows;
  stats.vaulted = vaulted;
  stats.nullMissionTypeDrops = nullMissionType;
  if (vaultedMismatch > 0) F(`有 ${vaultedMismatch} 件遗物的 vaulted 与「drops 是否为空」不一致`);
  if (vaulted === 0) W('没有任何入库遗物（vaulted 全 false）——掉落表可能没接上');
  if (vaulted === relics.length) W('所有遗物都入库了——掉落表大概率没接上');

  // ---------- drops（物品级掉落） ----------
  const dp = readJson(dataDir, 'drops.json');
  if (dp.err) F(dp.err);
  const drops = Array.isArray(dp.data) ? dp.data : [];
  stats.drops = drops.length;
  for (const d of drops.slice(0, 5000)) {
    if (!isStr(d.uniqueName) && !isStr(d.name)) F(`drops 有一条既无 uniqueName 也无 name：${JSON.stringify(d).slice(0, 80)}`);
    if (!isStr(d.location)) F(`drops 有一条缺 location：${JSON.stringify(d).slice(0, 80)}`);
  }

  // ---------- sources ----------
  const sc = readJson(dataDir, 'sources.json');
  if (sc.err) F(sc.err);
  const sources = Array.isArray(sc.data) ? sc.data : [];
  stats.sources = sources.length;
  const kindCount = {};
  for (const s of sources) {
    if (!isStr(s.uniqueName)) { F('sources 有一条缺 uniqueName'); continue; }
    if (!SOURCE_KINDS.has(s.kind)) { F(`sources ${s.uniqueName} 的 kind 非法：${s.kind}`); continue; }
    kindCount[s.kind] = (kindCount[s.kind] || 0) + 1;
  }
  stats.sourceKinds = Object.keys(kindCount).length;
  if (!kindCount.credits) W('sources 里没有 credits（现金可买）类条目');
  if (!kindCount.lich || !kindCount.sister || !kindCount.coda) W('玄骸 / 姊妹 / Coda 来源条目偏少，特殊来源可能没补全');

  // ---------- mastery ----------
  const ma = readJson(dataDir, 'mastery.json');
  if (ma.err) F(ma.err);
  const mastery = Array.isArray(ma.data) ? ma.data : (ma.data?.rows ?? []);
  stats.mastery = mastery.length;
  let prev = -1;
  for (let k = 0; k < mastery.length; k++) {
    const row = mastery[k];
    if (!isNum(row.rank) || !isNum(row.totalXp)) { F(`mastery 第 ${k} 行缺 rank/totalXp`); continue; }
    if (row.rank !== k) F(`mastery 第 ${k} 行 rank=${row.rank}（应与下标一致、从 0 连续）`);
    if (row.totalXp <= prev) F(`mastery totalXp 不单调递增：rank ${row.rank} = ${row.totalXp}（上一行 ${prev}）`);
    prev = row.totalXp;
  }
  if (mastery.length && mastery[0].totalXp !== 0) F('mastery 第 0 行 totalXp 应为 0');

  // ---------- nodes ----------
  const nd = readJson(dataDir, 'nodes.json');
  if (nd.err) F(nd.err);
  const nodesRaw = nd.data;
  const nodes = Array.isArray(nodesRaw) ? nodesRaw : (nodesRaw?.nodes ?? Object.values(nodesRaw ?? {}));
  stats.nodes = nodes.length;
  const pref = { SolNode: 0, TauNode: 0, CrewBattleNode: 0, other: 0 };
  for (const n of nodes) {
    const id = n.id || n.uniqueName || '';
    if (id.startsWith('SolNode')) pref.SolNode += 1;
    else if (id.startsWith('TauNode')) pref.TauNode += 1;
    else if (id.startsWith('CrewBattleNode')) pref.CrewBattleNode += 1;
    else pref.other += 1;
    if (!isStr(n.name)) F(`node ${id} 缺 name`);
  }
  stats.nodePrefix = pref;
  if (pref.SolNode === 0) F('nodes.json 没有覆盖任何 SolNode（常规节点）');

  // ---------- manifest.counts 与实际对账 ----------
  const c = manifest.counts ?? {};
  for (const [key, actual] of [['items', items.length], ['relics', relics.length], ['drops', drops.length], ['sources', sources.length], ['masteryRows', mastery.length], ['nodes', nodes.length]]) {
    if (isNum(c[key]) && c[key] !== actual) F(`manifest.counts.${key}=${c[key]} 与实际 ${actual} 不符`);
  }
  if (isNum(c.masterableItems) && c.masterableItems !== masterable) F(`manifest.counts.masterableItems=${c.masterableItems} 与实际 ${masterable} 不符`);
  if (isNum(c.cap40Items) && c.cap40Items !== cap40) F(`manifest.counts.cap40Items=${c.cap40Items} 与实际 ${cap40} 不符`);

  return { ok: fails.length === 0, fails, warns, stats };
}

// ---------- CLI ----------
if (import.meta.url === `file://${process.argv[1].replace(/\\/g, '/')}` || process.argv[1]?.endsWith('validate-data.mjs')) {
  const dir = process.argv[2] || 'data';
  const result = validateAll(dir);
  console.log(`校验数据快照：${dir}/`);
  console.log(`  统计：${JSON.stringify(result.stats)}`);
  for (const w of result.warns) console.log(`  [警告] ${w}`);
  if (result.ok) {
    console.log(`结果：通过（0 失败，${result.warns.length} 警告）`);
  } else {
    for (const f of result.fails) console.log(`  [失败] ${f}`);
    console.log(`结果：${result.fails.length} 条失败，${result.warns.length} 条警告`);
    process.exit(1);
  }
}

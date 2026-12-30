// M1 文档式库存采集（只读）。
//
// 原理（2026-12-24 对 Warframe.x64 build 2026.12.16 实测）：
//   客户端在堆里持有账号文档的"文本序列化副本"（DE 键值格式，非 JSON）：
//     ItemId={ $oid=<24hex> }  ItemType=/Lotus/...  ItemCount=<n>  XP=<n>
//   定位方法：全域扫描字面量 "ItemCount="（只出现在库存文档中），按 1MB 间距聚类，
//   取最大簇 → 前后各留 pad → 整块读出 → 文本解析。
//   硬编码扫描键不需要内存偏移签名，游戏小更新通常不破坏；大改版时解析器会产出 0 条，
//   自动降级（契约行为）。
//
// 约束与 mem-read/hunt 相同：同一只读门禁、同一 native 管道、零网络、零游戏文件写入。
// 产物：collector/state/inventory.json（过 sanitize 白名单 + assertClean）。
//
// 用法：
//   node collector/docscan.mjs --enable-memory --i-accept-policy-risk [--pid 4140] [--dump-only]

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runNative, findProcesses, readGate, defaultStateDir, sanitizeInventory } from './mem-read.mjs';
import { assertClean } from './sanitize.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const INVENTORY_FILE = path.join(defaultStateDir(), 'inventory.json');
const STATUS_FILE = path.join(defaultStateDir(), 'm1-status.json');

/** 写 M1 状态文件（与 mem-read.mjs 同一格式：{updatedAt, ok, code, message}）。 */
function writeStatus(ok, code, message) {
  try {
    fs.mkdirSync(path.dirname(STATUS_FILE), { recursive: true });
    fs.writeFileSync(STATUS_FILE, JSON.stringify({ updatedAt: new Date().toISOString(), ok, code, message }, null, 2));
  } catch { /* 状态文件写失败不影响采集主流程 */ }
}

/* ---------------------------------- 纯函数（可测） ---------------------------------- */

const ITEM_PATH_RE = /^\/Lotus\/[A-Za-z0-9_\-./]+$/;

/**
 * 解析 DE 键值格式文本里的库存记录（按"下一条 ItemType="切分记录跨度）。
 * 记录形态（实测，blob-2mb / invdoc-1 快照验证）：
 *   ItemId={ $oid=<24hex> }  ItemType=/Lotus/...  [ItemCount=<n>]  [XP=<n>]
 *   - 堆叠物（资源/消耗品/Mod）：有 ItemCount，通常无 $oid
 *   - 实例（战甲/武器/守护/外观）：有 $oid，可有 XP= 累计经验，无 ItemCount
 *   - 区段引用（ShipFeatures 等）：只有 ItemType=，既无数量也无 oid ⇒ 丢弃
 * @returns {{items: Array, foundry: Array, raw: object}}
 */
export function parseDocInventory(text, { maxItems = 4000 } = {}) {
  const items = [];
  const seen = new Set();
  if (typeof text !== 'string' || text.length === 0) return { items, foundry: [], raw: { records: 0 } };

  // ── 格式 A：JSON 风格（2026-12-29 实测，客户端当前使用）──
  //    {"ItemCount":7,"LastAdded":{"$oid":"..."},"ItemType":"/Lotus/..."}
  //    {"ItemId":{"$oid":"..."},"ItemType":"/Lotus/...","XP":14798502,...}   ← 装备实例
  //    记录按 "ItemType" 出现位置切分；字段（ItemCount / XP / $oid）取本记录跨度内（到下一条 "ItemType" 之前）的值
  const jsonPositions = [...text.matchAll(/"ItemType"\s*:\s*"(\/Lotus\/[^"]+)"/g)];
  let jsonRecords = 0;
  for (let i = 0; i < jsonPositions.length; i++) {
    if (items.length >= maxItems) break;
    jsonRecords += 1;
    const uniqueName = jsonPositions[i][1];
    const spanStart = jsonPositions[i].index;
    // 跨度：前 200 字符（ItemId/$oid 常在 ItemType 之前）+ 到下一条 ItemType 之前
    const prevStart = i + 1 < jsonPositions.length ? jsonPositions[i + 1].index : Math.min(spanStart + 1500, text.length);
    const before = text.slice(Math.max(0, spanStart - 220), spanStart);
    const after = text.slice(spanStart, prevStart);
    const countM = after.match(/"ItemCount"\s*:\s*(\d+)/) || before.match(/"ItemCount"\s*:\s*(\d+)\s*,?\s*$/);
    const xpM = after.match(/"XP"\s*:\s*(\d+)/);
    const oidM = after.match(/"\$oid"\s*:\s*"([0-9a-f]{24})"/) || before.match(/"\$oid"\s*:\s*"([0-9a-f]{24})"\s*\}\s*,?\s*$/);
    const count = countM ? Number(countM[1]) : null;
    const xp = xpM ? Number(xpM[1]) : null;
    const oid = oidM ? oidM[1] : null;
    if (count === null && oid === null && xp === null) continue;
    const dedupe = oid ? `oid:${oid}` : `p:${uniqueName}:${count ?? ('xp' + (xp ?? ''))}`;
    if (seen.has(dedupe)) continue;
    seen.add(dedupe);
    items.push({ uniqueName, count: count === null ? 1 : count, xp, instance: oid !== null, oid, format: 'json' });
  }

  // ── 格式 B：键值风格（2026-12-24/27 实测，旧会话状态）──
  const positions = [...text.matchAll(/ItemType=(\/Lotus\/[A-Za-z0-9_\-./]+)/g)];
  let records = 0;
  for (let i = 0; i < positions.length; i++) {
    if (items.length >= maxItems) break;
    records += 1;
    const uniqueName = positions[i][1];
    const spanStart = positions[i].index;
    const spanEnd = i + 1 < positions.length ? positions[i + 1].index : Math.min(spanStart + 2000, text.length);
    // 记录分隔符 "}, {"（或跨行）切定本记录的有效跨度：字段都紧跟 ItemType 出现在分隔符之前；
    // 嵌套数组（Configs=[...]）一般在本记录需要的字段之后，切早只影响远端字段，核心四字段安全。
    const spanRaw = text.slice(spanStart, spanEnd);
    const sep = spanRaw.search(/\}\s*,\s*\{/);
    const span = sep >= 0 ? spanRaw.slice(0, sep) : spanRaw;
    // $oid 双向搜索：
    //   槽位式（LONG_GUN_SLOT={ Item={ ItemType → ItemId={$oid} → XP } }）：oid 在后
    //   数组式（ItemId={$oid} → ItemType）：oid 在前
    let oid = null;
    const fwd = span.match(/\$oid=([0-9a-f]{24})/);
    if (fwd) {
      oid = fwd[1];
    } else {
      const before = text.slice(Math.max(0, spanStart - 256), spanStart);
      const bwd = [...before.matchAll(/\$oid=([0-9a-f]{24})/g)];
      if (bwd.length) oid = bwd[bwd.length - 1][1];
    }
    const countMatch = span.match(/ItemCount=(\d+)/);
    const xpMatch = span.match(/\bXP=(\d+)/);
    const count = countMatch ? Number(countMatch[1]) : null;
    const xp = xpMatch ? Number(xpMatch[1]) : null;

    // 没有数量、oid、经验任一字段 ⇒ 区段引用（ShipFeatures 等），丢弃
    if (count === null && oid === null && xp === null) continue;

    const dedupe = oid ? `oid:${oid}` : `p:${uniqueName}:${count ?? ('xp' + (xp ?? ''))}`;
    if (seen.has(dedupe)) continue;
    seen.add(dedupe);
    items.push({
      uniqueName,
      count: count === null ? 1 : count,
      xp,
      instance: oid !== null,
      oid,
    });
  }

  // 铸造队列：PendingRecipes={ { ItemType=..., CompletionDate=... } }
  const foundry = [];
  const prIdx = text.indexOf('PendingRecipes');
  if (prIdx >= 0) {
    const seg = text.slice(prIdx, prIdx + 4096);
    for (const m of seg.matchAll(/ItemType=(\/Lotus\/[A-Za-z0-9_\-./]+)/g)) {
      const segAfter = seg.slice(m.index, m.index + 300);
      const ts = segAfter.match(/StartTime=(\d+)/);
      const cd = segAfter.match(/CompletionDate=(\d+)/);
      foundry.push({
        uniqueName: m[1],
        startedAt: ts ? Number(ts[1]) : null,
        completionDate: cd ? Number(cd[1]) : null,
      });
      if (foundry.length >= 32) break;
    }
  }

  return {
    items: items.filter((it) => ITEM_PATH_RE.test(it.uniqueName)),
    foundry,
    raw: { records: jsonRecords + records, jsonRecords, kvRecords: records, textBytes: text.length },
  };
}

/** 记录列表 → 契约 §2 的 /api/inventory 形状（归一化 + 排序 + 统计） */
export function toInventoryPayload(parsed, { capturedAt = new Date().toISOString() } = {}) {
  const items = parsed.items
    .filter((it) => it.count !== null || it.instance)
    .map((it) => ({
      uniqueName: it.uniqueName,
      count: it.count === null ? 1 : it.count,
      xp: it.xp ?? 0,
      instance: it.instance,
    }))
    .sort((a, b) => a.uniqueName.localeCompare(b.uniqueName));
  const foundry = parsed.foundry.map((f) => {
    const remainingSec = f.completionDate ? Math.max(0, Math.round((f.completionDate - Date.now()) / 1000)) : null;
    return { uniqueName: f.uniqueName, remainingSec };
  });
  return {
    capturedAt,
    source: 'm1-docscan',
    items,
    foundry,
    stats: {
      records: parsed.raw.records,
      stacked: items.filter((it) => it.count > 1).length,
      instances: items.filter((it) => it.instance).length,
    },
  };
}

/* ---------------------------------- 主流程 ---------------------------------- */

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      if (i + 1 < argv.length && !argv[i + 1].startsWith('--') && (a === '--pid' || a === '--pad' || a === '--cluster')) out[a.slice(2)] = argv[++i];
      else out[a.slice(2)] = true;
    }
  }
  return out;
}

async function main() {
  const argv = process.argv.slice(2);
  const args = parseArgs(argv);
  const stateDir = defaultStateDir();
  const gate = readGate(argv, process.env, stateDir);
  if (!gate.enabled) {
    process.stdout.write(`${JSON.stringify({ ok: false, code: 'GATE_CLOSED', gate })}\n`);
    return 2;
  }

  // 1) 定位进程
  let pid = Number(args.pid) || 0;
  if (!pid) {
    for (const name of ['Warframe.x64', 'Warframe']) {
      const found = await findProcesses(name, {});
      if (found.ok && found.processes.length > 0) { pid = found.processes[0].pid; break; }
    }
  }
  if (!pid) {
    process.stdout.write(`${JSON.stringify({ ok: false, code: 'GAME_NOT_RUNNING' })}\n`);
    return 3;
  }

  // 2) 多锚点全域扫描：不同会话状态下，账号文档的不同分区散落在堆的不同副本里。
  //    "ItemCount=" → 堆叠物区段；"ItemId={" → 实例区段；
  //    装备分区头（Suits=/LongGuns=/Pistols=/MeleeWeapons=/Sentinels=）→ 直接定位装备段。
  //    MaxMatches 4096：XP= 锚点全堆命中数千次，512 会截断装备段（Nidus Prime 丢失事故根因）。
  const SCAN_MATCH_LIMIT = Number(args['scan-limit']) || 16384;
  const anchorHex = [
    '4974656D436F756E743D',          // ItemCount=         （键值风格）
    '4974656D49643D7B',              // ItemId={           （键值风格）
    '53756974733D7B',                // Suits={
    '4C6F6E6747756E733D7B',          // LongGuns={
    '506973746F6C733D7B',            // Pistols={
    '4D656C6565576561706F6E733D7B',  // MeleeWeapons={
    '53656E74696E656C733D7B',        // Sentinels={
    '58503D',                        // XP=
    '224974656D54797065223A22',      // "ItemType":"       （JSON 风格，2026-12-29 实测客户端当前格式）
    '224974656D436F756E74223A',      // "ItemCount":       （JSON 风格）
  ];
  const addrs = [];
  let anyScanOk = false;
  const truncatedAnchors = [];
  for (const hex of anchorHex) {
    const s = await runNative('scan', {
      ProcessId: pid,
      PatternHex: hex,
      MaxMatches: SCAN_MATCH_LIMIT,
      ChunkSize: 2097152,
      MaxBytes: 8589934592,
    });
    if (!s.ok) continue;
    anyScanOk = true;
    if (s.truncated) truncatedAnchors.push(hex);
    addrs.push(...(s.matches || []).map(Number));
  }
  if (!anyScanOk) {
    process.stdout.write(`${JSON.stringify({ ok: false, code: 'SCAN_FAILED' })}\n`);
    return 3;
  }
  addrs.sort((a, b) => a - b);
  if (!addrs.length) {
    process.stdout.write(`${JSON.stringify({ ok: false, code: 'DOC_NOT_FOUND', message: '内存里没有库存文档锚点（游戏大改版或未登录完成）' })}\n`);
    return 3;
  }

  // 3) 聚类：DE 把账号文档按分区拆散在堆里（实测同账号存在资源档、实例档等多个 ~100KB 簇）。
  //    锚点类型多（8 种），命中混排后 1MB 间距会把每个锚点切成"单点簇"（XP= 杂音区 records=0）。
  //    ⇒ 用 8MB 间距聚合（账号文档簇的实际跨度 100KB-2MB，8MB 稳），并按簇内锚点数排序优先读大簇，
  //    解析后零记录的杂音簇直接丢弃不计入 MAX_CLUSTERS。
  const CLUSTER_GAP = Number(args['cluster-gap']) || 8 * 1048576;
  const spans = [];
  let cs = addrs[0], prev = addrs[0], csCount = 1;
  for (const a of addrs.slice(1)) {
    if (a - prev > CLUSTER_GAP) { spans.push([cs, prev, csCount]); cs = a; csCount = 0; }
    prev = a;
    csCount += 1;
  }
  spans.push([cs, prev, csCount]);
  // 不设簇数上限：账号文档的分区散在 20+ 个簇里（10-19MB 的大簇 + 十几个小簇），
  // 只读前 N 个会漏掉部件/蓝图区段。全部簇都读，但跳过解析后零记录的杂音簇。
  const MAX_CLUSTERS = Number(args['max-clusters']) || 64;
  const merged = { items: [], foundry: [], raw: { records: 0, textBytes: 0 } };
  const seen = new Set();
  const clustersRead = [];
  const pad = Number(args.pad) || 32768;
  // 大簇优先（簇内锚点多的先读）
  const ordered = spans.sort((x, y) => y[2] - x[2]);
  let usedClusters = 0;
  for (const [s, e] of ordered) {
    if (usedClusters >= MAX_CLUSTERS) break;
    const start = Math.max(1, s - pad);
    const total = (e - s) + pad * 2;
    // 簇的实际跨度可达 10-19MB（JSON 文档 + 多份副本），按 1MB 块循环读到簇尾，
    // 不再受单次 4MB 读取上限截断（之前 Nidus Prime 所在的后半段被截掉）。
    const CHUNK = 1048576;
    const parts = [];
    let readFailed = false;
    for (let off = 0; off < total; off += CHUNK) {
      const rd = await runNative('read', { ProcessId: pid, Address: start + off, Size: Math.min(CHUNK, total - off) });
      if (!rd.ok) { readFailed = true; break; }
      parts.push(Buffer.from(String(rd.hex || ''), 'hex').toString('utf8'));
    }
    if (readFailed && !parts.length) {
      clustersRead.push({ start: `0x${s.toString(16).toUpperCase()}`, error: 'READ_FAILED' });
      continue;
    }
    const text = parts.join('');
    const parsed = parseDocInventory(text);
    // 零记录 = XP= 单独出现的杂音区，丢弃且不占 MAX_CLUSTERS 配额
    if (parsed.raw.records === 0) {
      clustersRead.push({ start: `0x${s.toString(16).toUpperCase()}`, end: `0x${e.toString(16).toUpperCase()}`, textBytes: parsed.raw.textBytes, records: 0, noise: true });
      continue;
    }
    usedClusters += 1;
    clustersRead.push({ start: `0x${s.toString(16).toUpperCase()}`, end: `0x${e.toString(16).toUpperCase()}`, textBytes: parsed.raw.textBytes, records: parsed.raw.records });
    merged.raw.records += parsed.raw.records;
    merged.raw.textBytes += parsed.raw.textBytes;
    for (const it of parsed.items) {
      const key = it.oid ? `oid:${it.oid}` : `p:${it.uniqueName}`;
      if (seen.has(key)) continue;
      seen.add(key);
      merged.items.push(it);
    }
    for (const f of parsed.foundry) {
      if (!merged.foundry.some((x) => x.uniqueName === f.uniqueName)) merged.foundry.push(f);
    }
  }
  const parsed = merged;
  const clustersReadInfo = clustersRead;

  // 累积合并：账号文档按会话状态懒加载，单次采集只能拿到部分区段。
  // 与已有 inventory.json 合并（并集；堆叠数量取大；实例按 oid 保留），多次采集逐步逼近完整库存。
  // --reset（网页采集按钮默认）：跳过历史合并——新扫描就是最新事实，卖出/吞噬的物品随旧快照一起作废。
  // 注意：同一部件在不同文档副本里可能一次带 oid、一次不带（记录形态不同），先按 uniqueName 归并。
  let carried = 0;
  if (!args.reset) {
    try {
      const prev = JSON.parse(fs.readFileSync(INVENTORY_FILE, 'utf8'));
      const prevItems = Array.isArray(prev?.items) ? prev.items : [];
      // 第一步：merged 内部按 uniqueName 归并（同路径一条；xp/instance/count 取有效值）
      const byName = new Map();
      for (const it of merged.items) {
        const cur = byName.get(it.uniqueName);
        if (!cur) { byName.set(it.uniqueName, { ...it }); continue; }
        if (it.xp != null && (cur.xp == null || Number(it.xp) > Number(cur.xp))) cur.xp = it.xp;
        if (it.oid && !cur.oid) cur.oid = it.oid;
        if (it.instance) cur.instance = true;
        if (Number(it.count) > Number(cur.count)) cur.count = Number(it.count);
      }
      // 第二步：并入历史（同样按 uniqueName 归并，数量取大）
      for (const p of prevItems) {
        if (!p?.uniqueName) continue;
        const cur = byName.get(p.uniqueName);
        if (!cur) {
          byName.set(p.uniqueName, { uniqueName: p.uniqueName, count: p.count ?? 1, xp: p.xp ?? null, instance: Boolean(p.instance), oid: p.oid ?? null });
          carried += 1;
          continue;
        }
        if (p.xp != null && Number(p.xp) > Number(cur.xp ?? 0)) cur.xp = p.xp;
        if (p.oid && !cur.oid) cur.oid = p.oid;
        if (p.instance) cur.instance = true;
        if (Number(p.count) > Number(cur.count)) cur.count = Number(p.count);
      }
      merged.items = [...byName.values()];
      // 铸造队列取并集
      for (const f of Array.isArray(prev?.foundry) ? prev.foundry : []) {
        if (f?.uniqueName && !merged.foundry.some((x) => x.uniqueName === f.uniqueName)) merged.foundry.push(f);
      }
    } catch { /* 首次采集没有历史文件，正常 */ }
  }
  writeStatus(true, 'OK', `docscan 采集成功：本次 ${clustersReadInfo.length} 簇${truncatedAnchors.length ? `（${truncatedAnchors.length} 个锚点扫描截断）` : ''}，合并后 ${merged.items.length} 条${args.reset ? '（重置模式：不继承历史）' : `（继承历史 ${carried} 条）`}`);

  // 5) 解析已在逐簇完成；合并结果做契约形状 + 脱敏兜底
  const payload = toInventoryPayload(parsed);
  try { assertClean(payload); } catch (err) {
    process.stdout.write(`${JSON.stringify({ ok: false, code: 'SANITIZE_FAILED', message: String(err?.message ?? err) })}\n`);
    return 4;
  }

  // 6) 落盘（只进自己的 state 目录）
  payload.capturedAt = new Date().toISOString();
  fs.mkdirSync(path.dirname(INVENTORY_FILE), { recursive: true });
  fs.writeFileSync(INVENTORY_FILE, JSON.stringify({ ...payload, clusters: clustersReadInfo }, null, 2));
  if (args['dump-only']) {
    const dumpFile = path.join(defaultStateDir(), 'hunt', `invdoc-${Date.now()}.txt`);
    fs.writeFileSync(dumpFile, text ?? '');
    payload.dumpFile = dumpFile;
  }

  process.stdout.write(`${JSON.stringify({
    ok: true,
    pid,
    clusters: clustersReadInfo,
    savedTo: path.relative(process.cwd(), INVENTORY_FILE),
    items: payload.items.length,
    foundry: payload.foundry.length,
    stats: payload.stats,
  }, null, 2)}\n`);
  return payload.items.length > 0 ? 0 : 3;
}

const invokedDirectly =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (invokedDirectly) {
  main().then(
    (code) => { process.exitCode = code; },
    (err) => { process.stderr.write(`docscan 失败：${err?.message ?? err}\n`); process.exitCode = 2; },
  );
}

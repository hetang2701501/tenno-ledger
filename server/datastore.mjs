// data/ 快照读取层：容忍 data/ 不存在、文件缺失、JSON 损坏、格式与预期略有出入。
// data/ 由 data-eng 产出，可能晚于本服务上线；按 mtime 热加载，文件出现后无需重启。

import { stat } from 'node:fs/promises';
import path from 'node:path';
import { readJsonFile } from './fsjson.mjs';

/** 契约 §2 要求的快照文件 + 我们额外用到的两个（manifest / nodes）。 */
export const DATA_FILES = Object.freeze({
  items: 'items.json',
  relics: 'relics.json',
  drops: 'drops.json',
  sources: 'sources.json',
  mastery: 'mastery.json',
  manifest: 'manifest.json',
  nodes: 'nodes.json',
});

/** 缺失时返回的空形状（前端拿到同构数据，不会因为 undefined 崩）。 */
export const EMPTY_SHAPE = Object.freeze({
  items: [],
  relics: [],
  drops: [],
  sources: [],
  mastery: [],
  manifest: {},
  nodes: [],
});

/**
 * 宽容地取出数组：允许 [..] / {items:[..]} / {data:[..]} / {results:[..]}。
 * @param {any} raw
 * @param {string} [key]
 * @returns {any[]}
 */
export function asArray(raw, key) {
  if (Array.isArray(raw)) return raw;
  if (!raw || typeof raw !== 'object') return [];
  for (const k of [key, 'data', 'items', 'results', 'list', 'rows']) {
    if (k && Array.isArray(raw[k])) return raw[k];
  }
  return [];
}

/** 物品索引：uniqueName → Item。纯函数。 */
export function buildItemIndex(rawItems) {
  const index = new Map();
  for (const item of asArray(rawItems, 'items')) {
    if (!item || typeof item !== 'object') continue;
    const uniqueName = item.uniqueName ?? item.unique_name ?? item.id;
    if (typeof uniqueName !== 'string' || !uniqueName) continue;
    if (!index.has(uniqueName)) index.set(uniqueName, item);
  }
  return index;
}

const FACTION_LABELS = Object.freeze({
  FC_GRINEER: 'Grineer',
  FC_CORPUS: 'Corpus',
  FC_INFESTATION: 'Infested',
  FC_OROKIN: 'Orokin',
  FC_SENTIENT: 'Sentient',
  FC_TENNO: 'Tenno',
  FC_NARMER: 'Narmer',
  FC_MURMUR: 'Murmur',
  FC_ZARIMAN: 'Zariman',
  FC_INFESTED: 'Infested',
});

/** 阵营代号 → 可读名。未知就原样返回。 */
export function factionLabel(faction) {
  if (typeof faction !== 'string' || !faction) return null;
  return FACTION_LABELS[faction] ?? faction;
}

/**
 * 节点索引：nodeId（SolNode123 / TauNode155 / CrewBattleNode530 …）→ { name, systemName, missionType, enemy }。
 * 容忍多种形状：数组 [{uniqueName,name,…}] 或对象 { SolNode1: {name,…} }；
 * name 若是 /Lotus/Language/... 本地化键，优先用 loc 字典翻译，翻译不到就退化为键的最后一段。
 * 纯函数。
 * @param {any} rawNodes data/nodes.json 的内容
 * @param {Record<string,string>} [loc] 可选本地化字典
 */
export function buildNodeIndex(rawNodes, loc = null) {
  /** @type {Map<string,{name:string, systemName:string|null, missionType:string|null, enemy:string|null, unresolved:boolean, localized:boolean}>} */
  const index = new Map();
  const dict = loc && typeof loc === 'object' ? loc : null;

  // 返回 {text, localized}：localized=false 表示只是从本地化键里截了末段，不是真名字
  const translate = (value) => {
    if (typeof value !== 'string' || !value) return null;
    if (dict && typeof dict[value] === 'string' && dict[value]) return { text: dict[value], localized: true };
    if (value.startsWith('/Lotus/Language/')) {
      const tail = value.split('/').pop();
      return { text: tail || value, localized: false };
    }
    return { text: value, localized: true };
  };

  const put = (nodeId, entry) => {
    if (typeof nodeId !== 'string' || !nodeId) return;
    if (!entry || typeof entry !== 'object') return;
    const name = translate(entry.name ?? entry.nodeName ?? entry.displayName);
    if (!name) return;
    const systemRaw = entry.systemName ?? entry.system ?? entry.region ?? null;
    const enemyRaw = entry.enemy ?? entry.faction ?? null;
    const missionType = entry.missionType ?? entry.mission ?? null;
    const system = systemRaw ? translate(systemRaw) : null;
    index.set(nodeId, {
      name: name.text,
      systemName: system ? system.text : null,
      missionType: typeof missionType === 'string' ? missionType : null,
      enemy: typeof enemyRaw === 'string' ? factionLabel(enemyRaw) : null,
      unresolved: false,
      localized: name.localized && (system ? system.localized : true),
    });
  };

  if (Array.isArray(rawNodes)) {
    for (const entry of rawNodes) {
      if (!entry || typeof entry !== 'object') continue;
      put(entry.uniqueName ?? entry.nodeId ?? entry.id ?? entry.node, entry);
    }
  } else if (rawNodes && typeof rawNodes === 'object') {
    // 可能是 { nodes: [...] }，也可能是 { SolNode1: {...} }
    const inner = asArray(rawNodes, 'nodes');
    if (inner.length) {
      for (const entry of inner) {
        if (!entry || typeof entry !== 'object') continue;
        put(entry.uniqueName ?? entry.nodeId ?? entry.id ?? entry.node, entry);
      }
    } else {
      for (const [nodeId, entry] of Object.entries(rawNodes)) put(nodeId, entry);
    }
  }
  return index;
}

/**
 * 从 manifest 里猜某个文件的「版本号」。manifest 形状由 data-eng 定，这里尽量宽容。
 * @returns {string|number|null}
 */
export function versionFromManifest(manifest, name) {
  if (!manifest || typeof manifest !== 'object') return null;
  const files = manifest.files ?? manifest.fileVersions ?? manifest.versions ?? null;
  const pick = (obj) => {
    if (!obj || typeof obj !== 'object') return null;
    const entry = obj[name] ?? obj[`${name}.json`];
    if (entry == null) return null;
    if (typeof entry === 'string' || typeof entry === 'number') return entry;
    if (typeof entry === 'object') {
      for (const k of ['version', 'sha256', 'sha', 'hash', 'generatedAt', 'generated_at', 'mtime', 'updatedAt']) {
        const v = entry[k];
        if (typeof v === 'string' || typeof v === 'number') return v;
      }
    }
    return null;
  };
  return (
    pick(files) ??
    pick(manifest) ??
    (typeof manifest.version === 'string' || typeof manifest.version === 'number' ? manifest.version : null)
  );
}

/**
 * @param {{rootDir:string, logger?:{warn:Function,debug?:Function}}} opts
 */
export function createDataStore({ rootDir, logger = console }) {
  const dataDir = path.join(rootDir, 'data');
  /** @type {Map<string,{mtimeMs:number, size:number, result:any}>} */
  const memo = new Map();
  let itemIndexCache = null;
  let itemIndexStamp = null;
  let nodeIndexCache = null;
  let nodeIndexStamp = null;

  async function load(name) {
    const fileName = DATA_FILES[name];
    if (!fileName) {
      return { ok: false, missing: true, data: EMPTY_SHAPE[name] ?? null, version: null, mtimeMs: null, path: null, error: { code: 'DATA_UNKNOWN', message: `未知数据文件：${name}` } };
    }
    const filePath = path.join(dataDir, fileName);
    let st = null;
    try {
      st = await stat(filePath);
    } catch {
      memo.delete(name);
      return { ok: false, missing: true, data: EMPTY_SHAPE[name] ?? null, version: null, mtimeMs: null, path: filePath, error: { code: 'DATA_MISSING', message: `${fileName} 不存在（data/ 可能尚未生成）` } };
    }
    const stamp = `${st.mtimeMs}:${st.size}`;
    const hit = memo.get(name);
    if (hit && `${hit.mtimeMs}:${hit.size}` === stamp) return hit.result;

    let result;
    const parsed = await readJsonFile(filePath);
    if (parsed.ok) {
      result = { ok: true, missing: false, data: parsed.data, version: null, mtimeMs: st.mtimeMs, path: filePath, error: null };
    } else {
      logger.warn?.(`[data] ${fileName} 读取/解析失败：${parsed.error?.message || parsed.error}`);
      result = {
        ok: false,
        missing: false,
        data: EMPTY_SHAPE[name] ?? null,
        version: null,
        mtimeMs: st.mtimeMs,
        path: filePath,
        error: { code: 'DATA_BROKEN', message: parsed.error?.message || `${fileName} 不可读` },
      };
    }
    memo.set(name, { mtimeMs: st.mtimeMs, size: st.size, result });
    return result;
  }

  /** 某文件是否可用 + 版本号（给 /api/health 用）。 */
  async function describe(name) {
    const r = await load(name);
    return { ok: r.ok, missing: r.missing, version: r.version ?? (r.ok ? r.mtimeMs : null), mtimeMs: r.mtimeMs, error: r.error };
  }

  /** manifest 里若有版本号就优先用它，否则退回文件 mtime。 */
  async function version(name) {
    const r = await load(name);
    if (!r.ok) return null;
    if (name !== 'manifest') {
      const manifest = await load('manifest');
      const fromManifest = manifest.ok ? versionFromManifest(manifest.data, name) : null;
      if (fromManifest != null) return fromManifest;
    }
    return r.mtimeMs;
  }

  /** 物品索引（uniqueName → Item），按 items.json 的 mtime 失效重建。 */
  async function itemsIndex() {
    const r = await load('items');
    const stamp = `${r.mtimeMs}:${r.ok}`;
    if (!itemIndexCache || itemIndexStamp !== stamp) {
      itemIndexCache = buildItemIndex(r.ok ? r.data : null);
      itemIndexStamp = stamp;
    }
    return itemIndexCache;
  }

  /** 节点索引，容忍 data/nodes.json 缺失（此时所有节点都标 unresolved）。 */
  async function nodesIndex() {
    const nodes = await load('nodes');
    const stamp = `${nodes.mtimeMs}:${nodes.ok}`;
    if (!nodeIndexCache || nodeIndexStamp !== stamp) {
      let loc = null;
      for (const candidate of ['loc.json', 'dict.en.json']) {
        const parsed = await readJsonFile(path.join(dataDir, candidate));
        if (parsed.ok && parsed.data && typeof parsed.data === 'object') {
          loc = parsed.data;
          break;
        }
      }
      nodeIndexCache = buildNodeIndex(nodes.ok ? nodes.data : null, loc);
      nodeIndexStamp = stamp;
    }
    return nodeIndexCache;
  }

  /** health 用：各文件版本号 + 缺失清单 + 条数。 */
  async function status(names = ['items', 'relics', 'sources', 'mastery']) {
    const out = { missing: [], counts: {}, versions: {} };
    for (const name of names) {
      const r = await load(name);
      if (!r.ok) out.missing.push(name);
      out.versions[name] = r.ok ? await version(name) : null;
      out.counts[name] = r.ok ? asArray(r.data, name).length : 0;
    }
    const manifest = await load('manifest');
    out.manifestVersion = manifest.ok ? versionFromManifest(manifest.data, 'items') ?? manifest.data?.version ?? null : null;
    out.nodes = (await nodesIndex()).size;
    return out;
  }

  return { dataDir, load, describe, version, itemsIndex, nodesIndex, status };
}

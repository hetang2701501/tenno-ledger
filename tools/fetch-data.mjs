#!/usr/bin/env node
// 数据快照构建：npm（物品 / DE 公开导出）+ 官方 droptables → data/*.json
//
//   node tools/fetch-data.mjs              # 用钉死的版本 + 24h 本地缓存（幂等）
//   node tools/fetch-data.mjs --latest     # 重新解析 npm 最新版
//   node tools/fetch-data.mjs --force      # 忽略缓存，强制重新下载
//   node tools/fetch-data.mjs --keep-cache # 结束后保留临时缓存目录
//   node tools/fetch-data.mjs --degraded   # droptables 拉不到时，降级用 @wfcd/items 自带掉落数据
//
// 零依赖：只用 Node 内置模块（fetch / node:zlib / node:fs / node:crypto）。
// 原始包只落在系统临时目录，默认跑完即删；仓库里只有 data/*.json。
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

import { extractTarGz } from './lib/targz.mjs';
import {
  fetchCached, npmTarballUrls, resolveLatestVersion, defaultCacheDir, cleanupCacheDir,
} from './lib/http.mjs';
import { parseDropTables, parseRelicDropName, parseSourceHeader } from './lib/droptables.mjs';
import { normKey, normRelicName, round2 } from './lib/text.mjs';
import * as CFG from './config.mjs';
import { buildMasteryRows, MASTERY_SOURCE } from './mastery-table.mjs';
import {
  nameKinds, dropKindFor, vendorKindFor, applyOverrides, primaryKind, KINDS, OVERRIDES,
} from './source-rules.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = new Set(process.argv.slice(2));
const FLAG = {
  latest: args.has('--latest'),
  force: args.has('--force'),
  keepCache: args.has('--keep-cache'),
  degraded: args.has('--degraded'),
};
const OUT_DIR = path.join(ROOT, 'data');
const CACHE_DIR = defaultCacheDir();

const log = (...a) => console.log(...a);
const warn = (...a) => console.warn(...a);

/* ------------------------------------------------------------------ */
/* 1. 拉取                                                             */
/* ------------------------------------------------------------------ */

async function loadPackages() {
  const versions = { ...CFG.PINNED_VERSIONS };
  if (FLAG.latest) {
    for (const key of Object.keys(versions)) {
      versions[key] = { pkg: versions[key].pkg, version: await resolveLatestVersion(versions[key].pkg) };
      log(`  latest ${versions[key].pkg} → ${versions[key].version}`);
    }
  }

  const sources = [];
  const files = {};

  for (const [key, wanted] of [['items', CFG.ITEMS_FILES], ['pep', CFG.PEP_FILES]]) {
    const { pkg, version } = versions[key];
    const urls = npmTarballUrls(pkg, version);
    log(`• ${pkg}@${version}`);
    const got = await fetchCached(urls.primary, {
      cacheDir: CACHE_DIR, force: FLAG.force, mirrors: urls.mirrors, label: pkg,
    });
    log(`  ${got.fromCache ? '缓存命中' : '已下载'} ${(got.bytes / 1e6).toFixed(1)} MB sha256=${got.sha256.slice(0, 12)}…`);
    const extracted = extractTarGz(got.buf, new Set(wanted));
    for (const rel of wanted) {
      const buf = extracted.get(rel);
      if (!buf) throw new Error(`${pkg}: 包内缺少 ${rel}`);
      files[rel] = JSON.parse(buf.toString('utf8'));
    }
    sources.push({
      id: key, kind: 'npm-tarball', package: pkg, version,
      url: got.finalUrl, sha256: got.sha256, bytes: got.bytes, fetchedAt: got.fetchedAt,
    });
  }

  return { versions, sources, files };
}

async function loadDropTables() {
  log('• 官方 droptables');
  try {
    const got = await fetchCached(CFG.DROPTABLES_URL, {
      cacheDir: CACHE_DIR, force: FLAG.force, label: 'droptables',
    });
    log(`  ${got.fromCache ? '缓存命中' : '已下载'} ${(got.bytes / 1e6).toFixed(1)} MB`);
    const parsed = parseDropTables(got.buf.toString('utf8'));
    log(`  Last Update: ${parsed.lastUpdate}；分节 ${parsed.sections.length}；掉落行 ${parsed.entries.length}；遗物表 ${parsed.relicTables.length}`);
    return { parsed, source: {
      id: 'droptables', kind: 'http-html', url: CFG.DROPTABLES_URL, finalUrl: got.finalUrl,
      sha256: got.sha256, bytes: got.bytes, fetchedAt: got.fetchedAt, lastUpdate: parsed.lastUpdate,
    } };
  } catch (err) {
    if (!FLAG.degraded) {
      throw new Error(`官方 droptables 拉取失败：${err.message}\n（加 --degraded 可降级用 @wfcd/items 自带掉落数据）`);
    }
    warn(`  ! droptables 不可用（${err.message}），降级为 @wfcd/items 自带掉落数据`);
    return { parsed: null, source: { id: 'droptables', kind: 'degraded', url: CFG.DROPTABLES_URL, error: err.message } };
  }
}

/* ------------------------------------------------------------------ */
/* 2. 索引                                                             */
/* ------------------------------------------------------------------ */

function buildIndices(files) {
  const rawByUnique = new Map();      // uniqueName → 原始条目
  const rawCategory = new Map();      // uniqueName → 源分类（文件名）
  const nameIndex = new Map();        // 归一名 → [{ uniqueName, weight }]
  const preferredName = new Map();    // uniqueName → 展示名（优先用掉落表里的全名）

  const pushName = (name, uniqueName, weight) => {
    const key = normKey(name);
    if (!key) return;
    const list = nameIndex.get(key) ?? [];
    const hit = list.find((e) => e.uniqueName === uniqueName);
    if (hit) { if (weight > hit.weight) hit.weight = weight; }
    else list.push({ uniqueName, weight });
    nameIndex.set(key, list);
  };

  const addFile = (file, category) => {
    const arr = files[file];
    if (!Array.isArray(arr)) return;
    for (const raw of arr) {
      if (!raw?.uniqueName) continue;
      if (!rawByUnique.has(raw.uniqueName)) {
        rawByUnique.set(raw.uniqueName, raw);
        rawCategory.set(raw.uniqueName, category);
      }
      pushName(raw.name, raw.uniqueName, 1);
    }
  };

  for (const file of CFG.ITEMS_FILES) {
    if (file.endsWith('i18n/zh.json')) continue;
    const category = path.basename(file, '.json');
    addFile(file, category);
  }

  const zhIndex = new Map();
  const zh = files['package/data/json/i18n/zh.json'] ?? {};
  for (const [uniqueName, val] of Object.entries(zh)) {
    if (val?.name) zhIndex.set(uniqueName, String(val.name));
  }

  // 遗物（@wfcd/items）：名字 + 品质 → uniqueName / 奖励
  const relicByName = new Map();
  for (const raw of files['package/data/json/Relics.json'] ?? []) {
    const m = /^(.*?)\s+(Intact|Exceptional|Flawless|Radiant)$/.exec(String(raw.name ?? ''));
    if (!m) continue;
    const key = normRelicName(m[1]);
    const quality = m[2];
    const rec = relicByName.get(key) ?? { displayName: m[1].trim(), uniqueNames: {}, rewards: {}, vaulted: raw.vaulted === true, tradable: raw.tradable === true };
    rec.uniqueNames[quality] = raw.uniqueName;
    rec.rewards[quality] = (raw.rewards ?? []).map((r) => ({
      name: r.item?.name ?? null,
      uniqueName: r.item?.uniqueName ?? null,
      chance: Number.isFinite(r.chance) ? r.chance : null,
      rarity: r.rarity ?? null,
    }));
    rec.vaulted = rec.vaulted && raw.vaulted === true;
    relicByName.set(key, rec);
    // 遗物奖励里的物品名就是掉落表用的全名（"Ash Prime Systems Blueprint"），权重最高
    for (const r of rec.rewards[quality]) {
      if (r.name && r.uniqueName) {
        pushName(r.name, r.uniqueName, 3);
        if (!preferredName.has(r.uniqueName)) preferredName.set(r.uniqueName, r.name);
      }
    }
  }

  // Components.json 的 name 是通用名（"Blueprint" / "Barrel" / "Systems Blueprint"），
  // 真正的全名在它自带的 drops[].type 里（掉落表用的名字），其次用「父物品名 + 通用名」合成。
  let synthesized = 0;
  let fromDrops = 0;
  for (const raw of files['package/data/json/Components.json'] ?? []) {
    if (!raw?.uniqueName) continue;
    for (const d of raw.drops ?? []) {
      const un = d?.uniqueName ?? raw.uniqueName;
      if (d?.type && un) {
        pushName(d.type, un, 3);
        if (!preferredName.has(un)) { preferredName.set(un, d.type); fromDrops += 1; }
      }
    }
  }
  for (const raw of files['package/data/json/Components.json'] ?? []) {
    if (!raw?.uniqueName || preferredName.has(raw.uniqueName)) continue;
    const parentUn = raw.parentUniqueNames?.[0];
    const parentName = parentUn ? rawByUnique.get(parentUn)?.name : null;
    if (parentName && raw.name) {
      const full = `${parentName} ${raw.name}`;
      pushName(full, raw.uniqueName, 2);
      preferredName.set(raw.uniqueName, full);
      synthesized += 1;
    }
  }

  // DE 公开导出
  const pepRelics = files['package/ExportRelics.json'] ?? {};
  const pepRewards = files['package/ExportRewards.json'] ?? {};
  const recipes = files['package/ExportRecipes.json'] ?? {};
  const recipeByResult = new Map();
  for (const [key, rec] of Object.entries(recipes)) {
    if (rec?.resultType) recipeByResult.set(rec.resultType, { key, ...rec });
  }

  const pepItem = new Map();
  for (const file of ['package/ExportWarframes.json', 'package/ExportWeapons.json', 'package/ExportSentinels.json']) {
    for (const [uniqueName, rec] of Object.entries(files[file] ?? {})) pepItem.set(uniqueName, rec);
  }

  const dictEn = files['package/dict.en.json'] ?? {};
  const dictZh = files['package/dict.zh.json'] ?? {};

  return {
    rawByUnique, rawCategory, nameIndex, preferredName, zhIndex, relicByName,
    pepRelics, pepRewards, recipes, recipeByResult, pepItem, dictEn, dictZh,
    nameStats: { synthesized, fromDrops },
  };
}

/** 名字 → uniqueName。优先高权重（掉落表全名），同权重多候选则视为歧义（返回 null，避免张冠李戴）。 */
function resolveName(idx, name, { allowLoose = false } = {}) {
  const exact = lookupName(idx, name);
  if (exact) return exact;
  if (!allowLoose) return { uniqueName: null, ambiguous: false };

  // 掉落表写 "X Systems Blueprint"，而 @wfcd/items 的部件名是 "X Systems"（或反过来）。
  // 只允许在「部件」里做这种宽松匹配，避免把蓝图行错认成成品。
  const variants = /\s+Blueprint$/i.test(name)
    ? [name.replace(/\s+Blueprint$/i, '')]
    : [`${name} Blueprint`];
  for (const v of variants) {
    const list = idx.nameIndex.get(normKey(v));
    if (!list) continue;
    const comps = list.filter((e) => idx.rawCategory.get(e.uniqueName) === 'Components');
    if (comps.length === 0) continue;
    const top = Math.max(...comps.map((e) => e.weight));
    const best = comps.filter((e) => e.weight === top).map((e) => e.uniqueName).sort();
    if (best.length === 1) return { uniqueName: best[0], ambiguous: false, loose: true };
  }
  return { uniqueName: null, ambiguous: false };
}

function lookupName(idx, name) {
  const list = idx.nameIndex.get(normKey(name));
  if (!list || list.length === 0) return null;
  const top = Math.max(...list.map((e) => e.weight));
  const best = list.filter((e) => e.weight === top).map((e) => e.uniqueName).sort();
  if (best.length === 1) return { uniqueName: best[0], ambiguous: false };
  return { uniqueName: null, ambiguous: true };
}

/* ------------------------------------------------------------------ */
/* 3. 遗物                                                             */
/* ------------------------------------------------------------------ */

function buildRelics(idx, dropParsed) {
  const { relicByName, pepRelics } = idx;
  const stats = {
    relicTables: 0, baseRelics: 0, rewardRows: 0, unresolvedRewards: 0, ambiguousRewards: 0,
    chanceMismatch: 0, vaultedMismatchWfcd: 0, vaultedMismatchDe: 0, unknownEra: 0,
  };

  // --- 3.1 奖励表（优先官方 droptables，降级用 @wfcd/items） ---
  const base = new Map(); // normName → { name, tables: {quality: [{name,rarity,chance}]} }
  if (dropParsed) {
    for (const t of dropParsed.relicTables) {
      const key = normRelicName(t.name);
      const rec = base.get(key) ?? { name: t.name, tables: {} };
      rec.tables[t.quality] = t.rewards;
      base.set(key, rec);
    }
  } else {
    for (const [key, rec] of relicByName) {
      const tables = {};
      for (const [quality, rewards] of Object.entries(rec.rewards)) {
        tables[quality] = rewards.map((r) => ({ name: r.name, rarity: r.rarity, chance: r.chance }));
      }
      base.set(key, { name: rec.displayName, tables });
    }
  }
  stats.relicTables = [...base.values()].reduce((s, r) => s + Object.keys(r.tables).length, 0);
  stats.baseRelics = base.size;

  // --- 3.2 掉落来源 ---
  const dropsByRelic = new Map(); // normName → [{location, missionType, rotation, chance, rarity, section}]
  const dropRows = [];
  if (dropParsed) {
    for (const e of dropParsed.entries) {
      const rd = parseRelicDropName(e.item);
      const { location, missionType, qualifier } = parseSourceHeader(e.source);
      const rotation = [e.rotation, e.stage].filter(Boolean).join(' / ') || null;
      if (rd) {
        const key = normRelicName(`${rd.era} ${rd.code}`);
        const row = {
          location,
          missionType,
          rotation,
          chance: round2(e.chance),
          rarity: e.rarity,
          section: e.section,
          qualifier,
        };
        const list = dropsByRelic.get(key) ?? [];
        list.push(row);
        dropsByRelic.set(key, list);
        dropRows.push({ relicKey: key, item: e.item, entry: e });
      } else {
        dropRows.push({ relicKey: null, item: e.item, entry: e });
      }
    }
  } else {
    // 降级：@wfcd/items 的 relic.locations（"Void/Mithra (Interception), Rotation C"）
    for (const [key, rec] of relicByName) {
      const raw = idx.rawByUnique.get(rec.uniqueNames.Intact);
      for (const loc of raw?.locations ?? []) {
        const text = String(loc.location ?? '');
        const m = /^(.*?)\s*\(([^()]*)\)(?:\s*,\s*(.*))?$/.exec(text);
        const row = {
          location: m ? m[1].trim() : text,
          missionType: m ? m[2].trim() : null,
          rotation: m?.[3]?.trim() || null,
          chance: Number.isFinite(loc.chance) ? round2(loc.chance) : null,
          rarity: loc.rarity ?? null,
          section: 'wfcd-locations',
        };
        const list = dropsByRelic.get(key) ?? [];
        list.push(row);
        dropsByRelic.set(key, list);
      }
    }
  }

  // --- 3.3 组装 ---
  const relics = [];
  for (const [key, rec] of base) {
    const wfcd = relicByName.get(key);
    const displayName = wfcd?.displayName ?? rec.name;
    const parts = displayName.split(/\s+/);
    const era = parts[0];
    const code = parts.slice(1).join(' ');
    if (!CFG.RELIC_ERAS.includes(era)) stats.unknownEra += 1;

    const intact = rec.tables.Intact ?? rec.tables[CFG.REFINEMENTS[0]] ?? [];
    const rewardNameToUnique = new Map();
    if (wfcd) {
      for (const quality of CFG.REFINEMENTS) {
        for (const r of wfcd.rewards[quality] ?? []) {
          if (r.name && r.uniqueName) rewardNameToUnique.set(normKey(r.name), r.uniqueName);
        }
      }
    }

    const rewards = [];
    for (const r of intact) {
      stats.rewardRows += 1;
      let uniqueName = rewardNameToUnique.get(normKey(r.name)) ?? null;
      if (!uniqueName) {
        const res = resolveName(idx, r.name);
        uniqueName = res.uniqueName;
        if (!uniqueName) {
          // 显式别名兜底：掉落表显示名 vs 游戏内部名确实不同的少数派（2026-12-23 核对）
          const NAME_ALIASES = {
            'exilus weapon adapter blueprint': '/Lotus/Types/Recipes/Components/WeaponUtilityUnlockerBlueprint',
          };
          const alias = NAME_ALIASES[normKey(r.name)];
          if (alias) {
            uniqueName = alias;
            stats.aliasRescuedRewards = (stats.aliasRescuedRewards || 0) + 1;
          }
        }
        if (!uniqueName) stats.unresolvedRewards += 1;
        if (res.ambiguous) stats.ambiguousRewards += 1;
      }
      // 各精炼档概率（按名字对齐）
      const chances = CFG.REFINEMENTS.map((q) => {
        const hit = (rec.tables[q] ?? []).find((x) => normKey(x.name) === normKey(r.name));
        return hit && Number.isFinite(hit.chance) ? round2(hit.chance) : null;
      });
      // 与 @wfcd/items 的概率交叉核对（Intact）
      const wfcdIntact = (wfcd?.rewards?.Intact ?? []).find((x) => normKey(x.name) === normKey(r.name));
      if (wfcdIntact && Number.isFinite(wfcdIntact.chance) && Number.isFinite(r.chance)
        && Math.abs(wfcdIntact.chance - r.chance) > 0.05) {
        stats.chanceMismatch += 1;
      }
      rewards.push({
        uniqueName,
        name: r.name,
        rarity: r.rarity ?? null,
        chance: Number.isFinite(r.chance) ? round2(r.chance) : null,
        chances,
      });
    }

    const drops = (dropsByRelic.get(key) ?? []).slice().sort((a, b) => (
      a.location.localeCompare(b.location) || String(a.rotation).localeCompare(String(b.rotation))
    ));

    const vaulted = drops.length === 0;
    if (wfcd && wfcd.vaulted !== vaulted) stats.vaultedMismatchWfcd += 1;
    const deIntact = pepRelics[wfcd?.uniqueNames?.Intact];
    if (deIntact && (deIntact.vaultedAt != null) !== vaulted) stats.vaultedMismatchDe += 1;

    relics.push({
      name: displayName,
      era,
      code,
      uniqueName: wfcd?.uniqueNames?.Intact ?? null,
      uniqueNames: wfcd?.uniqueNames ?? {},
      rewards,
      drops,
      vaulted,
    });
  }

  relics.sort((a, b) => a.name.localeCompare(b.name));
  return { relics, dropRows, stats };
}

/* ------------------------------------------------------------------ */
/* 4. 物品                                                             */
/* ------------------------------------------------------------------ */

function pickNumber(...candidates) {
  for (const c of candidates) {
    const n = Number(c);
    if (Number.isFinite(n) && n > 0) return n;
  }
  return null;
}

/** uniqueName 末段 → 可读名（拿不到真实名字时的兜底，会在 stats 里计数） */
function fallbackName(uniqueName) {
  const seg = String(uniqueName).split('/').filter(Boolean).pop() ?? uniqueName;
  return seg.replace(/([a-z0-9])([A-Z])/g, '$1 $2');
}

/**
 * 物品的部件清单。三级来源（都如实记账）：
 *   1) @wfcd/items 的 components（大部分物品有）
 *   2) DE ExportRecipes 的 ingredients（WFCD 缺 components 时）
 *   3) 遗物奖励里以「<物品名> 」开头的条目（Prime 成品两边都缺时）
 */
function componentsOf(idx, uniqueName, relics, cache, stats) {
  const cached = cache.get(uniqueName);
  if (cached) return cached;

  const { rawByUnique, preferredName, recipeByResult } = idx;
  const raw = rawByUnique.get(uniqueName);
  const mk = (un, count) => {
    const known = preferredName.get(un) ?? rawByUnique.get(un)?.name;
    if (!known) stats.unresolvedComponentNames += 1;
    return {
      uniqueName: un,
      name: known ?? fallbackName(un),
      count: Number.isFinite(count) ? count : 1,
    };
  };

  let list = [];
  let source = 'none';
  if (Array.isArray(raw?.components) && raw.components.length) {
    list = raw.components.filter((c) => c?.uniqueName).map((c) => mk(c.uniqueName, c.itemCount));
    source = 'wfcd';
  } else {
    const recipe = recipeByResult.get(uniqueName);
    if (Array.isArray(recipe?.ingredients) && recipe.ingredients.length) {
      list = recipe.ingredients.filter((i) => i?.ItemType).map((i) => mk(i.ItemType, i.ItemCount));
      source = 'de-recipe';
    } else if (raw?.isPrime === true && raw?.name) {
      const prefix = `${raw.name} `;
      const seen = new Set();
      for (const relic of relics) {
        for (const r of relic.rewards) {
          if (!r.uniqueName || !r.name || !r.name.startsWith(prefix) || seen.has(r.uniqueName)) continue;
          seen.add(r.uniqueName);
          list.push(mk(r.uniqueName, 1));
        }
      }
      source = list.length ? 'relic-derived' : 'none';
    }
  }

  if (source !== 'wfcd' && source !== 'none') stats.componentFallbacks[source] = (stats.componentFallbacks[source] ?? 0) + 1;
  const out = { list, source };
  cache.set(uniqueName, out);
  return out;
}

function buildItems(idx, relics, dropRows) {
  const { rawByUnique, rawCategory, zhIndex, recipeByResult, pepItem, preferredName } = idx;

  const emitted = new Set();
  const stats = {
    emitted: 0, masterable: 0, cap40: 0, unresolvedComponentNames: 0,
    componentFallbacks: {},
  };
  const compCache = new Map();

  // 4.1 核心装备全量
  for (const [uniqueName, category] of rawCategory) {
    if (CFG.CORE_CATEGORIES.includes(category)) emitted.add(uniqueName);
  }
  // 4.2 Components / Misc 里可水的
  for (const [uniqueName, category] of rawCategory) {
    if (!CFG.REFERENCED_CATEGORIES.includes(category)) continue;
    if (rawByUnique.get(uniqueName)?.masterable === true) emitted.add(uniqueName);
  }
  // 4.3 遗物奖励引用
  for (const relic of relics) {
    for (const r of relic.rewards) if (r.uniqueName) emitted.add(r.uniqueName);
  }
  // 4.4 掉落表里的装备/部件
  const itemDropCategories = new Set([...CFG.CORE_CATEGORIES, ...CFG.REFERENCED_CATEGORIES]);
  for (const row of dropRows) {
    if (row.relicKey) continue;
    const res = resolveName(idx, row.item, { allowLoose: true });
    if (!res.uniqueName) continue;
    if (!itemDropCategories.has(rawCategory.get(res.uniqueName))) continue;
    emitted.add(res.uniqueName);
  }

  // 4.5 部件引用（迭代到不动点）
  for (let pass = 0; pass < 6; pass += 1) {
    const before = emitted.size;
    for (const uniqueName of [...emitted]) {
      const { list } = componentsOf(idx, uniqueName, relics, compCache, stats);
      for (const c of list) emitted.add(c.uniqueName);
    }
    if (emitted.size === before) break;
  }

  const items = [];
  for (const uniqueName of [...emitted].sort()) {
    const raw = rawByUnique.get(uniqueName);
    if (!raw) continue;
    const sourceCategory = rawCategory.get(uniqueName);
    const category = CFG.CATEGORY_MAP[sourceCategory] ?? sourceCategory ?? 'Misc';
    const recipe = recipeByResult.get(uniqueName);
    const pep = pepItem.get(uniqueName);
    // 「现金/白金可买」的三条否决：
    //   1) Prime 成品只能靠遗物/交易（DE 导出里的 platinumCost 是从基础型号继承来的，会误导）
    //   2) DE 明确 excludeFromMarket 的物品
    //   3) 蓝图本身 excludeFromMarket ⇒ 配方上的 creditsCost 不是市场售价
    const itemNotSold = raw.isPrime === true || pep?.excludeFromMarket === true;
    const blueprintNotSold = recipe?.excludeFromMarket === true;

    const creditsCost = itemNotSold || blueprintNotSold
      ? null
      : pickNumber(recipe?.creditsCost, pep?.creditsCost, raw.creditsCost, raw.bpCost);
    const platCost = itemNotSold
      ? null
      : pickNumber(pep?.platinumCost, raw.platinumCost, recipe?.platinumCost, raw.marketCost);

    const { list: components } = componentsOf(idx, uniqueName, relics, compCache, stats);

    const masterable = raw.masterable === true;
    if (masterable) stats.masterable += 1;
    const maxLevelCap = Number.isFinite(raw.maxLevelCap) && raw.maxLevelCap > 0 ? raw.maxLevelCap : 30;
    if (maxLevelCap === 40) stats.cap40 += 1;

    const item = {
      uniqueName,
      name: preferredName.get(uniqueName) ?? raw.name ?? fallbackName(uniqueName),
      category,
      masterable,
      masteryReq: Number.isFinite(raw.masteryReq) ? raw.masteryReq : 0,
      maxLevelCap,
      tradable: raw.tradable === true || recipe?.tradable === true || pep?.tradable === true,
      isPrime: raw.isPrime === true,
      xpK: CFG.K1000_CATEGORIES.has(category) ? 1000 : 500,
      sourceCategory,
    };
    const nameZh = zhIndex.get(uniqueName);
    if (nameZh) item.nameZh = nameZh;
    if (raw.type) item.type = raw.type;
    if (creditsCost != null) item.creditsCost = creditsCost;
    if (platCost != null) item.platCost = platCost;
    if (components.length) item.components = components;

    items.push(item);
  }

  stats.emitted = items.length;
  return { items, stats };
}

/* ------------------------------------------------------------------ */
/* 5. 掉落表（data/drops.json）                                          */
/* ------------------------------------------------------------------ */

function buildDrops(idx, relics, dropRows, items) {
  const itemSet = new Set(items.map((i) => i.uniqueName));
  const relicByKey = new Map(relics.map((r) => [normRelicName(r.name), r]));
  const rows = [];
  const stats = { relicRows: 0, itemRows: 0, skippedUnresolved: 0, skippedNotEmitted: 0, skippedAmbiguous: 0 };

  for (const row of dropRows) {
    const { location, missionType, qualifier } = parseSourceHeader(row.entry.source);
    const rotation = [row.entry.rotation, row.entry.stage].filter(Boolean).join(' / ') || null;
    const base = {
      section: row.entry.section,
      location,
      missionType,
      rotation,
      chance: round2(row.entry.chance),
      rarity: row.entry.rarity,
      sourceChance: row.entry.sourceChance,
    };
    if (qualifier) base.qualifier = qualifier;

    const rd = parseRelicDropName(row.entry.item);
    if (rd) {
      const relic = relicByKey.get(normRelicName(`${rd.era} ${rd.code}`));
      rows.push({
        uniqueName: relic?.uniqueName ?? null,
        name: relic?.name ?? `${rd.era} ${rd.code}`,
        kind: 'relic',
        ...base,
      });
      stats.relicRows += 1;
      continue;
    }

    const res = resolveName(idx, row.entry.item, { allowLoose: true });
    if (!res.uniqueName) {
      if (res.ambiguous) stats.skippedAmbiguous += 1; else stats.skippedUnresolved += 1;
      continue;
    }
    if (!itemSet.has(res.uniqueName)) { stats.skippedNotEmitted += 1; continue; }
    rows.push({ uniqueName: res.uniqueName, name: row.entry.item, kind: 'item', ...base });
    stats.itemRows += 1;
  }

  // 降级模式：@wfcd/items 部件自带的 drops（敌人掉落）
  if (!dropRows.length) {
    for (const item of items) {
      const raw = idx.rawByUnique.get(item.uniqueName);
      for (const d of raw?.drops ?? []) {
        rows.push({
          uniqueName: item.uniqueName,
          name: item.name,
          kind: 'item',
          section: 'wfcd-component-drops',
          location: String(d.location ?? ''),
          missionType: null,
          rotation: null,
          chance: Number.isFinite(d.chance) ? round2(d.chance) : null,
          rarity: d.rarity ?? null,
          sourceChance: null,
        });
        stats.itemRows += 1;
      }
    }
  }

  rows.sort((a, b) => (
    a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name)
    || a.location.localeCompare(b.location) || String(a.rotation).localeCompare(String(b.rotation))
  ));
  return { rows, stats };
}

/* ------------------------------------------------------------------ */
/* 6. 来源分类                                                          */
/* ------------------------------------------------------------------ */

function buildSources(idx, items, relics, dropRows) {
  const stats = {
    classified: 0, unclassified: 0, masterableTotal: 0, masterableClassified: 0,
    kindCounts: Object.fromEntries(KINDS.map((k) => [k, 0])), overrideCount: OVERRIDES.length,
  };

  // 6.1 遗物奖励 → 物品
  const relicsByItem = new Map();
  for (const relic of relics) {
    for (const r of relic.rewards) {
      if (!r.uniqueName) continue;
      const list = relicsByItem.get(r.uniqueName) ?? [];
      if (!list.includes(relic.name)) list.push(relic.name);
      relicsByItem.set(r.uniqueName, list);
    }
  }

  // 6.2 掉落 → 物品
  const dropsByItem = new Map();
  for (const row of dropRows) {
    const rd = parseRelicDropName(row.entry.item);
    if (rd) continue;
    const res = resolveName(idx, row.entry.item, { allowLoose: true });
    if (!res.uniqueName) continue;
    const list = dropsByItem.get(res.uniqueName) ?? [];
    list.push(row.entry);
    dropsByItem.set(res.uniqueName, list);
  }

  // 6.3 商人
  const vendorSets = [];
  const vendors = idx.vendorManifests ?? {};
  for (const [manifestKey, manifest] of Object.entries(vendors)) {
    const set = new Set();
    for (const offer of manifest?.items ?? []) {
      const storeItem = String(offer?.storeItem ?? '');
      const stripped = storeItem.replace(/^\/Lotus\/StoreItems/, '');
      for (const candidate of [storeItem, stripped]) {
        if (idx.rawByUnique.has(candidate)) { set.add(candidate); break; }
      }
    }
    if (set.size) vendorSets.push({ manifestKey, kind: vendorKindFor(manifestKey), set });
  }

  // 6.4 氏族研究
  const dojoSet = new Set();
  const dojo = idx.dojoRecipes ?? {};
  for (const key of Object.keys(dojo.research ?? {})) dojoSet.add(key);
  for (const rec of Object.values(dojo.fabrications ?? {})) if (rec?.resultType) dojoSet.add(rec.resultType);

  // 6.5 逐物品推导
  const perItem = new Map();
  for (const item of items) {
    const kinds = new Set();
    const notes = [];
    const relicNames = new Set(relicsByItem.get(item.uniqueName) ?? []);

    if (item.creditsCost != null) kinds.add('credits');
    if (item.platCost != null) kinds.add('plat');
    if (item.tradable) kinds.add('trade');
    if (relicNames.size) kinds.add('relic');

    for (const nk of nameKinds(item)) { kinds.add(nk.kind); notes.push(`${nk.kind}：${nk.note}`); }

    for (const entry of dropsByItem.get(item.uniqueName) ?? []) {
      const k = dropKindFor(entry);
      if (k) { kinds.add(k.kind); notes.push(`${k.kind}：${k.note}`); }
    }

    for (const v of vendorSets) {
      if (v.set.has(item.uniqueName)) { kinds.add(v.kind.kind); notes.push(`${v.kind.kind}：${v.kind.note}`); }
    }
    if (dojoSet.has(item.uniqueName)) { kinds.add('dojo'); notes.push('dojo：氏族研究/制造'); }

    applyOverrides(item, kinds, notes);
    perItem.set(item.uniqueName, { kinds, notes, relicNames });
  }

  // 6.6 套装：把部件的来源并到成品上（Prime 战甲/武器本身不可交易，部件可交易）
  const sources = [];
  const masterableSet = new Set(items.filter((i) => i.masterable).map((i) => i.uniqueName));
  for (const item of items) {
    const own = perItem.get(item.uniqueName);
    const kinds = new Set(own.kinds);
    const notes = [...own.notes];
    const relicNames = new Set(own.relicNames);

    for (const c of item.components ?? []) {
      const sub = perItem.get(c.uniqueName);
      if (!sub) continue;
      // 只从「部件」继承来源：配方里的资源/材料（Orokin Cell 之类）不是获取途径
      if (idx.rawCategory.get(c.uniqueName) !== 'Components') continue;
      for (const k of sub.kinds) kinds.add(k);
      for (const n of sub.notes) notes.push(`${n}（部件 ${c.name}）`);
      for (const r of sub.relicNames) relicNames.add(r);
    }

    const kind = primaryKind(kinds);
    if (!kind) { stats.unclassified += 1; continue; }
    stats.classified += 1;
    stats.kindCounts[kind] += 1;
    if (masterableSet.has(item.uniqueName)) stats.masterableClassified += 1;

    const uniqNotes = [...new Set(notes)].slice(0, 6);
    const row = { uniqueName: item.uniqueName, kind, kinds: [...kinds].sort() };
    if (uniqNotes.length) row.note = uniqNotes.join('；');
    if (relicNames.size) row.relics = [...relicNames].sort();
    sources.push(row);
  }

  stats.masterableTotal = masterableSet.size;

  sources.sort((a, b) => a.uniqueName.localeCompare(b.uniqueName));
  return { sources, stats };
}

/* ------------------------------------------------------------------ */
/* 7. 星图节点（给 server/worldstate 用）                                */
/* ------------------------------------------------------------------ */

function buildNodes(idx) {
  const regions = idx.pepRegions ?? {};
  const { dictEn, dictZh } = idx;
  const nodes = {};

  const resolve = (key) => {
    const en = dictEn[key];
    const zh = dictZh[key];
    return { en: en ?? key ?? null, zh: zh ?? null, localized: Boolean(en) };
  };

  // 1) DE 公开导出 ExportRegions（键就是 worldState 里的节点 ID）
  for (const [id, r] of Object.entries(regions)) {
    const n = resolve(r.name);
    const s = resolve(r.systemName);
    const m = resolve(r.missionName);
    const node = {
      id,
      uniqueName: id,
      name: n.en,
      systemName: s.en,
      missionType: r.missionType ?? null,
      missionName: m.en,
      faction: r.faction ?? null,
      enemy: r.faction ?? null,
      masteryReq: r.masteryReq ?? 0,
      masteryExp: r.masteryExp ?? 0,
      hidden: r.hidden === true,
      localized: n.localized,
      source: 'public-export',
    };
    if (n.zh) node.nameZh = n.zh;
    if (s.zh) node.systemNameZh = s.zh;
    if (m.zh) node.missionNameZh = m.zh;
    nodes[id] = node;
  }

  // 2) 补齐 ExportRegions 里没有的 ID（例如 TauNode*）：用 @wfcd/items 的 Node.json
  //    那份数据没有 missionType / faction / masteryExp，如实留 null。
  let supplemented = 0;
  for (const raw of idx.nodeSupplement ?? []) {
    const id = raw?.uniqueName;
    if (!id || nodes[id]) continue;
    nodes[id] = {
      id,
      uniqueName: id,
      name: raw.name ?? null,
      systemName: raw.systemName ?? null,
      missionType: null,
      missionName: null,
      faction: null,
      enemy: null,
      masteryReq: raw.masteryReq ?? 0,
      masteryExp: null,
      hidden: false,
      localized: Boolean(raw.name),
      source: 'wfcd-items',
    };
    supplemented += 1;
  }

  return { nodes, supplemented };
}

/* ------------------------------------------------------------------ */
/* main                                                                */
/* ------------------------------------------------------------------ */

async function main() {
  const t0 = Date.now();
  log('== Tenno Ledger 数据快照 ==');

  const { versions, sources, files } = await loadPackages();
  const drop = await loadDropTables();

  const idx = buildIndices(files);
  idx.vendorManifests = files['package/ExportVendors.json'] ?? {};
  idx.dojoRecipes = files['package/ExportDojoRecipes.json'] ?? {};
  idx.pepRegions = files['package/ExportRegions.json'] ?? {};
  idx.nodeSupplement = files['package/data/json/Node.json'] ?? [];

  const relicBuild = buildRelics(idx, drop.parsed);
  const itemBuild = buildItems(idx, relicBuild.relics, relicBuild.dropRows);
  const dropBuild = buildDrops(idx, relicBuild.relics, relicBuild.dropRows, itemBuild.items);
  const sourceBuild = buildSources(idx, itemBuild.items, relicBuild.relics, relicBuild.dropRows);
  const nodeBuild = buildNodes(idx);
  const nodes = nodeBuild.nodes;
  const mastery = buildMasteryRows(idx.dictZh);

  const items = itemBuild.items;
  const relics = relicBuild.relics;
  const cap40 = items.filter((i) => i.maxLevelCap === 40);

  fs.mkdirSync(OUT_DIR, { recursive: true });
  const fileInfo = {};
  const write = (name, value) => {
    const file = path.join(OUT_DIR, name);
    const text = `${JSON.stringify(value, null, 2)}\n`;
    fs.writeFileSync(file, text, 'utf8');
    const buf = Buffer.from(text, 'utf8');
    fileInfo[name] = { bytes: buf.length, sha256: createHash('sha256').update(buf).digest('hex') };
    log(`  wrote data/${name} (${(buf.length / 1024).toFixed(0)} KB)`);
    return buf.length;
  };

  const sizes = {
    items: write('items.json', items),
    relics: write('relics.json', relics),
    drops: write('drops.json', dropBuild.rows),
    sources: write('sources.json', sourceBuild.sources),
    mastery: write('mastery.json', mastery),
    nodes: write('nodes.json', nodes),
  };

  // 数据内容版本号：只由 data/*.json 的内容决定（不含时间戳），server 可直接用它做缓存键
  const versionHash = createHash('sha256');
  for (const name of Object.keys(fileInfo).sort()) versionHash.update(fileInfo[name].sha256);
  const dataVersion = versionHash.digest('hex').slice(0, 16);

  const manifest = {
    schemaVersion: 1,
    version: dataVersion,
    generator: 'tools/fetch-data.mjs',
    generatedAt: new Date().toISOString(),
    degraded: !drop.parsed,
    sources: [...sources, drop.source],
    versions: {
      items: versions.items, pep: versions.pep,
      droptablesLastUpdate: drop.parsed?.lastUpdate ?? null,
    },
    counts: {
      items: items.length,
      masterableItems: itemBuild.stats.masterable,
      cap40Items: cap40.length,
      relics: relics.length,
      activeRelics: relics.filter((r) => !r.vaulted).length,
      vaultedRelics: relics.filter((r) => r.vaulted).length,
      drops: dropBuild.rows.length,
      relicDropRows: dropBuild.stats.relicRows,
      itemDropRows: dropBuild.stats.itemRows,
      sources: sourceBuild.sources.length,
      masteryRows: mastery.length,
      nodes: Object.keys(nodes).length,
    },
    bytes: sizes,
    files: fileInfo,
    coverage: {
      sourceClassified: sourceBuild.stats.classified,
      sourceUnclassified: sourceBuild.stats.unclassified,
      masterableTotal: sourceBuild.stats.masterableTotal,
      masterableClassified: sourceBuild.stats.masterableClassified,
      sourceKindCounts: sourceBuild.stats.kindCounts,
      sourceOverrides: sourceBuild.stats.overrideCount,
      dropRowsSkippedUnresolvedName: dropBuild.stats.skippedUnresolved,
      dropRowsSkippedAmbiguousName: dropBuild.stats.skippedAmbiguous,
      dropRowsSkippedNotEmitted: dropBuild.stats.skippedNotEmitted,
      namesFromDropTables: idx.nameStats.fromDrops,
      namesSynthesizedFromParent: idx.nameStats.synthesized,
      nodesSupplementedFromWfcd: nodeBuild.supplemented,
      relicRewardsUnresolved: relicBuild.stats.unresolvedRewards,
      relicRewardsAmbiguous: relicBuild.stats.ambiguousRewards,
      relicChanceMismatchVsWfcd: relicBuild.stats.chanceMismatch,
      relicVaultedMismatchVsWfcd: relicBuild.stats.vaultedMismatchWfcd,
      relicVaultedMismatchVsDe: relicBuild.stats.vaultedMismatchDe,
      relicUnknownEra: relicBuild.stats.unknownEra,
      unresolvedComponentNames: itemBuild.stats.unresolvedComponentNames,
      componentFallbacks: itemBuild.stats.componentFallbacks,
    },
    samples: {
      cap40: cap40.slice(0, 8).map((i) => i.name),
    },
    masterySource: MASTERY_SOURCE,
    notes: [
      'items.category 已归一为 shared/formulas.mjs 认得的词表（Warframe/Archwing/Sentinel/Pets…），原始值在 sourceCategory。',
      'items.xpK 为显式亲和系数（1000/500），优先于 category 推断。',
      'relics.rewards[].chances 顺序 = [Intact, Exceptional, Flawless, Radiant]。',
      'vaulted = 当前官方掉落表里该遗物没有任何活跃来源（可由 drops 复算）。',
    ],
  };
  write('manifest.json', manifest);

  log(`\n完成：${((Date.now() - t0) / 1000).toFixed(1)}s`);
  log(`  masterable=${itemBuild.stats.masterable} cap40=${cap40.length} relics=${relics.length}（活跃 ${manifest.counts.activeRelics}）`);
  log(`  来源分类覆盖：masterable ${sourceBuild.stats.masterableClassified}/${sourceBuild.stats.masterableTotal}`);

  if (!FLAG.keepCache) {
    cleanupCacheDir(CACHE_DIR);
    log('  临时缓存已清理');
  }
}

main().catch((err) => {
  console.error(`\n✗ 失败：${err.message}`);
  process.exitCode = 1;
});

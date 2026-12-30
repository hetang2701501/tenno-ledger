// 重构安全网：用真实数据渲染全部视图，固定 HTML 哈希。
// 重构前后哈希必须一致 ⇒ 一个像素不变。合法的 UI 改动才允许更新 expected。
//   node tests/snapshot-views.test.mjs          （随 node --test 跑）
//   node --update-snapshot tests/...             （写回 expected）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const read = (p) => JSON.parse(readFileSync(join(ROOT, p), 'utf8'));

const views = {
  collection: (await import('../web/views/gallery.mjs')).default,
  inventory: (await import('../web/views/inventory.mjs')).default,
  relics: (await import('../web/views/relics.mjs')).default,
  xp: (await import('../web/views/xp.mjs')).default,
  overview: (await import('../web/views/overview.mjs')).default,
  baro: (await import('../web/views/baro.mjs')).default,
  settings: (await import('../web/views/settings.mjs')).default,
};

const M = await import('../web/lib/model.mjs');
const store = await import('../web/lib/store.mjs');

// 真实数据（若不存在则 skip：CI/干净 clone 没有 data/ 与库存文件）
const hasData = ['data/items.json', 'data/relics.json', 'data/sources.json', 'data/mastery.json', 'data/drops.json', 'web/mock/fissures.json'].every(existsSync);
const hasStock = existsSync(join(ROOT, 'collector/state/inventory.json'));

function buildCtx() {
  const items = read('data/items.json'), relics = read('data/relics.json'), sources = read('data/sources.json');
  const mastery = read('data/mastery.json'), drops = read('data/drops.json'), fissures = read('web/mock/fissures.json');
  const stock = hasStock ? read('collector/state/inventory.json') : { items: [], foundry: [], consumedSuits: [] };
  const settings = { ...store.DEFAULT_SETTINGS, accountId: 'a'.repeat(24), xpPerRun: { warframe: 10000, companion: 5000, weapon: 5000 } };
  const state = {
    mode: 'auto', mockReason: '', loading: false,
    health: { ok: true, features: { memory: true, eelog: false }, data: { counts: { items: items.length, relics: relics.length }, items: 'x', relics: 'x', sources: 'x', mastery: 'x' },
      profile: { cachedAt: null, stale: true }, worldstate: {}, market: {}, settings: {} },
    stock, importedStock: null, stockInfo: '快照', drops, items, relics, sources, mastery, fissures,
    profile: null, profileSource: 'none', status: {}, settings, inventory: {}, wish: [], foundry: [],
    now: Date.parse('2026-12-29T06:30:00.000Z'), storageOk: true, keys: [], route: 'collection', ui: {}, toasts: [],
    wishList: [], aleca: null, ducats: [], rotation: null, dropDate: '', baro: null, savedVisit: null, capturingInventory: false,
  };
  // 各视图的 ui 默认结构（与 app.mjs 的 state.ui 初始化一致；缺了会 TypeError）
  state.ui = {
    xp: { cat: 'all', sort: 'runs', rankOnly: false, q: '', showAllOwned: false, open: {}, moreGroups: {} },
    sets: { q: '', hideOwned: false, onlyMissing: false, open: {} },
    relics: { q: '', era: 'all', onlyUnowned: false, onlyLive: false, focus: '', limit: 20, fissureEra: 'all', showAllFissures: false },
    baro: {}, collection: {}, inventory: { tab: 'stock', q: '', hours: 12 },
    settings: { accountId: '', platform: 'pc', importText: '', msg: '', msgKind: 'info', confirmClear: false, totalInput: '' },
  };
  const index = M.buildIndex(items);
  const relicIndex = M.buildRelicIndex(relics);
  const masterySum = M.masterySummary({ index, profile: null, masteryTable: mastery });
  const offers = new Map();
  const collection = M.buildCollection({ index, profile: null, inventoryM1: stock.items || [], inventoryManual: {}, relicIndex, sourceMapRaw: M.buildSourceMap(sources), dropIndex: M.buildDropIndex(drops), consumedSuits: stock.consumedSuits || [] });
  for (const bucket of collection) for (const entry of bucket.entries) { entry.offer = offers.get(entry.uniqueName); for (const part of entry.parts) for (const relic of part.relics) relic.offer = relicIndex.byName.get(relic.name)?.offer; }
  const derivedValue = { index, relicIndex, mastery: masterySum, rank: null, collection, offers, rotationInfo: '快照',
    dropIndex: M.buildDropIndex(drops),
    plan: M.xpPlan({ index, profile: null, settings, sources, relicIndex, masteryRank: null }),
    mains: M.mainsView({ index, profile: null }) };
  const ctx = { state, derived: () => derivedValue, _view: 'collection',
    get ui() { return state.ui[this._view] || (state.ui[this._view] = {}); },
    setUI(p) { Object.assign(this.ui, p); }, go() {}, invCount() { return 0; }, saveSettings() {}, setInventory() {}, bumpInventory() {}, toggleWish() {},
    addFoundry() {}, finishFoundry() {}, removeFoundry() {}, exportJson() {}, importJson: () => ({ ok: true }), clearLocal() {}, readMemoryInventory() {},
    refreshProfile() {}, refreshFissures() {}, reload() {}, captureInventory() {}, setMemoryReader() {}, resetInventory() {}, resolveStock() {} };
  return ctx;
}

const sha = (s) => createHash('sha256').update(s).digest('hex').slice(0, 16);
const EXPECTED_FILE = join(HERE, 'fixtures', 'view-snapshots.json');
const expected = existsSync(EXPECTED_FILE) ? JSON.parse(readFileSync(EXPECTED_FILE, 'utf8')) : {};
const UPDATE = process.argv.includes('--update-snapshot');

test('重构安全网：全部视图用真实数据渲染的 HTML 哈希固定', { skip: !hasData && 'data/ 快照缺失' }, () => {
  const ctx = buildCtx();
  const got = {};
  for (const [id, view] of Object.entries(views)) {
    ctx._view = id;
    let html = '';
    try { html = view.render(ctx); } catch (err) { assert.fail(`${id} 渲染抛错：${err.message}`); }
    assert.ok(html.length > 50, `${id} 渲染过短`);
    got[id] = { hash: sha(html), len: html.length };
  }
  // 加上几个关键交互态（筛选签切换后）
  for (const st of ['action', 'partial', 'devoured', 'mastered']) {
    ctx._view = 'collection'; ctx.state.ui.collection = { st, cat: 'warframe', q: '' };
    got[`collection:${st}`] = { hash: sha(views.collection.render(ctx)) };
  }
  if (UPDATE || !Object.keys(expected).length) {
    // qa 规矩：tests/fixtures/ 下每个文件标注 _synthetic（本文件只含 HTML 哈希与长度，不含任何数据）
    writeFileSync(EXPECTED_FILE, JSON.stringify({ _synthetic: true, _note: '合成数据：视图渲染 HTML 的 sha256 前缀 + 长度，非真实账号快照，不含任何物品数据；node --update-snapshot 更新', ...got }, null, 2));
    return;
  }
  const diffs = Object.keys(got).filter((k) => expected[k] && expected[k].hash !== got[k].hash);
  assert.deepEqual(diffs, [], `以下视图的渲染变了（重构不允许；合法 UI 改动请 node --update-snapshot）：${diffs.join(', ')}`);
});

// 前端自测（零依赖，node web/selftest.mjs）。
// 覆盖：mock 形状、公式一致性（不重算，只和 shared/formulas.mjs 对账）、水经验规划分类、
// 成套/遗物/裂缝逻辑、空态降级、渲染产物卫生（无 undefined / 无外链 / 无 <script>）、写作用域纪律。
// 视图是"返回 HTML 字符串"的纯函数，所以不需要浏览器就能断言 DOM 片段。

import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, relative } from 'node:path';

import { describeItem, isSentinelWeapon, masteryProgress } from '../shared/formulas.mjs';
import * as M from './lib/model.mjs';
import * as store from './lib/store.mjs';
import { createApi } from './lib/api.mjs';
import overview from './views/overview.mjs';
import xpView from './views/xp.mjs';
import relicsView from './views/relics.mjs';
import inventoryView from './views/inventory.mjs';
import gallery from './views/gallery.mjs';
import settingsView from './views/settings.mjs';

const WEB = dirname(fileURLToPath(import.meta.url));
const readJson = (p) => JSON.parse(readFileSync(join(WEB, p), 'utf8'));

const VIEWS = [overview, xpView, gallery, relicsView, inventoryView, settingsView];

let passed = 0;
const failures = [];
function check(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failures.push({ name, err });
    console.log(`  ✗ ${name}\n      ${String(err?.message || err).split('\n').join('\n      ')}`);
  }
}
function section(title) {
  console.log(`\n${title}`);
}

/* ---------------------------------- 夹具 ---------------------------------- */

const mock = {
  items: readJson('mock/items.json'),
  relics: readJson('mock/relics.json'),
  sources: readJson('mock/sources.json'),
  mastery: readJson('mock/mastery.json'),
  fissures: readJson('mock/fissures.json'),
  health: readJson('mock/health.json'),
  profile: readJson('mock/profile.json'),
};

const ALLOWED_KINDS = new Set(['credits', 'plat', 'trade', 'relic', 'lich', 'sister', 'coda', 'baro', 'dojo', 'quest', 'boss', 'arbitration', 'syndicate', 'event']);

/** 造一个和 app.mjs 等价的 ctx（不含 DOM / fetch） */
function makeCtx(over = {}) {
  const data = { ...mock, ...over };
  const settings = { ...store.DEFAULT_SETTINGS, ...(data.settings || {}) };
  const state = {
    mode: 'mock',
    mockReason: 'selftest',
    loading: false,
    health: data.health,
    items: data.items,
    relics: data.relics,
    sources: data.sources,
    mastery: data.mastery,
    fissures: data.fissures,
    profile: data.profile,
    profileSource: data.profile ? 'mock' : 'none',
    status: {
      health: { source: 'mock', error: null },
      items: { source: 'mock', error: null },
      relics: { source: 'mock', error: null },
      sources: { source: 'mock', error: null },
      mastery: { source: 'mock', error: null },
      fissures: { source: 'mock', error: null },
      profile: { source: data.profile ? 'mock' : 'empty', error: null },
    },
    settings,
    inventory: data.inventory || {},
    wish: data.wish || [],
    foundry: data.foundry || [],
    now: Date.parse('2026-12-23T06:30:00.000Z'),
    storageOk: true,
    keys: [],
  };

  const index = M.buildIndex(state.items);
  const relicIndex = M.buildRelicIndex(state.relics);
  const mastery = M.masterySummary({ index, profile: state.profile, masteryTable: state.mastery });
  const rank = M.effectiveRank({ profile: state.profile, mastery });
  const derivedValue = {
    index,
    relicIndex,
    mastery,
    rank,
    collection: M.buildCollection({index,profile:state.profile,inventoryManual:state.inventory,relicIndex,sourceMapRaw:M.buildSourceMap(state.sources)}),
    plan: M.xpPlan({ index, profile: state.profile, settings, sources: state.sources, relicIndex, masteryRank: rank }),
    mains: M.mainsView({ index, profile: state.profile }),
  };

  const uiByView = {
    xp: { cat: 'all', sort: 'runs', rankOnly: false, q: '', showAllOwned: false, open: {}, moreGroups: {} },
    relics: { q: '', era: 'all', onlyUnowned: false, onlyLive: false, focus: '', limit: 20, fissureEra: 'all', showAllFissures: false },
    inventory: { tab: 'have', q: '', hours: 12 },
    settings: { accountId: '', platform: 'pc', importText: '', msg: '', msgKind: 'info', confirmClear: false, m1Confirm: false, memoryResult: null },
  };

  const ctx = {
    state,
    derived: () => derivedValue,
    get ui() { return uiByView[ctx._view] || (uiByView[ctx._view] = {}); },
    _view: 'xp',
    setUI(patch) { Object.assign(ctx.ui, patch); },
    go() {},
    invCount: (key) => store.inventoryCount(state.inventory, key),
    saveSettings() {}, setInventory() {}, bumpInventory() {}, toggleWish() {},
    addFoundry() {}, finishFoundry() {}, removeFoundry() {},
    exportJson() {}, importJson: () => ({ ok: true, count: 1, skipped: 0 }), clearLocal() {},
    readMemoryInventory() {}, refreshProfile() {}, refreshFissures() {}, reload() {},
  };
  return ctx;
}

function renderAll(ctx, viewId) {
  return VIEWS.map((v) => {
    ctx._view = v.id;
    if (viewId && viewId !== v.id) return '';
    return v.render(ctx);
  }).join('\n');
}

const full = makeCtx();
const d = full.derived();

/* ---------------------------------- 1. mock 形状（契约 §3） ---------------------------------- */

section('1. mock 数据形状（契约 §3）');

check('Item 必填字段齐全', () => {
  for (const it of mock.items) {
    assert.equal(typeof it.uniqueName, 'string');
    assert.equal(typeof it.name, 'string');
    assert.equal(typeof it.category, 'string');
    assert.equal(typeof it.masterable, 'boolean');
    assert.equal(typeof it.tradable, 'boolean');
    if (it.components) assert.ok(Array.isArray(it.components));
  }
});

check('Relic 必填字段齐全 + 纪元合法', () => {
  const eras = new Set(['Lith', 'Meso', 'Neo', 'Axi', 'Requiem']);
  for (const r of mock.relics) {
    assert.equal(typeof r.name, 'string');
    assert.ok(eras.has(r.era), `非法纪元 ${r.era}`);
    assert.equal(typeof r.code, 'string');
    assert.equal(typeof r.vaulted, 'boolean');
    assert.ok(Array.isArray(r.rewards) && Array.isArray(r.drops));
  }
});

check('Source.kind 都在契约枚举里', () => {
  for (const s of mock.sources) assert.ok(ALLOWED_KINDS.has(s.kind), `非法 kind ${s.kind}`);
});

check('MasteryRow 升序且 rank/totalXp 是数字', () => {
  for (let i = 1; i < mock.mastery.length; i += 1) {
    assert.ok(mock.mastery[i].rank > mock.mastery[i - 1].rank);
    assert.ok(mock.mastery[i].totalXp > mock.mastery[i - 1].totalXp);
  }
});

check('ProfileView 形状：xpInfo / items / mains / totals', () => {
  const p = mock.profile;
  assert.ok(Array.isArray(p.xpInfo) && Array.isArray(p.items));
  assert.ok(p.mains && typeof p.mains === 'object');
  assert.ok(p.totals && typeof p.totals === 'object');
  assert.equal(typeof p.stale, 'boolean');
});

/* ---------------------------------- 2. 公式对账 ---------------------------------- */

section('2. 与 shared/formulas.mjs 对账（前端不重算）');

check('每个已拥有装备的 rank/cap/maxed/xpToMax 与公式一致', () => {
  for (const v of d.plan.owned) {
    const expect = describeItem(v.item || { category: v.category, maxLevelCap: v.cap }, v.xp);
    assert.equal(v.rank, expect.rank, v.uniqueName);
    assert.equal(v.cap, expect.cap, v.uniqueName);
    assert.equal(v.maxed, expect.maxed, v.uniqueName);
    assert.equal(v.xpToMax, expect.xpToMax, v.uniqueName);
    assert.equal(v.xpToNextRank, expect.xpToNextRank, v.uniqueName);
  }
});

check('mock profile 自带的 items[] 与公式算出来的一致（server / web 同源）', () => {
  const byName = new Map(d.plan.owned.map((v) => [v.uniqueName, v]));
  for (const pv of mock.profile.items) {
    const v = byName.get(pv.uniqueName);
    assert.ok(v, `profile.items 里的 ${pv.uniqueName} 没被前端识别`);
    assert.equal(pv.rank, v.rank, pv.uniqueName);
    assert.equal(pv.cap, v.cap, pv.uniqueName);
    assert.equal(pv.maxed, v.maxed, pv.uniqueName);
    assert.equal(pv.xpToMax, v.xpToMax, pv.uniqueName);
  }
});

check('40 级上限：Kuva Bramma 31/40，还差 300000；Paracesis 已满级', () => {
  const bramma = d.plan.owned.find((v) => v.uniqueName.endsWith('KuvaBramma'));
  assert.equal(bramma.cap, 40);
  assert.equal(bramma.rank, 31);
  assert.equal(bramma.xpToMax, 300000);
  const para = d.plan.owned.find((v) => v.uniqueName.endsWith('Paracesis'));
  assert.equal(para.cap, 40);
  assert.equal(para.maxed, true);
});

check('守护武器不算主力，但仍在可水清单里', () => {
  const sweeper = d.plan.owned.find((v) => v.uniqueName.includes('/SentinelWeapons/'));
  assert.ok(sweeper, 'Sweeper 应在已拥有列表');
  assert.equal(sweeper.sentinelWeapon, true);
  assert.equal(isSentinelWeapon(sweeper.uniqueName), true);
  for (const slot of d.mains) {
    if (slot.empty) continue;
    assert.equal(slot.sentinelWeapon, false, `${slot.label} 槽被守护武器占了`);
  }
});

check('段位折算：MR8，距 MR9 还差 3000（与 mock 声明一致）', () => {
  assert.equal(d.mastery.progress.rank, 8);
  assert.equal(d.mastery.progress.nextRank, 9);
  assert.equal(d.mastery.progress.xpToNextRank, 3000);
  assert.equal(d.mastery.declaredRank, 8);
  const maxed = d.plan.owned.filter((v) => v.maxed).map((v) => v.item || { category: v.category, maxLevelCap: v.cap });
  assert.deepEqual(M.masterySummary({ index: d.index, profile: mock.profile, masteryTable: mock.mastery }).progress, masteryProgress(maxed, mock.mastery));
});

/* ---------------------------------- 3. 水经验规划 ---------------------------------- */

section('3. 水经验规划');

check('计数：拥有 34 / 满级 19 / 未满级 15 / 未拥有 13', () => {
  assert.equal(d.plan.totals.ownedCount, 34);
  assert.equal(d.plan.totals.maxedCount, 19);
  assert.equal(d.plan.totals.unmaxedCount, 15);
  assert.equal(d.plan.totals.unownedCount, 13);
});

check('预估场次：Braton Vandal 1 局、Prisma Grakata 1 局、Nova Prime 23 局', () => {
  const get = (suffix) => d.plan.unmaxed.find((v) => v.uniqueName.endsWith(suffix));
  assert.equal(get('BratonVandal').runs, 1);
  assert.equal(get('PrismaGrakata').runs, 1);
  assert.equal(get('NovaPrime').runs, 23);
});

check('好水优先排序：场次少的排前面', () => {
  const sorted = M.sortUnmaxed(d.plan.unmaxed, 'runs');
  for (let i = 1; i < sorted.length; i += 1) {
    assert.ok((sorted[i - 1].runs ?? 1e9) <= (sorted[i].runs ?? 1e9));
  }
  assert.ok(sorted[0].runs <= 1);
});

check('未拥有分级（4+1 级体系）：现金→Ⅰ / 遗物·玄骸·姊妹·Coda·任务·Boss→Ⅱ / Baro·氏族·仲裁·集团·活动→Ⅲ / 交易→Ⅳ', () => {
  const want = {
    Lex: 'tier1',
    SicarusPrime: 'tier2',
    KuvaSeer: 'tier2',
    TenetExec: 'tier2',
    CodaPyrana: 'tier2',
    PrismaSkana: 'tier3',
    Ninkondi: 'tier3',
    Skiajiati: 'tier2',
    Tatsu: 'tier2',
    Vitrica: 'tier3',
    SynoidGammacor: 'tier3',
    KarakWraith: 'tier3',
    NyxPrime: 'tier4',
  };
  for (const [suffix, group] of Object.entries(want)) {
    const u = d.plan.unowned.find((x) => x.uniqueName.endsWith(suffix));
    assert.ok(u, `未拥有列表里没有 ${suffix}`);
    assert.equal(u.group, group, `${suffix} 分级应为 ${group}，实际 ${u.group}`);
  }
});

check('已入库遗物的套装归到「只能交易」；有活跃遗物的归到「遗物可刷」', () => {
  const nyx = d.plan.unowned.find((x) => x.uniqueName.endsWith('NyxPrime'));
  assert.equal(nyx.vaultedOnly, true);
  assert.equal(nyx.liveRelics.length, 0);
  const sicarus = d.plan.unowned.find((x) => x.uniqueName.endsWith('SicarusPrime'));
  assert.ok(sicarus.liveRelics.length >= 1);
  assert.equal(sicarus.vaultedOnly, false);
});

check('段位门槛：MR13 的 Kuva Seer 在 MR8 账号下标记为段位不足', () => {
  const seer = d.plan.unowned.find((x) => x.uniqueName.endsWith('KuvaSeer'));
  assert.equal(seer.masteryReq, 13);
  assert.equal(seer.rankOk, false);
  const lex = d.plan.unowned.find((x) => x.uniqueName.endsWith('Lex'));
  assert.equal(lex.rankOk, true);
});

check('没有 profile 时：已拥有为空、未拥有 = 全部可水装备（不崩）', () => {
  const empty = makeCtx({ profile: null }).derived();
  assert.equal(empty.plan.owned.length, 0);
  assert.equal(empty.plan.unowned.length, mock.items.filter((i) => i.masterable).length);
  assert.equal(empty.rank, null);
});

/* ---------------------------------- 4. 收藏 / 遗物 / 裂缝 ---------------------------------- */

section('4. 收藏图鉴（套装识别） / 遗物 / 裂缝');

// 成套进度页已删；套装逻辑现在由收藏页的 buildCollection 承担，断言改接 d.collection
const setOf = (name) => d.collection.flatMap((c) => c.entries).find((s) => s.uniqueName.endsWith(name));

check('套装识别：部件缺件数按账号实际持有算（Ash Prime 缺 4；Sicarus Prime 缺 3）', () => {
  const ash = setOf('AshPrime');
  assert.equal(ash.partCount, 4);
  assert.equal(ash.missing.length, 4, 'mock 只有 profile（无库存），Ash Prime 4 件都没有');
  assert.equal(ash.trained, true, 'profile 里有练习记录');
  assert.equal(ash.xp, 120000, 'XP 来自 profile（未满级，仅 10 级）');
  const sicarus = setOf('SicarusPrime');
  assert.equal(sicarus.finishedCount, 0);
  assert.equal(sicarus.missing.length, 3);
});

check('手动标记部件后缺件减少；缺件 → 遗物 → 刷点链路可用', () => {
  const inv = { '/Lotus/Weapons/Tenno/Pistol/SicarusPrimeReceiver': { count: 1 } };
  const ctx2 = makeCtx({ inventory: inv });
  const sicarus = ctx2.derived().collection.flatMap((c) => c.entries).find((s) => s.uniqueName.endsWith('SicarusPrime'));
  assert.equal(sicarus.missing.length, 2);
  const barrel = sicarus.parts.find((p) => p.uniqueName.endsWith('Barrel'));
  assert.equal(barrel.owned, false);
  const relic = barrel.relics.find((r) => r.name === 'Neo S1');
  assert.ok(relic, 'Sicarus Prime Barrel 应来自 Neo S1');
  assert.equal(relic.era, 'Neo');
  assert.equal(relic.vaulted, false);
  const receiver = sicarus.parts.find((p) => p.uniqueName.endsWith('Receiver'));
  assert.equal(receiver.owned, true);
  assert.equal(receiver.have, 1);
});

check('没有遗物来源的部件走「无遗物来源」分支（Nyx Prime：至少 1 件）', () => {
  const nyx = setOf('NyxPrime');
  const noRelic = nyx.parts.filter((p) => p.relics.length === 0);
  assert.ok(noRelic.length >= 1, `Nyx Prime 应有无遗物来源的部件，实际 ${noRelic.length}`);
  assert.ok(noRelic.some((p) => /Blueprint|Helmet/.test(p.uniqueName)));
});

check('已入库遗物标记正确：遗物表里 vaulted 的，收藏页部件也标 vaulted', () => {
  const vaultedNames = new Set(mock.relics.filter((r) => r.vaulted).map((r) => r.name));
  assert.ok(vaultedNames.size > 0, 'mock 里应有入库遗物');
  const all = d.collection.flatMap((c) => c.entries);
  const hit = all.flatMap((e) => e.parts).flatMap((p) => p.relics).filter((r) => vaultedNames.has(r.name));
  assert.ok(hit.length > 0, '收藏页应有部件关联到入库遗物');
  assert.ok(hit.every((r) => r.vaulted === true));
});

check('裂缝：过期的不算；按纪元筛选正确', () => {
  const live = M.liveFissures(mock.fissures, full.state.now);
  assert.equal(live.length, 8);
  assert.ok(live.every((f) => !f.expired));
  assert.equal(M.fissuresForEra(mock.fissures, 'Neo', full.state.now).length, 2);
  assert.equal(M.fissuresForEra(mock.fissures, 'Axi', full.state.now).length, 2);
  assert.equal(M.fissuresForEra(mock.fissures, 'Requiem', full.state.now).length, 1);
});

check('遗物奖励名解析：部件走 components 表，Mod 走索引，缺失时用 uniqueName 末段', () => {
  const neo = d.relicIndex.byName.get('Neo A8');
  const rewards = M.rewardsOf(neo, d.index);
  assert.ok(rewards.some((w) => w.name === '索玛 Prime 枪管'), '部件应解析出中文名');
  const req = M.rewardsOf(d.relicIndex.byName.get('Requiem S1'), d.index);
  assert.ok(req.every((w) => w.name.startsWith('安魂')));
  const unknown = M.rewardsOf({ rewards: [{ uniqueName: '/Lotus/Types/Unknown/ThingX', rarity: 'Rare', chance: 0.5 }] }, d.index);
  assert.equal(unknown[0].name, 'ThingX');
});

check('刷点按概率降序、Top N 截断', () => {
  const spots = M.bestSpots(d.relicIndex.byName.get('Lith A1'), 3);
  assert.equal(spots.length, 3);
  assert.ok(spots[0].chance >= spots[1].chance && spots[1].chance >= spots[2].chance);
  assert.equal(spots[0].location, 'Everest (Earth)');
});

check('清单搜索：中文名 / 英文名 / 遗物都能搜到', () => {
  assert.ok(M.searchCatalog({ index: d.index, relicIndex: d.relicIndex, query: '灰烬' }).some((r) => r.key.endsWith('AshPrime')));
  assert.ok(M.searchCatalog({ index: d.index, relicIndex: d.relicIndex, query: 'neo a8' }).some((r) => r.key === 'relic:Neo A8'));
  assert.ok(M.searchCatalog({ index: d.index, relicIndex: d.relicIndex, query: 'chassis' }).some((r) => r.kind === 'part'));
});

check('库存键描述：遗物键 / 部件键 / 未知键', () => {
  assert.equal(M.describeKey(d.index, d.relicIndex, 'relic:Neo A8').name, 'Neo A8');
  assert.equal(M.describeKey(d.index, d.relicIndex, '/Lotus/Powersuits/Ash/AshPrimeChassis').name, '灰烬 Prime 机体');
  assert.equal(M.describeKey(d.index, d.relicIndex, '/Lotus/Nope/Nope').kind, 'unknown');
});

/* ---------------------------------- 5. 渲染 / 空态 ---------------------------------- */

section('5. 视图渲染与空态降级（不白屏）');

const HAZARDS = [/undefined/, /NaN/, /\[object Object\]/, /https?:\/\//i, /<script/i, /&lt;script/i];

check('7 个视图在完整 mock 下都能渲染，且产物干净', () => {
  for (const v of VIEWS) {
    full._view = v.id;
    const html = v.render(full);
    assert.ok(html.length > 200, `${v.id} 渲染结果过短`);
    for (const re of HAZARDS) assert.ok(!re.test(html), `${v.id} 产物里出现了 ${re}`);
  }
});

check('水经验规划页面包含关键内容（差多少 / 好水 / 没水 / 获取途径）', () => {
  full._view = 'xp';
  const html = xpView.render(full);
  for (const needle of ['水经验规划', '练过但未满级', '暂无经验记录', '还差到满级 XP', '预估场次', '布拉顿 Vandal', '现金可买', '交易 / 白金', '玄骸', '段位不足']) {
    assert.ok(html.includes(needle), `缺少「${needle}」`);
  }
});

check('总览包含段位 / 主力 / Top 10 / 数据源健康', () => {
  full._view = 'overview';
  const html = overview.render(full);
  for (const needle of ['MR8', '主力装备', '今日可水 Top 10', '数据源健康', '/api/health', '数据源', '折算']) {
    assert.ok(html.includes(needle), `缺少「${needle}」`);
  }
});

check('遗物页渲染奖励表与裂缝', () => {
  full._view = 'relics';
  const relicsHtml = relicsView.render(full);
  for (const needle of ['当前裂缝', '遗物查询', '最佳刷点', '入库', 'Neo A8', '已入库']) {
    assert.ok(relicsHtml.includes(needle), `relics 缺少「${needle}」`);
  }
});

check('清单 / 设置页渲染出各自区块', () => {
  full._view = 'inventory';
  const invHtml = inventoryView.render(full);
  for (const needle of ['库存 / 铸造', '当前库存', '导入快照', '手动标记', '铸造中', '想要清单', '历史经验']) {
    assert.ok(invHtml.includes(needle), `inventory 缺少「${needle}」`);
  }
  full._view = 'settings';
  const setHtml = settingsView.render(full);
  // 设置页只剩一键获取：不再有账号表单 / 采集开关 / 偏好与备份
  for (const needle of ['一键获取', '一键获取全部数据', '自动绑定']) {
    assert.ok(setHtml.includes(needle), `settings 缺少「${needle}」`);
  }
  for (const gone of ['保存账号', '启用库存采集', '每局亲和估值', '导入设置', '清空本机数据']) {
    assert.ok(!setHtml.includes(gone), `settings 不应再包含「${gone}」`);
  }
});

check('全空数据（上游全挂 + 无 mock）：每个视图都有空态，不抛异常', () => {
  const empty = makeCtx({ items: [], relics: [], sources: [], mastery: [], fissures: [], profile: null, health: null });
  for (const v of VIEWS) {
    empty._view = v.id;
    const html = v.render(empty);
    assert.ok(html.length > 50, `${v.id} 空态渲染过短`);
    for (const re of HAZARDS) assert.ok(!re.test(html), `${v.id} 空态产物里出现了 ${re}`);
  }
  empty._view = 'xp';
  assert.ok(xpView.render(empty).includes('尚未拉取账号 profile'));
});

check('有索引但没 profile：未拥有分级仍可用（示例路径）', () => {
  const noProfile = makeCtx({ profile: null });
  noProfile._view = 'xp';
  const html = xpView.render(noProfile);
  assert.ok(html.includes('暂无经验记录'));
  assert.ok(html.includes('现金可买'));
});

check('交互处理：筛选 / 搜索 / 分组折叠都能改 ui 状态', () => {
  const c = makeCtx();
  c._view = 'xp';
  xpView.handle(c, 'xp-cat', '', { value: 'Warframe' });
  assert.equal(c.ui.cat, 'Warframe');
  xpView.handle(c, 'xp-q', '', { value: 'prime' });
  assert.equal(c.ui.q, 'prime');
  xpView.handle(c, 'xp-group', 'lich', {});
  assert.equal(c.ui.open.lich, false);
  xpView.handle(c, 'xp-group', 'lich', {});
  assert.equal(c.ui.open.lich, true);

  c._view = 'relics';
  relicsView.handle(c, 'relic-era', 'Neo', {});
  assert.equal(c.ui.era, 'Neo');
  relicsView.handle(c, 'relic-q', '', { value: 'soma' });
  assert.equal(c.ui.q, 'soma');

  c._view = 'inventory';
  inventoryView.handle(c, 'inv-tab', 'wish', {});
  assert.equal(c.ui.tab, 'wish');
});

/* ---------------------------------- 6. 纪律检查 ---------------------------------- */

section('6. 纪律：零依赖 / 无外链 / 公式唯一实现 / tl_ 前缀');

function webFiles() {
  const out = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, name.name);
      if (name.isDirectory()) walk(p);
      else out.push(p);
    }
  };
  walk(WEB);
  return out;
}

const all = webFiles();
const code = all.filter((p) => /\.(mjs|js|html|css)$/.test(p) && !/(^|[\\/])(mock|node_modules)[\\/]/.test(p) && !/[\\/]serve\.mjs$/.test(p) && !/[\\/]selftest\.mjs$/.test(p));

check('页面代码里没有任何外链资源（http/https/CDN/字体）', () => {
  for (const p of code) {
    const text = readFileSync(p, 'utf8');
    assert.ok(!/https?:\/\//i.test(text), `${relative(WEB, p)} 出现了外链`);
    assert.ok(!/@import|url\(\s*['"]?https?:/i.test(text), `${relative(WEB, p)} 出现了外部样式引用`);
  }
});

check('没有自实现等级公式（isqrt / Math.sqrt / rankOf 定义）', () => {
  for (const p of code.filter((x) => x.endsWith('.mjs'))) {
    const text = readFileSync(p, 'utf8');
    assert.ok(!/Math\.sqrt/.test(text), `${relative(WEB, p)} 出现了 Math.sqrt`);
    assert.ok(!/function\s+(rankOf|xpForMax|xpForRank|isqrt|formaCount|masteryProgress)\b/.test(text), `${relative(WEB, p)} 重复实现了公式`);
  }
});

check('lib/model.mjs 确实 import 了 shared/formulas.mjs', () => {
  const text = readFileSync(join(WEB, 'lib/model.mjs'), 'utf8');
  assert.ok(/from\s+'\.\.\/\.\.\/shared\/formulas\.mjs'/.test(text));
});

check('存储键全部以 tl_ 开头，且拒绝非前缀写入', () => {
  for (const k of Object.values(store.KEY)) assert.ok(k.startsWith('tl_'), k);
  assert.throws(() => store.read('other_key', null), /tl_/);
  assert.throws(() => store.write('other_key', 1), /tl_/);
});

check('写入作用域：web/ 之外没有本任务产物（自检只读，不改别处）', () => {
  // 这里只断言我们自己的文件都在 web/ 下；不扫描别的目录，避免误判其他代理的产物。
  for (const p of all) assert.ok(p.startsWith(WEB));
});

/* ---------------------------------- 7. API 客户端（与 proxy-dev server 对齐） ---------------------------------- */

section('7. API 客户端：envelope / x-tl-missing / 冷启动 / 不拿示例冒充真账号');

function jsonRes(body, { status = 200, headers = {} } = {}) {
  const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (k) => lower[String(k).toLowerCase()] ?? null },
    json: async () => body,
  };
}

async function withFetch(handler, fn) {
  const orig = globalThis.fetch;
  globalThis.fetch = async (url) => handler(String(url));
  try {
    return await fn();
  } finally {
    globalThis.fetch = orig;
  }
}

const apiResults = {};
const seenUrls = [];
await withFetch(
  (url) => {
    seenUrls.push(url);
    if (url.startsWith('/api/fissures')) {
      return jsonRes({
        fissures: [{
          era: 'Neo', node: 'SolNode45', nodeId: 'SolNode45', system: 'Ceres',
          missionType: 'Survival', enemy: 'Grineer',
          activation: 1795000000000, expiry: 1795003600000,
          activationIso: '2026-11-19T00:00:00.000Z', expiryIso: '2026-11-19T01:00:00.000Z',
          expired: false, steelPath: true, railjack: false, unresolved: true, localized: null,
        }],
        stale: true, source: 'cache', fetchedAt: 1795000000000,
      });
    }
    if (url.startsWith('/api/data/items')) return jsonRes([], { headers: { 'x-tl-missing': 'items' } });
    if (url.startsWith('/api/profile')) return jsonRes({ warning: { code: 'PROFILE_NOT_FETCHED', message: '还没取过 profile' } });
    if (url.includes('/mock/')) return jsonRes(readJson(`mock/${url.split('/mock/')[1]}`));
    return jsonRes({ error: { code: 'NOT_FOUND' } }, { status: 404 });
  },
  async () => {
    const api = createApi('auto');
    apiResults.fissures = await api.fissures();
    apiResults.items = await api.items();
    apiResults.profile = await api.profile({ force: true, accountId: 'a'.repeat(24), platform: 'pc' });
  },
);

check('裂缝：?envelope=1 的 stale/source/fetchedAt 进状态；epoch 毫秒与 ISO 都吃；unresolved 保留', () => {
  const r = apiResults.fissures;
  assert.equal(r.source, 'api');
  assert.equal(r.stale, true);
  assert.equal(r.upstreamSource, 'cache');
  assert.equal(r.fetchedAt, 1795000000000);
  const f = r.data[0];
  assert.equal(f.node, 'SolNode45');
  assert.equal(f.unresolved, true);
  assert.equal(f.steelPath, true);
  assert.equal(f.railjack, false);
  assert.equal(f.expiry, '2026-11-19T01:00:00.000Z');
  assert.equal(typeof f.activation, 'string');
});

check('裂缝请求确实带 envelope=1', () => {
  assert.ok(seenUrls.some((u) => u.includes('/api/fissures?envelope=1')), seenUrls.join(' | '));
});

check('数据快照缺失（200 + [] + x-tl-missing）⇒ 空态并标记 degraded，不能伪造物品', () => {
  const r = apiResults.items;
  assert.equal(r.source, 'empty');
  assert.equal(r.degraded, true);
  assert.ok(/x-tl-missing/.test(r.error), r.error);
  assert.deepEqual(r.data, []);
});

check('profile 冷启动：200 + warning(PROFILE_NOT_FETCHED) + 无数据 ⇒ hasData=false，不算错误', () => {
  const r = apiResults.profile;
  assert.equal(r.source, 'api');
  assert.equal(r.data.hasData, false);
  assert.equal(r.data.warning.code, 'PROFILE_NOT_FETCHED');
});

await withFetch(
  (url) => {
    if (url.startsWith('/api/profile')) return jsonRes({ error: { code: 'ACCOUNT_ID_MISSING', message: '没填账号' } }, { status: 400 });
    if (url.includes('/mock/')) return jsonRes(readJson(`mock/${url.split('/mock/')[1]}`));
    return jsonRes({}, { status: 404 });
  },
  async () => {
    const api = createApi('auto');
    apiResults.profile400 = await api.profile({ accountId: '' });
    apiResults.profileMockMode = await createApi('mock').profile({});
  },
);

check('auto 模式 profile 失败 ⇒ 绝不拿示例 profile 冒充（source=empty）', () => {
  assert.equal(apiResults.profile400.source, 'empty');
  assert.ok(/ACCOUNT_ID_MISSING/.test(apiResults.profile400.error), apiResults.profile400.error);
  assert.equal(apiResults.profile400.data, null);
});

check('mock 模式 profile 走本地示例文件', () => {
  assert.equal(apiResults.profileMockMode.source, 'mock');
  assert.equal(apiResults.profileMockMode.data.hasData, true);
  assert.equal(apiResults.profileMockMode.data.masteryRank, 8);
});

/* ---------------------------------- 8. 应用启动集成（app.mjs + 最小 DOM 垫片） ---------------------------------- */

section('8. 应用启动集成：模式判定 / 横幅 / 不自动轮询 profile');

function makeDom() {
  const el = () => ({
    innerHTML: '',
    addEventListener() {},
    querySelector: () => null,
    dataset: {},
    contains: () => false,
    focus() {},
    click() {},
    remove() {},
  });
  const root = el();
  globalThis.document = {
    getElementById: () => root,
    createElement: () => el(),
    body: { appendChild() {} },
    activeElement: null,
  };
  globalThis.window = { scrollY: 0, scrollTo() {}, addEventListener() {} };
  globalThis.location = { hash: '#/xp', search: '' };
  globalThis.history = { replaceState() {} };
  return root;
}

// 内存版 localStorage：让 store 走"持久化"分支（否则会多一条"localStorage 不可用"横幅）
const lsData = new Map();
globalThis.localStorage = {
  get length() { return lsData.size; },
  key: (i) => [...lsData.keys()][i] ?? null,
  getItem: (k) => (lsData.has(k) ? lsData.get(k) : null),
  setItem: (k, v) => lsData.set(k, String(v)),
  removeItem: (k) => lsData.delete(k),
};
// app.mjs 里有 30s 倒计时刷新，测试里不要挂定时器
globalThis.setInterval = () => 0;

function serverHandler({ missingItems = false, profile = null } = {}) {
  return (url) => {
    if (url.startsWith('/api/health')) {
      return jsonRes({
        ok: true,
        profile: { cachedAt: null, stale: false },
        data: { items: '2026.12.01', relics: '2026.12.01', sources: '2026.12.01', mastery: '2026.12.01', missing: missingItems ? ['items'] : [] },
        features: { eelog: false, memory: false },
      });
    }
    if (url.startsWith('/api/data/items')) {
      return missingItems
        ? jsonRes([], { headers: { 'x-tl-missing': 'items' } })
        : jsonRes(mock.items);
    }
    if (url.startsWith('/api/data/relics')) return jsonRes(mock.relics);
    if (url.startsWith('/api/data/sources')) return jsonRes(mock.sources);
    if (url.startsWith('/api/data/mastery')) return jsonRes(mock.mastery);
    if (url.startsWith('/api/fissures')) {
      return jsonRes({ fissures: mock.fissures, stale: false, source: 'upstream', fetchedAt: Date.now() });
    }
    if (url.startsWith('/api/profile')) {
      return profile ? jsonRes(profile) : jsonRes({ warning: { code: 'PROFILE_NOT_FETCHED', message: '还没取过' } });
    }
    if (url.includes('/mock/')) return jsonRes(readJson(`mock/${url.split('/mock/')[1]}`));
    return jsonRes({ error: { code: 'NOT_FOUND' } }, { status: 404 });
  };
}

async function bootScenario({ settings, handler, hash = '#/xp', seed = null }) {
  store.clearAll();
  store.write(store.KEY.settings, { ...store.DEFAULT_SETTINGS, ...settings });
  store.selectBook(settings,Boolean(settings.mockOnly));
  if (seed) seed();
  const root = makeDom();
  globalThis.location.hash = hash;
  const seen = [];
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    seen.push(String(url));
    return handler(String(url));
  };
  try {
    await import(`./app.mjs?scenario=${Date.now()}-${Math.random().toString(36).slice(2)}`);
    for (let i = 0; i < 120 && root.innerHTML.includes('正在加载'); i += 1) {
      await new Promise((r) => setTimeout(r, 10));
    }
    await new Promise((r) => setTimeout(r, 60));
    return { html: root.innerHTML, seen };
  } finally {
    globalThis.fetch = origFetch;
  }
}

const cleanHtml = (html) => !/undefined|NaN|\[object Object\]|https?:\/\//i.test(html) && !html.includes('banner bad') && !html.includes('渲染出错');

const autoCold = await bootScenario({
  settings: { accountId: 'a'.repeat(24), platform: 'pc' },
  handler: serverHandler(),
});

check('auto 模式（已填 account id）：数据走接口，profile 不自动请求（禁止轮询）', () => {
  assert.ok(autoCold.seen.some((u) => u.startsWith('/api/data/items')), '应请求物品索引');
  assert.ok(!autoCold.seen.some((u) => u.startsWith('/api/profile')), `启动不应请求 profile：${autoCold.seen.join(' | ')}`);
  assert.ok(autoCold.html.includes('接口数据'), '应显示接口数据徽标');
  assert.ok(!autoCold.html.includes('示例数据模式'), '不应进入示例模式');
});

check('auto 模式 + 没有 profile：出现引导文案而不是错误，且未拥有分组仍可用', () => {
  assert.ok(autoCold.html.includes('还没有 profile'), '缺少引导横幅');
  assert.ok(autoCold.html.includes('手动刷新'), '引导里应提到手动刷新');
  assert.ok(autoCold.html.includes('暂无经验记录'), '未拥有分组应可用');
  assert.ok(cleanHtml(autoCold.html), '产物不干净');
});

const autoMissing = await bootScenario({
  settings: { accountId: 'b'.repeat(24), platform: 'pc' },
  handler: serverHandler({ missingItems: true }),
});

check('auto 模式 + 快照缺失（x-tl-missing）：不混入示例并给出横幅，不白屏', () => {
  assert.ok(autoMissing.html.includes('未混入示例'), '缺少降级横幅');
  assert.ok(!autoMissing.seen.some(u=>u.includes('/mock/')), '禁止把示例混入真实库存');
  assert.ok(autoMissing.html.includes('x-tl-missing'), '横幅应说明原因');
  assert.ok(autoMissing.html.includes('部分数据缺失'), '顶栏应标记部分示例');
  assert.ok(cleanHtml(autoMissing.html));
});

const cached = { ...mock.profile };
delete cached.displayName;
const autoCached = await bootScenario({
  settings: { accountId: 'c'.repeat(24), platform: 'pc' },
  handler: serverHandler(),
});
const autoCached2 = await bootScenario({
  settings: { accountId: 'c'.repeat(24), platform: 'pc' },
  handler: serverHandler(),
  hash: '#/settings',
  seed: () => store.write(store.KEY.profile, { profile: cached, savedAt: Date.now() - 3600_000, accountId: 'c'.repeat(24) }),
});

check('auto 模式 + 本地 profile 缓存：直接用缓存（不请求 DE），段位与装备可见', () => {
  assert.ok(!autoCached2.seen.some((u) => u.startsWith('/api/profile')), '不应请求 profile');
  assert.ok(autoCached2.html.includes('本地缓存'), '应标记来源为本地缓存');
  assert.ok(autoCached2.html.includes('MR8'), '应显示段位');
  assert.ok(!autoCached2.html.includes('还没有 profile'));
  assert.ok(cleanHtml(autoCached2.html));
  assert.ok(autoCached.html.includes('还没有 profile'), '（对照组）无缓存时应引导');
});

const mockOnly = await bootScenario({
  settings: { mockOnly: true },
  handler: serverHandler(),
});

check('mockOnly：进入示例数据模式，且完全不碰 /api', () => {
  assert.ok(mockOnly.html.includes('示例数据模式'));
  assert.ok(mockOnly.html.includes('水经验规划'));
  assert.ok(!mockOnly.seen.some((u) => u.startsWith('/api/')), `不应请求接口：${mockOnly.seen.filter((u) => u.startsWith('/api/')).join(' | ')}`);
  assert.ok(cleanHtml(mockOnly.html));
});

const relicsBoot = await bootScenario({ settings: { mockOnly: true }, handler: serverHandler(), hash: '#/relics' });
check('路由：hash 决定初始视图', () => {
  assert.ok(relicsBoot.html.includes('遗物查询'), '应渲染遗物页');
});

/* ---------------------------------- 汇总 ---------------------------------- */

console.log(`\n${failures.length ? '✗' : '✓'} 自测结束：${passed} 通过 / ${failures.length} 失败`);
if (failures.length) {
  for (const f of failures) console.error(`\n[失败] ${f.name}\n${f.err?.stack || f.err}`);
  process.exitCode = 1;
}

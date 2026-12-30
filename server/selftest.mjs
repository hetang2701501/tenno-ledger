// server 自检：只测纯函数 + 注入了假 fetch 的服务层。**不发任何网络请求、不写任何文件。**
//   node server/selftest.mjs
// （qa 的正式回归在 tests/；这里只是后端自己的快速自检，方便改完立刻验证。）

import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { TtlCache, TokenBucket } from './cache.mjs';
import { readJsonFile } from './fsjson.mjs';
import { buildItemIndex, buildNodeIndex, versionFromManifest } from './datastore.mjs';
import { createSettings, normalizeAccountId, normalizePlatform } from './settings.mjs';
import {
  buildProfileView,
  parseXpInfo,
  parseWeapons,
  parseEquipped,
  pickMains,
  inferCategory,
  slotForCategory,
  buildProfileUrl,
  createProfileService,
  emptyProfileView,
  createMemoryGuardStore,
  createFileGuardStore,
  serializeGuardState,
  parseGuardState,
  PROFILE_COOLDOWN_MS,
  PROFILE_DEFAULT_BACKOFF_MS,
} from './profile.mjs';
import { parseFissures, toEpochMs, eraOf, missionTypeLabel, createWorldStateService } from './worldstate.mjs';
import { summarizeOrders, normalizeItemName, buildOrdersUrl, createMarketService } from './market.mjs';
import { normalizeEeLogSummary, emptyEeLogSummary } from './eelog.mjs';
import { normalizeInventory, emptyInventory, normalizeM1Status, inventoryReason, createInventoryService } from './inventory.mjs';
import { scrubIdentity } from './scrub.mjs';
import { maskAccountId } from './http.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const fixtures = (name) => path.join(HERE, 'fixtures', name);

let passed = 0;
const failures = [];
async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  ok  ${name}`);
  } catch (err) {
    failures.push({ name, err });
    console.log(`FAIL  ${name}\n      ${err?.message || err}`);
  }
}

const profilePayload = (await readJsonFile(fixtures('profile.synthetic.json'))).data;
const itemsRaw = (await readJsonFile(fixtures('items.synthetic.json'))).data;
const ordersRaw = (await readJsonFile(fixtures('market.orders.synthetic.json'))).data;
const nodesRaw = (await readJsonFile(fixtures('nodes.synthetic.json'))).data;
const itemIndex = buildItemIndex(itemsRaw);

console.log('cache');
await test('TTL：未过期 fresh，过期后 stale 但仍可读', () => {
  const c = new TtlCache({ ttlMs: 1000 });
  c.set('k', 1, 0);
  assert.equal(c.read('k', 500).fresh, true);
  const stale = c.read('k', 1500);
  assert.equal(stale.fresh, false);
  assert.equal(stale.value, 1);
  assert.equal(c.read('missing', 0), null);
});
await test('TokenBucket：3 rps 用尽后需要等待', () => {
  let t = 0;
  const b = new TokenBucket({ capacity: 3, refillPerSec: 3, now: () => t });
  assert.equal(b.take(), 0);
  assert.equal(b.take(), 0);
  assert.equal(b.take(), 0);
  assert.ok(b.take() > 0);
  t = 1000;
  assert.equal(b.take(), 0);
});

console.log('profile 纯函数');
await test('parseXpInfo：去重取最大 xp，忽略脏条目', () => {
  const xp = parseXpInfo(profilePayload);
  assert.equal(xp.length, 11);
  const nikana = xp.filter((e) => e.uniqueName.endsWith('PrimeNikana'));
  assert.equal(nikana.length, 1);
  assert.equal(nikana[0].xp, 450000);
});
await test('parseWeapons：顶层与 Results[0].Stats 两种位置都认', () => {
  assert.equal(parseWeapons(profilePayload).length, 5);
  const topLevel = { Stats: { Weapons: [{ type: '/Lotus/A', equipTime: 1 }] } };
  assert.deepEqual(parseWeapons(topLevel), [{ uniqueName: '/Lotus/A', equipTime: 1 }]);
});
await test('pickMains：按 equipTime 降序分槽，守护武器不抢槽', () => {
  const mains = pickMains(parseWeapons(profilePayload), itemIndex);
  assert.equal(mains.melee.uniqueName.endsWith('PrimeNikana'), true);
  assert.equal(mains.primary.uniqueName.endsWith('PrimeSoma'), true);
  assert.equal(mains.secondary.uniqueName.endsWith('PrimeLex'), true);
  // equipTime 最高的其实是守护武器 PrimeVigil（99999.9），它绝不能占任何槽
  assert.ok(!Object.values(mains).some((m) => m.uniqueName.includes('SentinelWeapons')));
});
await test('buildProfileView：40 级上限物品在 30 级不算满级', () => {
  const view = buildProfileView(profilePayload, { itemsByUniqueName: itemIndex, fetchedAt: 0 });
  const brakk = view.items.find((i) => i.name === 'Kuva Brakk');
  assert.equal(brakk.cap, 40);
  assert.equal(brakk.rank, 30);
  assert.equal(brakk.maxed, false);
  assert.equal(brakk.xpToMax, 350000);
  const paracesis = view.items.find((i) => i.name === 'Paracesis');
  assert.equal(paracesis.maxed, true);
});
await test('buildProfileView：未解析物品保留 uniqueName 并标 unresolved', () => {
  const view = buildProfileView(profilePayload, { itemsByUniqueName: itemIndex, fetchedAt: 0 });
  const frost = view.items.find((i) => i.uniqueName.endsWith('/Frost/Frost'));
  assert.equal(frost.unresolved, true);
  assert.equal(frost.name, frost.uniqueName);
  assert.equal(frost.category, 'Warframe'); // 靠 inferCategory 兜底
});
await test('buildProfileView：totals / stale / formaHint', () => {
  const view = buildProfileView(profilePayload, { itemsByUniqueName: itemIndex, fetchedAt: 0, stale: true });
  assert.equal(view.stale, true);
  assert.equal(view.totals.maxedCount, 6);
  assert.equal(view.totals.unmasteredOwnedCount, 5);
  assert.equal(view.totals.totalXp, 5645000);
  const excal = view.items.find((i) => i.name === 'Excalibur');
  assert.equal(excal.formaHint, 0);
});
await test('buildProfileView：Stats.Weapons 没有战甲时用 LoadOutInventory 兜底', () => {
  const payload = {
    Results: [
      {
        DisplayName: 'x',
        PlayerLevel: 1,
        LoadOutInventory: {
          Powersuit: '/Lotus/Powersuits/Excalibur/Excalibur',
          XPInfo: [{ ItemType: '/Lotus/Powersuits/Excalibur/Excalibur', XP: 1000 }],
        },
        Stats: { Weapons: [] },
      },
    ],
  };
  const view = buildProfileView(payload, { itemsByUniqueName: itemIndex, fetchedAt: 0 });
  assert.equal(view.mains.warframe.name, 'Excalibur');
  assert.equal(view.mains.warframe.source, 'loadout');
  assert.equal(view.mains.warframe.equipTime, null);
});
await test('parseEquipped / inferCategory / slotForCategory / buildProfileUrl', () => {
  assert.deepEqual(parseEquipped({ Powersuit: '/Lotus/A', Weapon: '/Lotus/B', HeavyWeapon: '/Lotus/C' }), [
    { slot: 'warframe', uniqueName: '/Lotus/A' },
    { slot: 'primary', uniqueName: '/Lotus/B' },
    { slot: 'melee', uniqueName: '/Lotus/C' },
  ]);
  assert.equal(inferCategory('/Lotus/Types/Sentinels/SentinelWeapons/X'), 'Sentinel');
  assert.equal(inferCategory('/Lotus/Weapons/Tenno/Melee/Swords/X'), 'Melee');
  assert.equal(slotForCategory('Warframe'), 'warframe');
  assert.equal(slotForCategory('Sentinel'), null);
  assert.equal(
    buildProfileUrl('ps4', '0123456789abcdef01234567'),
    'https://api-ps4.warframe.com/cdn/getProfileViewingData.php?playerId=0123456789abcdef01234567',
  );
});
await test('emptyProfileView：空但结构完整', () => {
  const v = emptyProfileView({ warning: { code: 'X', message: 'y' } });
  assert.deepEqual(v.items, []);
  assert.equal(v.stale, true);
  assert.equal(v.warning.code, 'X');
});

console.log('profile 服务层（假 fetch，零网络、零写入）');
// guardStore 用内存版：两个实例共享同一个 store 即可模拟「重启服务」（缓存丢、守卫留）。
function makeService({ fetchImpl, env = {}, guardStore = createMemoryGuardStore(), nowRef = { t: 1_000_000 }, cache = null } = {}) {
  const calls = [];
  const fakeFetch = async (url, opts) => {
    calls.push(url);
    return fetchImpl(url, opts, calls.length);
  };
  const settings = createSettings({ env: { WF_ACCOUNT_ID: '0123456789abcdef01234567', ...env }, logger: { warn() {}, info() {} } });
  const dataStore = {
    itemsIndex: async () => itemIndex,
    load: async () => ({ ok: false, data: null }),
  };
  const profileCache = cache ?? new TtlCache({ ttlMs: 60 * 60 * 1000 });
  const service = createProfileService({
    settings,
    dataStore,
    fetchJson: fakeFetch,
    cache: profileCache,
    logger: { warn() {}, info() {}, error() {} },
    now: () => nowRef.t,
    env,
    guardStore,
  });
  return { service, calls, cache: profileCache, settings, guardStore, nowRef, advance: (ms) => { nowRef.t += ms; } };
}
const okPayload = { status: 200, ok: true, json: profilePayload, text: '', headers: null, ms: 1, error: null };
const forbidden = { status: 403, ok: false, json: null, text: '', headers: null, ms: 1, error: null };

await test('未配置 account id ⇒ 400 ACCOUNT_ID_MISSING，不请求上游', async () => {
  const { service, calls } = makeService({ fetchImpl: async () => okPayload, env: { WF_ACCOUNT_ID: '' } });
  const r = await service.get({});
  assert.equal(r.status, 400);
  assert.equal(r.body.error.code, 'ACCOUNT_ID_MISSING');
  assert.equal(calls.length, 0);
});
await test('冷启动 0 请求：没取过数据时必须手动刷新', async () => {
  const { service, calls } = makeService({ fetchImpl: async () => okPayload });
  const r = await service.get({});
  assert.equal(r.status, 400);
  assert.equal(r.body.error.code, 'PROFILE_NOT_FETCHED');
  assert.equal(calls.length, 0, '冷启动绝不能请求 DE');
  const again = await service.get({});
  assert.equal(again.body.error.code, 'PROFILE_NOT_FETCHED');
  assert.equal(calls.length, 0, '反复调用也不能请求');
  assert.equal(service.status().hasData, false);
  // 只有 force=1 才会真的请求
  const forced = await service.get({ force: true });
  assert.equal(forced.status, 200);
  assert.equal(calls.length, 1);
});
await test('手动刷新后缓存新鲜 ⇒ 不再请求上游', async () => {
  const { service, calls, advance } = makeService({ fetchImpl: async () => okPayload });
  const first = await service.get({ force: true });
  assert.equal(first.status, 200);
  assert.equal(first.body.stale, false);
  assert.equal(calls.length, 1);
  advance(60_000);
  const second = await service.get({});
  assert.equal(calls.length, 1, '缓存命中不应再请求');
  assert.equal(second.body.stale, false);
});
await test('缓存过期但非 force ⇒ 绝不请求上游（禁止轮询），返回 stale', async () => {
  const { service, calls, advance } = makeService({ fetchImpl: async () => okPayload });
  await service.get({ force: true });
  advance(2 * 60 * 60 * 1000);
  const r = await service.get({});
  assert.equal(calls.length, 1);
  assert.equal(r.body.stale, true);
  assert.equal(r.body.warning.code, 'PROFILE_CACHE_STALE');
});
await test('force 冷却：10 分钟内不请求', async () => {
  const { service, calls, advance } = makeService({ fetchImpl: async () => okPayload });
  await service.get({ force: true });
  advance(5 * 60 * 1000);
  const r = await service.get({ force: true });
  assert.equal(calls.length, 1);
  assert.equal(r.body.warning.code, 'PROFILE_COOLDOWN');
  assert.equal(r.body.stale, false, '缓存还在 1 小时有效期内，不该标 stale');
  advance(PROFILE_COOLDOWN_MS);
  const r2 = await service.get({ force: true });
  assert.equal(calls.length, 2, '冷却结束后手动刷新才真的请求');
  assert.equal(r2.body.stale, false);
});
await test('403 ⇒ 立即退避、不重试、返回缓存 + stale', async () => {
  let n = 0;
  const { service, calls, advance } = makeService({
    fetchImpl: async () => (++n === 1 ? okPayload : forbidden),
  });
  await service.get({ force: true }); // 第一次成功，拿到缓存
  advance(2 * 60 * 60 * 1000);
  const blocked = await service.get({ force: true });
  assert.equal(blocked.body.stale, true);
  assert.equal(blocked.body.warning.code, 'PROFILE_UPSTREAM_BLOCKED');
  assert.equal(blocked.body.items.length, 11, '应返回缓存里的数据');
  const before = calls.length;
  advance(PROFILE_COOLDOWN_MS + 1000);
  const again = await service.get({ force: true });
  assert.equal(calls.length, before, '退避期内绝不再请求');
  assert.equal(again.body.warning.code, 'PROFILE_UPSTREAM_BLOCKED');
});
await test('403 且无缓存 ⇒ 空视图 + stale，不 5xx', async () => {
  const { service } = makeService({ fetchImpl: async () => forbidden });
  const r = await service.get({ force: true });
  assert.equal(r.status, 200);
  assert.equal(r.body.stale, true);
  assert.deepEqual(r.body.items, []);
});
await test('上游 500 / 网络错误 ⇒ 降级为缓存或空数据', async () => {
  const { service } = makeService({
    fetchImpl: async () => ({ status: 0, ok: false, json: null, text: '', headers: null, ms: 1, error: { code: 'NETWORK', message: 'fetch failed' } }),
  });
  const r = await service.get({ force: true });
  assert.equal(r.status, 200);
  assert.equal(r.body.warning.code, 'PROFILE_UPSTREAM_FAILED');
});
await test('WF_PROFILE_DISABLED=1 ⇒ 不请求上游', async () => {
  const { service, calls } = makeService({ fetchImpl: async () => okPayload, env: { WF_PROFILE_DISABLED: '1' } });
  const r = await service.get({ force: true });
  assert.equal(calls.length, 0);
  assert.equal(r.body.warning.code, 'PROFILE_UPSTREAM_DISABLED');
});
await test('账号变更 ⇒ 缓存作废，但冷却/退避守卫不动', async () => {
  const { service, cache } = makeService({ fetchImpl: async () => okPayload });
  await service.get({ force: true });
  assert.equal(cache.size, 1);
  const guardBefore = { ...service.state };
  service.invalidate();
  assert.equal(cache.size, 0);
  assert.equal(service.state.lastRequestAt, guardBefore.lastRequestAt, '换账号不能重置冷却');
  assert.equal(service.state.blockedUntil, guardBefore.blockedUntil, '换账号不能重置退避');
});

console.log('profile 守卫落盘（跨重启）');
await test('重启后冷却仍生效', async () => {
  const guardStore = createMemoryGuardStore();
  const a = makeService({ fetchImpl: async () => okPayload, guardStore });
  const first = await a.service.get({ force: true });
  assert.equal(first.status, 200);
  assert.equal(a.calls.length, 1);

  // 模拟重启：全新进程 = 空缓存 + 同一个守卫存储 + 时间继续往前走
  const b = makeService({ fetchImpl: async () => okPayload, guardStore, nowRef: a.nowRef });
  const blocked = await b.service.get({ force: true });
  assert.equal(b.calls.length, 0, '冷却期内重启也不能打请求');
  assert.equal(blocked.body.warning.code, 'PROFILE_COOLDOWN');
  assert.equal(blocked.body.stale, true);
  const noForce = await b.service.get({});
  assert.equal(noForce.body.error.code, 'PROFILE_NOT_FETCHED');
  assert.equal(b.calls.length, 0);

  b.advance(PROFILE_COOLDOWN_MS + 1000);
  const after = await b.service.get({ force: true });
  assert.equal(b.calls.length, 1, '冷却结束后才允许请求');
  assert.equal(after.body.stale, false);
});
await test('重启后 403 退避仍生效', async () => {
  const guardStore = createMemoryGuardStore();
  const a = makeService({ fetchImpl: async () => forbidden, guardStore });
  const first = await a.service.get({ force: true });
  assert.equal(first.body.warning.code, 'PROFILE_UPSTREAM_BLOCKED');
  assert.equal(a.calls.length, 1);

  const b = makeService({ fetchImpl: async () => okPayload, guardStore, nowRef: a.nowRef });
  const blocked = await b.service.get({ force: true });
  assert.equal(b.calls.length, 0, '退避期跨重启保持');
  assert.equal(blocked.body.warning.code, 'PROFILE_UPSTREAM_BLOCKED');
  assert.ok(b.service.status().blockedUntil, 'health 里要能看到退避截止时间');

  b.advance(PROFILE_DEFAULT_BACKOFF_MS + 1000);
  const after = await b.service.get({ force: true });
  assert.equal(b.calls.length, 1, '退避结束后才允许再试');
  assert.equal(after.body.stale, false);
});
await test('守卫落盘内容只有时间戳，不含任何账号数据', async () => {
  const text = serializeGuardState({ lastRequestAt: 1700000000000, blockedUntil: 1700003600000 }, 1700000000000);
  const parsed = JSON.parse(text);
  assert.deepEqual(Object.keys(parsed).sort(), ['blockedUntil', 'lastRequestAt', 'updatedAt', 'version']);
  assert.ok(!text.includes('0123456789abcdef01234567'), '账号 ID 绝不能落盘');
  assert.deepEqual(parseGuardState(text), { lastRequestAt: 1700000000000, blockedUntil: 1700003600000 });
});
await test('守卫文件缺失 / 损坏 / BOM ⇒ 视为无守卫，且不抛异常', async () => {
  assert.deepEqual(parseGuardState(''), { lastRequestAt: null, blockedUntil: null });
  assert.deepEqual(parseGuardState('{ not json'), { lastRequestAt: null, blockedUntil: null });
  assert.deepEqual(parseGuardState('\uFEFF{"lastRequestAt":"1700000000000"}'), { lastRequestAt: 1700000000000, blockedUntil: null });
  const missing = createFileGuardStore(path.join(HERE, '.cache', 'definitely-not-here.json'));
  assert.deepEqual(missing.load(), { lastRequestAt: null, blockedUntil: null });
});
await test('服务传给守卫存储的也只有两个时间戳', async () => {
  const saved = [];
  const spy = {
    kind: 'spy',
    path: null,
    load: () => ({ lastRequestAt: null, blockedUntil: null }),
    save: (state) => {
      saved.push({ ...state });
      return true;
    },
  };
  const { service } = makeService({ fetchImpl: async () => okPayload, guardStore: spy });
  await service.get({ force: true });
  assert.equal(saved.length, 1, '真实请求后必须立刻落盘');
  assert.deepEqual(Object.keys(saved[0]).sort(), ['blockedUntil', 'lastRequestAt']);
  assert.ok(!JSON.stringify(saved[0]).includes('0123456789abcdef01234567'));
});

console.log('worldstate 纯函数');
await test('toEpochMs：四种形状', () => {
  assert.equal(toEpochMs({ $date: { $numberLong: '1798005422679' } }), 1798005422679);
  assert.equal(toEpochMs({ $date: 1798005422679 }), 1798005422679);
  assert.equal(toEpochMs('1798005422'), 1798005422000);
  assert.equal(toEpochMs(1798005422679), 1798005422679);
  assert.equal(toEpochMs(null), null);
});
await test('eraOf / missionTypeLabel', () => {
  assert.equal(eraOf('VoidT3'), 'Neo');
  assert.equal(eraOf('Nope'), 'Unknown');
  assert.equal(missionTypeLabel('MT_SURVIVAL'), 'Survival');
  assert.equal(missionTypeLabel('MT_WHATEVER'), 'WHATEVER');
});
await test('parseFissures：只收 VoidT*，节点索引解析 + 过期过滤', () => {
  const nodeIndex = buildNodeIndex(nodesRaw, { '/Lotus/Language/Locations/Apollodorus': 'Apollodorus' });
  const ws = {
    ActiveMissions: [
      { Node: 'SolNode45', MissionType: 'MT_CAPTURE', Modifier: 'VoidT1', Activation: { $date: { $numberLong: '1000' } }, Expiry: { $date: { $numberLong: '2000' } } },
      { Node: 'SolNode59', MissionType: 'MT_SURVIVAL', Modifier: 'VoidT4', Activation: 1000, Expiry: 9_999_999_999_999, Hard: true },
      { Node: 'SolNode45', MissionType: 'MT_CAPTURE', Modifier: 'NotAFissure' },
    ],
    VoidStorms: [{ Node: 'CrewBattleNode530', ActiveMissionTier: 'VoidT2', Activation: 1000, Expiry: 9_999_999_999_999 }],
  };
  const list = parseFissures(ws, { nodeIndex, now: 5000 });
  assert.equal(list.length, 2, '过期的应被过滤，非裂缝应被忽略');
  const all = parseFissures(ws, { nodeIndex, now: 5000, includeExpired: true });
  assert.equal(all.length, 3);
  const lith = all.find((f) => f.era === 'Lith');
  assert.equal(lith.node, 'Apollodorus');
  assert.equal(lith.unresolved, false);
  assert.equal(lith.enemy, 'Grineer');
  assert.equal(lith.expired, true);
  const storm = all.find((f) => f.railjack);
  assert.equal(storm.era, 'Meso');
  assert.equal(storm.missionType, 'Railjack');
  assert.equal(storm.node, 'RuseWarField');
  assert.equal(storm.unresolved, false, 'data/nodes.json 里有这个节点');
  assert.equal(storm.localized, false, '名字只是从本地化键截的末段，不是真译名');
  const unknown = parseFissures(
    { ActiveMissions: [{ Node: 'SolNode999', MissionType: 'MT_SURVIVAL', Modifier: 'VoidT1', Activation: 1e12, Expiry: 9e12 }] },
    { nodeIndex, now: 5000 },
  );
  assert.equal(unknown[0].unresolved, true, 'data/nodes.json 没覆盖的节点要标 unresolved');
  assert.equal(unknown[0].node, 'SolNode999');
});

console.log('market');
await test('summarizeOrders：过滤不可见/非 pc/买单，min/median/count 正确', () => {
  const s = summarizeOrders(ordersRaw, { item: 'nikana_prime_set', platform: 'pc', updatedAt: 0 });
  assert.equal(s.count, 3);
  assert.equal(s.minSell, 45);
  assert.equal(s.median, 60);
  assert.equal(s.minSellOnline, 45);
  assert.equal(s.onlineCount, 2);
  assert.equal(s.quantity, 4);
  assert.ok(!('user' in s) && !JSON.stringify(s).includes('FakeSeller'));
});
await test('normalizeItemName / buildOrdersUrl', () => {
  assert.equal(normalizeItemName('Nikana_Prime_Set'), 'nikana_prime_set');
  assert.equal(normalizeItemName('../../etc/passwd'), null);
  assert.equal(buildOrdersUrl('x_y'), 'https://api.warframe.market/v2/orders/item/x_y');
});
await test('market 服务：429 退避 + 不重复请求', async () => {
  const cache = new TtlCache({ ttlMs: 10 * 60 * 1000 });
  let calls = 0;
  let nowMs = 0;
  const service = createMarketService({
    fetchJson: async () => {
      calls += 1;
      return { status: 429, ok: false, json: null, text: '', headers: { get: () => null }, ms: 1, error: null };
    },
    cache,
    logger: { warn() {} },
    now: () => nowMs,
  });
  const r = await service.price('nikana_prime_set');
  assert.equal(r.status, 200);
  assert.equal(r.body.stale, true);
  assert.equal(r.body.warning.code, 'MARKET_RATE_LIMITED');
  assert.equal(calls, 1);
  nowMs += 5_000;
  const r2 = await service.price('nikana_prime_set');
  assert.equal(calls, 1, '退避期内不再请求');
  assert.equal(r2.body.warning.code, 'MARKET_RATE_LIMITED');
  const bad = await service.price('!!!');
  assert.equal(bad.status, 400);
  assert.equal(bad.body.error.code, 'ITEM_REQUIRED');
});

await test('market 服务：成功路径 + 10min 缓存', async () => {
  const cache = new TtlCache({ ttlMs: 10 * 60 * 1000 });
  let calls = 0;
  let nowMs = 0;
  const service = createMarketService({
    fetchJson: async () => {
      calls += 1;
      return { status: 200, ok: true, json: ordersRaw, text: '', headers: { get: () => null }, ms: 1, error: null };
    },
    cache,
    logger: { warn() {} },
    now: () => nowMs,
  });
  const r = await service.price('nikana_prime_set');
  assert.equal(r.body.minSell, 45);
  assert.equal(r.body.stale, false);
  const again = await service.price('nikana_prime_set');
  assert.equal(calls, 1, '10 分钟内走缓存');
  assert.equal(again.body.source, 'cache');
  nowMs += 11 * 60 * 1000;
  await service.price('nikana_prime_set');
  assert.equal(calls, 2, '缓存过期后重新请求');
});

console.log('worldstate 服务层（假 fetch）');
await test('worldstate：上游挂 ⇒ 空数组/缓存 + stale，绝不 5xx', async () => {
  const cache = new TtlCache({ ttlMs: 60_000 });
  let nowMs = 0;
  let mode = 'ok';
  const ws = { ActiveMissions: [{ Node: 'SolNode45', MissionType: 'MT_CAPTURE', Modifier: 'VoidT1', Activation: 1e12, Expiry: 9e12 }] };
  const service = createWorldStateService({
    dataStore: { nodesIndex: async () => new Map() },
    fetchJson: async () =>
      mode === 'ok'
        ? { status: 200, ok: true, json: ws, text: '', headers: null, ms: 1, error: null }
        : { status: 0, ok: false, json: null, text: '', headers: null, ms: 1, error: { code: 'NETWORK', message: 'fetch failed' } },
    cache,
    logger: { warn() {} },
    now: () => nowMs,
  });
  const first = await service.fissures({});
  assert.equal(first.status, 200);
  assert.equal(first.body.length, 1);
  assert.equal(first.headers['x-tl-stale'], '0');
  nowMs += 120_000; // 缓存过期
  mode = 'fail';
  const degraded = await service.fissures({});
  assert.equal(degraded.status, 200);
  assert.equal(degraded.body.length, 1, '应回落到缓存');
  assert.equal(degraded.headers['x-tl-stale'], '1');
  const env = await service.fissures({ envelope: true });
  assert.equal(env.body.stale, true);
  assert.equal(env.body.warning.code, 'WORLDSTATE_UPSTREAM_FAILED');
  cache.clear();
  const empty = await service.fissures({});
  assert.deepEqual(empty.body, [], '没有缓存时返回空数组');
  assert.equal(empty.headers['x-tl-stale'], '1');
});

console.log('data / settings / 采集器');
await test('buildNodeIndex：数组形状 + 对象形状', () => {
  const fromArray = buildNodeIndex([{ uniqueName: 'SolNode1', name: 'A', systemName: 'Mercury', faction: 'FC_CORPUS' }]);
  assert.equal(fromArray.get('SolNode1').enemy, 'Corpus');
  assert.equal(buildNodeIndex(null).size, 0);
});
await test('versionFromManifest：多种 manifest 形状', () => {
  assert.equal(versionFromManifest({ files: { items: { version: 12 } } }, 'items'), 12);
  assert.equal(versionFromManifest({ items: 'v3' }, 'items'), 'v3');
  assert.equal(versionFromManifest({ version: '2026.12.23' }, 'items'), '2026.12.23');
  assert.equal(versionFromManifest(null, 'items'), null);
});
await test('settings：账号 ID 校验 / 平台归一化 / 不回显完整 ID', () => {
  assert.equal(normalizeAccountId('0123456789ABCDEF01234567'), '0123456789abcdef01234567');
  assert.equal(normalizeAccountId('nope'), null);
  assert.equal(normalizePlatform('xb1'), 'xbox');
  assert.equal(normalizePlatform('and'), 'mobile');
  const s = createSettings({ env: { WF_ACCOUNT_ID: '0123456789abcdef01234567' }, logger: { warn() {} } });
  const view = s.publicView();
  assert.equal(view.accountIdSet, true);
  assert.ok(!JSON.stringify(view).includes('0123456789abcdef01234567'));
  assert.equal(maskAccountId('0123456789abcdef01234567'), '0123…4567');
  const bad = s.update({ accountId: 'zz' });
  assert.equal(bad.ok, false);
  assert.equal(bad.error.code, 'ACCOUNT_ID_INVALID');
});
await test('eelog：归一化 + 脱敏；collector 未就绪给空结构', () => {
  const s = normalizeEeLogSummary({
    since: 1700000000,
    foundry: [{ item: 'Forma Blueprint', count: 2, at: 1700000001, accountId: 'secret' }],
    trades: [{ item: 'Nikana Prime Set', platinum: 80, at: '2026-12-01T00:00:00Z', nickname: 'Someone' }],
    purchases: [],
  });
  assert.equal(s.foundry[0].item, 'Forma Blueprint');
  assert.equal(s.foundry[0].count, 2);
  assert.ok(!('accountId' in s.foundry[0]));
  assert.ok(!('nickname' in s.trades[0]));
  const empty = emptyEeLogSummary();
  assert.equal(empty.available, false);
  assert.deepEqual(empty.foundry, []);
});
await test('inventory：归一化 + 脱敏 + 空结构', () => {
  const inv = normalizeInventory({
    capturedAt: 1700000000000,
    items: [{ uniqueName: '/Lotus/A', count: 1, xp: 900000, playerId: 'x' }],
    foundry: [{ uniqueName: '/Lotus/B', remainingSec: 3600 }],
  });
  assert.equal(inv.items[0].xp, 900000);
  assert.equal(inv.foundry[0].remainingSec, 3600);
  assert.equal(inv.capturedAt, new Date(1700000000000).toISOString());
  assert.ok(!JSON.stringify(scrubIdentity(inv)).includes('playerId'));
  assert.equal(emptyInventory().available, false);
});

console.log('M1 采集器状态透出');
await test('normalizeM1Status：原样透出 + enabled/reason 兜底', () => {
  const raw = { updatedAt: '2026-12-23T08:00:00.000Z', ok: false, code: 'MEMORY_READER_NO_SIGNATURE', message: '签名不可用' };
  const s = normalizeM1Status(raw);
  assert.equal(s.code, 'MEMORY_READER_NO_SIGNATURE', '原字段必须保留');
  assert.equal(s.message, '签名不可用');
  assert.equal(s.enabled, false, 'ok:false ⇒ enabled:false');
  assert.equal(s.reason, 'MEMORY_READER_NO_SIGNATURE', '没有 reason 就用 code');
  // collector 若已经写了 enabled/reason，绝不覆盖
  const explicit = normalizeM1Status({ enabled: true, reason: 'my-reason', ok: false });
  assert.equal(explicit.enabled, true);
  assert.equal(explicit.reason, 'my-reason');
  assert.deepEqual(normalizeM1Status(null), { enabled: false, reason: 'no-status-file' });
  assert.deepEqual(normalizeM1Status(null, 'status-file-broken'), { enabled: false, reason: 'status-file-broken' });
});
await test('inventoryReason：两个开关独立，主因 + 采集器原因', () => {
  const collectorDown = normalizeM1Status({ ok: false, code: 'MEMORY_READER_NO_SIGNATURE' });
  const collectorUp = normalizeM1Status({ ok: true });
  assert.equal(inventoryReason({ serverEnabled: false, status: collectorDown }), 'server-switch-off; collector: MEMORY_READER_NO_SIGNATURE');
  assert.equal(inventoryReason({ serverEnabled: false, status: normalizeM1Status(null) }), 'server-switch-off');
  assert.equal(inventoryReason({ serverEnabled: true, status: collectorDown }), 'MEMORY_READER_NO_SIGNATURE');
  assert.equal(inventoryReason({ serverEnabled: true, status: collectorUp, inventoryMissing: true }), 'inventory-file-missing');
});
await test('inventory 服务：501 错误体带 reason + collectorStatus；health 用 m1Status()', async () => {
  const service = createInventoryService({
    rootDir: HERE,
    settings: { memoryReader: false },
    logger: { warn() {} },
    statusCandidates: [path.join('fixtures', 'm1-status.synthetic.json')], // 只读合成 fixture
  });
  const status = await service.m1Status();
  assert.equal(status.code, 'MEMORY_READER_NO_SIGNATURE');
  assert.equal(status.enabled, false);
  assert.equal(status.reason, 'MEMORY_READER_NO_SIGNATURE');
  assert.ok(status.source?.endsWith('m1-status.synthetic.json'));

  const r = await service.get();
  assert.equal(r.status, 501);
  assert.equal(r.body.error.code, 'MEMORY_READER_DISABLED');
  assert.equal(r.body.error.reason, 'server-switch-off; collector: MEMORY_READER_NO_SIGNATURE');
  assert.equal(r.body.error.collectorStatus.code, 'MEMORY_READER_NO_SIGNATURE');
  assert.ok(r.body.error.message.includes('--i-accept-policy-risk'), '错误信息要写清采集器侧开关');

  // 状态文件不存在 ⇒ no-status-file
  const bare = createInventoryService({ rootDir: HERE, settings: { memoryReader: false }, logger: { warn() {} }, statusCandidates: [path.join('fixtures', 'nope.json')] });
  const s2 = await bare.m1Status();
  assert.deepEqual({ enabled: s2.enabled, reason: s2.reason, source: s2.source }, { enabled: false, reason: 'no-status-file', source: null });
  const r2 = await bare.get();
  assert.equal(r2.body.error.reason, 'server-switch-off');
});

console.log(`\n${passed} passed, ${failures.length} failed`);
if (failures.length) process.exitCode = 1;

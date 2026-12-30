import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { TtlCache } from '../server/cache.mjs';
import { createDataStore } from '../server/datastore.mjs';
import { fileURLToPath } from 'node:url';
import { createWorldStateService, parseBaro, WORLDSTATE_URL } from '../server/worldstate.mjs';

const stock = JSON.parse(readFileSync(new URL('../web/baro-stock.json', import.meta.url)));
const known = stock.items[0];
const now = 1800000000000;
const date = ms => ({ $date: { $numberLong: String(ms) } });
const row = { ItemType: known.key.replace('/Lotus/', '/Lotus/StoreItems/'), PrimePrice: 0, RegularPrice: 7 };
const trader = { Node: 'SaturnHUB', Activation: date(now), Expiry: date(now + 90000), Manifest: [row] };
const world = { VoidTraders: [trader] };

test('只采用官方本期货单和价格，按完整路径匹配本地建议，保留零价', () => {
  const nodes = { SaturnHUB: { systemNameZh: '土星', nameZh: 'Kronia 中继站' } };
  assert.deepEqual(parseBaro(world, { now, stock, nodes }), {
    asOf: now, start: now, end: now + 90000, location: '土星 · Kronia 中继站',
    items: [{ ...known, ducats: 0, credits: 7 }],
  });
});

test('新货按物品目录、遗物目录或路径末段命名，不能套用同名不同路径的推荐', () => {
  const keys = ['/Lotus/Weapons/Example', '/Lotus/Types/Game/Projections/TestBronze', '/Lotus/Other/' + known.key.split('/').pop()];
  const Manifest = keys.map(ItemType => ({ ...row, ItemType }));
  const itemIndex = new Map([[keys[0], { nameZh: '示例', name: 'Example' }]]);
  const relics = [{ uniqueName: keys[1], name: 'Axi X1' }];
  const { items } = parseBaro({ VoidTraders: [{ ...trader, Manifest }] }, { now, stock, itemIndex, relics });
  assert.deepEqual(items.map(i => [i.name, i.en, i.kind]), [
    ['示例', 'Example', '武器'], ['Axi X1', 'Axi X1', '遗物'],
    [keys[2].split('/').pop(), keys[2].split('/').pop(), '其他'],
  ]);
  assert.ok(items.every(i => i.priority === 2 && i.slug === '' && i.reason !== known.reason));
});

test('当前优先于预告，预告取最近一次且不提前泄露货单；缺失、过期或无有效价格均返回 null', () => {
  const future = { ...trader, Activation: now + 1000 };
  const VoidTraders = [{ ...future, Activation: now + 2000 }, future, trader];
  assert.equal(parseBaro({ VoidTraders }, { now }).start, now);
  assert.deepEqual(parseBaro({ VoidTraders: VoidTraders.slice(0, 2) }, { now }), {
    asOf: now, start: now + 1000, end: now + 90000, location: 'SaturnHUB', items: [],
  });
  assert.equal(parseBaro({}, { now }), null);
  for (const patch of [{ Expiry: now }, { Activation: null }, { Manifest: undefined }, { Manifest: [] },
    { Manifest: [null, { ...row, PrimePrice: -1 }, { ...row, RegularPrice: null }, { ...row, ItemType: 12 }] }]) {
    assert.equal(parseBaro({ VoidTraders: [{ ...trader, ...patch }] }, { now, stock }), null);
  }
});

function fakeService(fetchJson) {
  let time = now;
  const dataStore = createDataStore({ rootDir: fileURLToPath(new URL('../', import.meta.url)) });
  const service = createWorldStateService({ dataStore, fetchJson, cache: new TtlCache(), now: () => time, logger: {} });
  return { at: async (offset, envelope = true) => {
    time = now + offset;
    return (await service.fissures({ envelope })).body;
  } };
}

test('普通数组与信封共享一次请求和时间戳，到站、离站均截断缓存', async () => {
  const urls = [];
  const { at } = fakeService(async url => {
    urls.push(url);
    return { ok: true, status: 200, json: { VoidTraders: [{ ...trader, Activation: now + 100, Expiry: now + 500 }] } };
  });
  assert.deepEqual(await at(0, false), []);
  assert.deepEqual((await at(50)).baro.items, []);
  assert.deepEqual(urls, [WORLDSTATE_URL]);
  const active = (await at(100)).baro;
  assert.equal(active.location, '土星 · Kronia 中继站');
  assert.deepEqual(active.items, [{ ...known, ducats: 0, credits: 7 }]);
  assert.equal((await at(499)).baro.asOf, now + 100);
  assert.equal((await at(500)).baro, null);
  assert.equal(urls.length, 3);
});

test('缓存超时后上游失败或缺失商人时不沿用旧货单', async () => {
  const replies = [{ ok: true, json: world }, { ok: false, status: 503 }, { ok: true, json: {} }];
  const { at } = fakeService(async () => replies.shift());
  assert.ok((await at(0)).baro);
  const stale = await at(60000);
  assert.equal(stale.source, 'cache-stale');
  assert.equal(stale.baro, null);
  assert.equal((await at(60001)).baro, null);
  const offline = fakeService(async () => { throw Error('offline'); });
  assert.equal((await offline.at(0)).baro, null);
});

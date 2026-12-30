import test from 'node:test';
import assert from 'node:assert/strict';
import { TtlCache } from '../server/cache.mjs';
import { createMarketService, summarizeOrders } from '../server/market.mjs';

function order(type, platinum, status = 'online', platform = 'pc') {
  return { type, platinum, user: { status, platform, get id() { throw Error('identity read'); } } };
}
const success = { ok: true, status: 200, json: { data: [order('buy', 12), order('sell', 17)] } };
const limited = { ok: false, status: 429, headers: { get: () => '20' } };
function service(fetchJson, now = Date.now) {
  return createMarketService({ fetchJson, cache: new TtlCache(), now, logger: {} });
}

test('PC 在线买卖分开，最低五张按单而非数量平均，不读取身份', () => {
  const q = summarizeOrders([
    ...[100, 13, 11, 14, 10].map(p => order('sell', p)),
    { ...order('sell', 13, 'ingame'), quantity: 90 }, order('sell', 1, 'offline'),
    order('buy', 5), order('buy', 8, 'ingame'), order('buy', 500, 'offline'),
    order('buy', 900, 'online', 'ps4'), order('sell', 1, 'online', 'xbox'),
    { ...order('sell', 1), visible: false }, { ...order('buy', 999), quantity: 0 },
    order('sell', true), order('sell', null), order('buy', Infinity), order('buy', -3), null,
  ]);
  assert.deepEqual([q.count, q.quantity, q.minSell, q.median], [7, 96, 1, 13]);
  assert.deepEqual([q.onlineCount, q.minSellOnline, q.avgLowSellOnline], [6, 10, 12.2]);
  assert.deepEqual([q.buyOnlineCount, q.maxBuyOnline], [2, 8]);
  assert.equal('user' in q, false);
});

test('规范化 slug 并发只查一次，十分钟到期，429 回退旧报价', async () => {
  let time = 0, calls = 0;
  const market = service(async (url, opts) => {
    assert.ok(url.endsWith('/orders/item/test_item'));
    assert.deepEqual(opts.headers, { platform: 'pc', language: 'en', accept: 'application/json' });
    return ++calls === 1 ? success : limited;
  }, () => time);
  const pair = await Promise.all([' TEST_ITEM ', 'test_item'].map(market.price));
  assert.equal(calls, 1);
  assert.deepEqual(pair[0], pair[1]);
  time = 599999;
  assert.equal((await market.price('test_item')).body.source, 'cache');
  time++;
  const { body } = await market.price('test_item');
  assert.equal(body.source, 'cache-stale');
  assert.deepEqual([body.maxBuyOnline, body.avgLowSellOnline], [12, 17]);
  assert.equal(calls, 2);
});

test('滚动一秒内最多发出三次，排队醒来重新竞争名额', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 0 });
  const starts = [];
  const market = service(async () => { starts.push(Date.now()); return success; });
  const pending = Promise.all(Array.from({ length: 7 }, (_, i) => market.price(`item_${i}`)));
  t.mock.timers.tick(999);
  assert.deepEqual(starts, [0, 0, 0]);
  t.mock.timers.tick(1);
  const results = await pending;
  assert.deepEqual(starts, [0, 0, 0, 1000, 1000, 1000]);
  assert.equal(results[6].body.warning.code, 'MARKET_LOCAL_RATE_LIMIT');
});

test('429 阻止排队及新请求，其他在途成功不会清除退避', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 0 });
  let calls = 0;
  const market = service(async () => ++calls === 1 ? limited : success);
  const first = ['aa', 'bb', 'cc'].map(market.price);
  const waiting = market.price('dd');
  await Promise.all(first);
  t.mock.timers.tick(1000);
  const { body, headers } = await waiting;
  assert.equal(headers['retry-after'], '19');
  assert.deepEqual([body.maxBuyOnline, body.buyOnlineCount, body.avgLowSellOnline], [null, 0, null]);
  assert.equal((await market.price('ee')).body.warning.code, 'MARKET_RATE_LIMITED');
  assert.equal(calls, 3);
  t.mock.timers.tick(19000);
  assert.equal((await market.price('dd')).body.source, 'upstream');
  assert.equal(calls, 4);
});

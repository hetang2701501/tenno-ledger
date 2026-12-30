// 库存来源优先级回归（"全部分类 0/xxx — 我没有任何物品"事故）
// 根因：导入快照优先级最高 ⇒ 哪怕 tl_stock 只存了一条，官方采集的 1479 条被整个盖掉。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { selectStock, normalizeStock } from '../web/lib/stock.mjs';

const L = '/Lotus/Types/Items/Test/';
const official = { available: true, capturedAt: '2026-12-29T09:19:22Z', consumedSuits: ['/Lotus/Powersuits/Excalibur/Excalibur'],
  items: [{ uniqueName: L + 'A', count: 1, xp: 100, instance: true }, { uniqueName: L + 'B', count: 0, xp: 9, trainedOnly: true }, { uniqueName: L + 'C', count: 3 }] };
const oneImport = { items: [{ uniqueName: L + 'X', count: 1, xp: 0 }], foundry: [] };

test('官方采集快照 > 导入快照：存过 tl_stock 也不能盖掉官方数据', () => {
  const r = selectStock({ importedStock: oneImport, serverSnapshot: official, mode: 'auto' });
  assert.equal(r.source, '官方库存');
  assert.equal(r.stock.items.length, 3, '必须是官方库存，不是导入的那一条');
  assert.equal(r.stock.consumedSuits.length, 1, '吞噬记录随官方库存透传');
});

test('没有官方快照时导入快照才兜底', () => {
  const r = selectStock({ importedStock: oneImport, serverSnapshot: { available: false }, mode: 'auto' });
  assert.equal(r.source, '导入快照');
  assert.equal(r.stock.items.length, 1);
  assert.match(r.info, /导入快照/);
});

test('AlecaFrame 同步介于两者之间', () => {
  const aleca = { available: true, items: [{ uniqueName: L + 'Y', count: 1, xp: 0 }], foundry: [], capturedAt: '2026-12-29T00:00:00Z' };
  assert.equal(selectStock({ aleca, serverSnapshot: official }).source, '官方库存');
  assert.equal(selectStock({ aleca, importedStock: oneImport }).source, 'AlecaFrame 同步');
  assert.equal(selectStock({ aleca, ignoreSnapshot: true, importedStock: oneImport }).source, '导入快照');
});

test('normalizeStock 不再丢 instance / trainedOnly / consumedSuits', () => {
  const n = normalizeStock(official);
  assert.equal(n.items.find((i) => i.uniqueName === L + 'A').instance, true);
  assert.equal(n.items.find((i) => i.uniqueName === L + 'B').trainedOnly, true);
  assert.ok(!('instance' in n.items.find((i) => i.uniqueName === L + 'C')), '无标记的不加键');
  assert.deepEqual(n.consumedSuits, ['/Lotus/Powersuits/Excalibur/Excalibur']);
});

test('数量表按 uniqueName 求和并归并遗物别名', () => {
  const P = '/Lotus/Types/Game/Projections/';
  const r = selectStock({ serverSnapshot: { available: true, items: [{ uniqueName: P + 'T1A', count: 2 }, { uniqueName: P + 'T1B', count: 3 }, { uniqueName: L + 'R', count: 1 }] },
    relics: [{ name: 'Lith A1', uniqueName: P + 'T1A', uniqueNames: { Radiant: P + 'T1B' } }] });
  assert.equal(r.baseCounts.get('relic:Lith A1'), 5);
  assert.equal(r.baseCounts.get(L + 'R'), 1);
});

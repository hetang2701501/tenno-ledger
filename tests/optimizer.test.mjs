import { test } from 'node:test';
import assert from 'node:assert/strict';
import { optimize } from '../web/lib/optimizer.mjs';

const part = (key, d, ask, extra = 1, action = 'ducats') => ({ key, name: `件${key}`, d, ask, extra, action });

test('不按性价比贪心；白金损失优先于溢出', () => {
  const rows = [part('a', 100, 4), part('b', 45, 2.1), part('c', 65, 2)];
  assert.deepEqual(optimize(rows, 45), {
    ok: true, reason: '', total: 65, cost: 2, shortfall: 0,
    picks: [{ key: 'c', name: '件c', d: 65, count: 1, ask: 2 }],
  });
  assert.equal(optimize(rows, 90).cost, 4);
  // 100 面值的单位成本更低，却比恰好满足目标的一件贵。
  assert.equal(optimize(rows.slice(0, 2), 45).cost, 2.1);
});

test('十进制同价时先最少溢出，再最少件数，不舍入微小价差', () => {
  const rows = [part('a', 15, 0.1), part('b', 25, 0.2), part('c', 45, 0.3)];
  assert.equal(optimize(rows, 39).total, 40);
  assert.equal(optimize(rows, 39).cost, 0.3);
  assert.equal(optimize([...rows, part('d', 15, 0.1, 3)], 45).picks[0].key, 'c');
  assert.equal(optimize([part('a', 15, 1.00000001), part('b', 100, 1)], 15).total, 100);
});

test('不足只报告有效余件；排除受保护、重复、无效库存和报价', () => {
  const good = part('a', 25, 1.25, 2);
  const rows = Object.freeze([good, good, null, part('b', 35, 1),
    ...['trade', 'keep', 'check', 'none'].map(a => part(a, 100, 1, 2, a)),
    ...[0, -1, NaN, Infinity, '2', null].map((x, i) => part(`p${i}`, 15, x)),
    ...[0, -1, 2.5, Infinity, '3'].map((x, i) => part(`q${i}`, 45, 2, x)),
  ].map(Object.freeze));
  assert.deepEqual(optimize(rows, 101), {
    ok: false, reason: 'insufficient', total: 50, cost: 2.5, shortfall: 51,
    picks: [{ key: 'a', name: '件a', d: 25, count: 2, ask: 1.25 }],
  });
  assert.equal(optimize([], 11).shortfall, 11);
});

test('边界与大量库存：只按目标截断，不展开全部数量', () => {
  assert.equal(optimize([], 0).ok, true);
  for (const target of [-1, 1.5, NaN, '10']) assert.equal(optimize([], target).reason, 'invalid-target');
  assert.equal(optimize([], 50001).reason, 'target-too-large');
  const rows = [15, 25, 45, 65, 100].map(d => part(d, d, 1e-7, Number.MAX_SAFE_INTEGER));
  const plan = optimize(rows, 50000);
  assert.equal(plan.cost, 0.00005);
  assert.equal(plan.total, 50000);
  assert.equal(plan.picks[0].count, 500);
  assert.equal(optimize([rows[4]], 49901).total, 50000);
});

// 独立枚举每行选取数量；以整数分计价，不复用优化器的分组与转移。
function brute(rows, target) {
  let best;
  function visit(i, total, cents, count) {
    if (i < rows.length) {
      const { d, extra, ask } = rows[i];
      for (let n = 0; n <= extra; n++) visit(i + 1, total + n * d, cents + n * Math.round(ask * 100), count + n);
      return;
    }
    const rank = [Math.max(0, target - total), cents, total, count];
    const diff = rank.findIndex((v, k) => v !== best?.[k]);
    if (!best || (diff >= 0 && rank[diff] < best[diff])) best = rank;
  }
  visit(0, 0, 0, 0);
  return best;
}

test('固定种子 600 组有界穷举对照，同时核验回溯清单', () => {
  let seed = 12345;
  const random = n => (seed = (seed * 16807) % 2147483647) % n;
  for (let t = 0; t < 600; t++) {
    const rows = Array.from({ length: 1 + random(7) }, (_, i) =>
      part(i, [15, 25, 45, 65, 100][random(5)], (1 + random(9)) / 100, 1 + random(3)));
    const target = 1 + random(500);
    const result = optimize(rows, target);
    let count = 0, total = 0, cents = 0;
    const used = new Set();
    for (const pick of result.picks) {
      const row = rows[pick.key];
      assert.ok(!used.has(pick.key) && Number.isInteger(pick.count) && pick.count > 0 && pick.count <= row.extra);
      used.add(pick.key);
      count += pick.count;
      total += row.d * pick.count;
      cents += Math.round(row.ask * 100) * pick.count;
    }
    assert.equal(result.total, total);
    assert.equal(result.cost, cents / 100);
    assert.equal(result.ok, total >= target);
    assert.deepEqual([result.shortfall, cents, total, count], brute(rows, target), `case ${t}`);
  }
});

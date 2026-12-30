// 公式回归：shared/formulas.mjs（契约 §4 的唯一实现）。
// 期望值全部按 docs/ARCHITECTURE.md §4 的定义**手工/独立推导**，不调用实现自身做期望。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_CAP,
  K_WARFRAME,
  K_WEAPON,
  capOf,
  describeItem,
  formaCount,
  isMaxed,
  isSentinelWeapon,
  isqrt,
  kFor,
  masteryProgress,
  masteryXpFor,
  rankOf,
  xpForMax,
  xpForRank,
  xpToMax,
  xpToNextRank,
} from '../shared/formulas.mjs';

/**
 * 独立 oracle：契约 §4 定义 rankOf = min(isqrt(xp / K | 0), cap)，
 * 等价于"最大的 n ≤ cap 使 K·n² ≤ xp"。这里用最朴素的循环实现，绕开 isqrt。
 */
function bruteRank(xp, k, cap) {
  let n = 0;
  while (n + 1 <= cap && k * (n + 1) * (n + 1) <= xp) n += 1;
  return n;
}

// ---------------------------------------------------------------- 常量

test('§4 常量：战甲 K=1000 / 武器 K=500 / 缺省 cap=30', () => {
  assert.equal(K_WARFRAME, 1000);
  assert.equal(K_WEAPON, 500);
  assert.equal(DEFAULT_CAP, 30);
});

// ---------------------------------------------------------------- xpForRank / xpForMax

test('xpForRank(n, K) = K·n²（边界 0 / 1 / 30 / 31 / 40）', () => {
  assert.equal(xpForRank(0, K_WEAPON), 0);
  assert.equal(xpForRank(1, K_WEAPON), 500);
  assert.equal(xpForRank(30, K_WEAPON), 450000);
  assert.equal(xpForRank(31, K_WEAPON), 480500);
  assert.equal(xpForRank(40, K_WEAPON), 800000);
  assert.equal(xpForRank(1, K_WARFRAME), 1000);
  assert.equal(xpForRank(30, K_WARFRAME), 900000);
  assert.equal(xpForRank(40, K_WARFRAME), 1600000);
});

test('xpForMax(K, cap) = K·cap²', () => {
  assert.equal(xpForMax(K_WEAPON, 30), 450000);
  assert.equal(xpForMax(K_WARFRAME, 30), 900000);
  assert.equal(xpForMax(K_WEAPON, 40), 800000);
  assert.equal(xpForMax(K_WARFRAME, 40), 1600000);
  // 与 xpForRank(cap) 恒等
  for (const [k, cap] of [[K_WEAPON, 30], [K_WARFRAME, 30], [K_WEAPON, 40], [K_WARFRAME, 40]]) {
    assert.equal(xpForMax(k, cap), xpForRank(cap, k));
  }
});

test('xpForRank 对 n 单调递增且严格为正（n ≥ 1）', () => {
  for (const k of [K_WEAPON, K_WARFRAME]) {
    for (let n = 1; n < 60; n += 1) {
      assert.ok(xpForRank(n + 1, k) > xpForRank(n, k), `k=${k} n=${n}`);
      assert.ok(xpForRank(n, k) > 0);
    }
  }
});

// ---------------------------------------------------------------- isqrt

test('isqrt 精确值与平方边界', () => {
  assert.equal(isqrt(0), 0);
  assert.equal(isqrt(1), 1);
  assert.equal(isqrt(2), 1);
  assert.equal(isqrt(3), 1);
  assert.equal(isqrt(4), 2);
  assert.equal(isqrt(8), 2);
  assert.equal(isqrt(9), 3);
  assert.equal(isqrt(15), 3);
  assert.equal(isqrt(16), 4);
  assert.equal(isqrt(448899), 669); // 669²=447561, 670²=448900
  assert.equal(isqrt(448900), 670);
  assert.equal(isqrt(450000), 670); // 670²=448900 ≤ 450000 < 671²=450241
  assert.equal(isqrt(900000), 948); // 948²=898704, 949²=900601
});

test('isqrt 负数返回 0（不抛错）', () => {
  assert.equal(isqrt(-1), 0);
  assert.equal(isqrt(-450000), 0);
});

test('isqrt 大数不因浮点误差偏一（BigInt 校验 x² ≤ n < (x+1)²）', () => {
  const samples = [
    0, 1, 2, 3, 4, 5, 99, 100, 101,
    450000, 900000, 800000, 1600000,
    2 ** 31 - 1, 2 ** 31, 2 ** 32, 2 ** 40,
    1e15, 2 ** 53 - 1,
    9007199254740991, // Number.MAX_SAFE_INTEGER
  ];
  for (const n of samples) {
    const x = isqrt(n);
    const big = BigInt(n);
    assert.ok(BigInt(x) * BigInt(x) <= big, `isqrt(${n})=${x} 偏大`);
    assert.ok(BigInt(x + 1) * BigInt(x + 1) > big, `isqrt(${n})=${x} 偏小`);
  }
});

// ---------------------------------------------------------------- rankOf

test('rankOf 边界（K=500, cap=30）', () => {
  const cases = [
    [0, 0],
    [1, 0],
    [499, 0],
    [500, 1],
    [501, 1],
    [1999, 1],
    [2000, 2],
    [420499, 28], // 29²·500 = 420500
    [420500, 29],
    [449999, 29],
    [450000, 30], // 恰好满级
    [450001, 30], // 超满级仍被 cap 夹住
    [900000, 30],
    [1e9, 30],
  ];
  for (const [xp, expected] of cases) {
    assert.equal(rankOf(xp, K_WEAPON, 30), expected, `xp=${xp}`);
  }
});

test('rankOf 边界（K=1000, cap=30 战甲）', () => {
  const cases = [
    [0, 0],
    [999, 0],
    [1000, 1],
    [899999, 29],
    [900000, 30],
    [900001, 30],
    [1600000, 30],
  ];
  for (const [xp, expected] of cases) {
    assert.equal(rankOf(xp, K_WARFRAME, 30), expected, `xp=${xp}`);
  }
});

test('rankOf cap=40 不会被 30 夹住（40 级上限物品）', () => {
  const cases = [
    [450000, 30], // 30 级但未满级
    [450001, 30],
    [480499, 30],
    [480500, 31], // 31²·500 = 480500
    [799999, 39],
    [800000, 40], // 恰好满级
    [800001, 40],
    [1600000, 40],
  ];
  for (const [xp, expected] of cases) {
    assert.equal(rankOf(xp, K_WEAPON, 40), expected, `xp=${xp}`);
  }
});

test('rankOf 缺省 cap = 30', () => {
  assert.equal(rankOf(450000, K_WEAPON), 30);
  assert.equal(rankOf(450000, K_WEAPON, undefined), 30);
  assert.equal(rankOf(800000, K_WEAPON), 30); // 无 cap 参数时 800000 也只到 30
});

test('rankOf 对非法输入一律按 0（NaN / undefined / null / 负数 / 字符串）', () => {
  for (const bad of [NaN, undefined, null, -1, -450000, 'abc', {}]) {
    assert.equal(rankOf(bad, K_WEAPON, 30), 0, `bad=${String(bad)}`);
  }
});

test('已知边界（锁定现状）：xp=Infinity 被当成 0 级，而不是 cap', () => {
  // Number.isFinite(Infinity) === false ⇒ 实现走 safeXp=0 分支。
  // 若 lead 认为 Infinity 应按 cap 处理，需要同时改实现与本用例。
  assert.equal(rankOf(Infinity, K_WEAPON, 30), 0);
  assert.equal(isMaxed(Infinity, K_WEAPON, 30), false);
});

test('已知边界（锁定现状）：cap ≤ 0 时 rankOf=0 且 isMaxed=true', () => {
  // 正常路径由 capOf 兜住（cap 非法 ⇒ 30），但直接传 cap=0 会得到这个组合。
  assert.equal(rankOf(450000, K_WEAPON, 0), 0);
  assert.equal(isMaxed(450000, K_WEAPON, 0), true);
});

test('rankOf 与独立 oracle 全量一致（扫描 + 关键边界）', () => {
  const configs = [
    { k: K_WEAPON, cap: 30, extra: [0, 1, 499, 500, 501, 420499, 420500, 420501, 449999, 450000, 450001, 899999, 900000, 1350000] },
    { k: K_WEAPON, cap: 40, extra: [0, 450000, 450001, 480499, 480500, 480501, 799999, 800000, 800001, 1600000] },
    { k: K_WARFRAME, cap: 30, extra: [0, 999, 1000, 1001, 899999, 900000, 900001, 1800000] },
    { k: K_WARFRAME, cap: 40, extra: [0, 900000, 1600000, 1600001] },
  ];
  for (const { k, cap, extra } of configs) {
    const samples = new Set(extra);
    for (let xp = 0; xp <= 1_000_000; xp += 1237) samples.add(xp);
    for (const xp of samples) {
      assert.equal(rankOf(xp, k, cap), bruteRank(xp, k, cap), `k=${k} cap=${cap} xp=${xp}`);
    }
  }
});

test('rankOf 对 xp 单调不减', () => {
  for (const [k, cap] of [[K_WEAPON, 30], [K_WEAPON, 40], [K_WARFRAME, 30]]) {
    let prev = 0;
    for (let xp = 0; xp <= 1_000_000; xp += 997) {
      const rank = rankOf(xp, k, cap);
      assert.ok(rank >= prev, `k=${k} cap=${cap} xp=${xp} 出现回退`);
      prev = rank;
    }
  }
});

// ---------------------------------------------------------------- isMaxed

test('isMaxed 边界：恰好满级为 true，差 1 XP 为 false', () => {
  assert.equal(isMaxed(450000, K_WEAPON, 30), true);
  assert.equal(isMaxed(449999, K_WEAPON, 30), false);
  assert.equal(isMaxed(900000, K_WARFRAME, 30), true);
  assert.equal(isMaxed(899999, K_WARFRAME, 30), false);
  assert.equal(isMaxed(800000, K_WEAPON, 40), true);
  assert.equal(isMaxed(799999, K_WEAPON, 40), false);
});

test('isMaxed 对超满级 XP 仍为 true（Forma 后累计 XP 不清零）', () => {
  assert.equal(isMaxed(900001, K_WEAPON, 30), true);
  assert.equal(isMaxed(1e9, K_WEAPON, 30), true);
  assert.equal(isMaxed(0, K_WEAPON, 30), false);
});

test('isMaxed 等价于契约定义 xp >= xpForMax(K, cap)（扫描校验）', () => {
  for (const [k, cap] of [[K_WEAPON, 30], [K_WEAPON, 40], [K_WARFRAME, 30], [K_WARFRAME, 40]]) {
    const max = xpForMax(k, cap);
    for (const xp of [0, 1, max - 2, max - 1, max, max + 1, max * 2, max * 2 + 1, max * 3]) {
      assert.equal(isMaxed(xp, k, cap), xp >= max, `k=${k} cap=${cap} xp=${xp}`);
    }
  }
});

// ---------------------------------------------------------------- xpToNextRank

test('xpToNextRank 边界（K=500, cap=30）', () => {
  const cases = [
    [0, 500], // 0 级 → 1 级需 500
    [1, 499],
    [499, 1],
    [500, 1500], // 1 级 → 2 级需 2000，2000-500
    [1999, 1],
    [2000, 2500], // 2 级 → 3 级需 4500，4500-2000
    [449999, 1],
    [450000, 0], // 已满级
    [450001, 0], // 超满级
  ];
  for (const [xp, expected] of cases) {
    assert.equal(xpToNextRank(xp, K_WEAPON, 30), expected, `xp=${xp}`);
  }
});

test('xpToNextRank 在 cap=40 时不会因为 30 级而返回 0', () => {
  assert.equal(xpToNextRank(450000, K_WEAPON, 40), 30500); // 31²·500 - 450000 = 480500-450000
  assert.equal(xpToNextRank(480500, K_WEAPON, 40), 31500); // 32²·500 - 480500 = 512000-480500
  assert.equal(xpToNextRank(799999, K_WEAPON, 40), 1);
  assert.equal(xpToNextRank(800000, K_WEAPON, 40), 0);
});

test('xpToNextRank：null / 负数按 0 XP 处理', () => {
  assert.equal(xpToNextRank(null, K_WEAPON, 30), 500);
  assert.equal(xpToNextRank(-100, K_WEAPON, 30), 500);
  assert.equal(xpToNextRank(0, K_WARFRAME, 30), 1000);
});

test('已知缺陷（锁定现状）：xpToNextRank 对 NaN / undefined / 非数字 XP 返回 NaN', (t) => {
  // 其余函数（rankOf / xpToMax / isMaxed / formaCount）都先把 xp 夹到 [0, +∞) 的有限整数，
  // 唯独 xpToNextRank 直接用 Math.floor(xp) 参与减法：Math.max(0, Math.floor(NaN)) === NaN。
  // 后果：XPInfo 里 XP 缺失（undefined）或非数字时，ProfileView.items[].xpToNextRank 会变成 NaN，
  // JSON.stringify 后是 null，前端拿到 null。
  // 期望值应为 500（按 0 XP 处理）；修复后本用例会红 —— 这是有意的。
  t.diagnostic('期望：xpToNextRank(NaN/undefined, 500, 30) === 500（与其余函数一致的 0 XP 兜底）');
  for (const bad of [NaN, undefined, 'abc', {}]) {
    assert.ok(
      Number.isNaN(xpToNextRank(bad, K_WEAPON, 30)),
      `xpToNextRank(${String(bad)}) 当前返回 NaN`,
    );
  }
  // 同一输入下其余函数都正常返回有限值 —— 说明只有 xpToNextRank 漏了兜底
  assert.equal(rankOf(NaN, K_WEAPON, 30), 0);
  assert.equal(xpToMax(NaN, K_WEAPON, 30), 450000);
  assert.equal(isMaxed(NaN, K_WEAPON, 30), false);
  assert.equal(formaCount(NaN, K_WEAPON, 30), 0);
});

test('xpToNextRank 恒等于「下一级累计 XP - 当前 XP」，且满级为 0（扫描校验）', () => {
  for (const [k, cap] of [[K_WEAPON, 30], [K_WEAPON, 40], [K_WARFRAME, 30]]) {
    for (let xp = 0; xp <= 1_000_000; xp += 1237) {
      const rank = rankOf(xp, k, cap);
      const expected = rank >= cap ? 0 : xpForRank(rank + 1, k) - xp;
      assert.equal(xpToNextRank(xp, k, cap), expected, `k=${k} cap=${cap} xp=${xp}`);
    }
  }
});

// ---------------------------------------------------------------- xpToMax

test('xpToMax 边界（0 / 差 1 / 恰好满级 / 超满级）', () => {
  assert.equal(xpToMax(0, K_WEAPON, 30), 450000);
  assert.equal(xpToMax(449999, K_WEAPON, 30), 1);
  assert.equal(xpToMax(450000, K_WEAPON, 30), 0);
  assert.equal(xpToMax(450001, K_WEAPON, 30), 0); // 超满级不返回负数
  assert.equal(xpToMax(1e9, K_WEAPON, 30), 0);
  assert.equal(xpToMax(0, K_WARFRAME, 30), 900000);
  assert.equal(xpToMax(899999, K_WARFRAME, 30), 1);
  assert.equal(xpToMax(900000, K_WARFRAME, 30), 0);
});

test('xpToMax 在 cap=40 时按 800000 计（30 级 ≠ 满级）', () => {
  assert.equal(xpToMax(0, K_WEAPON, 40), 800000);
  assert.equal(xpToMax(450000, K_WEAPON, 40), 350000);
  assert.equal(xpToMax(799999, K_WEAPON, 40), 1);
  assert.equal(xpToMax(800000, K_WEAPON, 40), 0);
  assert.equal(xpToMax(900000, K_WEAPON, 40), 0);
});

test('xpToMax 非法输入按 0 XP 处理', () => {
  assert.equal(xpToMax(NaN, K_WEAPON, 30), 450000);
  assert.equal(xpToMax(-1, K_WEAPON, 30), 450000);
  assert.equal(xpToMax(undefined, K_WARFRAME, 30), 900000);
});

test('不变式：xpToMax === 0 ⟺ isMaxed；未满级时 xpToMax > 0（扫描校验）', () => {
  for (const [k, cap] of [[K_WEAPON, 30], [K_WEAPON, 40], [K_WARFRAME, 30], [K_WARFRAME, 40]]) {
    const max = xpForMax(k, cap);
    for (let xp = 0; xp <= 1_600_000; xp += 1237) {
      const toMax = xpToMax(xp, k, cap);
      assert.equal(toMax, Math.max(0, max - xp), `k=${k} cap=${cap} xp=${xp}`);
      assert.equal(toMax === 0, isMaxed(xp, k, cap), `k=${k} cap=${cap} xp=${xp}`);
    }
  }
});

// ---------------------------------------------------------------- formaCount

test('formaCount：未满级 / 恰好满级 ⇒ 0', () => {
  assert.equal(formaCount(0, K_WEAPON, 30), 0);
  assert.equal(formaCount(449999, K_WEAPON, 30), 0);
  assert.equal(formaCount(450000, K_WEAPON, 30), 0);
  assert.equal(formaCount(900000, K_WARFRAME, 30), 0);
  assert.equal(formaCount(800000, K_WEAPON, 40), 0);
});

test('formaCount：整倍数边界（1 次 / 2 次 / 3 次 Forma）', () => {
  assert.equal(formaCount(900000, K_WEAPON, 30), 1);
  assert.equal(formaCount(1350000, K_WEAPON, 30), 2);
  assert.equal(formaCount(1800000, K_WEAPON, 30), 3);
  assert.equal(formaCount(1800000, K_WARFRAME, 30), 1);
  assert.equal(formaCount(1600000, K_WEAPON, 40), 1);
});

test('已知偏差（锁定现状）：formaCount 用 ceil(xp/max)-1，比契约 §4 的 floor(xp/max)≥2 更敏感', () => {
  // 契约 §4 写的是「floor(xp / xpForMax) ≥ 2 ⇒ 推断已 Forma」，
  // 实现是 safeXp > max 即判 1 次（ceil(xp/max)-1）。
  // 两者在 xp ∈ (max, 2·max) 区间不一致：契约按 0 次，实现按 1 次。
  // 契约那句是"充分条件"（floor≥2 ⇒ 已 Forma），实现是它的超集，不构成硬冲突；
  // 但会直接影响 ProfileView.items[].formaHint 的展示。此处锁定实现行为。
  assert.equal(formaCount(450001, K_WEAPON, 30), 1); // 契约 floor 写法会得到 0
  assert.equal(formaCount(500000, K_WEAPON, 30), 1);
  assert.equal(formaCount(899999, K_WEAPON, 30), 1);
  assert.equal(formaCount(900001, K_WEAPON, 30), 2); // 契约 floor 写法会得到 1
  // 契约的充分条件仍然成立：floor(xp/max) ≥ 2 ⇒ formaCount ≥ 1
  for (const [k, cap] of [[K_WEAPON, 30], [K_WARFRAME, 30], [K_WEAPON, 40]]) {
    const max = xpForMax(k, cap);
    for (let xp = 2 * max; xp <= 4 * max; xp += Math.floor(max / 7)) {
      assert.ok(formaCount(xp, k, cap) >= 1, `k=${k} cap=${cap} xp=${xp}`);
    }
  }
});

test('formaCount 对 xp 单调不减，且恒 ≥ 0（扫描校验）', () => {
  for (const [k, cap] of [[K_WEAPON, 30], [K_WEAPON, 40], [K_WARFRAME, 30]]) {
    let prev = 0;
    for (let xp = 0; xp <= 3_000_000; xp += 4999) {
      const forma = formaCount(xp, k, cap);
      assert.ok(forma >= 0);
      assert.ok(forma >= prev, `k=${k} cap=${cap} xp=${xp} 出现回退`);
      prev = forma;
    }
  }
});

// ---------------------------------------------------------------- kFor / capOf

test('kFor：战甲 / Archwing / 守护 / 宠物 ⇒ 1000，其余武器 ⇒ 500', () => {
  for (const category of ['Warframe', 'Archwing', 'Sentinel', 'Pets', 'Pet', 'Companion']) {
    assert.equal(kFor({ category }), 1000, `category=${category}`);
  }
  for (const category of ['Primary', 'Secondary', 'Melee', 'Arch-Gun', 'Arch-Melee', 'Misc', undefined]) {
    assert.equal(kFor({ category }), 500, `category=${String(category)}`);
  }
  assert.equal(kFor(null), 500);
  assert.equal(kFor(undefined), 500);
});

test('kFor：快照里的 xpK 覆盖优先（契约 §3 的 Item 未定义 xpK 字段，见报告）', () => {
  assert.equal(kFor({ category: 'Warframe', xpK: 750 }), 750);
  assert.equal(kFor({ category: 'Primary', xpK: 1000 }), 1000);
  // 非法 xpK 回退到 category 判定
  assert.equal(kFor({ category: 'Warframe', xpK: 0 }), 1000);
  assert.equal(kFor({ category: 'Warframe', xpK: NaN }), 1000);
  assert.equal(kFor({ category: 'Primary', xpK: -1 }), 500);
});

test('capOf：缺省 30，cap=40 生效，非法值回退 30', () => {
  assert.equal(capOf({}), 30);
  assert.equal(capOf(null), 30);
  assert.equal(capOf({ maxLevelCap: undefined }), 30);
  assert.equal(capOf({ maxLevelCap: 30 }), 30);
  assert.equal(capOf({ maxLevelCap: 40 }), 40);
  assert.equal(capOf({ maxLevelCap: '40' }), 40); // 数字字符串被接受（锁定现状）
  assert.equal(capOf({ maxLevelCap: 0 }), 30);
  assert.equal(capOf({ maxLevelCap: -5 }), 30);
  assert.equal(capOf({ maxLevelCap: NaN }), 30);
});

// ---------------------------------------------------------------- describeItem

test('describeItem 输出结构与数值（战甲 / cap=40 武器 / 缺省）', () => {
  const frame = describeItem({ category: 'Warframe', maxLevelCap: 30 }, 900000);
  assert.deepEqual(Object.keys(frame).sort(), ['cap', 'forma', 'k', 'maxed', 'rank', 'xpToMax', 'xpToNextRank']);
  assert.deepEqual(frame, {
    k: 1000, cap: 30, rank: 30, maxed: true, xpToNextRank: 0, xpToMax: 0, forma: 0,
  });

  const cap40 = describeItem({ category: 'Primary', maxLevelCap: 40 }, 450000);
  assert.deepEqual(cap40, {
    k: 500, cap: 40, rank: 30, maxed: false, xpToNextRank: 30500, xpToMax: 350000, forma: 0,
  });

  assert.deepEqual(describeItem({ category: 'Primary' }), {
    k: 500, cap: 30, rank: 0, maxed: false, xpToNextRank: 500, xpToMax: 450000, forma: 0,
  });
});

test('契约 §3 的 items[].formaHint 与 describeItem 的 forma 不同名（报告项，此处仅锁定实现）', () => {
  const described = describeItem({ category: 'Primary', maxLevelCap: 30 }, 900001);
  assert.equal(described.forma, 2);
  assert.equal('formaHint' in described, false);
});

// ---------------------------------------------------------------- 核心坑：30 级 ≠ 满级

test('核心坑：cap=40 物品在 450000 XP 是 30 级但未满级（Kuva Brakk 形状，K=500）', () => {
  const xp = 450000;
  const k = K_WEAPON;
  const cap = 40;
  assert.equal(rankOf(xp, k, cap), 30, '应为 30 级');
  assert.equal(isMaxed(xp, k, cap), false, '30 级不等于满级');
  assert.equal(xpToMax(xp, k, cap), 350000, '还差 350000 XP 才满级（需要 800000）');
  assert.equal(xpForMax(k, cap), 800000);
  assert.equal(xpToNextRank(xp, k, cap), 30500);
  // 同一 XP 在 cap=30 下才是满级 —— 差异全部来自 cap
  assert.equal(isMaxed(xp, k, 30), true);
});

test('核心坑：cap=40 的战甲形状（K=1000）在 900000 XP 同样未满级（需要 1600000）', () => {
  assert.equal(rankOf(900000, K_WARFRAME, 40), 30);
  assert.equal(isMaxed(900000, K_WARFRAME, 40), false);
  assert.equal(xpToMax(900000, K_WARFRAME, 40), 700000);
  assert.equal(isMaxed(900000, K_WARFRAME, 30), true);
});

test('核心坑：cap 缺省按 30（未读数据时会把 40 级物品误判为满级 —— 契约要求必须读数据）', () => {
  // 这是"必须读数据、缺省才按 30"的直接后果：公式本身无法自证 cap，必须由快照提供。
  const described = describeItem({ category: 'Primary' }, 450000); // 无 maxLevelCap
  assert.equal(described.cap, 30);
  assert.equal(described.maxed, true); // 若这件其实是 cap=40 的玄骸武器，这里就是错的
});

// ---------------------------------------------------------------- isSentinelWeapon

test('isSentinelWeapon：只认 /Lotus/Types/Sentinels/SentinelWeapons/ 路径段', () => {
  assert.equal(isSentinelWeapon('/Lotus/Types/Sentinels/SentinelWeapons/SyntheticSentinelGun'), true);
  assert.equal(isSentinelWeapon('/Lotus/Types/Sentinels/SentinelWeapons/'), true);
  assert.equal(isSentinelWeapon('/Lotus/Types/Sentinels/SyntheticSentinel'), false, '守护本体不是守护武器');
  assert.equal(isSentinelWeapon('/Lotus/Types/Weapons/SyntheticPrimary'), false);
  assert.equal(isSentinelWeapon('/Lotus/Types/Suits/SyntheticFrameA'), false);
});

test('isSentinelWeapon：非字符串一律 false（不抛错）', () => {
  for (const bad of [null, undefined, 0, 42, {}, [], true, NaN]) {
    assert.equal(isSentinelWeapon(bad), false, `bad=${String(bad)}`);
  }
});

test('isSentinelWeapon：大小写敏感（契约给出的是精确路径段）', () => {
  assert.equal(isSentinelWeapon('/lotus/types/sentinels/sentinelweapons/x'), false);
});

// ---------------------------------------------------------------- masteryXpFor

test('masteryXpFor：暂按 6·K（战甲 6000 / 武器 3000）', () => {
  assert.equal(masteryXpFor({ category: 'Warframe' }), 6000);
  assert.equal(masteryXpFor({ category: 'Primary' }), 3000);
  assert.equal(masteryXpFor({ category: 'Sentinel' }), 6000);
  assert.equal(masteryXpFor({ category: 'Primary', xpK: 750 }), 4500);
});

test('已知缺口（锁定现状）：cap=40 物品的段位经验仍按 6·K 计，未随 cap 放大', () => {
  // 契约 §4 明确「单件满级贡献暂按 6·K，待 qa 用真实数据校验」。
  // 若按"每级 100（武器）/ 200（战甲）"推算，通用式应是 (K/5)·cap：cap=30 时正好 6·K，
  // 但 cap=40 的武器应为 4000 而非 3000。此处锁定当前实现，供 lead 决策。
  assert.equal(masteryXpFor({ category: 'Primary', maxLevelCap: 40 }), 3000);
  assert.equal(masteryXpFor({ category: 'Warframe', maxLevelCap: 40 }), 6000);
});

// ---------------------------------------------------------------- masteryProgress

const TABLE = [
  { rank: 0, totalXp: 0 },
  { rank: 1, totalXp: 1000 },
  { rank: 2, totalXp: 3000 },
  { rank: 3, totalXp: 6000 },
];

const weapon = { category: 'Primary' }; // 3000
const frame = { category: 'Warframe' }; // 6000

test('masteryProgress：恰好达到阈值算达到（>= 边界）', () => {
  assert.deepEqual(masteryProgress([weapon], TABLE), {
    totalXp: 3000, rank: 2, nextRank: 3, xpToNextRank: 3000, maxedCount: 1,
  });
});

test('masteryProgress：差 1 XP 停在上一段位（阈值比总经验大 1）', () => {
  // 满级贡献只能是 6·K 的整数倍，所以把阈值设成 3001，用 1 件武器（3000）去撞边界。
  const tightTable = [
    { rank: 0, totalXp: 0 },
    { rank: 1, totalXp: 3001 },
    { rank: 2, totalXp: 6000 },
  ];
  const result = masteryProgress([weapon], tightTable);
  assert.equal(result.totalXp, 3000);
  assert.equal(result.rank, 0);
  assert.equal(result.nextRank, 1);
  assert.equal(result.xpToNextRank, 1);
});

test('masteryProgress：0 件满级 ⇒ rank 0，nextRank 为最低段位', () => {
  assert.deepEqual(masteryProgress([], TABLE), {
    totalXp: 0, rank: 0, nextRank: 1, xpToNextRank: 1000, maxedCount: 0,
  });
});

test('masteryProgress：超过最高段位 ⇒ nextRank=null，xpToNextRank=0', () => {
  const result = masteryProgress([frame, frame], TABLE); // 12000
  assert.equal(result.totalXp, 12000);
  assert.equal(result.rank, 3);
  assert.equal(result.nextRank, null);
  assert.equal(result.xpToNextRank, 0);
  assert.equal(result.maxedCount, 2);
});

test('masteryProgress：空段位表 ⇒ rank 0 / nextRank null，且 totalXp 仍正确', () => {
  assert.deepEqual(masteryProgress([weapon, frame], []), {
    totalXp: 9000, rank: 0, nextRank: null, xpToNextRank: 0, maxedCount: 2,
  });
});

test('masteryProgress：乱序输入会被排序，且不修改调用方数组', () => {
  const shuffled = [
    { rank: 3, totalXp: 6000 },
    { rank: 0, totalXp: 0 },
    { rank: 2, totalXp: 3000 },
    { rank: 1, totalXp: 1000 },
  ];
  const snapshot = JSON.stringify(shuffled);
  const result = masteryProgress([weapon], shuffled);
  assert.equal(result.rank, 2);
  assert.equal(result.nextRank, 3);
  assert.equal(JSON.stringify(shuffled), snapshot, '不得原地排序调用方的段位表');
});

test('masteryProgress：满级物品越多，段位单调不减（单调性）', () => {
  const pool = [weapon, frame, weapon, frame, weapon];
  let prevRank = -1;
  let prevTotal = -1;
  for (let n = 0; n <= pool.length; n += 1) {
    const result = masteryProgress(pool.slice(0, n), TABLE);
    assert.ok(result.rank >= prevRank, `n=${n} 段位回退`);
    assert.ok(result.totalXp >= prevTotal, `n=${n} 总经验回退`);
    assert.equal(result.maxedCount, n);
    prevRank = result.rank;
    prevTotal = result.totalXp;
  }
});

test('masteryProgress：totalXp 恒等于各件 6·K 之和（与段位表无关）', () => {
  const items = [weapon, weapon, frame, { category: 'Primary', xpK: 750 }];
  assert.equal(masteryProgress(items, TABLE).totalXp, 3000 + 3000 + 6000 + 4500);
  assert.equal(masteryProgress(items, []).totalXp, 16500);
});

test('已知缺陷（锁定现状）：段位表不含 rank 0 行时，totalXp=0 会把 current 误设为首行', () => {
  // 契约 §3 的 MasteryRow = { rank, totalXp } 未规定是否包含 rank 0 行。
  // 当表从 rank 1 开始且首行 totalXp > 0 时，实现把 current 初始化为 table[0]，
  // 于是「一件都没满级」也会报告成首行段位。
  // 修复方向（需 lead 决策）：current 初始化为 { rank: 0, totalXp: 0 }；
  // 或由 data-eng 保证段位表含 rank 0 行。修复后本用例会红 —— 这是有意的。
  const noZero = [
    { rank: 1, totalXp: 1000 },
    { rank: 2, totalXp: 3000 },
  ];
  const result = masteryProgress([], noZero);
  assert.equal(result.totalXp, 0);
  assert.equal(result.nextRank, 1);
  assert.equal(result.xpToNextRank, 1000);
  assert.equal(result.rank, 1, '当前实现返回首行段位（应为 0）');
});

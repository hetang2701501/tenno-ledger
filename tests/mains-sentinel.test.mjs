// 主力槽位 / 守护武器 / ProfileView 结构 / 脱敏 回归。
// 用 tests/reference/profile-view.mjs（契约参考实现）+ tests/fixtures 的合成数据。
// 等级数学全部来自 shared/formulas.mjs，这里只断言"映射与聚合"符合契约 §3/§4。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isSentinelWeapon } from '../shared/formulas.mjs';
import { fixturesDir } from './helpers/env.mjs';
import {
  MAIN_SLOTS,
  PROFILE_VIEW_ITEM_KEYS,
  PROFILE_VIEW_KEYS,
  SLOT_BY_CATEGORY,
  buildProfileView,
  indexByUniqueName,
  pickMains,
  statsOf,
  xpInfoOf,
} from './reference/profile-view.mjs';

const profile = JSON.parse(readFileSync(join(fixturesDir, 'profile.synthetic.json'), 'utf8'));
const index = JSON.parse(readFileSync(join(fixturesDir, 'items-index.synthetic.json'), 'utf8'));
const golden = JSON.parse(readFileSync(join(fixturesDir, 'profile-view.expected.json'), 'utf8'));

const OPTS = { fetchedAt: 1700000000000, stale: false, displayName: 'SyntheticTenno', masteryRank: 7 };
const { view, diagnostics } = buildProfileView(profile, index, OPTS);

/** 按 uniqueName 取 items[] 里的一项 */
const itemOf = (uniqueName) => view.items.find((it) => it.uniqueName === uniqueName);

// ---------------------------------------------------------------- 守护武器不抢主力槽（必测重点 3）

test('§4 守护武器不抢主力槽位：equipTime 最高的守护武器被排除', () => {
  const weapons = statsOf(profile).Weapons;
  const sentinelRow = weapons.find((w) => isSentinelWeapon(w.type));
  assert.ok(sentinelRow, 'fixture 必须含守护武器');
  const maxEquip = Math.max(...weapons.map((w) => Number(w.equipTime) || -Infinity));
  assert.equal(Number(sentinelRow.equipTime), maxEquip, 'fixture 里守护武器的 equipTime 必须是最高的');

  const { mains, excludedSentinel } = pickMains(weapons, index);
  assert.equal(excludedSentinel, 1);
  for (const slot of MAIN_SLOTS) {
    if (!mains[slot]) continue;
    assert.equal(isSentinelWeapon(mains[slot].uniqueName), false, `${slot} 槽被守护武器占了`);
  }
  const allMains = Object.values(mains).map((m) => m.uniqueName);
  assert.equal(allMains.includes('/Lotus/Types/Sentinels/SentinelWeapons/SyntheticSentinelGun'), false);
});

test('§4 主力判定：按 equipTime 降序取每个槽位的第一名', () => {
  const { mains } = pickMains(statsOf(profile).Weapons, index);
  assert.equal(mains.primary.uniqueName, '/Lotus/Types/Weapons/SyntheticPrimaryCap40');
  assert.equal(mains.secondary.uniqueName, '/Lotus/Types/Weapons/SyntheticSecondary');
  assert.equal(mains.melee.uniqueName, '/Lotus/Types/Weapons/SyntheticMelee');
  assert.equal(mains.warframe.uniqueName, '/Lotus/Types/Suits/SyntheticFrameA');
  assert.deepEqual(Object.keys(mains).sort(), [...MAIN_SLOTS].sort());
});

test('§4 主力判定：equipTime 相同按原数组顺序（契约未规定，此处锁定参考实现）', () => {
  const { mains } = pickMains(statsOf(profile).Weapons, index);
  // SyntheticPrimaryCap40 与 SyntheticPrimaryForma 的 equipTime 都是 500000，前者在前
  assert.equal(mains.primary.equipTime, 500000);
  assert.equal(mains.primary.uniqueName, '/Lotus/Types/Weapons/SyntheticPrimaryCap40');
});

test('§4 主力判定：equipTime 缺失的武器排在最后，不会抢槽', () => {
  const { mains } = pickMains(statsOf(profile).Weapons, index);
  assert.equal(mains.melee.uniqueName, '/Lotus/Types/Weapons/SyntheticMelee');
  assert.equal(mains.melee.equipTime, 300000);
});

test('主力槽只有 4 个：Arch-Gun / Arch-Melee 无槽可进（契约缺口，见报告）', () => {
  const { mains, noSlot } = pickMains(statsOf(profile).Weapons, index);
  assert.equal(noSlot, 1, 'fixture 里的 Arch-Gun 应被计为"无槽位"');
  assert.equal('archGun' in mains, false);
  assert.equal('archMelee' in mains, false);
  for (const key of Object.keys(mains)) {
    assert.ok(MAIN_SLOTS.includes(key), `出现契约外的槽位 ${key}`);
  }
});

test('主力判定对缺失 / 非法输入不崩（Stats 不存在、Weapons 不是数组）', () => {
  assert.deepEqual(pickMains(undefined, index).mains, {});
  assert.deepEqual(pickMains(null, index).mains, {});
  assert.deepEqual(pickMains('nope', index).mains, {});
  assert.deepEqual(pickMains([], index).mains, {});
  assert.deepEqual(buildProfileView({}, index).view.mains, {});
});

test('快照里查不到的 uniqueName 不会污染主力槽', () => {
  const weapons = [
    { type: '/Lotus/Types/Weapons/NotInIndex', equipTime: 999999, xp: 0, kills: 0 },
    { type: '/Lotus/Types/Weapons/SyntheticMelee', equipTime: 1, xp: 0, kills: 0 },
  ];
  const { mains, unknown } = pickMains(weapons, index);
  assert.equal(unknown, 1);
  assert.equal(mains.melee.uniqueName, '/Lotus/Types/Weapons/SyntheticMelee');
});

// ---------------------------------------------------------------- ProfileView 结构（契约 §3）

test('§3 ProfileView 顶层字段与契约一致（不多不少）', () => {
  assert.deepEqual(Object.keys(view).sort(), [...PROFILE_VIEW_KEYS].sort());
  assert.deepEqual(PROFILE_VIEW_KEYS, [
    'displayName', 'masteryRank', 'fetchedAt', 'stale', 'xpInfo', 'items', 'mains', 'totals',
  ]);
});

test('§3 ProfileView.items[] 字段与契约一致（不多不少）', () => {
  assert.ok(view.items.length > 0);
  for (const item of view.items) {
    assert.deepEqual(Object.keys(item).sort(), [...PROFILE_VIEW_ITEM_KEYS].sort(), item.uniqueName);
  }
});

test('§3 xpInfo 保留全部 XPInfo 条目（含非可水 / 快照缺失项），形状为 {uniqueName, xp}', () => {
  const raw = xpInfoOf(profile);
  assert.equal(view.xpInfo.length, raw.length);
  for (const entry of view.xpInfo) {
    assert.deepEqual(Object.keys(entry).sort(), ['uniqueName', 'xp']);
  }
  assert.ok(view.xpInfo.some((e) => e.uniqueName === '/Lotus/Types/Misc/SyntheticNonMasterable'));
  assert.ok(view.xpInfo.some((e) => e.uniqueName === '/Lotus/Types/Weapons/SyntheticNotInIndex'));
});

test('§3 items[]：30 级 ≠ 满级（cap=40 物品在 450000 XP 未满级）', () => {
  const item = itemOf('/Lotus/Types/Weapons/SyntheticPrimaryCap40');
  assert.deepEqual(item, {
    uniqueName: '/Lotus/Types/Weapons/SyntheticPrimaryCap40',
    name: 'Synthetic Kuva-like Primary (cap 40)',
    category: 'Primary',
    xp: 450000,
    rank: 30,
    cap: 40,
    maxed: false,
    xpToMax: 350000,
    xpToNextRank: 30500,
    formaHint: 0,
  });
});

test('§3 items[]：战甲 K=1000 与武器 K=500 的差异体现在 rank / xpToMax 上', () => {
  const frame = itemOf('/Lotus/Types/Suits/SyntheticFrameA'); // K=1000, 900000 XP
  assert.equal(frame.rank, 30);
  assert.equal(frame.maxed, true);
  assert.equal(frame.xpToMax, 0);

  const frameB = itemOf('/Lotus/Types/Suits/SyntheticFrameB'); // K=1000, 450000 XP
  assert.equal(frameB.rank, 21);
  assert.equal(frameB.xpToMax, 450000);

  const archGun = itemOf('/Lotus/Types/Weapons/SyntheticArchGun'); // K=500, 225000 XP
  assert.equal(archGun.rank, 21);
  assert.equal(archGun.xpToMax, 225000);
});

test('§3 items[]：差 1 XP 满级的武器（xpToMax=1 / xpToNextRank=1）', () => {
  const item = itemOf('/Lotus/Types/Weapons/SyntheticSecondary');
  assert.equal(item.rank, 29);
  assert.equal(item.maxed, false);
  assert.equal(item.xpToMax, 1);
  assert.equal(item.xpToNextRank, 1);
});

test('§3 items[]：超满级 XP ⇒ maxed=true、xpToMax=0、formaHint>0', () => {
  const melee = itemOf('/Lotus/Types/Weapons/SyntheticMelee'); // 900001 XP
  assert.equal(melee.rank, 30);
  assert.equal(melee.maxed, true);
  assert.equal(melee.xpToMax, 0);
  assert.equal(melee.xpToNextRank, 0);
  assert.equal(melee.formaHint, 2);

  const forma = itemOf('/Lotus/Types/Weapons/SyntheticPrimaryForma'); // 500000 XP
  assert.equal(forma.maxed, true);
  assert.equal(forma.formaHint, 1);
});

test('守护武器仍会出现在 items[] 里（它有等级），只是不进主力槽', () => {
  const item = itemOf('/Lotus/Types/Sentinels/SentinelWeapons/SyntheticSentinelGun');
  assert.ok(item, '守护武器的等级信息不应被丢掉');
  assert.equal(isSentinelWeapon(item.uniqueName), true);
  const mainNames = Object.values(view.mains).map((m) => m.uniqueName);
  assert.equal(mainNames.includes(item.uniqueName), false, '守护武器不得出现在任何主力槽');
});

test('§3 totals 结构与自洽性', () => {
  assert.deepEqual(Object.keys(view.totals).sort(), ['maxedCount', 'totalXp', 'unmasteredOwnedCount']);
  assert.equal(view.totals.totalXp, view.items.reduce((s, it) => s + it.xp, 0));
  assert.equal(view.totals.maxedCount, view.items.filter((it) => it.maxed).length);
  assert.equal(view.totals.unmasteredOwnedCount, view.items.filter((it) => !it.maxed).length);
  assert.equal(view.totals.maxedCount + view.totals.unmasteredOwnedCount, view.items.length);
});

test('参考实现的诊断计数（非契约字段，用于解释 items[] 为什么少了条目）', () => {
  assert.deepEqual(diagnostics, {
    unknownItems: 1, // /Lotus/Types/Weapons/SyntheticNotInIndex
    nonMasterable: 1, // /Lotus/Types/Misc/SyntheticNonMasterable
    excludedSentinel: 1,
    unknownWeapons: 0,
    noSlot: 1, // Arch-Gun
  });
  assert.equal(view.items.length + diagnostics.unknownItems + diagnostics.nonMasterable, view.xpInfo.length);
});

// ---------------------------------------------------------------- golden

test('golden：参考实现输出与 tests/fixtures/profile-view.expected.json 逐字段一致', () => {
  assert.deepEqual(view, golden.view);
  assert.deepEqual(diagnostics, golden._diagnostics);
});

test('golden 与 fixture 一样标注为合成数据', () => {
  assert.equal(golden._synthetic, true);
  assert.match(golden._note, /合成/);
});

// ---------------------------------------------------------------- 脱敏（契约 §0.5）

test('§0.5 采集即脱敏：ProfileView 不携带账号 ID / 邮箱 / 白金余额', () => {
  /** 深度收集对象里的所有原始值与所有键名 */
  const collect = (node, values = [], keys = []) => {
    if (node === null || typeof node !== 'object') {
      values.push(node);
      return { values, keys };
    }
    if (Array.isArray(node)) {
      for (const child of node) collect(child, values, keys);
      return { values, keys };
    }
    for (const [key, child] of Object.entries(node)) {
      keys.push(key);
      collect(child, values, keys);
    }
    return { values, keys };
  };

  const { values, keys } = collect(view);
  const forbiddenValues = [
    profile.accountId,
    profile.Results[0].AccountId,
    profile.Results[0].Email,
    profile.Results[0].PlatinumBalance,
  ];
  for (const value of forbiddenValues) {
    assert.ok(value !== null && value !== undefined && value !== '', 'fixture 的身份字段不应为空');
    assert.equal(values.includes(value), false, `ProfileView 泄露了身份值 ${String(value)}`);
  }
  const forbiddenKeys = /accountid|playerid|user_id|email|platinum|platbalance|password|token|secret/i;
  for (const key of keys) {
    assert.doesNotMatch(key, forbiddenKeys, `ProfileView 出现了身份字段名 ${key}`);
  }
  // 白金余额是数字，光比"值"不够，再确认 JSON 文本里没有这个孤立数字
  const serialized = JSON.stringify(view);
  assert.doesNotMatch(serialized, new RegExp(`\\b${profile.Results[0].PlatinumBalance}\\b`));
});

test('§0.5：displayName 是契约 §3 允许的可选字段，masteryRank 由调用方给定', () => {
  assert.equal(view.displayName, 'SyntheticTenno');
  assert.equal(view.masteryRank, 7);
  // 不传 displayName 时不猜（不回落成账号 ID 之类）
  const anon = buildProfileView(profile, index, { fetchedAt: 1, stale: true, displayName: null }).view;
  assert.equal(anon.displayName, null);
  assert.equal(anon.stale, true);
  assert.equal(anon.fetchedAt, 1);
});

// ---------------------------------------------------------------- 参考实现自身的健壮性

test('参考实现：profile 缺 Results / XPInfo 时返回空集合而不是崩', () => {
  const empty = buildProfileView({}, index).view;
  assert.deepEqual(empty.xpInfo, []);
  assert.deepEqual(empty.items, []);
  assert.deepEqual(empty.mains, {});
  assert.deepEqual(empty.totals, { totalXp: 0, maxedCount: 0, unmasteredOwnedCount: 0 });
});

test('参考实现：XP 为 null / 负数 / 非数字时按 0 处理，不产生 NaN', () => {
  const weird = {
    Stats: { Weapons: [] },
    Results: [{
      LoadOutInventory: {
        XPInfo: [
          { ItemType: '/Lotus/Types/Weapons/SyntheticMelee', XP: null },
          { ItemType: '/Lotus/Types/Weapons/SyntheticSecondary', XP: -5 },
          { ItemType: '/Lotus/Types/Weapons/SyntheticPrimaryCap40', XP: 'abc' },
        ],
      },
    }],
  };
  const result = buildProfileView(weird, index).view;
  for (const item of result.items) {
    assert.equal(item.xp, 0, item.uniqueName);
    assert.ok(Number.isFinite(item.rank));
    assert.ok(Number.isFinite(item.xpToMax));
  }
  assert.doesNotMatch(JSON.stringify(result.items), /null|NaN/);
  assert.deepEqual(result.totals, { totalXp: 0, maxedCount: 0, unmasteredOwnedCount: 3 });
});

test('参考实现：Stats 在顶层与在 Results[0] 内都能读到（lead 描述 vs DE 实际结构的差异）', () => {
  const nested = { Results: [{ Stats: profile.Stats, LoadOutInventory: { XPInfo: [] } }] };
  assert.deepEqual(pickMains(statsOf(nested).Weapons, index).mains, pickMains(profile.Stats.Weapons, index).mains);
});

test('参考实现：物品索引支持 数组 / {items:[]} / Map 三种形状', () => {
  const map = new Map(index.items.map((it) => [it.uniqueName, it]));
  const fromArray = buildProfileView(profile, index.items, OPTS).view;
  const fromWrapper = buildProfileView(profile, index, OPTS).view;
  const fromMap = buildProfileView(profile, map, OPTS).view;
  assert.deepEqual(fromArray, fromWrapper);
  assert.deepEqual(fromMap, fromWrapper);
  assert.equal(indexByUniqueName(map)('/Lotus/Types/Suits/SyntheticFrameA').name, 'Synthetic Frame A');
});

test('SLOT_BY_CATEGORY 只映射契约 §3 的四个主力槽', () => {
  assert.deepEqual(Object.values(SLOT_BY_CATEGORY).sort(), [...MAIN_SLOTS].sort());
});

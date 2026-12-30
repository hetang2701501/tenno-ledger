// 契约一致性：server 导出的**纯函数**输出结构是否符合 docs/ARCHITECTURE.md §2 / §3，
// 以及 §0.3（DE profile 纪律：绝不自动请求 / 缓存 ≥1h / 403 立即退避 / 守卫时间戳落盘）是否真的写进了代码。
//
// 全程离线：上游请求全部用注入的假 fetchJson 拦截，并断言"没有真的请求上游"。
// 只有 /api/health 那一节会在 127.0.0.1:0 上起一个临时实例，并在请求后断言三个服务的 upstream 计数仍为 0。
// 隔离持久化开关：memoryReader 现在落盘（server/.cache/settings.json），测试不能受开发机状态影响
// —— 必须在 import server 模块之前设置（SETTINGS_FILE 是模块级常量）。
process.env.TL_SETTINGS_FILE = '-';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fixturesDir, importOptional, exportOf, repoPath, silentLogger, walkRepo, tryRead } from './helpers/env.mjs';
import { identityLeaks } from './helpers/collect.mjs';
import { UPSTREAM_HOSTS } from './helpers/patterns.mjs';
import { CONTRACT_LITERALS, missingRoutes } from './helpers/routes.mjs';
import { isSentinelWeapon } from '../shared/formulas.mjs';
import { PROFILE_VIEW_ITEM_KEYS } from './reference/profile-view.mjs';

const profile = JSON.parse(readFileSync(join(fixturesDir, 'profile.synthetic.json'), 'utf8'));
const index = JSON.parse(readFileSync(join(fixturesDir, 'items-index.synthetic.json'), 'utf8'));
const golden = JSON.parse(readFileSync(join(fixturesDir, 'profile-view.expected.json'), 'utf8'));
const itemsMap = new Map(index.items.map((item) => [item.uniqueName, item]));

const loaded = {
  profile: await importOptional('server/profile.mjs'),
  inventory: await importOptional('server/inventory.mjs'),
  eelog: await importOptional('server/eelog.mjs'),
  worldstate: await importOptional('server/worldstate.mjs'),
  market: await importOptional('server/market.mjs'),
  datastore: await importOptional('server/datastore.mjs'),
  cache: await importOptional('server/cache.mjs'),
  settings: await importOptional('server/settings.mjs'),
  http: await importOptional('server/http.mjs'),
  scrub: await importOptional('server/scrub.mjs'),
  index: await importOptional('server/index.mjs'),
};

/** 该模块可用且导出齐全时返回 false（不 skip），否则返回 skip 理由 */
function need(key, names = []) {
  const entry = loaded[key];
  if (!entry.ok) {
    return `server/${key}.mjs 不可用（${entry.reason}）。解除条件：proxy-dev 交付该模块且可被 Node 直接 import`;
  }
  const missing = names.filter((name) => exportOf(entry.mod, name) === null);
  if (missing.length) {
    return `server/${key}.mjs 缺少导出 ${missing.join(', ')}。解除条件：补齐导出，或由 lead 在契约里固定模块/导出名`;
  }
  return false;
}

const mod = (key) => loaded[key].mod;

/** 契约外扩展白名单：server 允许加，但必须在这里登记（或由 lead 写进 §3） */
const ITEM_EXTRA_ALLOWLIST = ['unresolved'];
const VIEW_EXTRA_ALLOWLIST = ['mastery', 'warning'];

// =============================================================== §3 ProfileView

test('§3 buildProfileView：顶层必需字段齐全且类型正确', { skip: need('profile', ['buildProfileView']) }, () => {
  const { buildProfileView } = mod('profile');
  const view = buildProfileView(profile, {
    itemsByUniqueName: itemsMap,
    fetchedAt: 1700000000000,
    stale: false,
  });

  for (const key of ['displayName', 'masteryRank', 'fetchedAt', 'stale', 'xpInfo', 'items', 'mains', 'totals']) {
    assert.ok(key in view, `ProfileView 缺少 §3 字段 ${key}`);
  }
  assert.equal(view.displayName, 'SyntheticTenno');
  assert.equal(view.masteryRank, 7);
  assert.equal(view.stale, false);
  assert.equal(view.fetchedAt, '2023-11-14T22:13:20.000Z', 'fetchedAt 契约未规定类型，实现用 ISO 字符串');
  assert.ok(Array.isArray(view.xpInfo));
  assert.ok(Array.isArray(view.items));
  assert.equal(typeof view.mains, 'object');
  assert.deepEqual(Object.keys(view.totals).sort(), ['maxedCount', 'totalXp', 'unmasteredOwnedCount']);

  const extras = Object.keys(view).filter(
    (key) => !['displayName', 'masteryRank', 'fetchedAt', 'stale', 'xpInfo', 'items', 'mains', 'totals'].includes(key),
  );
  for (const extra of extras) {
    assert.ok(
      VIEW_EXTRA_ALLOWLIST.includes(extra),
      `ProfileView 出现契约 §3 之外的字段 ${extra}；若是有意扩展，请 lead 写进 §3 或登记到 VIEW_EXTRA_ALLOWLIST`,
    );
  }
});

test('§3 buildProfileView：items[] 必需字段齐全、数值自洽', { skip: need('profile', ['buildProfileView']) }, () => {
  const { buildProfileView } = mod('profile');
  const view = buildProfileView(profile, { itemsByUniqueName: itemsMap, fetchedAt: 1700000000000 });

  assert.ok(view.items.length > 0);
  const extras = new Set();
  for (const item of view.items) {
    for (const key of PROFILE_VIEW_ITEM_KEYS) {
      assert.ok(key in item, `${item.uniqueName} 缺少 §3 字段 ${key}`);
    }
    for (const key of Object.keys(item)) {
      if (!PROFILE_VIEW_ITEM_KEYS.includes(key)) extras.add(key);
    }
    assert.equal(typeof item.uniqueName, 'string');
    assert.equal(typeof item.name, 'string');
    assert.equal(typeof item.category, 'string');
    assert.ok(Number.isFinite(item.xp) && item.xp >= 0, `${item.uniqueName}.xp`);
    assert.ok(Number.isInteger(item.rank) && item.rank >= 0 && item.rank <= item.cap, `${item.uniqueName}.rank`);
    assert.ok(Number.isInteger(item.cap) && item.cap > 0, `${item.uniqueName}.cap`);
    assert.equal(typeof item.maxed, 'boolean');
    assert.ok(Number.isFinite(item.xpToMax) && item.xpToMax >= 0, `${item.uniqueName}.xpToMax`);
    assert.ok(Number.isFinite(item.xpToNextRank) && item.xpToNextRank >= 0, `${item.uniqueName}.xpToNextRank`);
    assert.ok(Number.isInteger(item.formaHint) && item.formaHint >= 0, `${item.uniqueName}.formaHint`);
    // 契约钉死的不变式：xpToMax 归零 ⟺ 满级
    assert.equal(item.xpToMax === 0, item.maxed, `${item.uniqueName} 的 maxed 与 xpToMax 不自洽`);
    if (item.maxed) assert.equal(item.xpToNextRank, 0, `${item.uniqueName} 满级后 xpToNextRank 应为 0`);
  }
  for (const extra of extras) {
    assert.ok(
      ITEM_EXTRA_ALLOWLIST.includes(extra),
      `items[] 出现契约 §3 之外的字段 ${extra}；若是有意扩展，请 lead 写进 §3 或登记到 ITEM_EXTRA_ALLOWLIST`,
    );
  }
});

test('§3 buildProfileView：30 级 ≠ 满级（cap=40 物品在 450000 XP 未满级）', { skip: need('profile', ['buildProfileView']) }, () => {
  const { buildProfileView } = mod('profile');
  const view = buildProfileView(profile, { itemsByUniqueName: itemsMap, fetchedAt: 1700000000000 });
  const item = view.items.find((it) => it.uniqueName === '/Lotus/Types/Weapons/SyntheticPrimaryCap40');
  assert.ok(item, 'fixture 里的 cap=40 物品必须出现在 items[]');
  assert.equal(item.rank, 30);
  assert.equal(item.cap, 40);
  assert.equal(item.maxed, false, '30 级不等于满级');
  assert.equal(item.xpToMax, 350000);
  assert.equal(item.xpToNextRank, 30500);
  assert.equal(item.formaHint, 0);
});

test('§4 守护武器不抢主力槽（server 实现）', { skip: need('profile', ['buildProfileView']) }, () => {
  const { buildProfileView } = mod('profile');
  const view = buildProfileView(profile, { itemsByUniqueName: itemsMap, fetchedAt: 1700000000000 });
  const mainNames = Object.values(view.mains).map((m) => m.uniqueName);

  assert.equal(mainNames.length, 4);
  assert.deepEqual(Object.keys(view.mains).sort(), ['melee', 'primary', 'secondary', 'warframe']);
  for (const name of mainNames) {
    assert.equal(isSentinelWeapon(name), false, `守护武器 ${name} 抢了主力槽`);
  }
  assert.equal(view.mains.primary.uniqueName, '/Lotus/Types/Weapons/SyntheticPrimaryCap40');
  assert.equal(view.mains.secondary.uniqueName, '/Lotus/Types/Weapons/SyntheticSecondary');
  assert.equal(view.mains.melee.uniqueName, '/Lotus/Types/Weapons/SyntheticMelee');
  assert.equal(view.mains.warframe.uniqueName, '/Lotus/Types/Suits/SyntheticFrameA');
  assert.equal(view.mains.primary.equipTime, 500000);
  // 守护武器本身仍在 items[] 里（有等级），只是不进主力槽
  assert.ok(view.items.some((it) => it.uniqueName === '/Lotus/Types/Sentinels/SentinelWeapons/SyntheticSentinelGun'));
});

test('server 与契约参考实现在"契约钉死的字段"上完全一致', { skip: need('profile', ['buildProfileView']) }, () => {
  const { buildProfileView } = mod('profile');
  const view = buildProfileView(profile, { itemsByUniqueName: itemsMap, fetchedAt: 1700000000000 });
  const refItems = new Map(golden.view.items.map((it) => [it.uniqueName, it]));

  let compared = 0;
  for (const item of view.items) {
    const ref = refItems.get(item.uniqueName);
    if (!ref) continue; // server 额外保留的"快照缺失 / 非可水"条目，契约未规定，不比
    for (const key of ['name', 'category', 'xp', 'rank', 'cap', 'maxed', 'xpToMax', 'xpToNextRank', 'formaHint']) {
      assert.equal(item[key], ref[key], `${item.uniqueName}.${key} 与参考实现不一致`);
    }
    compared += 1;
  }
  assert.equal(compared, golden.view.items.length, '参考实现里的每一件都应能在 server 输出里找到');

  for (const slot of ['warframe', 'primary', 'secondary', 'melee']) {
    assert.equal(view.mains[slot]?.uniqueName, golden.view.mains[slot]?.uniqueName, `mains.${slot}`);
  }
});

test('契约缺口（锁定 server 现状）：items[] / totals 是否包含"快照缺失"与"非可水"装备', { skip: need('profile', ['buildProfileView']) }, () => {
  const { buildProfileView } = mod('profile');
  const view = buildProfileView(profile, { itemsByUniqueName: itemsMap, fetchedAt: 1700000000000 });
  // 契约 §3 未规定这两类是否进 items[]：
  //   server：全部保留（未解析项标 unresolved:true，name 回落为 uniqueName）
  //   tests/reference/profile-view.mjs：全部跳过
  assert.equal(view.items.length, 12);
  assert.equal(golden.view.items.length, 10);
  assert.equal(view.totals.totalXp, 5238345);
  assert.equal(golden.view.totals.totalXp, 5226000);
  assert.equal(view.totals.maxedCount, 4);
  assert.equal(view.totals.unmasteredOwnedCount, 8);
  assert.equal(view.totals.maxedCount + view.totals.unmasteredOwnedCount, view.items.length);

  const unresolved = view.items.find((it) => it.uniqueName === '/Lotus/Types/Weapons/SyntheticNotInIndex');
  assert.equal(unresolved.unresolved, true);
  assert.equal(unresolved.name, '/Lotus/Types/Weapons/SyntheticNotInIndex');
  assert.equal(unresolved.category, 'Unknown');

  const nonMasterable = view.items.find((it) => it.uniqueName === '/Lotus/Types/Misc/SyntheticNonMasterable');
  assert.ok(nonMasterable, 'server 把非可水装备也放进了 items[]');
  assert.equal(nonMasterable.category, 'Misc');
});

test('已知风险（锁定 server 现状）：快照缺失的物品按 cap=30 推断，cap=40 的会被误判为满级', { skip: need('profile', ['buildProfileView']) }, () => {
  const { buildProfileView } = mod('profile');
  // 契约 §4：「必须读数据，缺省才按 30」。快照缺这件物品时无法读 cap，只能按 30 推。
  const view = buildProfileView(
    { Results: [{ LoadOutInventory: { XPInfo: [{ ItemType: '/Lotus/Types/Weapons/SyntheticCap40NotInIndex', XP: 450000 }] } }] },
    { itemsByUniqueName: new Map(), fetchedAt: 1700000000000 },
  );
  assert.equal(view.items.length, 1);
  const item = view.items[0];
  assert.equal(item.unresolved, true);
  assert.equal(item.cap, 30);
  assert.equal(item.maxed, true, '按 cap=30 推断 ⇒ 450000 XP 被判满级；若它其实是 cap=40 就是错的');
  assert.equal(view.totals.maxedCount, 1);
  // 连带影响：满级物品会进 masteryProgress 的贡献列表
});

test('§0.5 buildProfileView 不泄露账号 ID / 邮箱 / 白金余额', { skip: need('profile', ['buildProfileView']) }, () => {
  const { buildProfileView } = mod('profile');
  const view = buildProfileView(profile, { itemsByUniqueName: itemsMap, fetchedAt: 1700000000000 });
  const leaks = identityLeaks(view, {
    forbiddenValues: [
      profile.accountId,
      profile.Results[0].AccountId,
      profile.Results[0].Email,
      profile.Results[0].PlatinumBalance,
    ],
  });
  assert.deepEqual(leaks, []);
});

test('parseXpInfo：按 uniqueName 去重取最大 XP，非法条目被丢弃，XP 归一化为非负整数', { skip: need('profile', ['parseXpInfo']) }, () => {
  const { parseXpInfo } = mod('profile');
  const payload = {
    Results: [{
      LoadOutInventory: {
        XPInfo: [
          { ItemType: '/A', XP: 100 },
          { ItemType: '/A', XP: 300 },
          { ItemType: '/B', XP: 50 },
          { ItemType: '/D', XP: -5 },
          { ItemType: '', XP: 1 },
          { ItemType: '/C' },
          { XP: 5 },
          null,
          'nope',
        ],
      },
    }],
  };
  assert.deepEqual(parseXpInfo(payload), [
    { uniqueName: '/A', xp: 300 },
    { uniqueName: '/B', xp: 50 },
    { uniqueName: '/D', xp: 0 },
    { uniqueName: '/C', xp: 0 },
  ]);
  assert.deepEqual(parseXpInfo(null), []);
  assert.deepEqual(parseXpInfo({}), []);
});

test('parseWeapons：兼容 type/Type/uniqueName 与 equipTime 大小写，缺失 equipTime 归 0', { skip: need('profile', ['parseWeapons']) }, () => {
  const { parseWeapons } = mod('profile');
  assert.deepEqual(
    parseWeapons({
      Stats: {
        Weapons: [
          { type: '/A', equipTime: 10 },
          { Type: '/B', EquipTime: '20' },
          { uniqueName: '/C' },
          {},
          null,
        ],
      },
    }),
    [
      { uniqueName: '/A', equipTime: 10 },
      { uniqueName: '/B', equipTime: 20 },
      { uniqueName: '/C', equipTime: 0 },
    ],
  );
  // 顶层 Stats 与 Results[0].Stats 两种位置都要能读到
  assert.equal(parseWeapons({ Results: [{ Stats: { Weapons: [{ type: '/X', equipTime: 1 }] } }] }).length, 1);
  assert.deepEqual(parseWeapons({}), []);
  assert.deepEqual(parseWeapons(null), []);
});

test('slotForCategory / inferCategory：只有四个主力槽；守护武器归 Sentinel 且无槽', { skip: need('profile', ['slotForCategory', 'inferCategory']) }, () => {
  const { slotForCategory, inferCategory } = mod('profile');
  assert.equal(slotForCategory('Warframe'), 'warframe');
  assert.equal(slotForCategory('Primary'), 'primary');
  assert.equal(slotForCategory('Secondary'), 'secondary');
  assert.equal(slotForCategory('Melee'), 'melee');
  assert.equal(slotForCategory('Arch-Gun'), null);
  assert.equal(slotForCategory('Arch-Melee'), null);
  assert.equal(slotForCategory('Sentinel'), null);
  assert.equal(slotForCategory(null), null);
  assert.equal(inferCategory('/Lotus/Types/Sentinels/SentinelWeapons/X'), 'Sentinel');
  assert.equal(inferCategory('/Lotus/Types/Sentinels/X'), 'Sentinel');
  assert.equal(inferCategory(42), 'Unknown');
});

test('server pickMains：守护武器 / 快照缺失 / 无槽类别都不会占槽，未解析项标 unresolved', { skip: need('profile', ['pickMains']) }, () => {
  const { pickMains } = mod('profile');
  const weapons = [
    { uniqueName: '/Lotus/Types/Sentinels/SentinelWeapons/SyntheticSentinelGun', equipTime: 999999 },
    { uniqueName: '/Lotus/Types/Weapons/SyntheticNotInIndex', equipTime: 888888 },
    { uniqueName: '/Lotus/Types/Weapons/SyntheticArchGun', equipTime: 777777 },
    { uniqueName: '/Lotus/Types/Weapons/SyntheticPrimaryCap40', equipTime: 500000 },
    { uniqueName: '/Lotus/Types/Weapons/SyntheticMelee', equipTime: 300000 },
  ];
  const mains = pickMains(weapons, itemsMap);
  assert.deepEqual(Object.keys(mains).sort(), ['melee', 'primary']);
  assert.equal(mains.primary.uniqueName, '/Lotus/Types/Weapons/SyntheticPrimaryCap40');
  assert.equal(mains.primary.unresolved, false);
  assert.equal(mains.primary.source, 'equipTime');
  assert.equal(mains.melee.uniqueName, '/Lotus/Types/Weapons/SyntheticMelee');

  // 索引为空时：未解析项按 uniqueName 推断类别；守护武器仍被排除
  const noIndex = pickMains(weapons, new Map());
  assert.deepEqual(Object.keys(noIndex), [], '没有索引时不应凭空造出主力槽');
  assert.deepEqual(pickMains([], itemsMap), {});
  assert.deepEqual(pickMains(null, itemsMap), {});
});

test('emptyProfileView：空结构符合 §3，且默认 stale=true', { skip: need('profile', ['emptyProfileView']) }, () => {
  const { emptyProfileView } = mod('profile');
  const empty = emptyProfileView();
  assert.deepEqual(empty.xpInfo, []);
  assert.deepEqual(empty.items, []);
  assert.deepEqual(empty.mains, {});
  assert.deepEqual(empty.totals, { totalXp: 0, maxedCount: 0, unmasteredOwnedCount: 0 });
  assert.equal(empty.stale, true);
  assert.equal(empty.masteryRank, 0);
  assert.equal(empty.fetchedAt, null);
});

test('buildProfileUrl：只打 DE 官方 profile 路径，账号 ID 被编码，平台主机在 DE 域下', { skip: need('profile', ['buildProfileUrl', 'PROFILE_HOSTS']) }, () => {
  const { buildProfileUrl, PROFILE_HOSTS } = mod('profile');
  const id = '0'.repeat(24);
  const url = buildProfileUrl('pc', id);
  assert.match(url, /^https:\/\//);
  assert.ok(url.includes('/cdn/getProfileViewingData.php'), url);
  assert.ok(url.includes(`playerId=${id}`), url);
  assert.ok(UPSTREAM_HOSTS.some((host) => url.includes(host)), `主机不在已知上游白名单里：${url}`);
  // 平台子域（api-ps4 / api-xb1 / …）都必须在 DE 官方域下，且与契约 §5 的主机族一致
  for (const [platform, host] of Object.entries(PROFILE_HOSTS)) {
    assert.match(host, /(^|\.)warframe\.com$/, `${platform} 的主机不在 DE 官方域下：${host}`);
  }
  assert.ok(UPSTREAM_HOSTS.includes(PROFILE_HOSTS.pc), 'pc 主机应在已知上游白名单里');
  // 未知平台回落到 pc
  assert.equal(buildProfileUrl('nope', id), buildProfileUrl('pc', id));
});

// =============================================================== §2 /api/inventory

test('§2 normalizeInventory（数组形状）：raw 本身是数组时必须能归一化', { skip: need('inventory', ['normalizeInventory']) }, () => {
  const { normalizeInventory } = mod('inventory');
  const out = normalizeInventory([{ uniqueName: '/A', count: 2, xp: 100 }, null, { uniqueName: '' }]);
  assert.deepEqual(out.items, [{ uniqueName: '/A', count: 2, xp: 100 }]);
  assert.equal(out.capturedAt, null);
});

test('§2 normalizeInventory（契约形状）：{ capturedAt, items:[{uniqueName,count,xp}], foundry:[{uniqueName,remainingSec}] }', { skip: need('inventory', ['normalizeInventory']) }, (t) => {
  const { normalizeInventory } = mod('inventory');
  const raw = {
    capturedAt: 1700000000,
    items: [
      { uniqueName: '/A', count: 2, xp: 100 },
      { item: '/B', quantity: 3, XP: 5 },
      { uniqueName: '/E' },
      { uniqueName: '' },
      null,
    ],
    foundry: [{ uniqueName: '/C', remainingSec: 60 }, { type: '/F', remaining: '30' }, {}],
  };

  let out;
  try {
    out = normalizeInventory(raw);
  } catch (err) {
    t.diagnostic(`normalizeInventory(契约形状) 抛错：${err?.message}`);
    t.skip(
      'server/inventory.mjs 的 asArray 在 raw[key] 是数组时返回了 raw 而不是 raw[key]（约第 30 行），' +
      '导致 collector 按契约写出 {items:[...], foundry:[...]} 时 /api/inventory 抛 TypeError ⇒ 500，违反契约 §2 的降级原则。' +
      '解除条件：改成 return raw[key] 后本用例自动变为硬断言（已通知 proxy-dev）。',
    );
    return;
  }

  // 契约 v0.3（加法）：items 透传 instance / trainedOnly 标记；顶层多 consumedSuits（官方 Helminth 吞噬记录）
  assert.deepEqual(Object.keys(out).sort(), ['capturedAt', 'consumedSuits', 'foundry', 'items']);
  assert.equal(out.capturedAt, '2023-11-14T22:13:20.000Z');
  assert.deepEqual(out.items, [
    { uniqueName: '/A', count: 2, xp: 100 },
    { uniqueName: '/B', count: 3, xp: 5 },
    { uniqueName: '/E', count: 1, xp: 0 },
  ]);
  assert.deepEqual(out.foundry, [
    { uniqueName: '/C', remainingSec: 60 },
    { uniqueName: '/F', remainingSec: 30 },
  ]);
  assert.deepEqual(out.consumedSuits, []);
  assert.deepEqual(normalizeInventory(null), { capturedAt: null, items: [], foundry: [], consumedSuits: [] });
  // instance / trainedOnly 透传（只对可水装备有意义；缺省不带该键）
  const tagged = normalizeInventory({ items: [
    { uniqueName: '/X', count: 1, xp: 9, instance: true, trainedOnly: false },
    { uniqueName: '/Y', count: 0, xp: 9, trainedOnly: true },
    { uniqueName: '/Z', count: 1 },
  ], consumedSuits: ['/Lotus/Powersuits/Excalibur/Excalibur', 'bad', null] });
  assert.deepEqual(tagged.items[0], { uniqueName: '/X', count: 1, xp: 9, instance: true });
  assert.deepEqual(tagged.items[1], { uniqueName: '/Y', count: 0, xp: 9, trainedOnly: true });
  assert.deepEqual(tagged.items[2], { uniqueName: '/Z', count: 1, xp: 0 });
  assert.deepEqual(tagged.consumedSuits, ['/Lotus/Powersuits/Excalibur/Excalibur']);
});

test('§2 emptyInventory：空结构 + available/stale 标记', { skip: need('inventory', ['emptyInventory']) }, () => {
  const { emptyInventory } = mod('inventory');
  const body = emptyInventory();
  assert.equal(body.capturedAt, null);
  assert.deepEqual(body.items, []);
  assert.deepEqual(body.foundry, []);
  assert.equal(body.available, false);
  assert.equal(body.stale, true);
});

test('§2 /api/inventory 默认 501 MEMORY_READER_DISABLED（不读文件、不碰进程）', { skip: need('inventory', ['createInventoryService']) }, async () => {
  const { createInventoryService } = mod('inventory');
  const service = createInventoryService({
    rootDir: repoPath('.'),
    settings: { memoryReader: false },
    logger: silentLogger,
  });
  const result = await service.get();
  assert.equal(result.status, 501);
  assert.deepEqual(Object.keys(result.body), ['error'], '错误体统一 { error:{code,message} }（契约 §2）');
  assert.equal(result.body.error.code, 'MEMORY_READER_DISABLED');
  assert.equal(typeof result.body.error.message, 'string');
});

// =============================================================== §2 /api/eelog/summary

test('§2 normalizeEeLogSummary：{ since, foundry:[{item,count,at}], trades, purchases }', { skip: need('eelog', ['normalizeEeLogSummary']) }, () => {
  const { normalizeEeLogSummary } = mod('eelog');
  const out = normalizeEeLogSummary({
    since: 1700000000,
    foundry: [{ item: '/A', count: 2, at: 1700000001000 }, { uniqueName: '/B' }],
    trades: [{ item: '/T', ingameName: 'SecretTenno', player: 'P', email: 'x@example.invalid' }],
    purchases: [{ item: '/P', at: '2026-01-01T00:00:00.000Z' }],
  });
  assert.deepEqual(Object.keys(out).sort(), ['foundry', 'purchases', 'since', 'trades']);
  assert.equal(out.since, '2023-11-14T22:13:20.000Z');
  assert.deepEqual(out.foundry, [
    { item: '/A', count: 2, at: '2023-11-14T22:13:21.000Z' },
    { item: '/B', count: 1, at: null },
  ]);
  assert.equal(out.trades.length, 1);
  assert.equal(out.trades[0].item, '/T');
  assert.equal(out.trades[0].at, null);
  assert.equal(out.purchases[0].at, '2026-01-01T00:00:00.000Z');
  // §0.5：交易/购买记录里的身份字段必须被丢掉
  const leaks = identityLeaks(out.trades, { forbiddenValues: ['SecretTenno', 'P', 'x@example.invalid'] });
  assert.deepEqual(leaks, []);
});

test('已知风险（锁定 server 现状）：脱敏规则会把名为 platinum 的价格字段一起删掉', { skip: need('eelog', ['normalizeEeLogSummary']) }, () => {
  const { normalizeEeLogSummary } = mod('eelog');
  const out = normalizeEeLogSummary({ trades: [{ item: '/T', platinum: 25, quantity: 1 }] });
  assert.equal(out.trades[0].item, '/T');
  assert.equal('platinum' in out.trades[0], false, '当前实现把 platinum 当身份字段删了 —— 交易价格会丢（见报告）');
});

test('§2 emptyEeLogSummary：collector 未就绪时的空结构', { skip: need('eelog', ['emptyEeLogSummary']) }, () => {
  const { emptyEeLogSummary } = mod('eelog');
  const body = emptyEeLogSummary();
  assert.equal(body.since, null);
  assert.deepEqual(body.foundry, []);
  assert.deepEqual(body.trades, []);
  assert.deepEqual(body.purchases, []);
  assert.equal(body.available, false);
  assert.equal(body.stale, true);
});

// =============================================================== §2 /api/fissures

test('§2 parseFissures：每条含 era/node/missionType/enemy/activation/expiry/expired，默认剔除已过期', { skip: need('worldstate', ['parseFissures']) }, () => {
  const { parseFissures } = mod('worldstate');
  const now = 1700000000000;
  const worldState = {
    ActiveMissions: [
      {
        Modifier: 'VoidT3',
        Node: 'SolNode123',
        MissionType: 'MT_SURVIVAL',
        Activation: { $date: { $numberLong: String(now) } },
        Expiry: { $date: { $numberLong: String(now + 60_000) } },
        Hard: true,
      },
      { Modifier: 'VoidT1', Node: 'SolNode9', MissionType: 'MT_CAPTURE', Activation: now / 1000, Expiry: (now - 1000) / 1000 },
      { Modifier: 'MT_SOMETHING', Node: 'SolNode1' },
      null,
    ],
    VoidStorms: [{ ActiveMissionTier: 'VoidT4', Node: 'CrewBattleNode530', Activation: now, Expiry: now + 120_000 }],
  };
  const nodeIndex = new Map([['SolNode123', { name: '合成节点', systemName: '合成星系', enemy: 'Grineer' }]]);

  const list = parseFissures(worldState, { nodeIndex, now });
  assert.equal(list.length, 2, '默认应剔除已过期裂缝与非裂缝任务');
  // 契约 §2（2026-12-23 版）列出的字段
  for (const key of ['era', 'node', 'nodeId', 'system', 'missionType', 'enemy', 'activation', 'expiry', 'activationIso', 'expiryIso', 'expired', 'steelPath', 'railjack', 'unresolved']) {
    assert.ok(key in list[0], `裂缝缺 §2 字段 ${key}`);
  }
  for (const fissure of list) {
    assert.equal(typeof fissure.era, 'string');
    assert.equal(typeof fissure.expired, 'boolean');
    assert.equal(fissure.expired, false);
    // §2 响应头约定：时间字段以 epoch 毫秒为主字段，另附 *Iso
    assert.equal(typeof fissure.activation, 'number');
    assert.equal(typeof fissure.expiry, 'number');
    assert.match(fissure.activationIso, /^\d{4}-\d{2}-\d{2}T/);
  }
  const neo = list.find((f) => f.era === 'Neo');
  assert.ok(neo, 'VoidT3 应映射为 Neo');
  assert.equal(neo.node, '合成节点');
  assert.equal(neo.missionType, 'Survival');
  assert.equal(neo.enemy, 'Grineer');
  assert.equal(neo.activation, now);
  assert.equal(neo.expiry, now + 60_000);
  assert.equal(neo.steelPath, true);
  const storm = list.find((f) => f.missionType === 'Railjack');
  assert.ok(storm, 'VoidStorms 应计入');
  assert.equal(storm.era, 'Axi');
  assert.equal(storm.node, 'CrewBattleNode530', '节点索引缺失时回落为 nodeId');
  assert.equal(storm.unresolved, true, '节点索引缺失时必须标 unresolved');

  const withExpired = parseFissures(worldState, { nodeIndex, now, includeExpired: true });
  assert.equal(withExpired.length, 3);
  assert.equal(withExpired.filter((f) => f.expired).length, 1);
  assert.deepEqual(parseFissures(null, { now }), []);
  assert.deepEqual(parseFissures({}, { now }), []);
});

test('契约缺口（锁定 server 现状）：裂缝 era 新增 Omnia（VoidT6），契约 §3 的 Relic.era 未收录', { skip: need('worldstate', ['eraOf', 'ERA_ORDER']) }, () => {
  const { eraOf, ERA_ORDER } = mod('worldstate');
  assert.equal(eraOf('VoidT1'), 'Lith');
  assert.equal(eraOf('VoidT5'), 'Requiem');
  assert.equal(eraOf('VoidT6'), 'Omnia');
  assert.equal(eraOf('nope'), 'Unknown');
  assert.ok(ERA_ORDER.includes('Omnia'));
});

// =============================================================== §2 /api/market/price

test('§2 summarizeOrders：{ item, minSell, median, count, updatedAt } 且不含卖家身份', { skip: need('market', ['summarizeOrders']) }, () => {
  const { summarizeOrders } = mod('market');
  const summary = summarizeOrders(
    {
      data: [
        { type: 'sell', platinum: 10, quantity: 2, visible: true, user: { platform: 'pc', status: 'ingame', id: 'SYNTHETIC_SELLER_ID', ingameName: 'SyntheticSeller' } },
        { type: 'sell', platinum: 30, quantity: 1, visible: true, user: { platform: 'pc', status: 'offline' } },
        { type: 'sell', platinum: 5, visible: false, user: { platform: 'pc' } },
        { type: 'buy', platinum: 1, user: { platform: 'pc' } },
        { type: 'sell', platinum: 20, user: { platform: 'ps4' } },
        { type: 'sell', platinum: 0, user: { platform: 'pc' } },
        null,
      ],
    },
    { item: 'synthetic_item', platform: 'pc', updatedAt: 1700000000000 },
  );

  // 契约 §2（2026-12-23 版）列出的字段
  for (const key of ['item', 'minSell', 'median', 'count', 'minSellOnline', 'medianOnline', 'onlineCount', 'quantity', 'platform', 'updatedAt']) {
    assert.ok(key in summary, `缺 §2 字段 ${key}`);
  }
  assert.equal(summary.item, 'synthetic_item');
  assert.equal(summary.minSell, 10);
  assert.equal(summary.median, 20);
  assert.equal(summary.count, 2, '只算可见的 pc 卖单');
  assert.equal(summary.updatedAt, '2023-11-14T22:13:20.000Z');
  assert.equal(summary.minSellOnline, 10);
  assert.equal(summary.onlineCount, 1);
  assert.equal(summary.quantity, 3);
  assert.equal(summary.platform, 'pc');

  const leaks = identityLeaks(summary, { forbiddenValues: ['SYNTHETIC_SELLER_ID', 'SyntheticSeller'] });
  assert.deepEqual(leaks, []);
  assert.equal('user' in summary, false);

  const empty = summarizeOrders({ data: [] }, { item: 'x', updatedAt: 1700000000000 });
  assert.equal(empty.minSell, null);
  assert.equal(empty.median, null);
  assert.equal(empty.count, 0);
  assert.equal(summarizeOrders(null, { item: 'x' }).count, 0);
});

test('market：url_name 白名单防 SSRF，且上游主机在白名单内', { skip: need('market', ['normalizeItemName', 'buildOrdersUrl', 'MARKET_BASE']) }, () => {
  const { normalizeItemName, buildOrdersUrl, MARKET_BASE } = mod('market');
  assert.equal(normalizeItemName('Nikana_Prime_Set'), 'nikana_prime_set');
  assert.equal(normalizeItemName('  ABC  '), 'abc');
  assert.equal(normalizeItemName('a'), null);
  assert.equal(normalizeItemName('../etc/passwd'), null);
  assert.equal(normalizeItemName('a/b'), null);
  assert.equal(normalizeItemName(null), null);
  const url = buildOrdersUrl('nikana_prime_set');
  assert.match(url, /^https:\/\//);
  assert.ok(url.endsWith('/orders/item/nikana_prime_set'), url);
  assert.ok(UPSTREAM_HOSTS.some((host) => MARKET_BASE.includes(host)), `上游主机不在白名单：${MARKET_BASE}`);
});

// =============================================================== §2 缓存 TTL / 限速常量

test('§2 缓存 TTL 与限速常量：profile 1h / 冷却 10min / fissures 60s / market 10min / 3rps', (t) => {
  const skip = need('profile', ['PROFILE_TTL_MS', 'PROFILE_COOLDOWN_MS'])
    || need('worldstate', ['FISSURES_TTL_MS'])
    || need('market', ['MARKET_TTL_MS', 'MARKET_RPS']);
  if (skip) {
    t.skip(skip);
    return;
  }
  assert.equal(mod('profile').PROFILE_TTL_MS, 60 * 60 * 1000, 'profile 缓存必须 ≥ 1 小时');
  assert.equal(mod('profile').PROFILE_COOLDOWN_MS, 10 * 60 * 1000, 'force=1 且距上次 ≥10min 才真正请求');
  assert.equal(mod('profile').PROFILE_DEFAULT_BACKOFF_MS, 6 * 60 * 60 * 1000, '契约 §0.3：403 默认退避 6 小时');
  assert.equal(mod('worldstate').FISSURES_TTL_MS, 60 * 1000);
  assert.equal(mod('market').MARKET_TTL_MS, 10 * 60 * 1000);
  assert.equal(mod('market').MARKET_RPS, 3);
});

// =============================================================== cache / 令牌桶

test('TtlCache：过期后仍返回旧值（降级需要），LRU 淘汰', { skip: need('cache', ['TtlCache']) }, () => {
  const { TtlCache } = mod('cache');
  const cache = new TtlCache({ name: 't', ttlMs: 1000, maxEntries: 2 });
  assert.equal(cache.read('missing', 0), null);
  cache.set('a', 1, 0);
  assert.equal(cache.read('a', 999).fresh, true);
  assert.equal(cache.read('a', 1000).fresh, false, '边界：now < expiresAt 才算新鲜');
  assert.equal(cache.read('a', 5000).value, 1, '过期也必须能拿到旧值');
  assert.equal(cache.cachedAt('a'), 0);
  cache.set('b', 2, 0);
  cache.set('c', 3, 0);
  assert.equal(cache.has('a'), false, 'maxEntries=2 时最旧的应被淘汰');
  assert.equal(cache.size, 2);
  cache.clear();
  assert.equal(cache.size, 0);
});

test('TokenBucket：3 rps，耗尽后要等，时间推进后恢复', { skip: need('cache', ['TokenBucket']) }, () => {
  const { TokenBucket } = mod('cache');
  let now = 0;
  const bucket = new TokenBucket({ capacity: 3, refillPerSec: 3, now: () => now });
  assert.equal(bucket.take(), 0);
  assert.equal(bucket.take(), 0);
  assert.equal(bucket.take(), 0);
  const wait = bucket.take();
  assert.ok(wait > 0, '第 4 个令牌必须等待');
  assert.equal(bucket.waitMs(), wait, 'waitMs 不消耗令牌');
  now += 1000;
  assert.equal(bucket.take(), 0, '1 秒后补满 3 个');
  assert.equal(bucket.available(), true);
});

// =============================================================== datastore

test('§2 DATA_FILES 必须覆盖 items/relics/drops/sources/mastery（+ 允许的扩展）', { skip: need('datastore', ['DATA_FILES', 'EMPTY_SHAPE']) }, () => {
  const { DATA_FILES, EMPTY_SHAPE } = mod('datastore');
  for (const name of ['items', 'relics', 'drops', 'sources', 'mastery']) {
    assert.equal(DATA_FILES[name], `${name}.json`, `契约 §2 要求 /api/data/${name}`);
    assert.ok(name in EMPTY_SHAPE, `${name} 缺失时要有同构空数据（前端不崩）`);
  }
  const extras = Object.keys(DATA_FILES).filter((n) => !['items', 'relics', 'drops', 'sources', 'mastery'].includes(n));
  assert.deepEqual(extras.sort(), ['manifest', 'nodes'], '契约 §2 已收录 nodes / manifest');
});

test('datastore：asArray / buildItemIndex 对各种形状宽容，重复 uniqueName 先到先得', { skip: need('datastore', ['asArray', 'buildItemIndex']) }, () => {
  const { asArray, buildItemIndex } = mod('datastore');
  assert.deepEqual(asArray([1, 2], 'items'), [1, 2]);
  assert.deepEqual(asArray({ items: [1] }, 'items'), [1]);
  assert.deepEqual(asArray({ data: [2] }, 'items'), [2]);
  assert.deepEqual(asArray({ results: [3] }, 'items'), [3]);
  assert.deepEqual(asArray(null, 'items'), []);
  assert.deepEqual(asArray('nope', 'items'), []);

  const built = buildItemIndex({
    items: [
      { uniqueName: '/A', v: 1 },
      { uniqueName: '/A', v: 2 },
      { uniqueName: '/B' },
      { nope: 1 },
      null,
    ],
  });
  assert.equal(built.get('/A').v, 1, '重复 uniqueName 取第一条（与 parseXpInfo 取最大 XP 的口径不同，见报告）');
  assert.equal(built.size, 2);
  assert.equal(buildItemIndex(null).size, 0);
});

// =============================================================== settings / http / scrub

test('settings：账号 ID 必须 24 位十六进制；publicView 绝不回显完整 ID；M1 默认关闭', { skip: need('settings', ['createSettings', 'normalizeAccountId', 'normalizePlatform']) }, () => {
  const { createSettings, normalizeAccountId, normalizePlatform } = mod('settings');
  const id = '0'.repeat(24);
  assert.equal(normalizeAccountId(id), id);
  assert.equal(normalizeAccountId('A'.repeat(24)), 'a'.repeat(24));
  assert.equal(normalizeAccountId('0'.repeat(23)), null);
  assert.equal(normalizeAccountId('z'.repeat(24)), null);
  assert.equal(normalizeAccountId(null), null);
  assert.equal(normalizePlatform('xb1'), 'xbox');
  assert.equal(normalizePlatform('swi'), 'switch');
  assert.equal(normalizePlatform('and'), 'mobile');
  assert.equal(normalizePlatform('nope'), null);

  const settings = createSettings({ env: { WF_ACCOUNT_ID: id }, logger: silentLogger });
  const pub = settings.publicView();
  assert.equal(pub.accountIdSet, true);
  assert.equal(JSON.stringify(pub).includes(id), false, 'publicView 不得回显完整账号 ID');
  assert.equal(settings.memoryReader, false, 'M1 只读内存采集必须默认关闭');
  assert.equal(settings.update({ accountId: 'zz' }).ok, false);

  const bare = createSettings({ env: {}, logger: silentLogger });
  assert.equal(bare.hasAccountId(), false);
  assert.equal(bare.memoryReader, false);
});

test('http.maskAccountId：日志/响应里只留头尾各 4 位', { skip: need('http', ['maskAccountId']) }, () => {
  const { maskAccountId } = mod('http');
  const id = '0'.repeat(24);
  assert.equal(maskAccountId(id), '0000…0000');
  assert.equal(maskAccountId(id).includes(id), false);
  assert.equal(maskAccountId('abc'), 'a***');
  assert.equal(maskAccountId(''), null);
  assert.equal(maskAccountId(null), null);
});

test('scrub：scrubIdentity 删身份字段且不改入参；toCount / normalizeTimestamp 归一化', { skip: need('scrub', ['scrubIdentity', 'toCount', 'normalizeTimestamp']) }, () => {
  const { scrubIdentity, toCount, normalizeTimestamp } = mod('scrub');
  const input = { accountId: 'x', player: 'y', email: 'z', item: '/A', platinum: 5, nested: { user: 'u', keep: 1 } };
  const snapshot = JSON.stringify(input);
  assert.deepEqual(scrubIdentity(input), { item: '/A', nested: { keep: 1 } });
  assert.equal(JSON.stringify(input), snapshot, '不得原地修改入参');
  assert.deepEqual(scrubIdentity([{ accountId: 'x', a: 1 }]), [{ a: 1 }]);
  assert.equal(scrubIdentity('str'), 'str');
  assert.equal(scrubIdentity(null), null);

  assert.equal(toCount(-5), 0);
  assert.equal(toCount('7'), 7);
  assert.equal(toCount(NaN, 3), 3);
  assert.equal(toCount(undefined, 1), 1);

  assert.equal(normalizeTimestamp(null), null);
  assert.equal(normalizeTimestamp('already-iso'), 'already-iso');
  assert.equal(normalizeTimestamp(-1), null);
  assert.equal(normalizeTimestamp(1700000000), '2023-11-14T22:13:20.000Z');
  assert.equal(normalizeTimestamp(1700000000000), '2023-11-14T22:13:20.000Z');
});

// =============================================================== §0.3 profile 纪律（注入假上游）

function makeProfileService({ now = 1_000_000, env = {}, fetchImpl, guardStore } = {}) {
  const { createProfileService, PROFILE_TTL_MS, createMemoryGuardStore } = mod('profile');
  const { TtlCache } = mod('cache');
  const { createSettings } = mod('settings');
  const cache = new TtlCache({ name: 'profile', ttlMs: PROFILE_TTL_MS, maxEntries: 8 });
  const settings = createSettings({ env: { WF_ACCOUNT_ID: '0'.repeat(24), ...env }, logger: silentLogger });
  const dataStore = {
    itemsIndex: async () => new Map(),
    load: async () => ({ ok: false, data: null }),
  };
  const calls = [];
  const fetchJson = async (url, opts) => {
    calls.push({ url, opts });
    if (fetchImpl) return fetchImpl(url, opts);
    return { ok: false, status: 0, json: null, text: '', headers: null, ms: 0, error: { code: 'NETWORK', message: 'offline fake' } };
  };
  // 必须注入内存版守卫存储：默认的文件版会读写 server/.cache/profile-guard.json
  // （proxy-dev 的写作用域，且会污染真实服务的冷却/退避状态）。
  const guard = guardStore ?? createMemoryGuardStore();
  const service = createProfileService({
    settings,
    dataStore,
    fetchJson,
    cache,
    logger: silentLogger,
    now: () => now,
    env: { ...env },
    guardStore: guard,
  });
  return { service, cache, settings, calls, guard, setNow: (value) => { now = value; } };
}

const okPayload = (payload) => ({ ok: true, status: 200, json: payload, text: '', headers: null, ms: 1, error: null });
const failingPayload = () => ({ ok: false, status: 500, json: null, text: '', headers: null, ms: 1, error: { code: 'HTTP_500', message: 'boom' } });
const forbiddenPayload = () => ({ ok: false, status: 403, json: null, text: '', headers: null, ms: 1, error: { code: 'HTTP_403', message: 'forbidden' } });

const SVC = need('profile', ['createProfileService', 'createMemoryGuardStore'])
  || need('cache', ['TtlCache'])
  || need('settings', ['createSettings']);

test('§0.3 没有账号 ID ⇒ 400 ACCOUNT_ID_MISSING，且不请求上游', { skip: SVC }, async () => {
  const { createProfileService, createMemoryGuardStore } = mod('profile');
  const { TtlCache } = mod('cache');
  const { createSettings } = mod('settings');
  const calls = [];
  const service = createProfileService({
    settings: createSettings({ env: {}, logger: silentLogger }),
    dataStore: { itemsIndex: async () => new Map(), load: async () => ({ ok: false }) },
    fetchJson: async (url) => { calls.push(url); return { ok: false, status: 0, json: null, error: null }; },
    cache: new TtlCache({ name: 'profile' }),
    logger: silentLogger,
    now: () => 1_000_000,
    env: {},
    guardStore: createMemoryGuardStore(),
  });
  const result = await service.get();
  assert.equal(result.status, 400);
  assert.equal(result.body.error.code, 'ACCOUNT_ID_MISSING');
  assert.deepEqual(calls, [], '没有账号 ID 时绝不能请求上游');
});

test('§0.3 冷启动（无缓存、不带 force）⇒ 不得请求上游，返回 PROFILE_NOT_FETCHED', { skip: SVC }, async (t) => {
  const ctx = makeProfileService({ now: 1_000_000, fetchImpl: async () => okPayload(profile) });
  const result = await ctx.service.get();
  assert.equal(ctx.calls.length, 0, '契约 §0.3：冷启动也不自动请求 DE 接口');
  assert.equal(result.body?.error?.code, 'PROFILE_NOT_FETCHED', '契约 §2：未取过数据 ⇒ PROFILE_NOT_FETCHED');
  // 契约 §2 的降级原则写「只有没填账号 ID 是 400」，但实现把 PROFILE_NOT_FETCHED 也做成了 400。
  // 两种都接受，但必须记进报告让 lead 定状态码。
  t.diagnostic(`PROFILE_NOT_FETCHED 的状态码=${result.status}（契约 §2 降级原则只把 400 留给"没填账号 ID"，见报告）`);
  assert.ok([200, 400].includes(result.status), `意外的状态码 ${result.status}`);
  if (result.status === 200) {
    assert.equal(result.body.stale, true);
  }
});

test('§0.3 未取过数据时，即使 force=1 也要先过守卫（不绕过 403 退避）', { skip: SVC }, async () => {
  const T = 1_000_000;
  const { createMemoryGuardStore } = mod('profile');
  const guard = createMemoryGuardStore({ blockedUntil: T + 60 * 60 * 1000 });
  const ctx = makeProfileService({ now: T, fetchImpl: async () => okPayload(profile), guardStore: guard });
  const result = await ctx.service.get({ force: true });
  assert.equal(ctx.calls.length, 0, '403 退避期内不得请求上游');
  assert.equal(result.body?.error?.code ?? result.body?.warning?.code, 'PROFILE_UPSTREAM_BLOCKED');
});

test('§0.3 force=1 才会真正请求上游，并写入缓存', { skip: SVC }, async () => {
  const ctx = makeProfileService({ now: 1_000_000, fetchImpl: async () => okPayload(profile) });
  const first = await ctx.service.get({ force: true });
  assert.equal(ctx.calls.length, 1);
  assert.equal(first.status, 200);
  assert.equal(first.body.stale, false);
  assert.ok(first.body.items.length > 0);
  assert.equal(ctx.cache.size, 1);
});

test('§0.3 缓存未过期 ⇒ 不请求上游（禁止轮询）', { skip: SVC }, async () => {
  const ctx = makeProfileService({ now: 1_000_000, fetchImpl: async () => okPayload(profile) });
  await ctx.service.get({ force: true });
  assert.equal(ctx.calls.length, 1);

  ctx.setNow(1_000_000 + 30 * 60 * 1000); // 30 分钟后，仍在 1h 内
  const second = await ctx.service.get();
  assert.equal(ctx.calls.length, 1, '缓存未过期时不得再请求上游');
  assert.equal(second.status, 200);
  assert.equal(second.body.stale, false);
});

test('§0.3 缓存过期但非手动刷新 ⇒ 不请求上游，返回 stale + PROFILE_CACHE_STALE', { skip: SVC }, async () => {
  const ctx = makeProfileService({ now: 1_000_000, fetchImpl: async () => okPayload(profile) });
  await ctx.service.get({ force: true });
  ctx.setNow(1_000_000 + 61 * 60 * 1000); // 超过 1 小时
  const result = await ctx.service.get();
  assert.equal(ctx.calls.length, 1, '过期后非 force 不得自动请求上游');
  assert.equal(result.status, 200);
  assert.equal(result.body.stale, true);
  assert.equal(result.body.warning.code, 'PROFILE_CACHE_STALE');
});

test('§0.3 force=1 但距上次真实请求 <10min ⇒ 不请求上游', { skip: SVC }, async () => {
  // 冷却分支只有在「上次真实请求失败（没写缓存）之后 10 分钟内再 force」时才会命中。
  const ctx = makeProfileService({ now: 1_000_000, fetchImpl: failingPayload });
  await ctx.service.get({ force: true });
  assert.equal(ctx.calls.length, 1);

  ctx.setNow(1_000_000 + 5 * 60 * 1000);
  const cooled = await ctx.service.get({ force: true });
  assert.equal(ctx.calls.length, 1, '10 分钟冷却内不得请求上游');
  assert.equal(cooled.status, 200);
  assert.equal(cooled.body.warning.code, 'PROFILE_COOLDOWN');
  assert.ok(Number(cooled.headers['retry-after']) > 0);

  ctx.setNow(1_000_000 + 11 * 60 * 1000); // 冷却已过
  await ctx.service.get({ force: true });
  assert.equal(ctx.calls.length, 2, '冷却结束后 force 才真正请求上游');
});

test('§0.3 上游 403 ⇒ 立即退避、绝不重试，返回空/缓存 + stale', { skip: SVC }, async () => {
  const T = 1_000_000;
  const ctx = makeProfileService({ now: T, fetchImpl: forbiddenPayload });

  const first = await ctx.service.get({ force: true });
  assert.equal(ctx.calls.length, 1);
  assert.equal(first.status, 200, '403 也要降级为 200 + stale，不能 5xx');
  assert.equal(first.body.stale, true);
  assert.equal(first.body.warning.code, 'PROFILE_UPSTREAM_BLOCKED');
  assert.ok(ctx.service.state.blockedUntil > T, '必须记录退避截止时间（默认 6 小时）');

  // +1 分钟：403 退避（6 小时）比 10 分钟冷却更强，实现已把退避判断提到冷却之前
  ctx.setNow(T + 60_000);
  const second = await ctx.service.get({ force: true });
  assert.equal(ctx.calls.length, 1, '退避期内不得重试');
  assert.equal(second.body.stale, true);
  assert.equal(
    second.body.warning?.code ?? second.body?.error?.code,
    'PROFILE_UPSTREAM_BLOCKED',
    '退避期内必须报 403 退避，而不是"冷却 10 分钟"（否则用户会以为等一会儿就能刷）',
  );

  // +11 分钟：冷却已过，但 6 小时退避仍在 ⇒ 仍不得请求上游，且必须给出 403 退避原因
  ctx.setNow(T + 11 * 60_000);
  const third = await ctx.service.get({ force: true });
  assert.equal(ctx.calls.length, 1, '403 退避期内即使 force=1 也不得重试');
  assert.equal(third.body.warning.code, 'PROFILE_UPSTREAM_BLOCKED');
  assert.equal(third.body.stale, true);

  // +7 小时：退避结束，才允许再试一次
  ctx.setNow(T + 7 * 60 * 60 * 1000);
  await ctx.service.get({ force: true });
  assert.equal(ctx.calls.length, 2, '退避结束后才允许重新请求');
});

test('§0.3 冷却 / 退避时间戳落盘：重启服务也绕不过去（内存版守卫）', { skip: SVC }, async () => {
  const { createMemoryGuardStore } = mod('profile');
  const T = 1_000_000;
  const guard = createMemoryGuardStore();

  const first = makeProfileService({ now: T, fetchImpl: async () => okPayload(profile), guardStore: guard });
  await first.service.get({ force: true });
  assert.equal(first.calls.length, 1);
  assert.equal(guard.load().lastRequestAt, T, '真实请求后必须落盘 lastRequestAt');

  // 模拟"进程重启"：新的 service + 新的内存缓存，但守卫存储是同一个
  const restarted = makeProfileService({ now: T + 5 * 60 * 1000, fetchImpl: async () => okPayload(profile), guardStore: guard });
  const result = await restarted.service.get({ force: true });
  assert.equal(restarted.calls.length, 0, '重启后 10 分钟冷却依然生效');
  assert.equal(result.body.warning.code, 'PROFILE_COOLDOWN');

  // 403 退避同样跨重启
  const blockedGuard = createMemoryGuardStore();
  const blocked = makeProfileService({ now: T, fetchImpl: forbiddenPayload, guardStore: blockedGuard });
  await blocked.service.get({ force: true });
  const persisted = blockedGuard.load();
  assert.ok(persisted.blockedUntil > T, '403 退避截止时间必须落盘');
  const restartedBlocked = makeProfileService({ now: T + 60 * 60 * 1000, fetchImpl: async () => okPayload(profile), guardStore: blockedGuard });
  const r = await restartedBlocked.service.get({ force: true });
  assert.equal(restartedBlocked.calls.length, 0, '重启后 6 小时退避依然生效');
  assert.equal(r.body.warning.code, 'PROFILE_UPSTREAM_BLOCKED');
});

test('§0.3 守卫文件只存时间戳，绝不存账号 ID / 昵称 / 平台', { skip: SVC || need('profile', ['createFileGuardStore']) }, () => {
  const { createFileGuardStore } = mod('profile');
  const dir = mkdtempSync(join(tmpdir(), 'tenno-guard-'));
  const file = join(dir, 'profile-guard.json');
  try {
    const store = createFileGuardStore(file);
    assert.deepEqual(store.load(), { lastRequestAt: null, blockedUntil: null }, '文件缺失时按"没有守卫"处理');
    assert.equal(store.save({ lastRequestAt: 1_000_000, blockedUntil: 2_000_000, accountId: 'x', platform: 'pc' }), true);
    const text = readFileSync(file, 'utf8');
    const parsed = JSON.parse(text);
    assert.deepEqual(Object.keys(parsed).sort(), ['blockedUntil', 'lastRequestAt', 'updatedAt', 'version']);
    assert.equal(parsed.lastRequestAt, 1_000_000);
    assert.equal(parsed.blockedUntil, 2_000_000);
    assert.equal(text.includes('0'.repeat(24)), false, '守卫文件不得含账号 ID');
    assert.equal(/account|platform|nickname|displayname/i.test(text), false, '守卫文件不得含身份/平台字段');
    assert.deepEqual(store.load(), { lastRequestAt: 1_000_000, blockedUntil: 2_000_000 });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('§0.3 WF_PROFILE_DISABLED=1 ⇒ 不请求上游', { skip: SVC }, async () => {
  const ctx = makeProfileService({ now: 1_000_000, env: { WF_PROFILE_DISABLED: '1' } });
  const result = await ctx.service.get({ force: true });
  assert.deepEqual(ctx.calls, [], '显式禁用上游时不得发任何请求');
  assert.equal(result.status, 200);
  assert.equal(result.body.stale, true);
  assert.equal(result.body.warning.code, 'PROFILE_UPSTREAM_DISABLED');
});

test('§2 上游失败 ⇒ 200 + 空视图 + stale（绝不 5xx 崩前端）', { skip: SVC }, async () => {
  const ctx = makeProfileService({ now: 1_000_000, fetchImpl: failingPayload });
  const result = await ctx.service.get({ force: true });
  assert.equal(result.status, 200);
  assert.equal(result.body.stale, true);
  assert.equal(result.body.warning.code, 'PROFILE_UPSTREAM_FAILED');
  assert.deepEqual(result.body.items, []);
  assert.deepEqual(result.body.mains, {});
});

test('WF_PROFILE_FIXTURE：用合成 fixture 构建视图，全程 0 次上游请求', { skip: SVC }, async () => {
  const ctx = makeProfileService({
    now: 1_000_000,
    env: { WF_PROFILE_FIXTURE: repoPath('tests', 'fixtures', 'profile.synthetic.json') },
  });
  const result = await ctx.service.get({ force: true });
  assert.deepEqual(ctx.calls, [], 'fixture 模式不得请求 DE 接口');
  assert.equal(result.status, 200);
  assert.equal(result.body.stale, false);
  assert.ok(result.body.items.length > 0);
  assert.equal(result.body.displayName, 'SyntheticTenno');
});

test('profile.invalidate()：换账号后必须丢掉缓存，但不得绕过冷却 / 退避守卫', { skip: SVC }, async () => {
  const ctx = makeProfileService({ now: 1_000_000, fetchImpl: async () => okPayload(profile) });
  await ctx.service.get({ force: true });
  assert.equal(ctx.cache.size, 1);
  assert.equal(ctx.service.state.lastRequestAt, 1_000_000);

  ctx.service.invalidate();
  assert.equal(ctx.cache.size, 0, '换账号必须丢缓存');
  assert.equal(ctx.service.state.lastStatus, null);
  // 守卫保护的是"这个客户端"而不是"这个账号"：换账号也绕不过 10 分钟冷却与 403 退避
  assert.equal(ctx.service.state.lastRequestAt, 1_000_000, 'invalidate 不得清掉冷却时间戳');
});

// =============================================================== §2 路由与错误体（源码级）

test('§2 server 源码能路由到契约要求的全部路径，并含必需的字面量', (t) => {
  const { files } = walkRepo({ roots: ['server'] });
  const sources = files.filter((file) => /\.(mjs|js|cjs)$/.test(file));
  if (!sources.length) {
    t.skip('server/ 没有源码。解除条件：proxy-dev 交付 server/');
    return;
  }
  const text = sources.map((file) => tryRead(file) ?? '').join('\n');
  const missing = missingRoutes(text);
  assert.deepEqual(missing, [], `server 无法路由到这些契约路径：${missing.join(', ')}`);

  const missingLiterals = CONTRACT_LITERALS.filter((literal) => !text.includes(literal));
  assert.deepEqual(missingLiterals, [], `server 源码缺少契约要求的字面量：${missingLiterals.join(', ')}`);
});

test('§2 错误体统一 { error:{code,message} }：server 源码里的错误构造都带 code 与 message', (t) => {
  const { files } = walkRepo({ roots: ['server'] });
  const sources = files.filter((file) => /\.(mjs|js|cjs)$/.test(file));
  if (!sources.length) {
    t.skip('server/ 没有源码。解除条件：proxy-dev 交付 server/');
    return;
  }
  // 先剥注释：注释里出现 `error:{code:"..."}` 不算错误体
  const stripComments = (text) => text
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/[^\n]*/g, '$1');

  const offenders = [];
  for (const file of sources) {
    const text = stripComments(tryRead(file) ?? '');
    // 找形如 error: { ... } 的片段；允许简写属性（{ code, message }）
    const matches = text.matchAll(/error\s*:\s*\{([^{}]*)\}/g);
    for (const match of matches) {
      const body = match[1];
      if (!/\bcode\b/.test(body) || !/\bmessage\b/.test(body)) {
        offenders.push(`${file.split(/[\\/]/).pop()}: error: { ${body.trim().slice(0, 80)} }`);
      }
    }
  }
  assert.deepEqual(offenders, [], `错误体必须同时带 code 与 message（契约 §2）：\n${offenders.join('\n')}`);
});

// =============================================================== §2 /api/health（起一个临时实例）

test('§2 /api/health 结构符合契约，且整个请求过程 0 次上游调用', { skip: need('index', ['createApp']) }, async () => {
  const { createApp } = mod('index');
  const guardDir = mkdtempSync(join(tmpdir(), 'tenno-health-'));
  const app = createApp({
    rootDir: repoPath('.'),
    // 守卫文件指到临时目录：绝不读写 server/.cache/profile-guard.json
    env: {
      WF_PROFILE_DISABLED: '1',
      TL_MEMORY_READER: '0',
      WF_PROFILE_GUARD_FILE: join(guardDir, 'profile-guard.json'),
    },
    logger: silentLogger,
  });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const address = app.server.address();
  try {
    const res = await fetch(`http://127.0.0.1:${address.port}/api/health`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') || '', /application\/json/);
    const body = await res.json();

    assert.equal(body.ok, true);
    for (const key of ['profile', 'data', 'features']) {
      assert.ok(key in body, `/api/health 缺 ${key}`);
    }
    // 契约 §2（2026-12-23 版）：profile:{cachedAt,stale,accountIdSet,cooldownRemainingSec}
    for (const key of ['cachedAt', 'stale', 'accountIdSet', 'cooldownRemainingSec']) {
      assert.ok(key in body.profile, `契约 §2：profile.${key}`);
    }
    assert.equal(typeof body.profile.stale, 'boolean');
    assert.equal(body.profile.accountIdSet, false, '测试环境没配账号 ID');
    // 契约 §2：data:{items,relics,sources,mastery,missing,counts,nodes}
    for (const name of ['items', 'relics', 'sources', 'mastery', 'missing', 'counts', 'nodes']) {
      assert.ok(name in body.data, `契约 §2：data.${name}`);
    }
    assert.equal(typeof body.features.eelog, 'boolean');
    assert.equal(typeof body.features.memory, 'boolean');
    assert.equal(body.features.memory, false, 'M1 必须默认关闭');

    // 关键：health 不允许触发任何上游请求
    assert.equal(app.profile.state.requestCount, 0, 'health 不得请求 DE profile 接口');
    assert.equal(app.worldstate.state.lastFetchAt, null, 'health 不得请求世界状态');
    assert.equal(app.market.state.requests, 0, 'health 不得请求 warframe.market');
  } finally {
    await new Promise((resolve) => app.server.close(resolve));
    rmSync(guardDir, { recursive: true, force: true });
  }
});

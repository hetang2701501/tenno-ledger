// 官方库存适配器回归：字段透传 / 脱敏 / 吞噬记录 / 语义约定（ARCHITECTURE §6）
// 这些断言守着"字段丢了"事故的根源：normalizeInventory 曾把 trainedOnly / instance / consumedSuits 吃掉。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeOfficialInventory, INSTANCE_BINS, STACK_BINS } from '../server/official-inventory.mjs';
import { normalizeInventory } from '../server/inventory.mjs';
import { parseSessionToken, redactToken } from '../collector/session-token.mjs';

const raw = {
  // 财务 / 身份 / 设备：必须一个都不透出
  RegularCredits: 123456, PremiumCredits: 999, GuildId: { $oid: 'x' }, Mailbox: [], NRS: ['1.2.3.4'], IRC: ['1.2.3.4:6695'], Token: 'abc',
  Settings: {}, HWIDProtectEnabled: true, CrossSaveOriginalAccountId: 'a'.repeat(24),
  Suits: [
    { ItemType: '/Lotus/Powersuits/Sentient/CalibanPrime', ItemId: { $oid: 'b'.repeat(24) }, XP: 21532929 },
    { ItemType: '/Lotus/Powersuits/Infestation/InfestationPrime', ItemId: { $oid: 'c'.repeat(24) }, XP: 1382225 },
  ],
  LongGuns: [{ ItemType: '/Lotus/Weapons/ClanTech/Bio/BioWeapon', ItemId: { $oid: 'd'.repeat(24) }, XP: 6174047 }],
  RawUpgrades: [{ ItemType: '/Lotus/Upgrades/Mods/X', ItemCount: 7, LastAdded: { $oid: 'e'.repeat(24) } }],
  Recipes: [
    { ItemType: '/Lotus/Types/Recipes/WarframeRecipes/CitrinePrimeChassisBlueprint', ItemCount: 1 },
    { ItemType: '/Lotus/Types/Recipes/WarframeRecipes/CitrinePrimeSystemsBlueprint', ItemCount: 1 },
  ],
  PendingRecipes: [{ ItemType: '/Lotus/Types/Recipes/WarframeRecipes/Cyte09Blueprint', CompletionDate: Date.now() + 3600_000 }],
  XPInfo: [
    { ItemType: '/Lotus/Powersuits/Excalibur/Excalibur', XP: 900000 },   // 吞噬了（在 ConsumedSuits）
    { ItemType: '/Lotus/Weapons/Tenno/Melee/Bo/Bo', XP: 450000 },         // 卖了（不在 ConsumedSuits）
    { ItemType: '/Lotus/Powersuits/Sentient/CalibanPrime', XP: 21532929 },
  ],
  InfestedFoundry: {
    ConsumedSuits: [{ s: '/Lotus/Powersuits/Excalibur/Excalibur', c: { t0: 1 } }, { s: 'bad' }, null],
    Resources: [{ ItemType: '/Lotus/Types/Items/InfestedFoundry/HelminthBile', Count: 110 }],
  },
};

test('§6.2 归一化：实例 / 堆叠 / XPInfo / 铸造 / 吞噬记录全部到位', () => {
  const n = normalizeOfficialInventory(raw, { capturedAt: '2026-12-29T06:00:00Z' });
  assert.equal(n.capturedAt, '2026-12-29T06:00:00Z');
  assert.equal(n.source, 'official-inventory-api');
  // 装备实例
  const caliban = n.items.find((i) => i.uniqueName.endsWith('/CalibanPrime'));
  assert.deepEqual(caliban, { uniqueName: '/Lotus/Powersuits/Sentient/CalibanPrime', count: 1, xp: 21532929, instance: true, oid: 'b'.repeat(24) });
  // 堆叠物
  const mod = n.items.find((i) => i.uniqueName === '/Lotus/Upgrades/Mods/X');
  assert.equal(mod.count, 7); assert.equal(mod.instance, false);
  // XPInfo：吞噬/卖了的保留经验但 count=0（trainedOnly）
  const excal = n.items.find((i) => i.uniqueName.endsWith('/Excalibur') && i.trainedOnly);
  assert.ok(excal, 'Excalibur 应作为 trainedOnly 保留'); assert.equal(excal.count, 0); assert.equal(excal.xp, 900000);
  const bo = n.items.find((i) => i.uniqueName.endsWith('/Bo') && i.trainedOnly);
  assert.ok(bo, 'Bo 应作为 trainedOnly 保留');
  // 铸造
  assert.equal(n.foundry.length, 1);
  assert.ok(n.foundry[0].remainingSec > 3500 && n.foundry[0].remainingSec <= 3600);
  // 吞噬记录：只留合法路径
  assert.deepEqual(n.consumedSuits, ['/Lotus/Powersuits/Excalibur/Excalibur']);
  // 统计
  assert.equal(n.stats.instances, 3); assert.equal(n.stats.stacked, 3); assert.equal(n.stats.xpInfo, 3);
});

test('§0.5 脱敏：财务 / 身份 / 社交 / 设备字段零泄漏', () => {
  const n = normalizeOfficialInventory(raw);
  const s = JSON.stringify(n);
  for (const k of ['RegularCredits', 'PremiumCredits', 'GuildId', 'Mailbox', 'NRS', 'IRC', 'Token', 'HWIDProtect', 'CrossSaveOriginalAccountId', 'Settings', 'HelminthBile', '"c":{']) {
    assert.ok(!s.includes(k), `泄漏了 ${k}`);
  }
});

test('§6.3 透传守恒：normalizeInventory 不丢 instance / trainedOnly / consumedSuits', () => {
  const n = normalizeOfficialInventory(raw);
  const g = normalizeInventory(n); // GET /api/inventory 的归一化器
  assert.equal(g.items.length, n.items.length);
  assert.equal(g.items.filter((i) => i.instance).length, 3);
  assert.equal(g.items.filter((i) => i.trainedOnly).length, 2);
  assert.deepEqual(g.consumedSuits, ['/Lotus/Powersuits/Excalibur/Excalibur']);
  // 缺省输入：形状完整
  assert.deepEqual(normalizeInventory(null), { capturedAt: null, items: [], foundry: [], consumedSuits: [] });
});

test('§6.1 令牌解析：Nonce 按字符串保精度（超过 2^53），脱敏视图不含值', () => {
  const sample = 'x"DisplayName":"DemoTenno","Nonce":9007199254740993,"BuildLabel":"2026.12.18","NRS":["1.1.1.1"],"id":"0123456789abcdef01234567","Token":"abc","TokenTTL":3275}';
  const t = parseSessionToken(sample);
  assert.equal(t.nonce, '9007199254740993');
  assert.equal(t.accountId, '0123456789abcdef01234567');
  assert.equal(t.displayName, 'DemoTenno');
  assert.equal(t.tokenTTL, 3275);
  const r = redactToken(t);
  assert.ok(!JSON.stringify(r).includes('9007199254740993'), '脱敏视图不得含 Nonce 值');
  assert.ok(!JSON.stringify(r).includes('0123456789abcdef01234567'), '脱敏视图不得含完整账号 ID');
  assert.equal(parseSessionToken(''), null);
  assert.equal(parseSessionToken('{"Nonce":1,"id":"x"}'), null, 'id 不是 24hex ⇒ 拒绝');
});

test('§6.2 分区常量覆盖当前已知的全部装备/堆叠分区', () => {
  for (const b of ['Suits', 'LongGuns', 'Pistols', 'Melee', 'Sentinels', 'SentinelWeapons', 'SpaceSuits', 'SpaceGuns', 'SpaceMelee', 'OperatorAmps', 'KubrowPets']) assert.ok(INSTANCE_BINS.includes(b), b);
  for (const b of ['RawUpgrades', 'Upgrades', 'MiscItems', 'Consumables', 'Recipes', 'FlavourItems', 'Boosters', 'FocusUpgrades']) assert.ok(STACK_BINS.includes(b), b);
});

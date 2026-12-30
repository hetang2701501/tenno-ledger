// fixtures 自律：所有 fixture 必须是**合成数据**并明确标注，不许混进真实账号数据。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fixturesDir } from './helpers/env.mjs';

const files = readdirSync(fixturesDir);

test('fixtures 目录只放 .json', () => {
  const others = files.filter((name) => !name.endsWith('.json'));
  assert.deepEqual(others, [], `tests/fixtures/ 只应放 JSON：${others.join(', ')}`);
});

test('每个 fixture 都标注 _synthetic=true 且 _note 写明是合成数据', () => {
  for (const name of files.filter((n) => n.endsWith('.json'))) {
    const data = JSON.parse(readFileSync(join(fixturesDir, name), 'utf8'));
    assert.equal(data._synthetic, true, `${name} 缺 _synthetic: true`);
    assert.equal(typeof data._note, 'string', `${name} 缺 _note`);
    assert.match(data._note, /合成/, `${name} 的 _note 必须写明是合成数据`);
    assert.match(data._note, /非真实|未与真实/, `${name} 的 _note 必须声明不是真实账号/真实快照数据`);
  }
});

test('fixture 里不得出现真实账号 ID：任何 24 位十六进制串只能是全 0 占位符', () => {
  for (const name of files.filter((n) => n.endsWith('.json'))) {
    const text = readFileSync(join(fixturesDir, name), 'utf8');
    const matches = text.match(/\b[0-9a-fA-F]{24}\b/g) ?? [];
    for (const match of matches) {
      assert.match(match, /^0{24}$/, `${name} 出现疑似真实账号 ID：${match}`);
    }
  }
});

test('fixture 里的邮箱必须是保留域名（.invalid / example.*）', () => {
  for (const name of files.filter((n) => n.endsWith('.json'))) {
    const text = readFileSync(join(fixturesDir, name), 'utf8');
    const emails = text.match(/[^\s"']+@[^\s"']+\.[^\s"']+/g) ?? [];
    for (const email of emails) {
      assert.match(email, /@(example\.(com|org|net|invalid)|[a-z0-9-]+\.invalid)$/i, `${name} 出现非保留域名邮箱：${email}`);
    }
  }
});

test('合成 profile payload 的形状符合 lead 任务描述（顶层 Stats.Weapons + Results[0].LoadOutInventory.XPInfo）', () => {
  const profile = JSON.parse(readFileSync(join(fixturesDir, 'profile.synthetic.json'), 'utf8'));
  assert.ok(Array.isArray(profile.Stats?.Weapons), '顶层 Stats.Weapons[] 必须存在');
  const withoutEquipTime = [];
  for (const weapon of profile.Stats.Weapons) {
    assert.equal(typeof weapon.type, 'string');
    assert.ok('xp' in weapon, 'Stats.Weapons[] 每项含 xp');
    assert.ok('kills' in weapon, 'Stats.Weapons[] 每项含 kills');
    if (!('equipTime' in weapon)) withoutEquipTime.push(weapon.type);
  }
  // 故意留一件没有 equipTime 的武器（覆盖"equipTime 缺失"的分支），其余都必须有
  assert.deepEqual(withoutEquipTime, ['/Lotus/Types/Weapons/SyntheticMeleeB']);

  const xpInfo = profile.Results?.[0]?.LoadOutInventory?.XPInfo;
  assert.ok(Array.isArray(xpInfo), 'Results[0].LoadOutInventory.XPInfo[] 必须存在');
  for (const entry of xpInfo) {
    assert.equal(typeof entry.ItemType, 'string');
    assert.ok('XP' in entry);
  }
});

test('合成 fixture 必须覆盖契约里的关键坑（cap=40、守护武器、Arch-Gun、非可水、快照缺失）', () => {
  const index = JSON.parse(readFileSync(join(fixturesDir, 'items-index.synthetic.json'), 'utf8'));
  const profile = JSON.parse(readFileSync(join(fixturesDir, 'profile.synthetic.json'), 'utf8'));
  const names = new Set(index.items.map((item) => item.uniqueName));

  assert.ok(index.items.some((item) => item.maxLevelCap === 40), '必须有一件 cap=40 的物品');
  assert.ok(index.items.some((item) => item.masterable === false), '必须有一件非可水装备');
  assert.ok(
    index.items.some((item) => item.uniqueName.includes('/Lotus/Types/Sentinels/SentinelWeapons/')),
    '必须有一件守护武器',
  );
  assert.ok(index.items.some((item) => item.category === 'Arch-Gun'), '必须有一件 Arch-Gun（无主力槽）');
  const xpNames = new Set(profile.Results[0].LoadOutInventory.XPInfo.map((entry) => entry.ItemType));
  assert.ok([...xpNames].some((name) => !names.has(name)), 'XPInfo 里必须有一件快照缺失的物品');
  // 守护武器的 equipTime 必须是最高的，否则"不抢槽"这条测不到
  const equipTimes = profile.Stats.Weapons.map((weapon) => Number(weapon.equipTime) || -Infinity);
  const sentinel = profile.Stats.Weapons.find((weapon) => weapon.type.includes('/SentinelWeapons/'));
  assert.equal(Number(sentinel.equipTime), Math.max(...equipTimes));
});

// 图鉴只读发布快照；经验、自动库存和手动修正均为合成数据。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  buildCollection, buildDropIndex, buildIndex, buildRelicIndex, buildSourceMap,
} from '../web/lib/model.mjs';

function snapshot(name) {
  return JSON.parse(readFileSync(new URL(`../data/${name}.json`, import.meta.url), 'utf8'));
}

const inputs = {
  index: buildIndex(snapshot('items')),
  relicIndex: buildRelicIndex(snapshot('relics')),
  dropIndex: buildDropIndex(snapshot('drops')),
  sourceMapRaw: buildSourceMap(snapshot('sources')),
};

function gallery(stock = {}, inventoryManual = {}, xpInfo = []) {
  const inventoryM1 = Object.entries(stock).map(([uniqueName, count]) => ({ uniqueName, count }));
  const buckets = buildCollection({ ...inputs, inventoryM1, inventoryManual, profile: { xpInfo } });
  return (name) => {
    const entry = buckets.flatMap((b) => b.entries).find((e) => e.nameEn === name);
    assert.ok(entry, `图鉴缺少 ${name}`);
    return entry;
  };
}

function part(entry, key) {
  const matches = entry.parts.filter((p) => p.uniqueName === key);
  assert.equal(matches.length, 1, `${entry.nameEn} 应有且仅有一个 ${key}`);
  return matches[0];
}

const frame = '/Lotus/Types/Recipes/WarframeRecipes/';
const weapon = '/Lotus/Types/Recipes/Weapons/';
const resource = '/Lotus/Types/Items/MiscItems/';
const rhino = '/Lotus/Powersuits/Rhino/Rhino';
const bronco = '/Lotus/Weapons/Tenno/Pistol/BroncoPrime';

test('XP 只标记练过，不提供整机或前置武器库存', () => {
  const get = gallery({}, {}, [{ uniqueName: rhino, xp: 900000 }, { uniqueName: bronco, xp: 450000 }]);
  const entry = get('Rhino');
  assert.equal(entry.trained, true);
  assert.equal(entry.xp, 900000);
  assert.equal(entry.finishedCount, 0);
  assert.equal(entry.setCount, 0);
  assert.equal(entry.state, 'missing');
  assert.equal(get('Bronco Prime').state, 'missing');
  assert.equal(part(get('Akbronco Prime'), bronco).have, 0);
});

test('通用资源不占部件位，也不能点亮普通武器、普通战甲或 Prime', () => {
  const get = gallery(Object.fromEntries(['AlloyPlate', 'Neurode', 'PolymerBundle', 'Salvage', 'OrokinCell']
    .map((key) => [resource + key, 9999])));
  for (const name of ['Boltor', 'Rhino', 'Rhino Prime']) {
    const entry = get(name);
    assert.equal(entry.state, 'missing', name);
    assert.equal(entry.haveParts, 0, name);
    assert.equal(entry.setCount, 0, name);
    assert.ok(!entry.parts.some((p) => p.uniqueName.startsWith(resource)), name);
  }
  assert.deepEqual(get('Boltor').parts.map((p) => p.uniqueName), [weapon + 'BoltorBlueprint']);
  assert.equal(get('Rhino').prime, false);
  assert.equal(get('Rhino').partCount, 4);
  assert.equal(get('Rhino Prime').prime, true);
  assert.equal(get('Rhino Prime').partCount, 4);
});

test('Akstiletto Prime：一根枪管也显示部分收集（绿），但不能抵两根', () => {
  const barrel = weapon + 'WeaponParts/AkstilettoPrimeBarrel';
  const one = gallery({ [barrel]: 1 })('Akstiletto Prime');
  assert.equal(one.state, 'partial');
  assert.equal(one.haveParts, 0);
  assert.equal(one.missingCount, 5);
  const stock = {
    [barrel]: 1,
    [weapon + 'WeaponParts/AkstilettoPrimeReceiver']: 5,
    [weapon + 'WeaponParts/AkstilettoPrimeLink']: 3,
    [weapon + 'AkstilettoPrimeBlueprint']: 3,
  };
  const almost = gallery(stock)('Akstiletto Prime');
  const p = part(almost, barrel);
  assert.equal(p.need, 2);
  assert.equal(p.craftedCount, 1);
  assert.equal(p.blueprintKey, null);
  assert.equal(p.owned, false);
  assert.equal(p.missingCount, 1);
  assert.deepEqual(almost.missing.map((m) => m.uniqueName), [barrel]);
  assert.equal(almost.setCount, 0);
  assert.equal(almost.state, 'partial');
  const full = gallery({ ...stock, [barrel]: 6 })('Akstiletto Prime');
  assert.equal(full.setCount, 2); // 5 个枪机，每套消耗 2 个
  assert.equal(full.finishedCount, 0);
  assert.equal(full.state, 'owned');
  assert.deepEqual(full.missing, []);
});

test('Akbronco Prime：两条同名 Bronco Prime 必须合并需求，不能复用同一把', () => {
  const stock = {
    [bronco]: 1,
    [weapon + 'AkbroncoPrimeBlueprint']: 1,
    [weapon + 'WeaponParts/AkbroncoPrimeLink']: 1,
  };
  const entry = gallery(stock)('Akbronco Prime');
  assert.equal(part(entry, bronco).need, 2);
  assert.equal(entry.partCount, 3);
  assert.equal(entry.missingCount, 1);
  assert.equal(entry.state, 'partial');
  assert.equal(entry.setCount, 0);
  assert.equal(gallery({ ...stock, [bronco]: 2 })('Akbronco Prime').setCount, 1);
});

test('普通战甲：缺机体可刷金星 Fossa，只缺总图时不能推荐已齐部件', () => {
  const stock = { [frame + 'RhinoHelmetComponent']: 1, [frame + 'RhinoSystemsComponent']: 1 };
  const chassis = frame + 'RhinoChassisComponent';
  const entry = gallery(stock)('Rhino');
  assert.equal(entry.farmable, true);
  assert.equal(entry.missingCount, 2);
  assert.ok(part(entry, chassis).drops.some((d) =>
    d.location === 'Venus/Fossa' && d.missionType === 'Assassination' && d.chance === 38.72));
  const onlyBlueprint = gallery({ ...stock, [chassis]: 1 })('Rhino');
  assert.deepEqual(onlyBlueprint.missing.map((p) => p.uniqueName), [frame + 'RhinoBlueprint']);
  assert.equal(onlyBlueprint.farmable, false);
});

test('Prime：机体配方关联遗物蓝图，蓝图与已制机体独立计数，手动 0 只覆盖对应键', () => {
  const chassis = frame + 'RhinoPrimeChassisComponent';
  const blueprint = frame + 'RhinoPrimeChassisBlueprint';
  const stock = { [chassis]: 2, [blueprint]: 3 };
  const get = gallery(stock);
  const p = part(get('Rhino Prime'), chassis);
  assert.equal(p.blueprintKey, blueprint);
  assert.equal(p.blueprintCount, 3);
  assert.equal(p.craftedCount, 2);
  assert.equal(p.have, 5);
  assert.ok(p.relics.some((r) => inputs.relicIndex.byName.get(r.name).rewards.some((w) => w.uniqueName === blueprint)));
  assert.equal(get('Rhino').state, 'missing');
  const adjusted = gallery(stock, { [chassis]: { count: 1 }, [blueprint]: { count: 0 } })('Rhino Prime');
  const corrected = part(adjusted, chassis);
  assert.equal(corrected.craftedCount, 1);
  assert.equal(corrected.blueprintCount, 0);
  assert.equal(corrected.have, 1);
});

test('在刷 Prime：只缺机体时沿蓝图键找到活跃遗物及其刷取地点', () => {
  const key = frame + 'GyrePrimeChassisBlueprint';
  const stock = {
    [frame + 'GyrePrimeBlueprint']: 1,
    [frame + 'GyrePrimeHelmetComponent']: 1,
    [frame + 'GyrePrimeSystemsComponent']: 1,
  };
  const entry = gallery(stock)('Gyre Prime');
  assert.equal(entry.farmable, true);
  assert.deepEqual(entry.missing.map((p) => p.blueprintKey), [key]);
  assert.ok(entry.missing[0].relics.some((r) => !r.vaulted && r.spots.some((s) => s.location && s.chance > 0)));
  const full = gallery({ ...stock, [key]: 1 })('Gyre Prime');
  assert.equal(full.setCount, 1);
  assert.equal(full.farmable, false);
});

test('金卡区分整机与额外齐套；整机不虚增部件，手动归零不抹掉齐套', () => {
  const finished = gallery({ [rhino]: 2 })('Rhino');
  assert.equal(finished.state, 'owned');
  assert.equal(finished.trained, false);
  assert.equal(finished.finishedCount, 2);
  assert.equal(finished.setCount, 0);
  assert.equal(finished.haveParts, 0);
  assert.equal(finished.missingCount, 4);
  const stock = {
    [rhino]: 2,
    [frame + 'RhinoBlueprint']: 1,
    [frame + 'RhinoChassisComponent']: 2,
    [frame + 'RhinoHelmetComponent']: 2,
    [frame + 'RhinoSystemsComponent']: 2,
  };
  const both = gallery(stock)('Rhino');
  assert.equal(both.finishedCount, 2);
  assert.equal(both.setCount, 1);
  const bp = part(both, frame + 'RhinoBlueprint');
  assert.equal(bp.blueprintKey, bp.uniqueName);
  assert.equal(bp.blueprintCount, 1);
  assert.equal(bp.craftedCount, 0);
  const set = gallery(stock, { [rhino]: { count: 0 } })('Rhino');
  assert.equal(set.state, 'owned');
  assert.equal(set.finishedCount, 0);
  assert.equal(set.setCount, 1);
  assert.equal(set.farmable, false);
});

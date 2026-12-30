// 蓝图形态部件的计入（Chroma 2/5 → 4/5 事故回归）：
// 普通战甲部件走商店/Boss/集团而非遗物，遗物表里没有对应 Blueprint 路径，
// 之前 blueprintKey 只在遗物表命中时建立 ⇒ 蓝图永远不算拥有。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildIndex, buildRelicIndex, buildCollection, buildSourceMap } from '../web/lib/model.mjs';

// 合成：Chroma 配方 4 部件；库存里是 Component 和 Blueprint 混合形态；遗物表故意为空
const items = [{
  uniqueName: '/Lotus/Powersuits/Dragon/Dragon', name: 'Chroma', nameZh: 'Chroma', category: 'Warframe', masterable: true, isPrime: false,
  components: [
    { uniqueName: '/Lotus/Types/Recipes/WarframeRecipes/ChromaBlueprint', name: 'Chroma Blueprint', count: 1 },
    { uniqueName: '/Lotus/Types/Recipes/WarframeRecipes/ChromaChassisComponent', name: 'Chroma Chassis', count: 1 },
    { uniqueName: '/Lotus/Types/Recipes/WarframeRecipes/ChromaHelmetComponent', name: 'Chroma Helmet', count: 1 },
    { uniqueName: '/Lotus/Types/Recipes/WarframeRecipes/ChromaSystemsComponent', name: 'Chroma Systems', count: 1 },
  ],
}];
const stock = {
  items: [
    { uniqueName: '/Lotus/Types/Recipes/WarframeRecipes/ChromaBlueprint', count: 1, xp: 0 },
    { uniqueName: '/Lotus/Types/Recipes/WarframeRecipes/ChromaChassisComponent', count: 1, xp: 0 }, // 实物
    { uniqueName: '/Lotus/Types/Recipes/WarframeRecipes/ChromaHelmetBlueprint', count: 1, xp: 0 },   // 蓝图
    { uniqueName: '/Lotus/Types/Recipes/WarframeRecipes/ChromaSystemsBlueprint', count: 1, xp: 0 },  // 蓝图
  ], foundry: [], consumedSuits: [],
};

test('_synthetic：蓝图形态部件（Blueprint）与实物（Component）任一在库即视为拥有', () => {
  const cats = buildCollection({
    index: buildIndex(items), profile: null, inventoryM1: stock.items, inventoryManual: {},
    relicIndex: buildRelicIndex([]),           // 遗物表为空：普通战甲不走遗物
    sourceMapRaw: buildSourceMap([]),
  });
  const e = cats[0].entries[0];
  const byName = Object.fromEntries(e.parts.map((p) => [p.nameEn || p.name, p]));
  assert.equal(byName['Chroma Chassis'].owned, true, '实物 Component 应计入');
  assert.equal(byName['Chroma Helmet'].owned, true, '蓝图 Blueprint 应计入（修复前为 false）');
  assert.equal(byName['Chroma Systems'].owned, true, '蓝图 Blueprint 应计入（修复前为 false）');
  assert.equal(e.haveParts, 4);
  assert.equal(e.setCount, 1, '四件齐 ⇒ 齐套 1');
});

import {test} from 'node:test';
import assert from 'node:assert/strict';
import {normalizeStock} from '../web/lib/stock.mjs';
const bp={ItemType:'/Lotus/Types/Recipes/WarframeRecipes/RhinoBlueprint',ItemCount:2};
const barrel={ItemType:'/Lotus/Types/Recipes/Weapons/WeaponParts/AthodaiPrimeBarrel',ItemCount:1};
test('总表存在但不完整，保留分区独有的蓝图，不重复累计相同物品',()=>{
  const out=normalizeStock({items:[barrel],Inventory:{Recipes:[bp],MiscItems:[barrel],XPInfo:[barrel]}});
  assert.deepEqual(out.items.map(i=>i.count),[1,2]);
});
test('空总表不会屏蔽小写分区，嵌套总表及铸造记录可用',()=>{
  const out=normalizeStock({items:[],inventory:{items:[barrel],recipes:[bp],foundry:[{ItemType:bp.ItemType,remainingSec:50}]}});
  assert.equal(out.items.length,2);assert.equal(out.foundry[0].remainingSec,50);
});
test('混合视图优先使用明确的零值，不用历史分区覆盖',()=>{
  const out=normalizeStock({items:[{...bp,ItemCount:0}],Recipes:[bp]});
  assert.deepEqual(out.items.map(i=>i.count),[0]);
});

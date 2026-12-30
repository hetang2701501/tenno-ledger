import test from 'node:test';
import assert from 'node:assert/strict';
import {evaluatePart,protection,METALS} from '../web/lib/ducats.mjs';
import {normalizeStock} from '../web/lib/stock.mjs';
import {readFileSync} from 'node:fs';
const now=Date.now(),quote={minSellOnline:5,platform:'pc',onlineCount:4,updatedAt:new Date(now).toISOString()};
const parts=JSON.parse(readFileSync(new URL('../web/ducats.json',import.meta.url)));
const part=parts.find(i=>i.slug==='athodai_prime_barrel');
test('只估价散件，保留 25 和 65 档，不把成套价或已制机体当成蓝图',()=>{
  assert.equal(part.d,100);assert.equal(new Set(parts.map(i=>i.key)).size,parts.length);
  assert.ok(parts.every(i=>METALS[i.d]&&!i.slug.endsWith('_set')));
  assert.ok(!parts.some(i=>i.key.endsWith('LokiPrimeChassisComponent')));
});
test('双份用量、想要清单、手动确认、有效报价均有保护',()=>{
  const collection=[{entries:[{uniqueName:'target',name:'example',parts:[{uniqueName:part.key,need:2}]}]}];
  const guard=protection(collection).get(part.key);
  const evaluate=(q,confirmed=true,n=3)=>evaluatePart(part,n,guard,confirmed,q,now);
  assert.equal(evaluate(quote).exchange,100);assert.equal(evaluate(quote,true,2).exchange,0);
  assert.equal(evaluate(quote,false).exchange,0);
  assert.equal(evaluate({...quote,minSellOnline:18}).action,'trade');
  for (const change of [{onlineCount:2},{stale:true},{updatedAt:new Date(now-600000).toISOString()},{platform:'ps4'}]) assert.equal(evaluate({...quote,...change}).exchange,0);
  assert.equal(evaluatePart(part,5,protection(collection,['target']).get(part.key),true,quote,now).exchange,0);
});
test('本地分区导入保留蓝图和部件，忽略历史经验与身份信息',()=>{
  const entry={ItemType:part.key,ItemCount:2};const data=normalizeStock({Inventory:{Recipes:[entry],MiscItems:[{...entry,ItemCount:1}],XPInfo:[entry],nickname:'ignored'}});
  assert.deepEqual(data.items.map(x=>x.count),[2,1]);assert.ok(!JSON.stringify(data).includes('ignored'));
  assert.throws(()=>normalizeStock({XPInfo:[entry]}));
});

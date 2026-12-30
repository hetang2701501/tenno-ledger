import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeStock } from '../web/lib/stock.mjs';

// 只用隔离的合成存储，测试不读写真实浏览器配置。
test('切账号、平台和演示时隔离持有、愿望、购物与锁定；还原后不丢手动零', async () => {
  const values=new Map();
  Object.defineProperty(globalThis,'localStorage',{configurable:true,value:{
    getItem:k=>values.get(k)??null, setItem:(k,v)=>values.set(k,v),removeItem:k=>values.delete(k),
    get length(){return values.size},key:i=>[...values.keys()][i],
  }});
  const s=await import('../web/lib/store.mjs');
  const first={accountId:'a'.repeat(24),platform:'pc'}, second={accountId:'b'.repeat(24),platform:'pc'};
  const part='/Lotus/Example';
  s.setInventoryCount(part,3); s.selectBook(first);
  assert.equal(s.loadInventory()[part].count,3);
  s.write('tl_baro_locks',[part]);s.toggleWish(part);s.write('tl_baro_100',{ducats:350});
  s.selectBook(second);assert.deepEqual(s.loadWish(),[]);assert.equal(s.read('tl_baro_locks'),null);
  s.setInventoryCount(part,0);assert.equal(s.loadInventory()[part].count,0);assert.ok(s.loadInventory()[part].checkedAt);
  s.selectBook(second,true);s.setInventoryCount(part,99);
  assert.ok(![...values.keys()].some(k=>k.includes('demo')));
  s.selectBook({...second,platform:'ps4'});assert.deepEqual(s.loadInventory(),{});
  s.selectBook(second);assert.equal(s.loadInventory()[part].count,0);
  assert.equal(s.exportAll().data.tl_baro_100,undefined);
  s.clearAll();s.selectBook(first);assert.deepEqual(s.loadWish(),[part]);
  assert.equal(s.read('tl_baro_100').ducats,350);assert.deepEqual(s.read('tl_baro_locks'),[part]);
});
test('没有采集时间的导入不能伪装成刚采集的快照',()=>{
  const x=normalizeStock([{ItemType:'/Lotus/Example',ItemCount:4}]);
  assert.equal(x.capturedAt,null);assert.equal(normalizeStock(x).capturedAt,null);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {evaluatePart,readLocks,QUOTE_TTL} from '../web/lib/ducats.mjs';
import baro from '../web/views/baro.mjs';

const now=1800000000000, iso=t=>new Date(t).toISOString();
const part={key:'fixture',name:'样件',en:'Fixture',slug:'fixture_prime',d:100};
const quote={item:part.slug,platform:'pc',onlineCount:3,minSellOnline:2,avgLowSellOnline:5,maxBuyOnline:4,updatedAt:iso(now)};
const evaluate=(guard={},change={})=>evaluatePart(part,6,{need:2,...guard},true,{...quote,...change},now,10,2,15);

test('锁定优先于交易和兑换，保留用量、均价、买价和心愿入库分别保护',()=>{
  const base=evaluate();
  assert.deepEqual([base.reserve,base.extra,base.reference,base.exchange],[4,2,5,200]);
  assert.equal(evaluate({},{maxBuyOnline:15}).reason,'高价保护');
  assert.equal(evaluate({},{avgLowSellOnline:11}).action,'trade');
  for(const guard of [{wanted:true},{vaulted:true},{locked:true}])assert.equal(evaluate(guard).exchange,0);
  const locked=evaluate({locked:true,wanted:true,vaulted:true},{maxBuyOnline:20});
  assert.equal(locked.action,'keep');assert.match(locked.reason,/锁定/);
});

test('异常和过期报价不能进入兑换单，临界点按报价时间而非请求时间',()=>{
  for(const change of [{item:'other'},{onlineCount:'3'},{onlineCount:2},{onlineCount:3.1},{stale:true},{source:'cache-stale'},
    {avgLowSellOnline:null},{avgLowSellOnline:1},{maxBuyOnline:-1},{platform:'xbox'},
    {updatedAt:iso(now-QUOTE_TTL)},{updatedAt:iso(now+1)},{updatedAt:'bad'}]){
    assert.equal(evaluate({},change).action,'check',JSON.stringify(change));
  }
  assert.equal(evaluate({},{updatedAt:iso(now-QUOTE_TTL+1)}).expiresAt,now+1);
});

test('模拟浏览器：逐件持久锁、明细、旧手动记录复核、可见刷新及关闭自动后的到期撤单',async t=>{
  const memory=new Map();
  let calls=0,html='',unmount;
  t.after(()=>unmount?.());
  for(const [name,value] of Object.entries({localStorage:{setItem:(k,v)=>memory.set(k,v),getItem:k=>memory.get(k)??null,removeItem:k=>memory.delete(k)},document:Object.assign(new EventTarget(),{hidden:true})})){
    const old=Object.getOwnPropertyDescriptor(globalThis,name);
    Object.defineProperty(globalThis,name,{configurable:true,value});
    t.after(()=>old?Object.defineProperty(globalThis,name,old):delete globalThis[name]);
  }
  t.mock.timers.enable({apis:['Date','setTimeout'],now});
  t.mock.method(globalThis,'fetch',async url=>{
    calls++;
    assert.equal(url,'/api/market/price?item='+part.slug);
    return {ok:true,headers:{get:()=>null},json:async()=>({...quote,updatedAt:iso(Date.now()-QUOTE_TTL+2000)})};
  });
  const ctx={state:{route:'baro',inventory:{fixture:{count:3}},ducats:[part],wish:[],importedStock:{capturedAt:iso(now)}},
    ui:{manualTarget:'100'},invCount:()=>3,derived:()=>({collection:[],relicIndex:{byReward:new Map()}}),
    setInventory(key,count){this.state.inventory[key]={count,checkedAt:Date.now()};this.setUI({});},
    setUI(patch){unmount?.();Object.assign(this.ui,patch);html=baro.render(this);unmount=baro.mount(this);}};
  ctx.setUI({});t.mock.timers.tick(500);assert.equal(calls,0);
  document.hidden=false;document.dispatchEvent(new Event('visibilitychange'));
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(calls,1);assert.match(html,/dk-confirm/);assert.doesNotMatch(html,/可达目标/);
  baro.handle(ctx,'dk-confirm',part.key);baro.handle(ctx,'dk-detail',part.key);
  for(const label of ['可达目标','有效报价','低五单均价','高价线','需留','心愿','入库','到期'])assert.ok(html.includes(label),label);
  baro.handle(ctx,'dk-lock',part.key);
  assert.ok(readLocks().has(part.key));assert.ok([...memory.values()].includes('["fixture"]'));
  ctx.ui={manualTarget:'100'};ctx.setUI({});assert.match(html,/dk-unlock/);assert.doesNotMatch(html,/可达目标/);
  baro.handle(ctx,'dk-unlock',part.key);assert.match(html,/可达目标/);
  t.mock.timers.tick(2000);assert.doesNotMatch(html,/可达目标/);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(calls,2);assert.match(html,/可达目标/);
  baro.handle(ctx,'dk-auto',null,{checked:false});t.mock.timers.tick(2000);
  assert.equal(calls,2);assert.match(html,/报价已过期/);assert.doesNotMatch(html,/可达目标/);
  for(const checkedAt of [Date.now()-86400000,Date.now()+1]){
    ctx.state.inventory.fixture.checkedAt=checkedAt;ctx.setUI({});assert.match(html,/dk-confirm/);
  }
});

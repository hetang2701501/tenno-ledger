import test from 'node:test';
import assert from 'node:assert/strict';
import {resurgenceOffers} from '../server/worldstate.mjs';
import {parseStock,normalizeStock} from '../web/lib/stock.mjs';
import gallery from '../web/views/gallery.mjs';
import {readFileSync} from 'node:fs';

test('重生只显示当期轮换，按商店 ID 还原装备和遗物，截止时间不包含在内',()=>{
  const from=Date.UTC(2026,11,1), until=Date.UTC(2027,0,1);
  const world={PrimeVaultTraders:[{Activation:{$date:{$numberLong:String(from)}},Expiry:until,
    Manifest:[{ItemType:'/Lotus/StoreItems/Types/Game/Projections/A',RegularPrice:1},{ItemType:'/Lotus/StoreItems/Powersuits/X',PrimePrice:3}], EvergreenManifest:[{ItemType:'/Lotus/StoreItems/Powersuits/Y'}]}]};
  assert.equal(resurgenceOffers({},from),null);
  assert.deepEqual(resurgenceOffers(world,from-1),[]);
  assert.deepEqual(resurgenceOffers(world,until),[]);
  const offers=resurgenceOffers(world,from);
  assert.equal(offers.length,2);assert.equal(offers[0].uniqueName,'/Lotus/Types/Game/Projections/A');assert.equal(offers[0].aya,1);assert.equal(offers[1].regal,3);
});
test('导入快照只保留必要字段，拒绝负数、越界路径、无记录和坏时间',()=>{
  const snap=parseStock('[{"ItemType":"/Lotus/Example","ItemCount":2,"XP":12,"email":"private"}]');
  assert.deepEqual(snap.items,[{uniqueName:'/Lotus/Example',count:2,xp:12}]);
  for (const value of [[],[{uniqueName:'/Lotus/Example',count:-1}],[{uniqueName:'/Lotus/../test'}],{...snap,capturedAt:'bad'}]) assert.throws(()=>normalizeStock(value));
});
test('图鉴筛选签是单选（用户定的：一个签一类，不叠加）；想要、重置读写同一份页面状态',()=>{
  const data={key:'warframe',label:'战甲',entries:[1,2].map(n=>({name:'示例'+n,uniqueName:'K'+n,state:'partial',haveParts:1,partCount:2,parts:[{have:1,need:1,relics:[]},{have:0,need:n,relics:[]}]}))};
  const ctx={state:{wish:['K2']},ui:{},derived:()=>({collection:[data]}),setUI(p){Object.assign(this.ui,p)}};
  const cards=()=>[...gallery.render(ctx).matchAll(/data-act="coll-open" data-arg="([^"]+)"/g)].map(m=>m[1]);
  // 首次默认：全部，不预选
  assert.deepEqual(cards(),['K1','K2']);
  assert.equal(ctx.ui.filter, undefined);
  // 点 one（只差一件）：只显示 K1（K2 差 2 件）
  gallery.handle(ctx,'coll-st','one');assert.deepEqual(cards(),['K1']);
  // 点 partial：只显示 partial（两条）——单选替换，不是叠加
  gallery.handle(ctx,'coll-st','partial');assert.deepEqual(cards(),['K1','K2']);
  assert.equal(ctx.ui.filter,'partial','单选：一个字符串');
  assert.equal(ctx.ui.stSet, undefined,'不再有多选集合');
  // 全部 = 清除筛选
  gallery.handle(ctx,'coll-st','all');assert.equal(ctx.ui.filter,'all');
  // 重置回到全部
  gallery.handle(ctx,'coll-clear');assert.equal(ctx.ui.filter,'all');assert.equal(ctx.ui.cat,'all');
});
test('首页保留完整中文标题、挂载点和脚本，防止编码损坏引起白屏',()=>{
  const html=readFileSync(new URL('../web/index.html',import.meta.url),'utf8');
  assert.match(html,/<title>[^<]*星际战甲[^<]*<\/title>[\s\S]*<body>[\s\S]*id="app"[\s\S]*<script type="module" src="\.\/app\.mjs/);
});

import { esc,fmtNum,fmtClock } from '../lib/format.mjs';
import { button,tag,section,note,table,td,emptyState,stepper } from '../lib/ui.mjs';
import { METALS,protection,evaluatePart,quoteIssue,readLocks,setLocked } from '../lib/ducats.mjs';
import { shopping,handleShopping } from '../lib/shopping.mjs';

import { planner,platinum,rules,updateRule,ruleSelect } from '../lib/trading.mjs';
const prices = new Map(), nextCheck = new WeakMap(), noSellersUntil=new Map();
const stockTTL=86400000;
let pauseUntil=0;
let busy = false;
function list(ctx) {
  const {state}=ctx, locked=readLocks();
  const {collection,relicIndex}=ctx.derived();
  const keep=protection(collection,state.wish);
  const config=rules();
  const wanted=new Set(state.wish);
  const now=Date.now();
  return (state.ducats || []).map(p=>{
    const count=ctx.invCount(p.key), guard=keep.get(p.key) || {};
    if (wanted.has(p.key)) guard.wanted=true;
    guard.locked=locked.has(p.key);
    const manual=Object.hasOwn(state.inventory,p.key);
    const checkedAt=manual?state.inventory[p.key]?.checkedAt:Date.parse(state.importedStock?.capturedAt);
    const verified=Number.isSafeInteger(checkedAt) && checkedAt>0 && now>=checkedAt && now-checkedAt<stockTTL;
    const relics=relicIndex.byReward.get(p.key)||[];
    guard.vaulted=relics.length>0 && relics.every(r=>r.vaulted&&!r.offer);
    const quote=state.mode==='mock'?undefined:prices.get(p.slug);
    return {...p,count,manual,origin:manual?'手动校对':state.importedStock?'导入快照':'历史记录',checkedAt,verified,quote,hasRelics:!!relics.length,sets:guard.sets||[],...evaluatePart(p,count,guard,verified,quote,now,config.threshold,config.sets,config.ceiling)};
  }).sort((a,b)=>Number(b.count>0)-Number(a.count>0) || b.exchange-a.exchange || b.d-a.d || a.name.localeCompare(b.name,'zh'));
}

function decision(i){
  const orders=Number.isSafeInteger(i.quote?.onlineCount)?i.quote.onlineCount:'—';
  const lines=[
    `${i.origin} ${fmtClock(i.checkedAt)} · ${i.verified?'24 小时内':'待核实'}`,
    `每套 ${i.perSet} 件 × ${i.setCount} 套，需留 ${i.reserve} 件 · 余 ${i.extra} 件`,
    `锁定：${i.locked?'是':'否'} · 心愿：${i.wanted?'是':'否'} · 入库：${i.vaulted?'观察':i.hasRelics?'否':'未知'}`,
    `${i.quoteStatus} · 在线卖单 ${orders} / 至少 3 单`,
    `更新 ${fmtClock(i.quote?.updatedAt)} · 到期 ${fmtClock(i.expiresAt)}（本地时间）`,
    `最低卖 ${platinum(i.ask)} · 低五单均价 ${platinum(i.avg)} · 最高买 ${platinum(i.bid)}`,
    `取最高 ${platinum(i.reference)} · 高价线 ${i.ceiling} p${i.reference>=i.ceiling?'（触发）':''}`,
    `杜卡德/p ${i.ratio==null?'—':i.ratio.toFixed(2)} · 兑换线 ≥ ${i.threshold}`,
    `${i.reason} · 建议兑换 ${i.action==='ducats'?i.extra:0} 件`
  ];
  if(i.sets.length)lines.splice(2,0,`关联套装：${i.sets.join('、')}`);
  return `<div class="sub">${lines.map(esc).join('<br>')}</div>`;
}
function valuePanel(ctx) {
  const {ui,state}=ctx, all=list(ctx), held=all.filter(i=>i.count>0);
  // 失效时即使关闭自动查价或仍在输入，也要撤下旧兑换单。
  let deadline=Infinity;
  for(const i of held){
    if(i.verified)deadline=Math.min(deadline,i.checkedAt+stockTTL);
    if(i.expiresAt)deadline=Math.min(deadline,i.expiresAt);
  }
  nextCheck.set(ui,deadline);
  const q=(ui.q||'').trim().toLowerCase();
  const filtered=all.filter(i=>(ui.all || q || i.count) && (!ui.d || +ui.d===i.d) && (!ui.action || ui.action===i.action) && (!q || [i.name,i.en,i.slug,...i.sets].some(x=>x.toLowerCase().includes(q))));
  const total=held.reduce((s,r)=>s+r.d*r.count,0), exchange=held.reduce((s,r)=>s+r.exchange,0);
  const byGrade=Object.entries(METALS).map(([d,name])=>button('dk-grade',`${name} ${d} · ${held.filter(i=>i.d===+d).reduce((s,i)=>s+i.count,0)} 件`,{arg:d,cls:`sm dg-${d}${ui.d===d?' on':''}`})).join('');
  const controls=`<div class="toolbar dk-tools">${button('dk-grade',`全部 ${held.length} 种`,{cls:!ui.d?'on sm':'sm'})}${byGrade}</div>
    <div class="toolbar"><label class="grow">查漏 / 补录<input data-act="dk-q" data-fkey="dk-q" type="search" value="${esc(ui.q)}" placeholder="搜中英文名，如 洛基 / Loki Prime，点 + 补录"></label>
    <label>建议<select data-act="dk-filter">${[['','不限'],['keep','保护中'],['trade','交易'],['ducats','可换'],['check','待核对']].map(([k,v])=>`<option value="${k}"${ui.action===k?' selected':''}>${v}</option>`).join('')}</select></label>
    ${ruleSelect('兑换线（杜卡德/p）','threshold',[5,8,10,12,15,20])}
    ${ruleSelect('保留套数','sets',[1,2,3,4,5])}
    ${ruleSelect('高价保护（p）','ceiling',[5,10,15,20,30,50])}
    <label class="check"><input type="checkbox" data-act="dk-auto"${rules().auto?' checked':''}>自动行情</label>
    <label class="check"><input type="checkbox" data-act="dk-all"${ui.all?' checked':''}>全目录</label>
    ${button('dk-price',busy?'查价中…':'查持有件价格',{cls:'primary',disabled:busy||!held.length||state.mode==='mock',title:'仅查询 PC 公开卖单，只查询已持有散件'})}</div>`;
  const rows=filtered.slice(0,ui.limit||40).map(i=>`<tr>
    ${td(`<b>${esc(i.name)}</b><br><span class="sub">${esc(i.en)}</span>`,{cls:'name'})}
    ${td(`<span class="tag dg-${i.d}">${METALS[i.d]} · ${i.d}</span>`)}
    ${td(`${stepper('inv-bump',i.key,i.count)}${i.manual?button('dk-reset','还原',{arg:i.key,cls:'sm'}):''}${i.count&&!i.verified?button('dk-confirm','数量对',{arg:i.key,cls:'sm'}):''}`)}
    ${td(`${i.count?`套留 ${Math.min(i.count,i.reserve)} · 余 ${i.extra}`:'—'} ${button(i.locked?'dk-unlock':'dk-lock',i.locked?'解锁':'锁定',{arg:i.key,cls:'sm',title:`${i.locked?'解锁':'锁定'} ${i.name} 全部数量`})}`)}
    ${td(`${i.ask?`<b>${i.ask} p</b><br><span class="sub">${i.quote.onlineCount} 单 · ${fmtClock(i.quote.updatedAt)}</span>`:'—'} ${button('dk-one','查价',{arg:i.slug,cls:'sm',disabled:busy||state.mode==='mock'})}`)}
    ${td(`${platinum(i.bid)} / ${platinum(i.avg)}`)}
    ${td(i.ratio?i.ratio.toFixed(1):'—')}
    ${td(`${tag(i.reason,({ducats:'ok',trade:'info',check:'warn'})[i.action]||'muted')}${i.exchange?` +${i.exchange}`:''} ${button('dk-detail',ui.detail===i.key?'收起':'为什么',{arg:i.key,cls:'sm',attrs:`aria-expanded="${ui.detail===i.key}"`})}`)}
    </tr>${ui.detail===i.key?`<tr>${td(decision(i),{span:8,cls:'decision-panel'})}</tr>`:''}`);
  const invalid=(state.stock?.items||[]).filter(i=>ctx.invCount(i.uniqueName)>0 && i.uniqueName.includes('/WarframeRecipes/') && /Prime.*Component$/.test(i.uniqueName));
  return planner(ctx,held)+section('金银铜散件',{sub:state.stockInfo,body:`<div class="stats"><div class="stat">有记录的可交易散件<b class="stat-value">${held.length} 种</b></div><div class="stat">全部面值 · 非余额<b class="stat-value">${fmtNum(total)} 杜卡德</b></div><div class="stat">核实后建议兑换<b class="stat-value">${fmtNum(exchange)} 杜卡德</b></div></div>
    ${note('PC 行情 · 参考价取最低五单均价、最低卖价、最高买价中较高者，不等于成交价。锁定后该散件全部保留。少于 3 个在线卖单、入库观察件、想要或高价件均不兑换。')}
    ${ui.lockWarning?note('锁定状态仅在本页生效，刷新后可能丢失，请检查浏览器存储。','warn'):''}
    ${invalid.length?`<p class="banner info">另有 ${invalid.length} 条已制 Prime 部件记录，不等同于可交易蓝图，未计入估价。请在游戏兑换机核对实际面值。</p>`:''}
    ${controls}${ui.message?`<p role="status" class="hint">${esc(ui.message)}</p>`:''}
    ${table(['散件','单件面值','当前数量','保护 / 剩余','在线最低卖价','最高买 / 低卖均价','杜卡德/p','建议'],rows)||emptyState('没有匹配记录','搜索散件名称可直接补记，或切换全目录。')}
    ${rows.length<filtered.length?button('dk-more',`再看 40 条 · 共 ${filtered.length} 条`):''}
    ${note('金银铜按兑换面值分档，25 和 65 单列；不等于遗物稀有度。仅在估值页可见时自动查持有散件，向 WFM 发送物品代号，不发送账号或数量。报价 10 分钟过期。仅采纳 24 小时内的手动校对或导入。','muted')}`});
}
function visible(ctx){return !document.hidden && ctx.state.route==='baro' && !ctx.ui.shop && !ctx.state.loading && ctx.state.mode!=='mock';}
async function lookup(ctx,slug,auto=false) {
  if(busy||!visible(ctx))return;
  const ui=ctx.ui;
  if(Date.now()<pauseUntil){if(!auto)ctx.setUI({message:'行情暂不可用，请稍后再试。'});return;}
  const targets=list(ctx).filter(i=>slug?i.slug===slug:i.count&&!i.ask&&(!auto||Date.now()>=(noSellersUntil.get(i.slug)||0)));
  if(!targets.length){if(!auto)ctx.setUI({message:'没有需要更新的持有件，报价有效期 10 分钟。'});return;}
  busy=true;let n=0,requested=0;
  try {
    for(const i of targets){
      if(ctx.ui!==ui||!visible(ctx)||(auto&&!rules().auto))break;
      if(!slug&&!ctx.invCount(i.key))continue;
      requested++;
      const response=await fetch('/api/market/price?item='+encodeURIComponent(i.slug),{signal:AbortSignal.timeout(20000),cache:'no-store'});
      const quote=response.ok?await response.json():null;
      const issue=quoteIssue(i,quote);
      if(quote?.item===i.slug && !quote.stale && quote.onlineCount===0 && response.headers.get('x-tl-stale')!=='1'){
        prices.set(i.slug,quote);noSellersUntil.set(i.slug,Date.now()+600000);
        if(i!==targets.at(-1))await new Promise(resolve=>setTimeout(resolve,420));
        continue;
      }
      if(quote?.item!==i.slug || response.headers.get('x-tl-stale')==='1' || issue){
        prices.delete(i.slug);
        pauseUntil=Date.now()+Math.max(60,Number(response.headers.get('retry-after'))||0)*1000;
        break;
      }
      noSellersUntil.delete(i.slug);prices.set(i.slug,quote);
      if(quote.minSellOnline)n++;
      if(ctx.ui!==ui)break;
      if(requested%10===0&&visible(ctx)&&!document.activeElement?.matches?.('input,select'))ctx.setUI({message:'行情更新 '+requested+' / '+targets.length});
      if(i!==targets.at(-1))await new Promise(resolve=>setTimeout(resolve,420));
    }
  }catch{
    if(slug)prices.delete(slug);
    pauseUntil=Date.now()+60000;
  }finally{
    busy=false;ui.message='本轮取得 '+n+' / '+requested+' 种在线卖价 · '+fmtClock(Date.now())+(pauseUntil>Date.now()?' · 上游不可用，已暂停请求。':'');
    if(ctx.ui===ui&&!ui.shop)ctx.setUI({});
  }
}
export default {
  id:'baro',title:'奸商助手',
  mount(ctx){
    if(ctx.state.loading||ctx.state.mode==='mock')return;
    const refresh=()=>{if(visible(ctx)&&rules().auto)void lookup(ctx,null,true)};
    const tick=()=>{
      if(document.hidden)return;
      refresh();
      ctx.setUI({});
    };
    const start=setTimeout(refresh,500);
    const delay=ctx.ui.shop?30000:Math.min(30000,Math.max(0,(nextCheck.get(ctx.ui)??Infinity)-Date.now()));
    const pulse=setTimeout(tick,delay);
    document.addEventListener('visibilitychange',tick);
    return ()=>{clearTimeout(start);clearTimeout(pulse);document.removeEventListener('visibilitychange',tick)};
  },
  render(ctx){
    const visit=ctx.state.baro; const now=Date.now();const active=visit&&visit.start<=now&&now<visit.end&&visit.items?.length;
    const head=`<div class="tabs-inner">${button('dk-tab','金银铜估值',{arg:'value',cls:ctx.ui.shop?'':'primary'})}${button('dk-tab',active?`本期买什么 · ${visit.items.length}`:'到站计划',{arg:'shop',cls:ctx.ui.shop?'primary':''})}<span class="sub">${active?`${esc(visit.location)} · 离站 ${fmtClock(visit.end)}（本地时间）`:visit?.start>now?'下次到站 '+fmtClock(visit.start):'暂无当期货单'} · ${esc(ctx.state.visitSource)}</span></div>`;
    return section('Baro Ki’Teer',{body:head})+(ctx.ui.shop?(active?shopping(ctx,visit):emptyState('本期货单未开放或已过期','刷新本地货单后再查看。')):valuePanel(ctx));
  },
  handle(ctx,act,arg,el){
    switch(act){
      case 'dk-tab':ctx.setUI({shop:arg==='shop'});break;
      case 'dk-q':ctx.setUI({q:el.value,limit:40});break;
      case 'dk-filter':ctx.setUI({action:el.value});break;
      case 'dk-grade':ctx.setUI({d:ctx.ui.d===arg?'':arg});break;
      case 'dk-rule':updateRule(arg,el.value);ctx.setUI({});break;
      case 'dk-auto':updateRule('auto',el.checked);ctx.setUI({});break;
      case 'dk-target':ctx.setUI({manualTarget:el.value});break;
      case 'dk-use':ctx.setUI({manualTarget:null});break;
      case 'dk-basket':ctx.setUI({manualTarget:null,shop:false});break;
      case 'dk-review':ctx.go('inventory',{tab:'ocr'});break;
      case 'dk-all':ctx.setUI({all:el.checked});break;
      case 'dk-detail':ctx.setUI({detail:ctx.ui.detail===arg?'':arg});break;
      case 'dk-lock':
      case 'dk-unlock':
        if(ctx.state.ducats.some(p=>p.key===arg))ctx.setUI({lockWarning:!setLocked(arg,act==='dk-lock')});
        break;
      case 'dk-one':void lookup(ctx,arg);break;
      case 'dk-price':void lookup(ctx);break;
      case 'dk-more':ctx.setUI({limit:(ctx.ui.limit||40)+40});break;
      case 'dk-reset':ctx.resetInventory(arg);break;
      case 'dk-confirm':ctx.setInventory(arg,ctx.invCount(arg));break;
      default:return handleShopping(ctx,act,arg,el);
    }return true;
  }
};

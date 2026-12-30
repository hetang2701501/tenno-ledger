import { esc,fmtNum } from './format.mjs';
import { button,tag,table,td,note,section } from './ui.mjs';
import { basket } from './shopping.mjs';
import { optimize } from './optimizer.mjs';
import { read,write } from './store.mjs';

const configKey='tl_baro_rules';
export function rules(){
  const saved=read(configKey)||{};
  const pick=(v,options,defaultValue)=>options.includes(v)?v:defaultValue;
  return {auto:saved.auto!==false,sets:pick(saved.sets,[1,2,3,4,5],1),threshold:pick(saved.threshold,[5,8,10,12,15,20],10),ceiling:pick(saved.ceiling,[5,10,15,20,30,50],15)};
}
export function updateRule(key,value){
  if(!['sets','threshold','ceiling','auto'].includes(key))return;
  write(configKey,{...rules(),[key]:key==='auto'?!!value:Number(value)});
}
export function ruleSelect(label,key,values){
  return `<label>${label}<select data-act="dk-rule" data-arg="${key}">${values.map(v=>`<option${v===rules()[key]?' selected':''}>${v}</option>`).join('')}</select></label>`;
}
export function platinum(n){return Number.isFinite(n)?`${Number(n.toFixed(2))} p`:'—';}
export function planner(ctx,rows){
  const cart=basket(ctx.state.baro);
  const target=ctx.ui.manualTarget ?? cart?.need;
  const valid=target!=null && /^\d{1,5}$/.test(String(target)) && Number(target)<=50000;
  const eligible=rows.filter(i=>i.action==='ducats').map(i=>({...i,ask:i.reference}));
  const plan=valid ? optimize(eligible,Number(target)) : null;
  const controls=`<div class="toolbar"><label>还需兑换的杜卡德<input data-act="dk-target" data-fkey="dk-target" inputmode="numeric" maxlength="5" value="${esc(target??'')}" placeholder="填写缺口，最多 50000"></label>
  ${button('dk-use','使用购物缺口',{disabled:cart?.need==null,cls:'sm'})} ${button('dk-tab','去选购',{arg:'shop',cls:'sm'})}
  ${button('dk-review','截图校对',{cls:'primary'})}</div>`;
  const hint=cart?.size?`已选 ${cart.size} 件 · 需 ${fmtNum(cart.ducats)} 杜卡德 · ${cart.need==null?'未填余额':'还差 '+fmtNum(cart.need)}${cart.missingCredits?' · 现金不足 '+fmtNum(cart.missingCredits):''}`:'勾选商品并填写余额，或手动输入目标。';
  let body='';
  if(plan){
    body=`<p>${plan.ok ? tag(plan.total?'可达目标':'不需要兑换','ok') : tag(`余件不够 · 还差 ${fmtNum(plan.shortfall)}`,'warn')} ${plan.ok?'计划兑换':'安全候选上限'} <b>${fmtNum(plan.total)}</b> 杜卡德 · 估计放弃挂牌价值 <b>${platinum(plan.cost)}</b>${plan.ok&&plan.total>target?' · 多换 '+(plan.total-target):''}</p>`;
    body+=table(['仅限已核实余件','取出数量','杜卡德','挂牌参考合计'],plan.picks.map(i=>`<tr>${td(esc(i.name))}${td(fmtNum(i.count))}${td(fmtNum(i.d*i.count))}${td(platinum(i.ask*i.count))}</tr>`));
    if(!plan.ok)body+=note('不拆套、不动想要和入库观察件。请先补录库存或等待行情更新。');
  } else if(target)body=note('请填入 0–50000 之间的整数。');
  return section('低损失兑换单',{sub:hint,body:controls+body+note('按当前合格余件的参考价计算，优先少损失白金，再少换超额。报价或库存变化时重算。兑换前请在游戏中核对。','muted')});
}

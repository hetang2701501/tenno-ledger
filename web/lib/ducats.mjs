// 面值和市场稀有度是不同维度。只估价精确对应的可交易散件，绝不把已制部件换算成蓝图卖价。
import { read,write } from './store.mjs';
const lockKey='tl_baro_locks';
export function readLocks(){
  const saved=read(lockKey,[]);
  return new Set(Array.isArray(saved)?saved.filter(k=>typeof k==='string'):[]);
}
export function setLocked(key,locked){
  const keys=readLocks();
  if(locked)keys.add(key);else keys.delete(key);
  return write(lockKey,[...keys]);
}
export const METALS = {15:'铜',25:'铜银',45:'银',65:'银金',100:'金'};
export function protection(collection,wish=[]) {
  const keep = new Map(), wanted = new Set(wish);
  for (const bucket of collection) for (const e of bucket.entries) {
    for (const p of e.parts) {
      for (const key of new Set([p.uniqueName,p.blueprintKey].filter(Boolean))) {
        const current = keep.get(key) || {need:0,sets:[],wanted:false};
        current.need += p.need;
        current.wanted ||= wanted.has(e.uniqueName) || wanted.has(key);
        current.sets.push(e.name);
        keep.set(key,current);
      }
    }
  }
  return keep;
}
export const QUOTE_TTL = 600000;
const positive = n => Number.isFinite(n) && n>0;
export function quoteIssue(part,q,age=Date.now()-Date.parse(q?.updatedAt)) {
  if (!q) return '暂无报价';
  if (q.stale || q.source==='cache-stale') return '上游报价失效';
  if (q.platform!=='pc' || (q.item!==undefined && q.item!==part.slug)) return '平台或物品不符';
  if (!Number.isFinite(age) || age<0) return '报价时间异常';
  if (age>=QUOTE_TTL) return '报价已过期';
  if (!Number.isSafeInteger(q.onlineCount) || q.onlineCount<0) return '卖单数量异常';
  if (!q.onlineCount) return q.minSellOnline==null ? '' : '卖单数量异常';
  if (!positive(q.minSellOnline)) return '最低卖价异常';
  // 旧版离线估值可只提供最低卖价；市场接口的逐件响应必须有均价。
  if ((q.item!==undefined || q.avgLowSellOnline!==undefined) &&
      (!positive(q.avgLowSellOnline) || q.avgLowSellOnline<q.minSellOnline)) return '低卖均价异常';
  if ((q.maxBuyOnline!=null || q.buyOnlineCount>0) && !positive(q.maxBuyOnline)) return '最高买价异常';
  return '';
}
export function evaluatePart(part,count,guard,verified,quote,now=Date.now(),threshold=10,sets=1,ceiling=15) {
  const locked = Boolean(guard?.locked), wanted = Boolean(guard?.wanted), vaulted = Boolean(guard?.vaulted);
  const perSet = Math.max(1,guard?.need || 0);
  const setCount = Math.max(1,Math.min(5,Math.floor(sets)||1));
  const reserve = perSet * setCount;
  const extra = Math.max(0,count-reserve);
  const age = now-Date.parse(quote?.updatedAt);
  const issue = quoteIssue(part,quote,age);
  const priced = !issue && quote.onlineCount>0;
  const ask = priced ? quote.minSellOnline : null;
  const bid = priced ? quote.maxBuyOnline ?? null : null;
  const avg = priced ? quote.avgLowSellOnline ?? null : null;
  // 按较高的参考价估算放弃的挂牌价值，避免单个异常低价误导兑换。
  const reference = priced ? Math.max(ask,avg||0,bid||0) : null;
  const ratio = priced ? part.d/reference : null;
  const quoteStatus = issue || (!priced ? '暂无在线卖单' : quote.onlineCount<3 ? '卖单不足 3 单' : '有效报价');
  let action = 'keep', reason = '留一套';
  if (!count) { action='none'; reason='未记录'; }
  else if (locked) reason='已锁定 · 全留';
  else if (wanted) reason='想要清单保护';
  else if (!Number.isSafeInteger(count) || count<0) { action='check';reason='数量异常'; }
  else if (!verified) { action='check';reason='旧快照 · 请核实'; }
  else if (!extra) reason='套装保留';
  else if (!priced || quote.onlineCount<3) { action='check';reason=quoteStatus; }
  else if (reference>=ceiling) {action='trade';reason='高价保护';}
  else if (vaulted) {action='keep';reason='入库观察';}
  else if (ratio >= threshold) { action='ducats';reason='余件可换'; }
  else { action='trade';reason='余件优先交易'; }
  return {action,reason,reserve,extra,ratio,reference,bid,avg,ask,exchange:action==='ducats'?extra*part.d:0,
    locked,wanted,vaulted,perSet,setCount,threshold,ceiling,quoteStatus,
    expiresAt:!issue ? now-age+QUOTE_TTL : null};
}

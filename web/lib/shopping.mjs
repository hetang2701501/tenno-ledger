import { esc, fmtClock, fmtNum, tailName } from './format.mjs';
import { button, emptyState, note, section, tag } from './ui.mjs';
import { read, write } from './store.mjs';

const tiers = ['', '优先', '按需', '收藏'];
const storageKey = start => `tl_baro_${start}`;
const preferenceKey = 'tl_baro_preference';
const preferences = new Map([['practical', '优先实用'], ['mastery', '精通补缺'], ['collection', '收藏']]);

// 只用目录中明确对应的遗物路径，不能从商品标题或相似的编号猜奖励。
function relicLinks({ relicIndex, sets }, wish) {
  const links = new Map();
  for (const relic of relicIndex?.byName?.values() || []) {
    if (relic.uniqueName && relic.name) links.set(relic.uniqueName, { key: `relic:${relic.name}` });
  }
  if (!links.size) return links;
  for (const set of sets || []) {
    if (set.finishedCount || set.setCount) continue;
    for (const part of set.missingRelevant || []) {
      const wanted = wish.has(set.uniqueName) || wish.has(part.uniqueName) || wish.has(part.blueprintKey);
      for (const { name } of part.relics || []) {
        const link = links.get(relicIndex?.byName.get(name)?.uniqueName);
        const relevant = wanted || set.haveParts > 0 || part.have > 0;
        if (link && (!link.part || wanted || (relevant && !link.relevant))) {
          link.part = part.name || set.name || '部件';
          link.wanted = wanted;
          link.relevant = relevant;
        }
      }
    }
  }
  return links;
}

function rankedItems(ctx, visit, plan, preference) {
  const { profile, wish = [] } = ctx.state || {};
  const wanted = new Set(wish);
  const history = new Set();
  for (const entries of [profile?.items, profile?.xpInfo]) {
    for (const entry of entries || []) if (entry?.xp > 0) history.add(entry.uniqueName);
  }
  const data = ctx.derived?.() || {};
  const relics = relicLinks(data, wanted);
  return visit.items.map(item => {
    const { key, kind } = item;
    const relic = relics.get(key);
    const owned = relic && Object.hasOwn(ctx.state?.inventory || {}, relic.key)
      ? ctx.invCount(relic.key) : Math.max(ctx.invCount(key) || 0, relic ? ctx.invCount(relic.key) || 0 : 0);
    const trained = history.has(key);
    const wished = wanted.has(key) || (relic && wanted.has(relic.key));
    const trainable = data.index?.byName.get(key)?.masterable ?? (kind === '武器');
    const collectible = ['外观', '装饰', '音乐', '场景'].includes(kind) || item.priority === 3;
    const mastery = preference === 'mastery' && trainable && !trained;
    const collect = preference === 'collection' && collectible;
    const rank = owned ? 6 : wished ? 0 : relic?.wanted ? 1 : mastery || collect ? 2
      : relic?.relevant ? 3 : trained ? 5 : 4;
    const priority = rank < 4 ? 1 : rank > 4 ? Math.max(2, item.priority) : item.priority;
    const reasons = [];
    if (wished) reasons.push('想要清单');
    if (relic?.part) reasons.push(`${relic.wanted ? '想要目标' : '套装'}缺件参考：可能开出${relic.part}`);
    if (owned) reasons.push('已有库存，先核对是否需重复购买');
    else if (trained) reasons.push('有训练记录，先核对精通进度');
    else if (mastery) reasons.push('未见训练记录，可核对精通');
    else if (collect) reasons.push('符合收藏偏好');
    return { ...item, owned, history: trained, picked: plan.picks.has(key), rank, priority,
      reason: reasons.join(' · ') || item.reason };
  }).sort((a, b) => a.rank - b.rank || a.priority - b.priority || a.ducats - b.ducats || a.credits - b.credits);
}

// 留空表示不设上限；显式填 0 仍参与差额计算。
function budget(value) {
  const text = String(value ?? '').trim().replace(/[,，\s]/g, '');
  return /^\d{1,15}$/.test(text) ? text : '';
}

function load(start) {
  const saved = read(storageKey(start)) || {};
  return {
    ducats: budget(saved.ducats), credits: budget(saved.credits),
    picks: new Set(Array.isArray(saved.picks) ? saved.picks.filter(k => typeof k === 'string') : []),
  };
}

function wallet(key, label, limit, total) {
  const left = Number(limit) - total;
  const balance = limit === '' ? tag('未设预算') : left < 0
    ? tag(`还差 ${fmtNum(-left)}`, 'bad') : tag(`余 ${fmtNum(left)}`, 'ok');
  return `<div class="baro-wallet"><label>${label}预算 <input type="text" inputmode="numeric" maxlength="19" placeholder="不限" value="${esc(limit)}" data-act="baro-budget" data-arg="${key}" data-fkey="baro-${key}"></label>
    <b>需 ${fmtNum(total)}</b> ${balance}</div>`;
}

function row(item) {
  const { key, name, en, kind, priority, reason, ducats, credits, owned, history, picked } = item;
  const title = name || en || tailName(key);
  return `<label class="baro-row${picked ? ' picked' : ''}">
    <input type="checkbox" data-act="baro-pick" data-arg="${esc(key)}" aria-label="选择 ${esc(title)}" ${picked ? 'checked' : ''}>
    <span class="baro-item"><b>${esc(title)}</b> ${owned ? tag(`持有 ×${fmtNum(owned)}`, 'ok') : ''} ${history ? tag('历史经验', 'info') : ''} ${item.suggested ? tag('可补选', 'info') : ''}
      <small>${esc([kind, en !== title && en].filter(Boolean).join(' · '))}</small></span>
    <span class="baro-advice">${tag(tiers[priority] || '按需', priority === 1 ? 'warn' : '')} ${esc(reason)}</span>
    <span class="baro-price"><b>${fmtNum(ducats)} 杜卡德</b><small>${fmtNum(credits)} 现金</small></span>
  </label>`;
}

export function basket(visit) {
  if (!visit?.items?.length || Date.now()<visit.start || Date.now()>=visit.end) return null;
  const {picks,ducats,credits}=load(visit.start);
  const items=visit.items.filter(i=>picks.has(i.key));
  const total=key=>items.reduce((sum,i)=>sum+i[key],0);
  return {size:items.length, ducats:total('ducats'),credits:total('credits'),
    need:ducats===''?null:Math.max(0,total('ducats')-Number(ducats)),
    missingCredits:credits===''?null:Math.max(0,total('credits')-Number(credits))};
}
function preview(ctx, visit, plan) {
  const filters = ctx.ui.baroFilters?.start === visit.start ? ctx.ui.baroFilters : {};
  const { q = '', kind = '', mode = '' } = filters;
  const saved = read(preferenceKey);
  const preference = preferences.has(saved) ? saved : 'practical';
  const items = rankedItems(ctx, visit, plan, preference);
  const selected = items.filter(i => i.picked);
  const total = key => selected.reduce((sum, item) => sum + item[key], 0);
  const ducats = total('ducats'), credits = total('credits');
  const query = q.trim().toLowerCase();
  const visible = items.filter(i => (!kind || i.kind === kind)
    && (!mode || (mode === 'picked' ? i.picked : mode === 'missing' ? !i.owned : i.priority === Number(mode)))
    && (!query || [i.name, i.en, i.slug].join(' ').toLowerCase().includes(query)));

  // 在已有勾选之外，按展示顺序试加当前筛选中的优先项，不替用户删项。
  let d = plan.ducats === '' ? Infinity : Number(plan.ducats) - ducats;
  let c = plan.credits === '' ? Infinity : Number(plan.credits) - credits;
  const extra = [];
  for (const i of visible) {
    if (i.picked || i.owned || i.priority !== 1 || i.ducats > d || i.credits > c) continue;
    // 同一勾选键若对应多行，无法按单份价格安全补选。
    if (items.some(other => other !== i && other.key === i.key)) continue;
    i.suggested = true;
    extra.push(i.key);
    d -= i.ducats;
    c -= i.credits;
  }
  return { q, kind, mode, preference, items, visible, selected, ducats, credits, extra };
}

export function shopping(ctx, visit) {
  if (!Number.isSafeInteger(visit?.start) || !visit.items?.length) {
    return section('奸商货单', { cls: 'baro-shop', body: emptyState('暂无可用货单') });
  }
  const { start, end, location, asOf } = visit;
  const plan = load(start);
  const { q, kind, mode, preference, items, visible, selected, ducats, credits, extra } = preview(ctx, visit, plan);
  const modes = [['', '全部'], ['1', '优先'], ['2', '按需'], ['3', '收藏'], ['missing', '未记录持有'], ['picked', `已选 ${selected.length}`]];
  const kinds = [...new Set(items.map(i => i.kind).filter(Boolean))];
  const tools = button('baro-add', `预算内补选优先项 +${extra.length}`, {
    cls: 'sm', arg: JSON.stringify(extra), disabled: !extra.length,
    title: '按当前排序补选筛选结果中未记录持有的优先项，同时检查两项预算，保留原勾选',
  }) + button('baro-clear', '清空勾选', { cls: 'sm', disabled: !selected.length });
  const body = `<div class="baro-budget" aria-live="polite">
    ${wallet('ducats', '杜卡德', plan.ducats, ducats)}${wallet('credits', '现金', plan.credits, credits)}
  </div>
  <div class="toolbar">${button('dk-basket','按购物缺口配兑换单',{cls:'primary',disabled:!selected.length||plan.ducats===''} )} <span class="sub">勾选商品，杜卡德预算填现有余额（没有填 0）。</span></div>
  ${note(`已选 ${selected.length} 件 · 各计一份，含筛选外勾选。历史经验不代表持有，库存可能不完整。仅做计划，不会自动交易。`)}
  <div class="toolbar"><label>采购偏好 <select data-act="baro-preference" data-fkey="baro-preference">${[...preferences].map(([value, label]) => `<option value="${value}"${value === preference ? ' selected' : ''}>${label}</option>`).join('')}</select></label>
    <span class="sub">仅调整推荐，点击补选才会加入。预算留空不限。</span></div>
  <div class="baro-filters">
    <input type="search" data-act="baro-search" data-fkey="baro-search" placeholder="中英文搜索" aria-label="搜索货单" value="${esc(q)}">
    <select data-act="baro-kind" aria-label="货品类别"><option value="">全部类别</option>${kinds.map(k => `<option value="${esc(k)}"${kind === k ? ' selected' : ''}>${esc(k)}</option>`).join('')}</select>
    ${modes.map(([arg, label]) => button('baro-mode', label, { arg, cls: mode === arg ? 'sm on' : 'sm', attrs: `aria-pressed="${mode === arg}"` })).join('')}
    <span class="sub">${visible.length} / ${items.length}</span>
  </div>
  <div class="baro-list">${visible.length ? visible.map(row).join('') : emptyState('没有匹配的货品', '', button('baro-reset', '重置筛选'))}</div>`;
  const sub = [location, `${fmtClock(start)} – ${fmtClock(end)}`, asOf && `数据截至 ${fmtClock(asOf)}`].filter(Boolean).join(' · ');
  return section('奸商货单', { cls: 'baro-shop', id: `baro-${start}`, sub, tools, body });
}

export function handleShopping(ctx, action, arg, el) {
  if (!action.startsWith('baro-')) return false;
  const start = Number(el.closest('.baro-shop')?.id.slice(5));
  if (!Number.isSafeInteger(start)) return false;
  const filters = ctx.ui.baroFilters?.start === start ? ctx.ui.baroFilters : { start };
  const update = patch => ctx.setUI({ baroFilters: { ...filters, ...patch } });
  switch (action) {
    case 'baro-preference':
      if (!preferences.has(el.value)) return false;
      write(preferenceKey, el.value);
      update({});
      return true;
    case 'baro-search': update({ q: el.value }); return true;
    case 'baro-kind': update({ kind: el.value }); return true;
    case 'baro-mode': update({ mode: arg }); return true;
    case 'baro-reset': ctx.setUI({ baroFilters: { start } }); return true;
  }
  const plan = load(start);
  switch (action) {
    case 'baro-budget':
      if (arg !== 'ducats' && arg !== 'credits') return false;
      if (!el.value || budget(el.value)) plan[arg] = budget(el.value);
      break;
    case 'baro-pick':
      if (el.checked) plan.picks.add(arg);
      else plan.picks.delete(arg);
      break;
    case 'baro-add': {
      // 预算、库存或筛选变化后，旧按钮不能追加未预览的项目。
      const visit = ctx.state?.baro;
      if (visit?.start !== start || !visit.items?.length || Date.now() < start || Date.now() >= visit.end) return false;
      const { extra } = preview(ctx, visit, plan);
      if (JSON.stringify(extra) !== arg) { update({}); return true; }
      for (const key of extra) plan.picks.add(key);
      break;
    }
    case 'baro-clear': plan.picks.clear(); break;
    default: return false;
  }
  write(storageKey(start), { ...plan, picks: [...plan.picks] });
  update({});
  return true;
}

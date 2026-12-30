import { esc, fmtNum, fmtIn, fmtClock, fmtDuration, tailName } from '../lib/format.mjs';
import * as M from '../lib/model.mjs';
import { section, emptyState, tag, table, td, stepper, button, note } from '../lib/ui.mjs';
import { review, handleReview } from '../lib/review.mjs';
import { parseStock, MAX_STOCK_BYTES } from '../lib/stock.mjs';

const TABS = [
  ['stock', '当前库存'], ['ocr', '截图校对'], ['import', '导入快照'], ['have', '手动标记'],
  ['foundry', '铸造中'], ['wish', '想要清单'], ['account', '历史经验'],
];
const PAGE_SIZE = 60;
const resetFilters = { scope:'all', q: '', category: '', page: 0 };
const resetImport = { preview: null, stockError: '', reading: false };

function describe(ctx, key) {
  const { index, relicIndex } = ctx.derived();
  const item = M.describeKey(index, relicIndex, key);
  if (item.kind === 'unknown') {
    const path = key.toLowerCase();
    item.category = /recipe|blueprint/.test(path) ? '蓝图' : /resource|miscitems/.test(path) ? '材料'
      : /relic|projection/.test(path) ? '遗物' : /weapon/.test(path) ? '武器'
        : /powersuits/.test(path) ? '战甲' : '未分类';
  }
  return item;
}

function nameCell(item) {
  const name = tailName(item.name);
  const en = item.nameEn && tailName(item.nameEn);
  return td(`<b title="${esc(item.key)}">${esc(name)}</b>${en && en !== name ? `<span class="en">${esc(en)}</span>` : ''}${item.note ? `<span class="sub">${esc(item.note)}</span>` : ''}`, { cls: 'name' });
}

function wish(ctx, key) {
  const on = ctx.state.wish.includes(key);
  return button('wish-toggle', on ? '★ 已想要' : '☆ 想要', { arg: key, cls: on ? 'sm star on' : 'sm star' });
}

function adjust(ctx, key) {
  return stepper('inv-bump', key, ctx.invCount(key), { title: '调整后以手动数量为准' });
}

function restore(key) {
  return button('inv-reset', '恢复来源', { arg: key, cls: 'sm ghost', title: '删除手动标记，恢复快照数量或未记录状态' });
}

function search(ui, label, extra = '') {
  return `<div class="toolbar"><label class="grow">${esc(label)}<input type="search" data-act="inv-q" data-fkey="inv-q" value="${esc(ui.q)}" placeholder="中文名 / 英文名 / 物品标识"></label>${extra}</div>`;
}

function queueTable(ctx, entries) {
  if (!entries?.length) return '';
  return `<h3>快照中的铸造（${entries.length}）</h3>${table(['蓝图', '记录时剩余'], entries.map((f) =>
    `<tr>${nameCell(describe(ctx, f.uniqueName))}${td(f.remainingSec == null ? '未记录' : fmtDuration(f.remainingSec))}</tr>`))}`;
}

function stockTab(ctx) {
  const { state, ui } = ctx;
  const stock = state.stock;
  const totals = new Map();
  for (const { uniqueName, count, xp } of stock?.items || []) {
    const row = totals.get(uniqueName) || { count: 0, xp: 0 };
    row.count += count;
    row.xp = Math.max(row.xp, xp || 0);
    totals.set(uniqueName, row);
  }
  const keys = new Set([...totals.keys(), ...Object.keys(state.inventory)]);
  const rows = Array.from(keys, (key) => describe(ctx, key));
  const ownedKeys = [...keys].filter(key => ctx.invCount(key)>0);
  const knownParts = new Set((state.ducats || []).map(i=>i.key));
  const groups = [
    ['战甲',key=>ctx.derived().index.byName.get(key)?.category==='Warframe'],
    ['武器',key=>['Primary','Secondary','Melee','Arch-Gun','Arch-Melee'].includes(ctx.derived().index.byName.get(key)?.category)],
    ['Prime 蓝图',key=>knownParts.has(key)&&key.endsWith('Blueprint')],
    ['Prime 散件',key=>knownParts.has(key)&&!key.endsWith('Blueprint')],
    ['遗物',key=>key.startsWith('relic:')||key.includes('/Projections/')],
    ['MOD',key=>key.includes('/Mods/')],
  ];
  const coverage = groups.map(([name,match])=>{
    const n=ownedKeys.filter(match).length;
    return tag(`${name} · ${n?n+' 种':'未记录'}`,n?'info':'muted');
  }).join(' ');
  const frameParts = new Set((ctx.derived().collection || []).find(b=>b.key==='warframe')?.entries.flatMap(e=>e.parts.flatMap(p=>[p.uniqueName,p.blueprintKey].filter(Boolean))) || []);
  const isRecipe = key => frameParts.has(key) || knownParts.has(key) || key.includes('/Types/Recipes/');
  const bp = key => isRecipe(key) && key.endsWith('Blueprint');
  const manualZeros = [...totals].filter(([key,row])=>row.count>0 && state.inventory[key]?.count===0).length;
  const diagnostics = `<details class="group"><summary style="cursor:pointer;padding:10px">库存对账 · 快照 ${totals.size} 种 · 战甲配方 ${ownedKeys.filter(k=>frameParts.has(k)).length} 种 · 蓝图 ${ownedKeys.filter(bp).length || '未记录'}</summary>
    <div class="card-body">${note(`当前使用${state.importedStock?'导入文件（临时替代服务器快照）':stock?'已有服务器快照（可能合并了过往记录）':'手动记录'}。手动覆盖 ${Object.keys(state.inventory).length} 项，其中 ${manualZeros} 项将快照正数校对为零。`)}
    ${note('未记录不等于没有。点下方按钮核对已记录的部件与蓝图；缺失项可用截图校对或在图鉴里手动补录。')}
    <div class="toolbar">${button('inv-scope','所有记录',{arg:'all'})} ${button('inv-scope','战甲配方',{arg:'frames'})} ${button('inv-scope','全部蓝图',{arg:'bp'})} ${button('inv-scope','手动覆盖',{arg:'manual'})} ${button('inv-tab','截图校对',{arg:'ocr'})}</div></div></details>`;
  const scopes = {frames:['战甲配方',k=>frameParts.has(k)],bp:['全部蓝图',bp],manual:['手动覆盖',k=>Object.hasOwn(state.inventory,k)]};
  const scope = scopes[ui.scope];
  const categories = [...new Set(rows.map(r => r.category))].sort((a, b) => a.localeCompare(b, 'zh'));
  const category = categories.includes(ui.category) ? ui.category : '';
  const q = (ui.q || '').trim().toLowerCase();
  const matches = rows.filter(r => (!scope || scope[1](r.key)) && (!category || r.category === category) &&
    [r.name, r.nameEn, r.key].some(s => String(s || '').toLowerCase().includes(q)));
  const pages = Math.ceil(matches.length / PAGE_SIZE);
  const page = Math.max(0, Math.min(pages - 1, ui.page || 0));
  const options = categories.map(c => `<option${category === c ? ' selected' : ''}>${esc(c)}</option>`).join('');
  const filter = `<label>分类<select data-act="inv-category"><option value="">全部分类</option>${options}</select></label>`;
  const list = table(['物品', '分类', '快照数量', '当前数量', '最高经验', '操作'], matches.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE).map(r => {
    const raw = totals.get(r.key);
    const manual = Object.hasOwn(state.inventory, r.key);
    return `<tr>${nameCell(r)}${td(esc(r.category))}${td(raw ? fmtNum(raw.count) : '未记录')}
      ${td(adjust(ctx, r.key) + (manual ? tag('手动', 'info') : ''))}${td(raw?.xp ? fmtNum(raw.xp) : '—')}
      ${td(`${wish(ctx, r.key)} ${manual ? restore(r.key) : ''}`)}</tr>`;
  }));
  const pager = pages > 1 ? `<div class="toolbar">${button('inv-page', '上一页', { arg: page - 1, disabled: !page })} ${page + 1} / ${pages} ${button('inv-page', '下一页', { arg: page + 1, disabled: page + 1 === pages })}</div>` : '';
  return `<div class="toolbar">${tag(state.importedStock ? '导入快照' : stock ? '已有快照' : '手动记录', 'info')}
    <span class="sub">${esc(state.stockInfo)}</span>
    ${button('stock-reload', '重新加载', { cls: 'sm ghost' })} ${state.importedStock ? button('stock-undo', '撤销导入', { cls: 'sm' }) : ''}</div>
    <div class="chips">${coverage} ${tag('铸造 · '+(stock?.foundry?.length?stock.foundry.length+' 项':'未记录'))}</div>
    ${note('仅统计已记录的种类，不代表完整库存。Prime 散件不含蓝图和已制作的战甲组件。手动数量优先，点「恢复来源」可取消覆盖。', 'muted')}
    ${diagnostics}${scope ? button('inv-scope',scope[0]+' × 清除筛选',{arg:'all',cls:'sm'}) : ''}
    ${search(ui, `搜索库存（${matches.length} / ${rows.length}）`, filter)}
    ${list || (rows.length ? emptyState('没有匹配项', '试试其他名称或分类。') : emptyState('暂无库存记录', '可导入本地 JSON 或手动标记。', button('inv-tab', '导入快照', { arg: 'import' })))}
    ${pager}${queueTable(ctx, stock?.foundry)}`;
}

function importTab(ctx) {
  const { ui, state } = ctx;
  const snap = ui.preview;
  const info = note('只在本机处理你提供的 JSON，不上传。只保留物品标识、数量、经验、铸造剩余秒数和快照时间。请勿提供账号或登录信息。', 'muted');
  if (ui.reading) return note('正在读取本地文件…');
  const error = ui.stockError ? `<p role="alert" class="banner bad">${esc(ui.stockError)}</p>` : '';
  if (!snap) return `${info}${error}<div data-stock-input>
    <div class="toolbar"><label>选择本地 JSON（最多 2 MiB）<input type="file" accept=".json,application/json" data-act="stock-file"></label></div>
    <label>或粘贴库存 JSON<textarea rows="5" style="width:100%" spellcheck="false" autocomplete="off" placeholder='{"items":[{"uniqueName":"/Lotus/Example","count":2,"xp":0}],"foundry":[]}'></textarea></label>
    ${note('支持物品数组或 Recipes（蓝图）、MiscItems（材料与部件）等分区。可用 ItemType、ItemCount、XP；总表与分区并存时同物品以总表为准，补入总表没有的分区物品。数量缺省为 1，经验缺省为 0。')}
    ${button('stock-preview', '预览导入')}</div>`;
  const { items, foundry } = snap;
  return `${info}${error}<h3>导入预览 · ${items.length} 条物品 / ${foundry.length} 条铸造</h3>
    ${note(`快照时间 ${snap.capturedAt ? fmtClock(snap.capturedAt) : '未提供 · 兑换前请确认数量'}。每类最多预览 10 条。确认后${state.importedStock ? '替换上次导入' : '优先使用此快照'}，不改手动标记。撤销导入将恢复原始来源，不保留上次导入。`)}
    ${table(['物品', '数量', '经验'], items.slice(0, 10).map(r => `<tr>${nameCell(describe(ctx, r.uniqueName))}${td(fmtNum(r.count))}${td(fmtNum(r.xp))}</tr>`))}
    ${queueTable(ctx, foundry.slice(0, 10))}
    <div class="toolbar">${button('stock-confirm', '确认导入')} ${button('stock-cancel', '取消', { cls: 'ghost' })}</div>`;
}

function preview(ctx, text) {
  try { ctx.setUI({ ...resetImport, preview: parseStock(text) }); }
  catch (err) { ctx.setUI({ ...resetImport, stockError: err.message }); }
}

async function readFile(ctx, file) {
  if (!file) return;
  if (file.size > MAX_STOCK_BYTES) return ctx.setUI({ ...resetImport, stockError: '文件不能超过 2 MiB。' });
  const ui = ctx.ui;
  const token = Symbol();
  ctx.setUI({ ...resetImport, reading: token });
  let text;
  try { text = await file.text(); } catch { /* 不回显文件路径或原文 */ }
  if (ui.reading !== token) return;
  ui.reading = false;
  if (ctx.ui !== ui || ui.tab !== 'import') return;
  if (text == null) ctx.setUI({ stockError: '无法读取文件，请重新选择。' });
  else preview(ctx, text);
}

function manualTab(ctx, tab) {
  const { state, ui } = ctx;
  const { index, relicIndex } = ctx.derived();
  const crafting = tab === 'foundry';
  const hours = crafting ? `<label>耗时（小时）<input type="number" min="0" max="240" step="1" data-act="inv-hours" data-fkey="inv-hours" value="${esc(ui.hours)}"></label>` : '';
  const results = (ui.q || '').trim() ? M.searchCatalog({ index, relicIndex, query: ui.q, limit: 30 }) : [];
  const add = search(ui, crafting ? '搜索要铸造的物品' : '搜索图鉴并标记', hours) + (results.length
    ? table(['名称', '类别', '当前数量', '操作'], results.map(r => `<tr>${nameCell(r)}${td(esc(r.category))}${td(adjust(ctx, r.key))}${td(crafting ? button('foundry-add', '加入铸造', { arg: r.key, cls: 'sm' }) : wish(ctx, r.key))}</tr>`))
    : (ui.q || '').trim() ? emptyState('没有匹配项') : note('搜索后用 − / + 手动设置数量。手动标记与快照分开保存。', 'muted'));
  if (crafting) {
    const list = [...state.foundry].sort((a, b) => a.finishAt - b.finishAt);
    return `${add}<h3>手动铸造（${list.length}）</h3>${table(['名称', '完成时间', '剩余', '操作'], list.map(e => {
      const done = e.finishAt <= state.now;
      return `<tr class="${done ? 'done' : ''}">${nameCell(describe(ctx, e.key))}${td(fmtClock(e.finishAt))}
        ${td(done ? tag('已完成', 'ok') : fmtIn(e.finishAt, state.now))}
        ${td(`${button('foundry-done', '入库 +1', { arg: e.id, cls: 'sm' })} ${button('foundry-remove', '删除', { arg: e.id, cls: 'sm ghost' })}`)}</tr>`;
    })) || emptyState('没有手动铸造记录', '搜索后点「加入铸造」。')}` + queueTable(ctx, state.stock?.foundry);
  }
  const have = tab === 'have';
  const keys = have ? Object.keys(state.inventory) : state.wish;
  const entries = keys.map(key => describe(ctx, key)).sort((a, b) => a.name.localeCompare(b.name, 'zh'));
  return `${add}<h3>${have ? '手动标记（含清零）' : '想要清单'} · ${keys.length}</h3>${table(['名称', '类别', '当前数量', '操作'], entries.map(r => {
    const action = have ? `${button('inv-remove', '清零', { arg: r.key, cls: 'sm ghost' })} ${restore(r.key)}` : button('wish-toggle', '移出', { arg: r.key, cls: 'sm ghost' });
    return `<tr>${nameCell({ ...r, note: have && state.inventory[r.key]?.note })}${td(esc(r.category))}${td(adjust(ctx, r.key))}${td(action)}</tr>`;
  })) || emptyState(have ? '还没有手动标记的库存' : '想要清单是空的')}`;
}

function accountTab(ctx) {
  if (!ctx.state.profile) return emptyState('暂无历史经验', '历史经验仅反映练过的装备，不代表当前持有。');
  const plan = ctx.derived().plan;
  const rows = [...plan.owned].sort((a, b) => a.name.localeCompare(b.name, 'zh'));
  return note(`历史经验不代表当前持有。共 ${rows.length} 件，其中满级 ${plan.totals.maxedCount} 件。来源：${ctx.state.profileSource === 'mock' ? '示例' : ctx.state.profileSource === 'cache' ? '本地缓存' : '账号资料'}。`) +
    table(['装备', '类别', '等级', '累计经验', '状态'], rows.map(v => `<tr>
      ${nameCell({ ...v, key: v.uniqueName })}${td(esc(v.categoryLabel))}${td(`${v.rank}/${v.cap}`)}${td(fmtNum(v.xp))}
      ${td(v.maxed ? tag('已满级', 'ok') : tag(`还差 ${fmtNum(v.xpToMax)}`, 'warn'))}</tr>`));
}

export default {
  id: 'inventory',
  title: '库存 / 铸造',
  render(ctx) {
    const { state, ui } = ctx;
    const tab = TABS.some(([k]) => k === ui.tab) ? ui.tab : 'stock';
    const counts = { have: Object.keys(state.inventory).length, foundry: state.foundry.length + (state.stock?.foundry?.length || 0), wish: state.wish.length };
    const tabs = TABS.map(([k, label]) => `<button type="button" class="tab${tab === k ? ' on' : ''}" data-act="inv-tab" data-arg="${k}">${label}${counts[k] ? ` <span class="count-pill">${counts[k]}</span>` : ''}</button>`).join('');
    const body = tab === 'ocr' ? (state.mode==='mock'?note('请退出示例模式再校对真实库存。'):review(ctx)) : tab === 'stock' ? stockTab(ctx) : tab === 'import' ? importTab(ctx) : tab === 'account' ? accountTab(ctx) : manualTab(ctx, tab);
    const undo = state.inventoryUndo ? `<div class="toolbar review-undo"><span>上次截图校对 · ${state.inventoryUndo.before.size} 项</span>${button('stock-undo-review','撤销本次校对',{cls:'sm'})}${button('stock-value','查看估值',{cls:'sm primary'})}<span class="sub">仅本次页面会话有效，保留后续手动修改。</span></div>` : '';
    return section('库存 / 铸造', { body: `<div class="tabs-inner">${tabs}</div>${undo}${body}`, cls: 'wide' });
  },
  handle(ctx, action, arg, el) {
    if (action.startsWith('ocr-') && ctx.state.mode==='mock')return true;
    if (action.startsWith('ocr-')) return handleReview(ctx,action,arg,el);
    switch (action) {
      case 'stock-value': ctx.go('baro',{shop:false,action:'',q:'',d:''});return true;
      case 'stock-undo-review': ctx.undoReview();return true;
      case 'inv-tab': ctx.setUI({ ...resetFilters, ...resetImport, tab: arg }); return true;
      case 'inv-q': ctx.setUI({ q: el.value, page: 0 }); return true;
      case 'inv-category': ctx.setUI({ category: el.value, page: 0 }); return true;
      case 'inv-scope': ctx.setUI({...resetFilters,scope:arg});return true;
      case 'inv-page': ctx.setUI({ page: Number(arg) }); return true;
      case 'stock-file': void readFile(ctx, el.files?.[0]); return true;
      case 'stock-preview': preview(ctx, el.closest('[data-stock-input]').querySelector('textarea').value); return true;
      case 'stock-cancel': ctx.setUI(resetImport); return true;
      case 'stock-confirm':
      case 'stock-undo': {
        const undo = action === 'stock-undo';
        if (undo ? !ctx.state.importedStock : !ctx.ui.preview) return true;
        if (ctx.applyStock(undo ? null : ctx.ui.preview) !== false) ctx.setUI({ ...resetImport, ...resetFilters, tab: 'stock' });
        return true;
      }
      case 'stock-reload': ctx.reload(); return true;
      case 'inv-reset': ctx.resetInventory(arg); return true;
      case 'inv-hours': ctx.setUI({ hours: Math.max(0, Math.min(240, Number(el.value) || 0)) }); return true;
      case 'inv-remove': ctx.setInventory(arg, 0); return true;
      case 'foundry-add': ctx.addFoundry(arg, Number(ctx.ui.hours) || 0); return true;
      case 'foundry-done': ctx.finishFoundry(arg); return true;
      case 'foundry-remove': ctx.removeFoundry(arg); return true;
      case 'go': ctx.go(arg); return true;
      default: return false;
    }
  },
};

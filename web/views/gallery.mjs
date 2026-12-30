// 收藏墙（Neubrutalism 版）：单选筛选签 · 贴纸状态卡 · 详情弹窗。
// 数据来自 derived().collection（ownership.mjs 已算好 mastered/devoured/finishedCount/setCount）；本文件只做展示。
// 筛选：分类签单选 + 状态签单选，一个字符串 ui.filter，没有多选/并集。
import { esc, fmtNum, fmtPct } from '../lib/format.mjs';
import { kindLabel, categoryLabel } from '../lib/model.mjs';
import { section, emptyState, tag, button } from '../lib/ui.mjs';
import { hasProduct, hasKit, isDevoured, isCollected } from '../lib/ownership.mjs';

const CATS = [['all', '全部分类'], ['warframe', '战甲'], ['primary', '主武器'], ['secondary', '副武器'], ['melee', '近战'], ['sentinel', '守护'], ['archwing', 'Archwing']];
const isReturn = (e) => Boolean(e.offer) || e.parts.some((p) => p.relics.some((r) => r.offer));
const remaining = (e) => e.parts.length ? e.parts.reduce((n, p) => n + Math.max(0, p.need - p.have), 0) : 1;

// 状态签：单选。「蓝图」不是一个签——它是卡片上的标记（见 blueprintBadge）。
const FILTERS = [
  ['all', '全部', () => true],
  ['held', '持有', hasProduct],
  ['partial', '差件', (e) => e.state === 'partial'],
  ['one', '只差一件', (e) => e.state === 'partial' && remaining(e) === 1],
  ['mastered', '★ 已掌握', (e) => e.mastered],
  ['devoured', '😺 吞噬', isDevoured],
  ['collected', '未收集', isCollected],
  ['return', '重生', isReturn],
  ['vaulted', '入库', (e) => e.vaulted],
];
const FILTER_MAP = new Map(FILTERS.map(([k, , f]) => [k, f]));

function bucketOf(cats, key) {
  if (key === 'all') return { key: 'all', label: '全部分类', entries: cats.flatMap((c) => c.entries) };
  return cats.find((c) => c.key === key) || cats[0];
}

/* ───────────── 卡片 ───────────── */
function sticker(e) {
  // 右上：分类状态（吞噬/未收集/重生/入库）。左下：已掌握。
  const corner = isDevoured(e) ? '<span class="sticker sticker--void g-corner" title="已吞噬（Helminth 官方记录）">😺 吞噬</span>'
    : isCollected(e) ? '<span class="sticker sticker--muted g-corner" title="练满了但仓库里没有了">未收集</span>'
    : isReturn(e) ? '<span class="sticker sticker--ink g-corner" title="本期 Prime 重生">重生</span>'
    : e.vaulted ? '<span class="sticker sticker--bad g-corner" title="常规掉落已入库">入库</span>'
    : '';
  const mastered = e.mastered ? '<span class="sticker sticker--primary g-mastered" title="已掌握：累计经验满级">★ 已掌握</span>' : '';
  return corner + mastered;
}

/** 蓝图标记：左上角小蓝图图标 + ×N（部件+蓝图齐了、待铸造的数量）。没有就不显示。 */
function blueprintBadge(e) {
  const n = e.setCount || 0;
  if (!n) return '';
  return `<span class="g-blueprint" title="蓝图齐套 ×${n}：部件和蓝图都齐了，可以去铸造"><svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path fill="currentColor" d="M5 3h9l5 5v13H5V3zm8 1.5V9h4.5L13 4.5zM7 11h10v1.5H7V11zm0 3h10v1.5H7V14zm0 3h7v1.5H7V17z"/></svg>${n > 1 ? `×${n}` : ''}</span>`;
}

function statusBar(e) {
  if (isDevoured(e)) return '已被吞噬';
  if (isCollected(e)) return '未收集 · 已掌握';
  if (e.finishedCount) return `持有 ×${e.finishedCount}`;
  if (e.setCount) return `蓝图齐套 ×${e.setCount}`;
  if (e.state === 'partial') {
    const dots = e.parts.map((p) => `<i class="g-dot${p.owned ? ' on' : ''}"></i>`).join('');
    return `<span class="g-dots">${dots}</span> 缺 ${remaining(e)}`;
  }
  return '未记录';
}

function card(e, wished) {
  // 卡片态：有成品 = 正常彩图(绿边)；没成品 = 灰卡（有蓝图/差件也只是灰卡上叠标记）
  const held = hasProduct(e);
  const cls = held ? ' held' : ' none';
  return `<button type="button" class="g-card${cls}${isDevoured(e) ? ' devoured' : ''}${isCollected(e) ? ' collected' : ''}" data-act="coll-open" data-arg="${esc(e.uniqueName)}" data-category="${esc(e.category)}" aria-haspopup="dialog" title="${esc(e.name)}">
  <span class="g-portrait">${e.icon ? `<img class="g-img" src="${esc(e.icon)}" loading="lazy" alt="">` : `<span class="g-ph">${esc(categoryLabel(e.category))}</span>`}</span>
  ${blueprintBadge(e)}
  ${sticker(e)}
  <span class="g-label"><b>${esc(e.name)}</b><span class="g-status">${statusBar(e)}</span></span>
  ${wished ? '<span class="g-heart" aria-label="想要">♥</span>' : ''}
</button>`;
}

/* ───────────── 详情弹窗 ───────────── */
function spot(d) {
  return esc([d.location, d.missionType !== '—' && d.missionType, d.rotation && `轮次 ${d.rotation}`, d.chance > 0 && fmtPct(d.chance, 2)].filter(Boolean).join(' · '));
}
function sources({ relics = [], drops = [] }, expanded) {
  if (!relics.length && !drops.length) return '<div class="g-line n-label n-label--muted">暂无遗物或掉落记录</div>';
  const relicLines = [...relics].sort((a, b) => Number(Boolean(b.offer)) - Number(Boolean(a.offer)) || Number(a.vaulted) - Number(b.vaulted)).map((r) => {
    const places = r.offer ? `本期重生 · ${fmtNum(r.offer.aya)} 阿耶精华` : r.vaulted ? '已入库 · 可开已有遗物' : r.spots?.map(spot).join('、') || '暂无刷点记录';
    return `<div class="g-line"><button type="button" class="chip${r.vaulted ? ' vaulted' : ''}" data-act="coll-relic" data-arg="${esc(r.name)}">${esc(r.name)} ↗</button> ${places}</div>`;
  });
  return `<details class="g-sources"${expanded ? ' open' : ''}><summary>遗物 ${relics.length} · 掉落 ${drops.length}</summary>${drops.map((d) => `<div class="g-line">掉落 · ${spot(d)}</div>`).join('')}${relicLines.join('')}</details>`;
}
function adjust(ctx, label, key, count = 0) {
  const ctl = (delta) => button('coll-adjust', delta < 0 ? '−' : '+', { arg: key, cls: 'sm', disabled: delta < 0 && !count, attrs: `data-delta="${delta}" data-count="${esc(count)}" aria-label="${delta < 0 ? '减少' : '增加'}${label}"` });
  const reset = ctx.state.inventory?.[key] != null && ctx.resetInventory ? button('coll-reset', '还原', { arg: key, cls: 'sm ghost' }) : '';
  return `<span class="stepper"><span class="n-label">${label}</span> ${ctl(-1)}<b>${fmtNum(count)}</b>${ctl(1)}${reset}</span>`;
}
function partRow(ctx, p) {
  const missing = Math.max(0, p.need - p.have);
  const extra = Math.max(0, p.have - p.need);
  const blueprintOnly = p.blueprintKey === p.uniqueName;
  const toCraft = blueprintOnly ? 0 : Math.min(p.blueprintCount || 0, Math.max(0, p.need - (p.craftedCount || 0)));
  return `<div class="g-part">
    <div class="g-part-head"><b>${esc(p.name)}</b> <span class="mono">${esc(p.have)}/${esc(p.need)}</span>
      ${missing ? tag(`缺 ${missing}`, 'bad') : tag(extra ? `余 ${extra}` : '已齐', 'ok')}${toCraft ? tag(`可用蓝图制作 ${toCraft}`, 'info') : ''}</div>
    ${blueprintOnly ? '' : adjust(ctx, '部件', p.uniqueName, p.craftedCount ?? p.have)}
    ${p.blueprintKey ? adjust(ctx, '蓝图', p.blueprintKey, p.blueprintCount) : ''}
    ${sources(p, missing > 0)}
  </div>`;
}
function detail(ctx, e) {
  const wish = ctx.state.wish?.includes(e.uniqueName);
  return `<dialog class="coll-detail" aria-labelledby="coll-title">
    <button type="button" class="coll-backdrop" data-act="coll-close" aria-label="关闭详情" tabindex="-1"></button>
    <div class="g-detail-card">
      <div class="g-detail-portrait" data-category="${esc(e.category)}">
        <span class="g-portrait g-portrait--lg">${e.icon ? `<img class="g-img" src="${esc(e.icon)}" alt="">` : ''}</span>
        <div class="g-detail-stickers">${sticker(e)}</div>
      </div>
      <div class="g-detail-body">
        <div class="g-detail-head"><h3 id="coll-title" class="n-headline">${esc(e.name)}</h3><span class="en">${esc(e.nameEn)}</span>${button('coll-close', '关闭 ✕', { cls: 'sm', attrs: 'autofocus' })}</div>
        <p>${tag(statusBar(e), hasProduct(e) ? 'ok' : hasKit(e) ? 'warn' : e.state === 'partial' ? 'warn' : 'muted')}${e.trained ? ` <span class="mono">${fmtNum(e.xp)} XP</span>` : ''}</p>
        ${e.offer ? `<p class="hint">本期重生 · ${fmtNum(e.offer.regal)} 御品阿耶精华 · 至 ${esc(new Date(e.offer.until).toLocaleString('zh-CN'))}</p>` : ''}
        <div class="form-actions">${adjust(ctx, '整机', e.uniqueName, e.finishedCount)}${button('wish-toggle', wish ? '♥ 已想要' : '♡ 想要', { arg: e.uniqueName, cls: wish ? 'sm primary' : 'sm' })}</div>
        ${e.kinds?.length ? `<p class="hint">获取途径：${esc(e.kinds.map(kindLabel).join(' / '))}</p>` : ''}
        ${e.creditsCost ? `<p class="hint">商店蓝图：${fmtNum(e.creditsCost)} 现金</p>` : ''}
        ${e.parts.length ? `<h4 class="n-label" style="margin:14px 0 6px">行动清单 · ${e.finishedCount ? '再集一套' : '配齐一套'}还缺 ${remaining(e)} 件</h4><div class="g-parts">${e.parts.map((p) => partRow(ctx, p)).join('')}</div>` : sources(e.missing?.[0] || e, true)}
      </div>
    </div>
  </dialog>`;
}

function hoverContent(e) {
  const rows = e.parts.map((p) => `<div class="g-line"><span class="g-mark ${p.need - p.have > 0 ? 'no' : 'ok'}">${p.need - p.have > 0 ? '−' : '✓'}</span>${esc(p.name)} <b class="mono">${esc(p.have)}/${esc(p.need)}</b></div>`);
  const first = e.missing.find((p) => p.drops?.length || p.relics?.some((r) => !r.vaulted));
  const route = first?.drops?.[0]?.location || first?.relics?.find((r) => !r.vaulted)?.name;
  return `<div class="g-hover-title">${esc(e.name)}</div><div class="g-line">${esc(statusBar(e))}</div>${route ? `<div class="g-line">${esc(first.name)} → ${esc(route)}</div>` : ''}${rows.length ? `<div class="g-hover-parts">${rows.join('')}</div>` : ''}`;
}

/* ───────────── 悬停（沿用旧实现的事件绑定方式） ───────────── */
function bindHover(grid, entries, tip) {
  const byKey = new Map(entries.map((e) => [e.uniqueName, e]));
  let current;
  const hide = () => { tip.hidden = true; current = null; };
  const move = (ev) => {
    const el = ev.target.closest('.g-card');
    if (!el || ev.pointerType === 'touch') return hide();
    if (el !== current) { const e = byKey.get(el.dataset.arg); if (!e) return hide(); current = el; tip.innerHTML = hoverContent(e); tip.hidden = false; }
    const place = (pos, size, limit) => `${Math.max(8, pos + size + 22 > limit ? pos - size - 14 : pos + 14)}px`;
    tip.style.left = place(ev.clientX, tip.offsetWidth, window.innerWidth);
    tip.style.top = place(ev.clientY, tip.offsetHeight, window.innerHeight);
  };
  grid.addEventListener('pointerover', move);
  grid.addEventListener('pointermove', move);
  for (const ev of ['pointerleave', 'pointercancel', 'pointerdown', 'wheel']) grid.addEventListener(ev, hide, { passive: true });
}
const savedDialogs = new WeakMap();
function mountDialog(ctx, root, dialog, saved) {
  const key = ctx.ui.focus;
  const body = dialog.querySelector('.g-detail-body');
  const details = dialog.querySelectorAll('details');
  dialog.addEventListener('cancel', (ev) => { ev.preventDefault(); ctx.setUI({ focus: '' }); });
  dialog.showModal();
  if (saved?.key === key) {
    details.forEach((el, i) => { el.open = saved.expanded[i] ?? el.open; });
    const controls = [...dialog.querySelectorAll('button')];
    const matches = (el) => el.dataset.act === saved.act && el.dataset.arg === saved.arg && !el.disabled;
    (controls.find((el) => matches(el) && el.dataset.delta === saved.delta) || controls.find(matches))?.focus({ preventScroll: true });
    body.scrollTop = saved.bodyTop;
  }
  return () => {
    const { act, arg, delta } = document.activeElement?.dataset || {};
    savedDialogs.set(root, { key, act, arg, delta, bodyTop: body.scrollTop, expanded: [...details].map((el) => el.open) });
  };
}

/* ───────────── 视图 ───────────── */
export default {
  id: 'collection',
  title: '收藏图鉴',

  render(ctx) {
    const { ui, state } = ctx;
    const cats = ctx.derived().collection || [];
    if (!cats.length) return section('收藏图鉴', { body: emptyState('物品索引还没加载', '等待数据源就绪后重试。') });
    const catKey = CATS.some(([k]) => k === ui.cat) ? ui.cat : 'all';
    const bucket = bucketOf(cats, catKey);
    const q = (ui.q || '').trim().toLowerCase();
    const filterKey = FILTER_MAP.has(ui.filter) ? ui.filter : 'all';
    const filter = FILTER_MAP.get(filterKey);

    const base = bucket.entries.filter((e) => {
      if (ui.variant === 'prime' && !e.prime || ui.variant === 'base' && e.prime) return false;
      return !q || [e.name, e.nameEn, ...e.parts.flatMap((p) => [p.name, p.nameEn, ...p.relics.map((r) => r.name)])].some((s) => s?.toLowerCase().includes(q));
    });
    const shown = base.filter(filter);
    // 排序：齐套 → 差件（缺得少的先）→ 持有 → 其他；再按缺件数
    const order = { owned: 2, partial: 1, missing: 3 };
    shown.sort((a, b) => {
      const ka = hasKit(a) ? 0 : 1, kb = hasKit(b) ? 0 : 1;
      if (ka !== kb) return ka - kb;
      if (ui.sort === 'name') return a.name.localeCompare(b.name, 'zh-Hans-CN');
      if (ui.sort === 'missing') return remaining(a) - remaining(b);
      return order[a.state] - order[b.state] || remaining(a) - remaining(b);
    });

    // 分类签：单选；数字 = 持有(成品)/总
    const catTabs = CATS.map(([k, label]) => {
      const b = bucketOf(cats, k);
      return `<button type="button" class="tab${k === catKey ? ' on' : ''}" data-act="coll-cat" data-arg="${k}">${label} <span class="count-pill">${b.entries.filter(hasProduct).length}/${b.entries.length}</span></button>`;
    }).join('');
    // 状态签：单选；当前分类为 0 但其他分类有 ⇒ 灰字提示
    const allEntries = cats.flatMap((c) => c.entries);
    const filterTabs = FILTERS.map(([k, label, f]) => {
      const n = base.filter(f).length;
      const elsewhere = n === 0 && catKey !== 'all' ? allEntries.filter(f).length : 0;
      return `<button type="button" class="g-ftab${k === filterKey ? ' on' : ''}" data-act="coll-st" data-arg="${k}" aria-pressed="${k === filterKey}">${label} <b>${n}</b>${elsewhere ? `<span class="g-elsewhere" title="其他分类里有 ${elsewhere} 件">+${elsewhere}↗</span>` : ''}</button>`;
    }).join('');

    const held = bucket.entries.filter(hasProduct).length;
    const percent = Math.round(100 * held / Math.max(1, bucket.entries.length));
    const controls = `<div class="tabs">${catTabs}</div>
      <div class="toolbar"><label class="grow">搜索<input type="search" data-act="coll-q" data-fkey="coll-q" value="${esc(ui.q)}" placeholder="名称 / 部件 / 遗物"></label>
      <label>版本<select data-act="coll-variant"><option value="all"${(ui.variant || 'all') === 'all' ? ' selected' : ''}>全部</option><option value="prime"${ui.variant === 'prime' ? ' selected' : ''}>Prime</option><option value="base"${ui.variant === 'base' ? ' selected' : ''}>普通</option></select></label>
      <label>排序<select data-act="coll-sort"><option value="default"${(ui.sort || 'default') === 'default' ? ' selected' : ''}>收藏状态</option><option value="missing"${ui.sort === 'missing' ? ' selected' : ''}>缺件最少</option><option value="name"${ui.sort === 'name' ? ' selected' : ''}>名称</option></select></label>
      ${button('coll-clear', '重置', { cls: 'sm' })}</div>
      <div class="g-ftabs">${filterTabs}</div>`;

    const wished = new Set(state.wish || []);
    const grid = shown.length
      ? `<div class="g-grid">${shown.map((e) => card(e, wished.has(e.uniqueName))).join('')}</div>`
      : emptyState('没有匹配的物品', '换个筛选签，或点「全部」。');
    const focus = ui.focus && bucket.entries.find((e) => e.uniqueName === ui.focus);
    return `<div class="gallery-view">
      ${section('收藏墙', { cls: 'wide', sub: [state.stockInfo, '黑边卡片 = 在库或齐套 · 灰卡 = 未记录'].filter(Boolean).join(' · '), tools: `${button('coll-capture', state.capturingInventory ? '⏳ 采集中…' : '采集库存', { cls: 'sm primary', disabled: Boolean(state.capturingInventory), title: '读游戏会话令牌 → 拉官方完整仓库。不碰密码、不踢号' })}${button('go', '校对库存', { arg: 'inventory', cls: 'sm' })}`, body: controls })}
      ${section(bucket.label, { cls: 'wide', tools: `<b class="mono">${held} / ${bucket.entries.length}</b> <span class="n-label n-label--muted">已点亮 ${percent}%</span>`, sub: `显示 ${shown.length} 件 · 重生来源：${ctx.derived().rotationInfo || '未确认'}`, body: grid })}
      ${focus ? detail(ctx, focus) : '<div class="hover-card g-hover" hidden></div>'}
    </div>`;
  },

  handle(ctx, action, arg, el) {
    const ui = ctx.ui;
    switch (action) {
      case 'coll-relic': ctx.ui.focus = ''; ctx.go('relics', { focus: arg, q: arg, era: 'all', onlyLive: false, onlyUnowned: false }); break;
      case 'coll-capture': ctx.captureInventory(); break;
      case 'coll-clear': ctx.setUI({ q: '', variant: 'all', filter: 'all', cat: 'all', sort: 'default', focus: '' }); break;
      case 'coll-cat': ctx.setUI({ cat: arg, focus: '' }); break;
      case 'coll-st': ctx.setUI({ filter: arg, focus: '' }); break;   // 单选：一个字符串
      case 'coll-q': ctx.setUI({ q: el.value }); break;
      case 'coll-variant': ctx.setUI({ variant: el.value }); break;
      case 'coll-sort': ctx.setUI({ sort: el.value }); break;
      case 'coll-open': ctx.setUI({ focus: arg }); break;
      case 'coll-close': ctx.setUI({ focus: '' }); break;
      case 'wish-toggle': ctx.toggleWish(arg); break;
      case 'coll-reset': ctx.resetInventory(arg); break;
      case 'coll-adjust': ctx.setInventory(arg, Math.max(0, Number(el.dataset.count) + Number(el.dataset.delta))); break;
      default: return false;
    }
    return true;
  },

  mount(ctx, root) {
    const page = root.querySelector('.gallery-view');
    if (!page || page.dataset.bound) return;
    page.dataset.bound = '1';
    const fallback = (img) => { if (img.matches?.('.g-img')) img.outerHTML = `<span class="g-ph">${esc(categoryLabel(img.closest('[data-category]')?.dataset.category))}</span>`; };
    page.addEventListener('error', (ev) => fallback(ev.target), true);
    for (const img of page.querySelectorAll('.g-img')) if (img.complete && !img.naturalWidth) fallback(img);
    const dialog = page.querySelector('.coll-detail');
    const saved = savedDialogs.get(root);
    savedDialogs.delete(root);
    if (dialog) return mountDialog(ctx, root, dialog, saved);
    const grid = page.querySelector('.g-grid');
    if (!grid) return;
    if (saved) [...grid.querySelectorAll('.g-card')].find((el) => el.dataset.arg === saved.key)?.focus({ preventScroll: true });
    bindHover(grid, bucketOf(ctx.derived().collection, ctx.ui.cat).entries, page.querySelector('.g-hover'));
  },
};

// 视图共用的小 HTML 片段。所有文本走 esc()；所有交互靠 data-act / data-arg 事件委托（见 app.mjs）。

import { esc, fmtNum, fmtIn, clamp } from './format.mjs';

export function tag(text, cls = '') {
  return `<span class="tag${cls ? ` ${esc(cls)}` : ''}">${esc(text)}</span>`;
}

export function note(text, cls = '') {
  return text ? `<p class="note${cls ? ` ${esc(cls)}` : ''}">${esc(text)}</p>` : '';
}

/** 进度条：ratio 0–1 */
export function progressBar(ratio, { label = '', cls = '' } = {}) {
  const p = Math.round(clamp(Number(ratio) || 0, 0, 1) * 100);
  return `<span class="bar${cls ? ` ${esc(cls)}` : ''}" role="progressbar" aria-valuenow="${p}" aria-valuemin="0" aria-valuemax="100"${label ? ` title="${esc(label)}"` : ''}><i style="width:${p}%"></i></span>`;
}

export function statCard(label, value, sub = '') {
  return `<div class="stat"><span class="stat-label">${esc(label)}</span><b class="stat-value">${esc(value)}</b>${sub ? `<span class="stat-sub">${esc(sub)}</span>` : ''}</div>`;
}

export function emptyState(title, desc = '', actions = '') {
  return `<div class="empty"><b>${esc(title)}</b>${desc ? `<p>${esc(desc)}</p>` : ''}${actions}</div>`;
}

export function section(title, { sub = '', tools = '', body = '', cls = '', id = '' } = {}) {
  return `<section class="card${cls ? ` ${esc(cls)}` : ''}"${id ? ` id="${esc(id)}"` : ''}>
  <header class="card-head"><h2>${esc(title)}</h2>${sub ? `<span class="card-sub">${esc(sub)}</span>` : ''}${tools ? `<span class="card-tools">${tools}</span>` : ''}</header>
  <div class="card-body">${body}</div>
</section>`;
}

/** 数量步进器：data-act 由调用方给，data-arg 是库存键，data-delta 是 ±1 */
export function stepper(act, key, count, { title = '' } = {}) {
  return `<span class="stepper"${title ? ` title="${esc(title)}"` : ''}>
  <button type="button" class="btn sm" data-act="${esc(act)}" data-arg="${esc(key)}" data-delta="-1" aria-label="减少">−</button>
  <b class="count">${fmtNum(count)}</b>
  <button type="button" class="btn sm" data-act="${esc(act)}" data-arg="${esc(key)}" data-delta="1" aria-label="增加">+</button>
</span>`;
}

export function button(act, label, { arg = '', cls = '', title = '', disabled = false, attrs = '' } = {}) {
  return `<button type="button" class="btn${cls ? ` ${esc(cls)}` : ''}" data-act="${esc(act)}"${arg !== '' ? ` data-arg="${esc(arg)}"` : ''}${title ? ` title="${esc(title)}"` : ''}${disabled ? ' disabled' : ''}${attrs ? ` ${attrs}` : ''}>${esc(label)}</button>`;
}

export function linkButton(act, label, arg = '', cls = '') {
  return `<button type="button" class="link${cls ? ` ${esc(cls)}` : ''}" data-act="${esc(act)}" data-arg="${esc(arg)}">${esc(label)}</button>`;
}

/** 表格外壳：横向可滚动 */
export function table(head, rows, { cls = '' } = {}) {
  if (!rows.length) return '';
  return `<div class="table-wrap"><table class="grid${cls ? ` ${esc(cls)}` : ''}"><thead><tr>${head.map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table></div>`;
}

export function td(content, { cls = '', align = '', span = 0 } = {}) {
  return `<td${cls ? ` class="${esc(cls)}"` : ''}${align ? ` data-align="${esc(align)}"` : ''}${span > 1 ? ` colspan="${span}"` : ''}>${content}</td>`;
}

/** 数据来源徽标：api / mock / cache / empty */
export function sourceBadge(source) {
  if (source === 'api') return tag('接口', 'ok');
  if (source === 'cache') return tag('本地缓存', 'info');
  if (source === 'mock') return tag('示例', 'warn');
  return tag('无数据', 'bad');
}

/** 一条裂缝（列表项）：节点未解析时（server 的 unresolved:true）明确标出来 */
export function fissureItem(f, now) {
  return `<li><b>${esc(f.node || '未知节点')}</b>${f.unresolved ? ` ${tag('节点未解析', 'warn')}` : ''} <span class="sub">${esc(f.missionType || '—')} · ${esc(fmtIn(f.expiry, now))}</span></li>`;
}

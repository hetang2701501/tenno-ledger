import {gridImage,gridRows} from './grid-ocr.mjs';
import { esc } from './format.mjs';
import { button, note, table, tag } from './ui.mjs';

// 不把原文、请求或文件挂到可被导出的应用状态上。
const drafts = new WeakMap();
const MAX_TEXT = 64000;
const MiB = 1024 * 1024;
function draft(ui) {
  if (!drafts.has(ui)) drafts.set(ui, { text: '', rows: [], message: '' });
  return drafts.get(ui);
}

const normalize = text => text.normalize('NFKC').toLowerCase().trim();
const compact = text => normalize(text).replace(/[\s_·'’]+/gu, '');
const valid = value => /^(0|[1-9]\d{0,5})$/.test(value);

function catalog(parts) {
  const index = new Map();
  for (const part of parts) {
    for (const alias of [part.name, part.en, part.slug]) {
      if (!alias) continue;
      const name = compact(alias);
      // 同名异物不能取最后一条覆盖。
      if (name.includes('prime')) index.set(name, index.has(name) && index.get(name)?.key !== part.key ? null : part);
    }
  }
  return index;
}

function identify(index, raw) {
  const text = normalize(raw);
  if (text.length > 256) return;
  const suffix = text.match(/(?:[x×*]|数量:?|拥有:?|:|\s)?\s*(\d+)\s*个?$/);
  const prefix = text.match(/^(?:[x×*]\s*)?(\d+)(?:\s*[x×*]\s*|\s+)/);
  const digits = suffix || prefix;
  const label = suffix ? text.slice(0, suffix.index) : prefix ? text.slice(prefix[0].length) : text;
  const part = index.get(compact(label));
  if (part) return { part, count: digits?.[1] || '' };
}

// 截图中的数量角标可能单独成行。只建议同列上方或紧邻同一行的数字，
// 不跨图、不复用角标，空间推断一律需要用户逐条确认。
function nearby(a, b) {
  const h = Math.max(a.h, b.h);
  const dx = Math.max(a.x - b.x - b.w, b.x - a.x - a.w, 0);
  const dy = a.y - b.y;
  return h > 0 && (Math.abs(dy) < h * 0.7 && dx < 3 * h || dy >= 0 && dy < 9 * h && dx < h);
}

function observations(lines, index, unmatched) {
  const found = [], badges = [], candidates = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const badge = normalize(line.text).match(/^[x×*]?\s*(\d{1,6})\s*[x×*]?$/);
    if (badge) {
      badges.push({ ...line, count: badge[1] });
      continue;
    }
    let raw = line.text;
    let hit = identify(index, raw);
    const next = lines[i + 1];
    if (!hit && next && nearby(next, line)) {
      const joined = `${raw} ${next.text}`;
      hit = identify(index, joined);
      if (hit) { raw = joined; hit.inferred = true; i++; }
    }
    if (line.grid && hit) { hit.inferred = true; hit.count = ''; }
    if (hit) found.push({ ...hit, line, raw });
    else if (line.grid || compact(raw).includes('prime')) unmatched.push(line);
    else continue;
    // 未匹配的 Prime 行也可能是角标的归属，不能把它的数量借给邻项。
    candidates.push(line);
  }
  for (const hit of found) {
    if (hit.count) continue;
    const matches = badges.filter(b => nearby(hit.line, b));
    if (matches.length !== 1 || candidates.some(line => line !== hit.line && nearby(line, matches[0]))) continue;
    hit.count = matches[0].count;
    hit.raw += ` · ${matches[0].text}`;
    hit.inferred = true;
  }
  return found;
}

function preview(ctx, d, pages) {
  const index = catalog(ctx.state.ducats || []);
  const groups = new Map();
  const coverage = d.coverage = { matched: 0, unmatched: [] };
  let offset = 0, number = 0;
  for (const page of pages) {
    for (const line of page) {
      line.offset = offset;
      line.number = ++number;
      offset += line.text.length + 1;
    }
    for (const hit of observations(page, index, coverage.unmatched)) {
      coverage.matched++;
      const key = hit.part.key;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(hit);
    }
  }
  d.rows = Array.from(groups.values(), hits => {
    const counts = new Set(hits.map(h => h.count).filter(Boolean));
    const conflict = counts.size > 1;
    const count = conflict ? '' : [...counts][0] || '';
    const uncertain = hits.some(h => h.inferred || !valid(h.count) || h.count === '0');
    return { part: hits[0].part, raw: hits.map(h => h.raw), count, selected: false,
      status: conflict ? '数量冲突' : uncertain ? '待核对' : '' };
  });
  if (!d.rows.length) d.message += index.size ? ' 未匹配到 Prime 散件，请修正原文后重新匹配。' : ' 散件目录不可用。';
}

async function scan(ctx, files) {
  const ui = ctx.ui;
  const d = draft(ui);
  if (!files.length || d.busy) return;
  if (files.length > 8 || files.some(f => !['image/png', 'image/jpeg'].includes(f.type) || !f.size || f.size > 6 * MiB)
      || files.reduce((sum, f) => sum + f.size, 0) > 32 * MiB) {
    d.message = '请选择最多 8 张非空 PNG / JPEG，每张 ≤ 6 MiB，合计 ≤ 32 MiB。';
    return ctx.setUI({});
  }
  if (globalThis.location && !['127.0.0.1', 'localhost', '[::1]'].includes(location.hostname)) {
    d.message = '仅支持本机页面识图，请改用粘贴文本。';
    return ctx.setUI({});
  }
  const active = () => drafts.get(ui) === d && ctx.ui === ui && ui.tab === 'ocr';
  const pages = [], errors = [];
  let length = 0;
  d.busy = new AbortController();
  d.rows = [];
  d.coverage = null;
  d.text = '';
  try {
    for (const [i, file] of files.entries()) {
      if (!active()) return;
      d.message = `正在本机识别 ${i + 1} / ${files.length}…`;
      ctx.setUI({});
      try {
        const grid=d.grid ? await gridImage(file) : null;
        const image=grid?.blob || file;
        const response = await fetch('/api/ocr', {
          method: 'POST', headers: { 'content-type': image.type, 'x-ledger-ocr': '1' }, body: image,
          mode: 'same-origin', redirect: 'error', credentials: 'omit', cache: 'no-store', signal: d.busy.signal,
        });
        const data = await response.json();
        if (!response.ok || data?.error || !Array.isArray(data?.lines)) {
          errors.push(`图 ${i + 1}：${data?.error?.message || data?.error?.code || '识别失败'}`);
          continue;
        }
        const lines = (grid ? gridRows(data.lines,grid.slots) : data.lines).filter(l => typeof l?.text === 'string' && l.text.trim());
        const size = lines.reduce((n, l) => n + l.text.length + 1, 0);
        if (!size || length + size > MAX_TEXT) {
          errors.push(`图 ${i + 1}：${size ? '原文过长，请分批识别' : '未读到文字'}`);
          continue;
        }
        length += size;
        pages.push(lines);
      } catch { errors.push(`图 ${i + 1}：本机识别不可用，请粘贴文本。`); }
    }
    if (!active()) return;
    d.text = pages.flat().map(l => l.text).join('\n');
    d.message = (d.grid?'六列模式只提取完整行名称，请对照左上角填写数量。':'')+errors.join(' ');
    preview(ctx, d, pages);
  } finally {
    d.busy = null;
    if (!active()) d.message = '';
    else ctx.setUI({});
  }
}

function coveragePanel(coverage) {
  if (!coverage) return '';
  const { matched, unmatched, feedback, fallback } = coverage;
  const summary = note(`Prime 候选 ${matched + unmatched.length} 条 · 匹配 ${matched} 条（去重前） · 未匹配 ${unmatched.length} 行`);
  if (!unmatched.length) return summary;
  return `${summary}<div class="toolbar">${button('ocr-copy', '复制未匹配清单')}
    <span role="status">${esc(feedback || '')}</span></div>
    ${fallback ? `<textarea readonly aria-label="未匹配清单" style="width:100%">${esc(unmatched.map(l => l.text).join('\n'))}</textarea>` : ''}
    ${note('点行号定位原文，修正后重新匹配。修改原文会清除当前勾选和数量校正。')}
    <div style="max-height:16em;overflow:auto;overflow-wrap:anywhere">${unmatched.map((line, i) =>
      `<div>${button('ocr-locate', `第 ${line.number} 行`, { arg: i, cls: 'sm ghost' })} ${esc(line.text)}</div>`).join('')}</div>`;
}

async function copyUnmatched(ctx, d) {
  const ui = ctx.ui, coverage = d.coverage;
  if (!coverage?.unmatched.length) return;
  try {
    await navigator.clipboard.writeText(coverage.unmatched.map(l => l.text).join('\n'));
    coverage.feedback = `已复制 ${coverage.unmatched.length} 行`;
    coverage.fallback = false;
  } catch {
    coverage.feedback = '无法直接复制，请手动复制下方清单。';
    coverage.fallback = true;
  }
  if (drafts.get(ui) === d && d.coverage === coverage && ctx.ui === ui && ui.tab === 'ocr') ctx.setUI({});
}

export function review(ctx) {
  const d = draft(ctx.ui);
  const disabled = d.busy ? ' disabled' : '';
  const selected = d.rows.filter(r => r.selected);
  const list = table(['覆盖', '匹配散件', 'OCR 原文', '当前', '校正数量'], d.rows.map((r, i) => {
    const name = esc(r.part.name || r.part.en);
    return `<tr><td><input type="checkbox" data-act="ocr-pick" data-arg="${i}" aria-label="覆盖 ${name}"${r.selected ? ' checked' : ''}></td>
      <td class="name"><b>${name}</b><span class="en">${esc(r.part.en)}</span>${r.status ? tag(r.status, 'warn') : ''}${r.raw.length > 1 ? tag(`重复 ${r.raw.length} 次`) : ''}</td>
      <td>${r.raw.map(esc).join('<br>')}</td><td>${esc(ctx.invCount(r.part.key))}</td>
      <td><input type="text" inputmode="numeric" size="6" style="width:7em" data-act="ocr-count" data-arg="${i}" data-fkey="ocr-count-${i}" aria-label="校正 ${name}" value="${esc(r.count)}" aria-invalid="${!valid(r.count)}"></td></tr>`;
  }));
  return `<h3>本地截图校准 · Prime 散件</h3>
    ${note('请尽量裁剪到只剩游戏库存。截图仅送本机识别，不落盘、不上传外部。原文和识别结果仅在页面暂存，确认后只保存勾选项的数量。', 'muted')}
    <div class="toolbar"><label class="check"><input type="checkbox" data-act="ocr-grid"${d.grid?' checked':''}${disabled}>六列仓库截图 · 实验模式</label><span class="sub">原比例、完整窗口、默认界面缩放。只读名称，数量需核对。</span></div>
    <div class="toolbar"><label>已校对的文本清单<input type="file" accept=".txt,text/plain" data-act="ocr-list"${disabled}></label></div>
    <div class="toolbar"><label>PNG / JPEG · 最多 8 张，每张 ≤ 6 MiB，合计 ≤ 32 MiB<input type="file" accept="image/png,image/jpeg" multiple data-act="ocr-files"${disabled}></label>
    ${button('ocr-clear', d.busy ? '取消并清空' : '清空', { cls: 'ghost' })}</div>
    <label>OCR 原文 · 可粘贴或修正，中英文均可，每行一件<textarea rows="4" style="width:100%" data-act="ocr-text" data-fkey="ocr-text" maxlength="${MAX_TEXT}" autocomplete="off" spellcheck="false" placeholder="名称 × 数量，例如：Loki Prime 系统 蓝图 × 2"${disabled}>\n${esc(d.text)}</textarea></label>
    ${button('ocr-parse', '按原文重新匹配', { disabled: !!d.busy })}
    <p role="status" class="note">${esc(d.message)}</p>
    ${coveragePanel(d.coverage)}
    ${list ? `${note('重叠截图按散件去重，不相加。冲突请填写最终数量；待核对项需单独勾选。仅支持 0–999999 的整数，0 表示清零。')}
    <div class="toolbar">${button('ocr-safe', '勾选明确项')} ${button('ocr-none', '全部取消')} 已匹配 ${d.rows.length} 项</div>
    ${list}${button('ocr-apply', `确认覆盖勾选的 ${selected.length} 项`, { disabled: !selected.length || selected.some(r => !valid(r.count)) })}` : ''}`;
}

export function handleReview(ctx, act, arg, el) {
  if (!act.startsWith('ocr-') || ctx.ui.tab !== 'ocr') return false;
  const d = draft(ctx.ui);
  if(act==='ocr-grid'){ d.grid=el.checked;ctx.setUI({});return true; }
  if(act==='ocr-list'){
    const file=el.files?.[0], ui=ctx.ui;
    if(!file||d.busy)return true;
    if(file.size>MAX_TEXT*4){d.message='清单过大，请分批。';ctx.setUI({});return true;}
    file.text().then(text=>{
      if(ctx.ui!==ui||ui.tab!=='ocr'||drafts.get(ui)!==d||d.busy)return;
      if(text.length>MAX_TEXT){d.message='清单过大，请分批。';ctx.setUI({});return;}
      d.text=text.replace(/\r\n?/g,'\n');d.message='请逐条确认后再覆盖。';
      preview(ctx,d,[d.text.split('\n').map(text=>({text}))]);ctx.setUI({});
    }).catch(()=>{if(ctx.ui===ui){d.message='读取清单失败';ctx.setUI({});}});
    return true;
  }
  if (act === 'ocr-files') {
    const files = Array.from(el.files || []);
    el.value = '';
    void scan(ctx, files);
    return true;
  }
  if (act === 'ocr-clear') {
    d.busy?.abort();
    drafts.delete(ctx.ui);
  } else if (d.busy) return true;
  else if (act === 'ocr-text') {
    d.text = el.value.replace(/\r\n?/g, '\n');
    if (!d.coverage && !d.message) return true;
    d.message = '';
    d.coverage = null;
    d.rows = [];
  } else if (act === 'ocr-copy') {
    void copyUnmatched(ctx, d);
    return true;
  } else if (act === 'ocr-locate') {
    const line = d.coverage?.unmatched[Number(arg)];
    const editor = el.closest('section')?.querySelector('textarea[data-act="ocr-text"]');
    if (line && editor) {
      editor.focus();
      editor.setSelectionRange(line.offset, line.offset + line.text.length);
    }
    return true;
  } else if (act === 'ocr-parse') {
    d.message = '';
    const lines = d.text.split('\n').map(text => ({ text }));
    preview(ctx, d, [lines]);
  } else if (act === 'ocr-safe' || act === 'ocr-none') {
    for (const r of d.rows) r.selected = act === 'ocr-safe' && !r.status && valid(r.count) && r.count !== '0';
  } else if (act === 'ocr-pick' || act === 'ocr-count') {
    const row = d.rows[Number(arg)];
    if (!row) return true;
    if (act === 'ocr-pick') row.selected = el.checked;
    else row.count = el.value.trim();
  } else if (act === 'ocr-apply') {
    const selected = d.rows.filter(r => r.selected);
    if (!selected.length || selected.some(r => !valid(r.count))) return true;
    const applied = ctx.applyCounts(selected.map(r => ({ key: r.part.key, count: Number(r.count) })));
    if (applied === false) d.message = '未写入库存。示例模式下只能预览。';
    else {
      drafts.delete(ctx.ui);
      draft(ctx.ui).message = `已确认 ${selected.length} 项，其他库存未改动。` +
        (ctx.state.storageOk === false ? '未能持久保存，仅当前页面有效。' : '');
    }
  } else return false;
  ctx.setUI({});
  return true;
}

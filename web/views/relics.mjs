// 遗物：搜索 → 奖励表 + 最佳刷点 + 入库标记；当前裂缝按纪元筛选。

import { esc, fmtNum, fmtPct, fmtIn, fmtClock } from '../lib/format.mjs';
import * as M from '../lib/model.mjs';
import { section, emptyState, tag, table, td, stepper, button, linkButton, note, fissureItem } from '../lib/ui.mjs';

const ERAS = ['all', 'Lith', 'Meso', 'Neo', 'Axi', 'Requiem', 'Vanguard'];
const RELIC_LIMIT = 20;
const FISSURE_LIMIT = 12;

function rarityClass(rarity) {
  if (rarity === 'Rare') return 'rare';
  if (rarity === 'Uncommon') return 'uncommon';
  return 'common';
}

function rewardRow(w, ctx) {
  const count = ctx.invCount(w.uniqueName);
  const wish = ctx.state.wish.includes(w.uniqueName);
  return `<tr>
  ${td(`<b>${esc(w.name)}</b>`, { cls: 'name' })}
  ${td(tag(w.rarityLabel, rarityClass(w.rarity)), { align: 'center' })}
  ${td(esc(fmtPct(w.chance)), { align: 'right' })}
  ${td(stepper('inv-bump', w.uniqueName, count, { title: '手动标记持有数量' }), { align: 'center' })}
  ${td(button('wish-toggle', wish ? '★' : '☆', { arg: w.uniqueName, cls: wish ? 'sm star on' : 'sm star', title: '加入 / 移出想要清单' }), { align: 'center' })}
</tr>`;
}

function relicCard(relic, ctx) {
  const d = ctx.derived();
  const rewards = M.rewardsOf(relic, d.index);
  const spots = M.bestSpots(relic, 5);
  const count = ctx.invCount(`relic:${relic.name}`);
  const live = M.fissuresForEra(ctx.state.fissures, relic.era, ctx.state.now);
  const focused = ctx.ui.focus === relic.name;
  return `<article class="relic${focused ? ' focused' : ''}${relic.vaulted ? ' vaulted' : ''}">
  <header class="relic-head">
    <h3>${esc(relic.name)}</h3>
    ${relic.era ? tag(relic.era, 'era') : ''}
    ${relic.vaulted ? tag('常规已入库', 'warn') : tag('常规掉落', 'ok')} ${relic.offer ? tag('重生 · '+relic.offer.aya+' 阿耶精华','ok') : ''}
    <span class="relic-count">持有 ${stepper('inv-bump', `relic:${relic.name}`, count, { title: '这个遗物你有多少个' })}</span>
  </header>
  ${table(['奖励', '稀有度', '概率', '持有', '想要'], rewards.map((w) => rewardRow(w, ctx)))}
  <div class="relic-foot">
    <div><h4>最佳刷点</h4>${spots.length ? `<ul class="spots">${spots.map((s) => `<li><b>${esc(s.location)}</b> <span class="sub">${esc(s.missionType)}${s.rotation ? ` · 轮次 ${esc(s.rotation)}` : ''} · ${esc(fmtPct(s.chance))}</span></li>`).join('')}</ul>` : '<span class="sub">无刷点数据</span>'}</div>
    <div><h4>现在能开的裂缝（${esc(relic.era || '未知纪元')}）</h4>${live.length ? `<ul class="spots">${live.slice(0, 5).map((f) => fissureItem(f, ctx.state.now)).join('')}</ul>` : '<span class="sub">现在没有这个纪元的裂缝</span>'}</div>
  </div>
</article>`;
}

function fissuresBlock(ctx) {
  const { state, ui } = ctx;
  const live = M.liveFissures(state.fissures, state.now);
  const eras = [...new Set(live.map((f) => String(f.era ?? '')))].sort();
  const list = ui.fissureEra === 'all' ? live : live.filter((f) => String(f.era ?? '') === ui.fissureEra);
  const chips = ['all', ...eras].map((e) => `<button type="button" class="chip${ui.fissureEra === e ? ' on' : ''}" data-act="fissure-era" data-arg="${esc(e)}">${e === 'all' ? `全部（${live.length}）` : esc(e)}</button>`).join(' ');

  const st = state.status.fissures || {};
  const body = !state.fissures.length
    ? emptyState('没有裂缝数据', st.error ? `上游不可用：${st.error}` : '世界状态没返回裂缝。')
    : list.length === 0
      ? emptyState('这个纪元现在没有裂缝', '换个纪元或等刷新。')
      : table(['纪元', '节点', '任务类型', '敌人', '剩余', '到期'], list.slice(0, ui.showAllFissures ? Infinity : FISSURE_LIMIT).map((f) => `<tr>
  ${td(tag(f.era || '—', 'era'), { align: 'center' })}
  ${td(`<b>${esc(f.node || '未知节点')}</b>${f.unresolved ? ` ${tag('节点未解析', 'warn')}` : ''}${f.steelPath ? ` ${tag('钢铁之路', 'info')}` : ''}${f.railjack ? ` ${tag('轨道飞行器', 'info')}` : ''}`, { cls: 'name' })}
  ${td(esc(f.missionType || '—'))}
  ${td(esc(f.enemy || '—'))}
  ${td(esc(fmtIn(f.expiry, state.now)), { align: 'right' })}
  ${td(esc(fmtClock(f.expiry)), { align: 'right' })}
</tr>`));

  return `<div class="fissure-tools">${chips}<span class="grow"></span>${button('fissures-refresh', '刷新裂缝', { cls: 'sm', title: '服务端缓存 60s；前端最短 30s 一次，避免刷接口' })}</div>
${body}
${list.length > FISSURE_LIMIT && !ui.showAllFissures ? `<p class="more">${button('fissure-more', `显示全部 ${list.length} 条`)}</p>` : ''}
${note(`数据来源：${st.source === 'api' ? '接口' : st.source === 'mock' ? '示例数据（时间已平移到当前）' : '无'}${st.stale ? ' · stale（服务端用的是缓存）' : ''}${st.upstreamSource ? ` · 上游=${st.upstreamSource}` : ''}。${st.fetchedAt ? `拉取于 ${fmtClock(st.fetchedAt)}。` : ''}节点显示为原始 ID 且标「节点未解析」时，说明 nodes 快照还没产出。`, 'muted')}`;
}

export default {
  id: 'relics',
  title: '遗物',

  render(ctx) {
    const { state, ui } = ctx;
    const d = ctx.derived();
    const q = String(ui.q || '').trim().toLowerCase();

    const matches = (r) => {
      if (ui.era !== 'all' && String(r.era) !== ui.era) return false;
      if (ui.onlyLive && r.vaulted && !r.offer) return false;
      if (ui.onlyUnowned && ctx.invCount(`relic:${r.name}`) > 0) return false;
      if (!q) return true;
      const names = [r.name, r.code, r.era, ...M.rewardsOf(r, d.index).map((w) => w.name)];
      return names.some((n) => String(n ?? '').toLowerCase().includes(q));
    };

    let list = d.relicIndex.list.filter(matches);
    if (ui.focus) {
      const focused = d.relicIndex.byName.get(ui.focus);
      if (focused) list = [focused, ...list.filter((r) => r.name !== ui.focus)];
    }
    const shown = list.slice(0, ui.limit || RELIC_LIMIT);

    const toolbar = `<div class="toolbar">
  <label class="grow">搜索<input type="search" data-act="relic-q" data-fkey="relic-q" value="${esc(ui.q)}" placeholder="遗物名 / 代号 / 纪元 / 奖励名"></label>
  <span class="chips">${ERAS.map((e) => `<button type="button" class="chip${ui.era === e ? ' on' : ''}" data-act="relic-era" data-arg="${esc(e)}">${e === 'all' ? '全部纪元' : esc(e)}</button>`).join(' ')}</span>
  <label class="check"><input type="checkbox" data-act="relic-live" data-fkey="relic-live"${ui.onlyLive ? ' checked' : ''}>只看可刷或重生</label>
  <label class="check"><input type="checkbox" data-act="relic-unowned" data-fkey="relic-unowned"${ui.onlyUnowned ? ' checked' : ''}>只看未记录持有的</label>
  ${ui.focus ? `<span class="chip on">聚焦：${esc(ui.focus)} <button type="button" class="chip-x" data-act="relic-clear-focus" aria-label="清除聚焦">×</button></span>` : ''}
</div>`;

    const body = !d.relicIndex.list.length
      ? emptyState('没有遗物数据', state.status.relics?.error ? `遗物表不可用：${state.status.relics.error}` : '遗物快照为空。')
      : !list.length
        ? emptyState('没有匹配的遗物', '换个关键词或放宽筛选。')
        : `${shown.map((r) => relicCard(r, ctx)).join('')}
${list.length > shown.length ? `<p class="more">${button('relic-more', `显示更多（还有 ${list.length - shown.length} 个）`)}</p>` : ''}`;

    return [
      section('当前裂缝', { sub: `${M.liveFissures(state.fissures, state.now).length} 条活跃`, body: fissuresBlock(ctx), cls: 'wide' }),
      section('遗物查询', { sub: `${list.length} / ${d.relicIndex.list.length} 个`, body: `${toolbar}${body}`, cls: 'wide' }),
    ].join('');
  },

  handle(ctx, action, arg, el) {
    const { ui } = ctx;
    switch (action) {
      case 'relic-q': ctx.setUI({ q: el.value }); return true;
      case 'relic-era': ctx.setUI({ era: arg }); return true;
      case 'relic-live': ctx.setUI({ onlyLive: el.checked }); return true;
      case 'relic-unowned': ctx.setUI({ onlyUnowned: el.checked }); return true;
      case 'relic-clear-focus': ctx.setUI({ focus: '' }); return true;
      case 'relic-more': ctx.setUI({ limit: (ui.limit || RELIC_LIMIT) + RELIC_LIMIT }); return true;
      case 'fissure-era': ctx.setUI({ fissureEra: arg }); return true;
      case 'fissure-more': ctx.setUI({ showAllFissures: true }); return true;
      case 'fissures-refresh': ctx.refreshFissures(); return true;
      case 'go': ctx.go(arg); return true;
      default: return false;
    }
  },
};

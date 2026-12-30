// 总览：段位 + 进度、主力四槽、今日可水 Top 10、数据源健康。

import { esc, fmtNum, fmtRank, fmtAgo, fmtHours, fmtClock } from '../lib/format.mjs';
import * as M from '../lib/model.mjs';
import { section, statCard, progressBar, emptyState, tag, table, td, linkButton, sourceBadge, note } from '../lib/ui.mjs';
import { todayBlock, mountToday, openToday } from '../lib/today.mjs';

const STATUS_ROWS = [
  ['health', '健康检查', '/api/health'],
  ['items', '物品索引', '/api/data/items'],
  ['relics', '遗物表', '/api/data/relics'],
  ['sources', '来源分类', '/api/data/sources'],
  ['mastery', '段位表', '/api/data/mastery'],
  ['fissures', '当前裂缝', '/api/fissures'],
  ['profile', '账号 profile', '/api/profile'],
];

function masteryBlock(ctx) {
  const { state } = ctx;
  const d = ctx.derived();
  if (!state.profile) {
    return emptyState('暂无账号资料', '在设置中填写账号 ID 并手动刷新，即可查看段位和历史装备经验。', linkButton('go', '去设置', 'settings'));
  }
  const m = d.mastery;
  const p = m.progress;
  const rank = m.declaredRank ?? p?.rank ?? null;
  const total = state.settings.masteryTotal;
  const current = state.mastery.find(r=>r.rank===rank);
  const next = state.mastery.find(r=>r.rank===rank+1);
  const valid = Number.isSafeInteger(total) && current && total >= current.totalXp;
  const line = !next ? '段位表没有下一段记录' : valid
    ? (total >= next.totalXp ? '已达到下一段经验门槛，请核对游戏内考试状态' : '距 '+fmtRank(next.rank)+' 还差 '+fmtNum(next.totalXp-total)+' 段位经验')
    : '下一段 '+fmtRank(next.rank)+' 门槛 '+fmtNum(next.totalXp)+' · 在设置中填写游戏内段位总经验，计算差额';
  return `<div class="mastery"><div class="mr-badge"><span class="mr-label">账号段位</span><b class="mr-value">${fmtRank(rank)}</b></div>
  <div class="mr-body"><b>${esc(line)}</b>
  ${valid && next ? progressBar((total-current.totalXp)/(next.totalXp-current.totalXp), {cls:'big'}) : ''}
  <div class="sub">${valid ? '手动校准：'+fmtNum(total)+' · ' : ''}满级记录 ${m.maxedCount} 件。装备经验不折算为账号总经验。 ${linkButton('go','校准段位','settings')}</div></div></div>`;
}

function mainsBlock(ctx) {
  const slots = ctx.derived().mains;
  const cards = slots.map((s) => {
    if (s.empty) return `<div class="slot empty-slot"><span class="slot-label">${esc(s.label)}</span><b>无数据</b><span class="sub">暂无装备记录</span></div>`;
    return `<div class="slot">
  <span class="slot-label">${esc(s.label)}</span>
  <b class="slot-name">${esc(s.name)}</b>
  ${s.unresolved ? tag('名称未解析', 'warn') : ''}
  <span class="sub">${esc(s.categoryLabel)} · ${s.rank}/${s.cap}${s.maxed ? ' · 已满级' : ` · 还差 ${fmtNum(s.xpToMax)} XP`}</span>
  ${progressBar(s.ratio, { cls: s.maxed ? 'ok' : '' })}
  <span class="sub">${s.equipTime !== null ? `装备时长 ${esc(fmtHours(s.equipTime))}` : '装备时长未提供'}</span>
</div>`;
  });
  return `<div class="slots">${cards.join('')}</div>`;
}

function topXpBlock(ctx) {
  const list = M.sortUnmaxed(ctx.derived().plan.unmaxed, 'runs').slice(0, 10);
  if (!list.length) return emptyState('现有记录均已满级', '其他装备请在水经验规划中查看。');
  const rows = list.map((v) => `<tr>
  ${td(`<b>${esc(v.name)}</b>${v.name !== v.nameEn ? `<span class="en">${esc(v.nameEn)}</span>` : ''}${v.cap > 30 ? ` ${tag(`${v.cap} 级上限`, 'info')}` : ''}`, { cls: 'name' })}
  ${td(esc(v.categoryLabel))}
  ${td(`<span class="rank">${v.rank}/${v.cap}</span> ${progressBar(v.ratio)}`)}
  ${td(fmtNum(v.xpToMax), { align: 'right' })}
  ${td(v.runs === null ? '—' : `${fmtNum(v.runs)} 局`, { align: 'right', cls: 'runs' })}
</tr>`);
  return `${table(['装备', '类别', '等级 / 进度', '还差 XP', '预估场次'], rows)}
<p class="more">${linkButton('go', '打开水经验规划 →', 'xp')}</p>`;
}

function healthBlock(ctx) {
  const { state } = ctx;
  const rows = STATUS_ROWS.map(([key, label, path]) => {
    const st = state.status[key] || {};
    let detail;
    if (st.source === 'api') detail = st.fetchedAt ? `拉取于 ${fmtClock(st.fetchedAt)}` : '正常';
    else if (st.source === 'cache') detail = `本地缓存，保存于 ${fmtClock(st.fetchedAt)}（未刷新）`;
    else if (st.error) detail = `降级原因：${st.error}`;
    else detail = '使用本地示例数据';
    return `<tr>
  ${td(`<b>${esc(label)}</b> <code>${esc(path)}</code>`)}
  ${td(sourceBadge(st.source || 'empty'), { align: 'center' })}
  ${td(esc(detail))}
</tr>`;
  });

  const h = state.health;
  const extras = [];
  if (h) {
    extras.push(statCard('profile 缓存', h.profile.cachedAt ? fmtAgo(h.profile.cachedAt, state.now) : '无', h.profile.stale ? '已过期（stale）' : '新鲜'));
    extras.push(statCard('物品索引', h.data?.counts?.items ?? '—', `遗物 ${h.data?.counts?.relics ?? '—'} · 节点 ${h.data?.nodes ?? '—'}`));
    extras.push(statCard('采集器', `EE.log ${h.features.eelog ? '开' : '关'}`, `只读内存 ${h.features.memory ? '开' : '关（默认）'}`));
  } else {
    extras.push(statCard('健康检查', '不可用', '/api/health 没有响应'));
  }

  return `<div class="stats">${extras.join('')}</div>
${table(['数据源', '状态', '说明'], rows)}
${note(`当前数据来源模式：${state.mode === 'mock' ? '示例数据（web/mock）' : '真实数据，缺失项单独提示'}。`, 'muted')}`;
}

export default {
  id: 'overview',
  title: '总览',

  render(ctx) {
    const { state } = ctx;
    const plan = ctx.derived().plan;
    return [
      todayBlock(ctx),
      section('段位', { sub: state.profile?.displayName ? `账号 ${state.profile.displayName}` : '', body: masteryBlock(ctx), cls: state.profile ? '' : 'wide' }),
      state.profile ? section('主力装备', { sub: '按历史装备时长排序，不等于当前配装', body: mainsBlock(ctx) }) : '',
      plan.owned.length ? section('今日可水 Top 10', { sub: `${plan.totals.unmaxedCount} 件未满级 · 历史经验，不代表在库 · 按预估场次排序`, body: topXpBlock(ctx), cls: 'wide' }) : '',
      `<details class="card wide overview-health"><summary class="card-head">数据源健康</summary><div class="card-body">${healthBlock(ctx)}</div></details>`,
    ].join('');
  },

  mount: mountToday,

  handle(ctx, action, arg) {
    if (action === 'today') return openToday(ctx, arg);
    if (action === 'go') { ctx.go(arg); return true; }
    return false;
  },
};

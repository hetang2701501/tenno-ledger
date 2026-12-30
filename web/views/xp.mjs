// 水经验规划（最高优先）：还差多少经验 / 哪些好水 / 还差哪些没水 / 怎么获取。
// 等级、还差多少 XP、预估场次全部来自 shared/formulas.mjs + lib/model.mjs，这里只负责排版与筛选。

import { esc, fmtNum, fmtRank } from '../lib/format.mjs';
import * as M from '../lib/model.mjs';
import { section, statCard, progressBar, emptyState, tag, table, td, button, linkButton, note } from '../lib/ui.mjs';

const CATS = [
  ['all', '全部类别'],
  ['Warframe', '战甲'],
  ['Primary', '主武器'],
  ['Secondary', '副武器'],
  ['Melee', '近战'],
  ['Sentinel', '守护'],
  ['Pets', '宠物'],
  ['Archwing', 'Archwing'],
  ['Arch-Gun', 'Arch 枪'],
  ['Arch-Melee', 'Arch 近战'],
  ['Sentinel Weapon', '守护武器'],
];

const SORTS = [
  ['runs', '好水优先（预估场次少）'],
  ['xp', '剩余 XP 少'],
  ['rank', '等级低优先'],
  ['name', '名称'],
];

const OWNED_LIMIT = 40;
const GROUP_LIMIT = 30;

function matchQuery(q, ...fields) {
  const needle = String(q ?? '').trim().toLowerCase();
  if (!needle) return true;
  return fields.some((f) => String(f ?? '').toLowerCase().includes(needle));
}

function itemTags(v) {
  const out = [];
  if (v.cap > 30) out.push(tag(`${v.cap} 级上限`, 'info'));
  if (v.sentinelWeapon) out.push(tag('守护武器', 'muted'));
  if (v.inStock) out.push(tag('在库','ok'));
  if (!v.fromIndex) out.push(tag('索引缺失', 'warn'));
  return out.join(' ');
}

function ownedRow(v) {
  return `<tr>
  ${td(`<b>${esc(v.name)}</b>${v.name !== v.nameEn ? `<span class="en">${esc(v.nameEn)}</span>` : ''} ${itemTags(v)}`, { cls: 'name' })}
  ${td(esc(v.categoryLabel))}
  ${td(`<span class="rank">${v.rank}/${v.cap}</span> ${progressBar(v.ratio, { label: `${fmtNum(v.xp)} / 满级`, cls: v.maxed ? 'ok' : '' })}`)}
  ${td(fmtNum(v.xpToMax), { align: 'right' })}
  ${td(v.maxed ? '—' : fmtNum(v.xpToNextRank), { align: 'right' })}
  ${td(v.runs === null ? '—' : `${fmtNum(v.runs)} 局`, { align: 'right', cls: 'runs' })}
</tr>`;
}

function unownedRow(u, ctx) {
  const wish = ctx.state.wish.includes(u.uniqueName);
  const relicChips = u.relicInfo.map((r) => {
    const count = ctx.invCount(`relic:${r.name}`);
    return `<span class="chip${r.vaulted ? ' vaulted' : ''}" title="${esc(r.known ? (r.vaulted ? '已入库：当前掉落表无活跃来源' : '未入库：还能刷') : '遗物表里没有这条记录')}">${esc(r.name)}${r.known ? '' : ' ?'}${count > 0 ? ` <b>×${count}</b>` : ''}</span>`;
  }).join(' ');
  const kinds = (u.inStock ? tag('在库','ok') : '') + (u.kindLabels.length ? u.kindLabels.map((k) => tag(k)).join(' ') : tag('无来源记录', 'warn'));
  const notes = u.notes.length ? `<span class="sub">${esc(u.notes.join('；'))}</span>` : '';
  const cost = [];
  if (u.creditsCost) cost.push(tag(`${fmtNum(u.creditsCost)} 现金`, 'ok'));
  if (u.platCost) cost.push(tag(`${fmtNum(u.platCost)} 白金`, 'info'));
  return `<tr>
  ${td(`<b>${esc(u.name)}</b>${u.name !== u.nameEn ? `<span class="en">${esc(u.nameEn)}</span>` : ''} ${u.vaultedOnly ? tag('遗物已入库', 'warn') : ''}${u.relicDataMissing ? tag('遗物数据缺失', 'warn') : ''}`, { cls: 'name' })}
  ${td(esc(u.categoryLabel))}
  ${td(u.rankOk ? fmtRank(u.masteryReq) : `${tag(fmtRank(u.masteryReq), 'bad')} <span class="sub">段位不足</span>`, { align: 'center' })}
  ${td(`${kinds} ${cost.join(' ')}${notes}`)}
  ${td(relicChips || '<span class="sub">—</span>')}
  ${td(button('wish-toggle', wish ? '★ 已想要' : '☆ 想要', { arg: u.uniqueName, cls: wish ? 'sm star on' : 'sm star' }), { align: 'center' })}
</tr>`;
}

export default {
  id: 'xp',
  title: '水经验规划',

  render(ctx) {
    const { state, ui } = ctx;
    const d = ctx.derived();
    const held = new Set((d.collection || []).flatMap(c=>c.entries).filter(e=>e.finishedCount>0).map(e=>e.uniqueName));
    const labelStock = row => ({...row,inStock:held.has(row.uniqueName)});
    const plan = {...d.plan, unmaxed:d.plan.unmaxed.map(labelStock), unowned:d.plan.unowned.map(labelStock)};
    const t = plan.totals;

    const filteredOwned = M.sortUnmaxed(
      plan.unmaxed.filter((v) => (!ui.stockOnly || v.inStock) && (ui.cat === 'all' || v.category === ui.cat) && matchQuery(ui.q, v.name, v.nameEn, v.uniqueName)),
      ui.sort,
    );
    const filteredUnowned = plan.unowned.filter((u) => (!ui.stockOnly || u.inStock) && (ui.cat === 'all' || u.category === ui.cat)
      && (!ui.rankOnly || u.rankOk)
      && matchQuery(ui.q, u.name, u.nameEn, u.uniqueName));

    const easiest = M.sortUnmaxed(filteredOwned, 'runs').slice(0, 3).filter((v) => v.runs !== null && v.runs > 0);

    const stats = `<div class="stats">
  ${statCard('已满级', fmtNum(t.maxedCount), '可水经验已榨干')}
  ${statCard('未满级', fmtNum(t.unmaxedCount), `还差 ${fmtNum(t.xpRemaining)} XP`)}
  ${statCard('预估总局数', t.runsRemaining ? fmtNum(t.runsRemaining) : '—', '按每局亲和估值（可调）')}
  ${statCard('未记录经验', fmtNum(t.unownedCount), `当前段位 ${t.rank === null ? '未知' : fmtRank(t.rank)}`)}
</div>`;

    const toolbar = `<div class="toolbar">
  <label class="check"><input type="checkbox" data-act="xp-stock"${ui.stockOnly ? ' checked' : ''}>仅在库</label>
  <label>类别<select data-act="xp-cat" data-fkey="xp-cat">${CATS.map(([k, label]) => `<option value="${esc(k)}"${ui.cat === k ? ' selected' : ''}>${esc(label)}</option>`).join('')}</select></label>
  <label>排序<select data-act="xp-sort" data-fkey="xp-sort">${SORTS.map(([k, label]) => `<option value="${esc(k)}"${ui.sort === k ? ' selected' : ''}>${esc(label)}</option>`).join('')}</select></label>
  <label class="check"><input type="checkbox" data-act="xp-rank" data-fkey="xp-rank"${ui.rankOnly ? ' checked' : ''}>只看段位达标</label>
  <label class="grow">搜索<input type="search" data-act="xp-q" data-fkey="xp-q" value="${esc(ui.q)}" placeholder="名称 / 英文名 / uniqueName"></label>
</div>`;

    const noProfile = !state.profile
      ? emptyState('尚未拉取账号 profile', '本页面需要你的装备经验数据。填好 account id 后到「设置」手动刷新一次（不会自动轮询）。', linkButton('go', '去设置', 'settings'))
      : '';

    const ownedBody = !state.profile
      ? noProfile
      : filteredOwned.length === 0
        ? emptyState('暂无未满级记录', plan.unmaxed.length ? '当前筛选条件下没有结果，放宽类别或清空搜索试试。' : '已知记录均满级，请查看下方装备。')
        : `${easiest.length ? `<p class="hint">最省事的 ${easiest.length} 件：${easiest.map((v) => `<b>${esc(v.name)}</b>（${v.runs} 局）`).join('、')}</p>` : ''}
${table(['装备', '类别', '等级 / 进度', '还差到满级 XP', '下一级还差', '预估场次'], filteredOwned.slice(0, ui.showAllOwned ? Infinity : OWNED_LIMIT).map(ownedRow))}
${filteredOwned.length > OWNED_LIMIT && !ui.showAllOwned ? `<p class="more">${button('xp-more', `显示全部 ${filteredOwned.length} 件`)}</p>` : ''}`;

    const groupsBody = plan.unowned.length === 0
      ? emptyState('索引里没有可水的装备', state.items.length ? '物品索引为空或全部已拥有。' : '物品索引不可用（上游挂了且没有示例数据）。')
      : filteredUnowned.length === 0
        ? emptyState('当前筛选条件下没有装备', '放宽类别、关掉「只看段位达标」或清空搜索。')
        : M.GROUP_ORDER
          .map((key) => {
            const items = filteredUnowned.filter((u) => u.group === key).sort((a,b)=>Number(b.inStock)-Number(a.inStock)||a.masteryReq-b.masteryReq||a.name.localeCompare(b.name,'zh'));
            if (!items.length) return '';
            const meta = M.GROUP_META[key];
            const open = ui.open[key] !== false;
            const shown = items.slice(0, ui.moreGroups[key] ? Infinity : GROUP_LIMIT);
            return `<div class="group${open ? '' : ' closed'}">
  <h3><button type="button" class="group-toggle" data-act="xp-group" data-arg="${esc(key)}" aria-expanded="${open}">${open ? '▾' : '▸'} ${esc(meta.label)} <span class="count-pill">${items.length}</span></button><span class="group-desc">${esc(meta.desc)}</span></h3>
  ${open ? `${table(['装备', '类别', '段位需求', '获取途径', '含它的遗物（×入库数）', '想要'], shown.map((u) => unownedRow(u, ctx)))}
  ${items.length > GROUP_LIMIT && !ui.moreGroups[key] ? `<p class="more">${button('xp-group-more', `显示全部 ${items.length} 件`, { arg: key })}</p>` : ''}` : ''}
</div>`;
          })
          .join('');

    const perRun = state.settings.xpPerRun;
    const foot = note(`预估场次 = ceil(还差 XP ÷ 每局亲和估值)。当前估值：战甲/Archwing ${fmtNum(perRun.warframe)}、守护/宠物 ${fmtNum(perRun.companion)}、武器 ${fmtNum(perRun.weapon)}（可在「设置」调整）。这是估算值，不是权威数据；等级与还差 XP 由 shared/formulas.mjs 计算。`, 'muted');

    return [
      section('水经验规划', { sub: '历史记录不是库存，未记录不等于未拥有。来源为参考，并非唯一获取途径。', body: `${stats}${toolbar}${foot}` }),
      section('练过但未满级', { sub: `${filteredOwned.length} 件`, body: ownedBody, cls: 'wide' }),
      section('暂无经验记录', { sub: `${filteredUnowned.length} 件 · 按获取难度分组`, body: groupsBody, cls: 'wide' }),
    ].join('');
  },

  handle(ctx, action, arg, el) {
    const { ui } = ctx;
    switch (action) {
      case 'xp-stock': ctx.setUI({stockOnly:el.checked});return true;
      case 'xp-cat': ctx.setUI({ cat: el.value }); return true;
      case 'xp-sort': ctx.setUI({ sort: el.value }); return true;
      case 'xp-rank': ctx.setUI({ rankOnly: el.checked }); return true;
      case 'xp-q': ctx.setUI({ q: el.value }); return true;
      case 'xp-more': ctx.setUI({ showAllOwned: true }); return true;
      case 'xp-group': ctx.setUI({ open: { ...ui.open, [arg]: ui.open[arg] === false } }); return true;
      case 'xp-group-more': ctx.setUI({ moreGroups: { ...ui.moreGroups, [arg]: true } }); return true;
      case 'wish-toggle': ctx.toggleWish(arg); return true;
      case 'go': ctx.go(arg); return true;
      default: return false;
    }
  },
};

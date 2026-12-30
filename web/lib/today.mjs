import { esc, fmtClock, fmtDuration, fmtNum } from './format.mjs';
import { basket } from './shopping.mjs';
import { isHeld } from './ownership.mjs';
import { section } from './ui.mjs';

const targets = {
  baro: { shop: true },
  collection: { st: 'one', cat: 'all', variant: 'all', q: '' },
  xp: { stockOnly: true, cat: 'all', q: '' },
  inventory: { tab: 'ocr' },
};

export function openToday(ctx, route) {
  if (!Object.hasOwn(targets, route)) return false;
  ctx.go(route, { ...targets[route] });
  return true;
}

function shoppingGap(visit) {
  const cart = basket(visit);
  if (!cart) return '暂无本期货单';
  if (!cart.size) return '尚未勾选商品';
  const gap = (label, n) => label + (n == null ? '未设预算' : n ? `差 ${fmtNum(n)}` : '预算足够');
  return `${gap('杜卡德', cart.need)} · ${gap('现金', cart.missingCredits)}`;
}

function visitInfo(state) {
  if (state.mode === 'mock') return ['示例模式', '不显示实时行程与购物缺口'];
  const visit = state.baro;
  const now = Date.now();
  if (!Number.isFinite(visit?.start) || !(visit.end > visit.start)) return ['时间待确认', '暂无有效行程'];
  if (now >= visit.end) return ['已离站', '下次到站时间待确认'];
  const upcoming = now < visit.start;
  const until = upcoming ? visit.start : visit.end;
  const time = upcoming ? `${fmtClock(until)} 到站` : `已到站 · ${fmtClock(until)} 离站`;
  const remaining = fmtDuration(Math.ceil((until - now) / 1000));
  const detail = upcoming ? '货单未开放' : shoppingGap(visit);
  return [time, `还剩 ${remaining} · ${detail}`];
}

function contents(value, sub) {
  return `<b class="stat-value">${esc(value)}</b><span class="stat-sub">${esc(sub)}</span>`;
}

function card(route, label, value, sub) {
  return `<button type="button" class="stat today-card" data-act="today" data-arg="${route}"><span class="stat-label">${esc(label)} →</span>${contents(value, sub)}</button>`;
}

export function todayBlock(ctx) {
  const { state } = ctx;
  const { collection, plan } = ctx.derived();
  const entries = (collection || []).flatMap(c => c.entries);
  const one = entries.filter(e => e.state === 'partial' &&
    e.parts.reduce((n, p) => n + Math.max(0, p.need - p.have), 0) === 1);
  const held = new Set(entries.filter(isHeld).map(e => e.uniqueName));
  const training = plan.unmaxed.filter(v => v.xp > 0 && held.has(v.uniqueName));
  const snapshot = state.stock?.items || [];
  const manual = state.inventory || {};
  const available = snapshot.length || Object.keys(manual).length;
  const missing = !entries.length ? '暂无图鉴资料' : !available ? '暂无库存记录' : '';
  const noXp = !state.profile || !plan.owned?.length ? '暂无经验记录' : missing;
  const recorded = new Set([...snapshot.map(i => i.uniqueName), ...Object.keys(manual)]);
  const parts = (state.ducats || []).filter(i => recorded.has(i.key));
  return section('今日行动', {
    cls: 'wide today-panel',
    sub: state.mode === 'mock' ? '示例数据 · 非实际库存' : '本地时间 · 库存按快照与手动校对统计',
    body: `<div class="stats today-grid">${[
      card('baro', '奸商到站 · 购物缺口', ...visitInfo(state)),
      card('collection', '仅差一件', missing || `${fmtNum(one.length)} 套`, one[0]?.name || '查看图鉴缺件'),
      card('xp', '已练未满 · 在库', noXp || `${fmtNum(training.length)} 件`, training[0]?.name || '查看水经验规划'),
      card('inventory', '库存校准', parts.length ? `已记录 ${fmtNum(parts.length)} 种` : '待校准', '用截图核对 Prime 散件'),
    ].join('')}</div>`,
  });
}

// 只更新行程文本，不重绘整页或收起用户展开的健康检查。
export function mountToday(ctx, root) {
  const { state } = ctx;
  if (state.mode === 'mock' || !state.baro) return;
  const card = root.querySelector('.today-card[data-arg="baro"]');
  if (!card) return;
  const tick = () => {
    const [value, sub] = visitInfo(state);
    card.querySelector('.stat-value').textContent = value;
    card.querySelector('.stat-sub').textContent = sub;
  };
  const timer = setInterval(tick, 1000);
  return () => clearInterval(timer);
}

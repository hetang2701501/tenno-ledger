// 页面外壳（纯函数）：顶栏 / 导航 / 横幅 / 提示 / 页脚 → HTML。
// 从 app.mjs 抽出；输入是 state 的投影，不读全局、不碰 DOM。
import { esc, fmtAgo, fmtRank } from './format.mjs';
import { tag } from './ui.mjs';

export const banner = (kind, text) => `<p class="banner ${esc(kind)}">${esc(text)}</p>`;

/** 数据源横幅：示例模式 / 降级 / 空数据源 / profile 缺失或过期 / 存储不可用 */
export function bannersHtml({ mode, mockReason, status, profile, route, storageOk }) {
  const out = [];
  if (mode === 'mock') {
    out.push(banner('warn', `示例数据模式：${mockReason}。页面展示的是 web/mock 里的合成数据，不代表你的账号。`));
  } else {
    const degraded = Object.entries(status).filter(([, st]) => st.degraded || st.source === 'mock');
    if (degraded.length) {
      out.push(banner('warn', `数据源不可用，未混入示例：${degraded.map(([k, st]) => `${k}${st.error ? `（${st.error}）` : ''}`).join('、')}。`));
    }
  }
  const empty = Object.entries(status).filter(([k, st]) => !st.degraded && st.source === 'empty' && k !== 'profile');
  if (empty.length) out.push(banner('bad', `以下数据源没有数据：${empty.map(([k]) => k).join('、')}。相关页面会显示空态。`));
  if (!profile && mode !== 'mock' && !['collection', 'inventory', 'relics'].includes(route)) {
    out.push(banner('info', status.profile?.notFetched
      ? '服务端还没取过 profile（冷启动不会自动请求 DE）：到「设置」确认 account id 后点「手动刷新 profile」。'
      : '还没有 profile：到「设置」填 account id 后手动刷新一次（不会自动轮询）。'));
  }
  if (profile?.stale) out.push(banner('warn', 'profile 是缓存数据（stale）：上游不可用或已过期。'));
  if (!storageOk) out.push(banner('bad', 'localStorage 不可用：当前是内存降级，刷新页面会丢数据。'));
  return out.join('');
}

/** 顶栏徽标：数据源状态 / 段位 / profile 年龄 / 存储状态 + 两个常驻刷新按钮 */
export function topBadgesHtml({ mode, status, profile, rank, now, storageOk }) {
  const out = [];
  const anyMock = Object.values(status).some((st) => st.source === 'mock');
  if (mode === 'mock') out.push(tag('示例数据', 'warn'));
  else if (anyMock) out.push(tag('部分示例数据', 'warn'));
  else if (Object.values(status).some((st) => st.degraded)) out.push(tag('部分数据缺失', 'warn'));
  else out.push(tag('接口数据', 'ok'));
  if (profile) {
    out.push(`<span class="badge">${esc(fmtRank(rank))}</span>`);
    out.push(`<span class="badge">profile ${esc(fmtAgo(profile.fetchedAt, now))}</span>`);
  } else {
    out.push('<span class="badge">无 profile</span>');
  }
  if (!storageOk) out.push(tag('内存存储', 'bad'));
  out.push('<button type="button" class="btn sm" data-act="reload-data" title="重新拉取所有接口数据（库存/裂缝/资料），不重载页面">↻ 刷新数据</button>');
  out.push('<button type="button" class="btn sm" data-act="hard-reload" title="清掉浏览器缓存与 Service Worker，带版本号重新加载页面代码。改了代码/样式后普通刷新不生效时用这个" style="border-color:var(--accent);color:var(--accent)">⟳ 强制刷新</button>');
  return out.join('');
}

/** 整页外壳：顶栏 + 导航 + 横幅 + 视图 + 页脚 + toasts */
export function shellHtml({ views, route, baro, badges, banners, viewHtml, toasts, now = Date.now() }) {
  const visiting = baro?.start <= now && now < baro?.end;
  const nav = views.map((v) => `<button type="button" class="tab${v.id === route ? ' on' : ''}" data-act="go" data-arg="${esc(v.id)}">${esc(v.title)}${v.id === 'baro' && visiting ? '<span class="baro-now">已到站</span>' : ''}</button>`).join('');
  return `<header class="top">
  <div class="brand"><b>Tenno Ledger</b><span>星际战甲 · 收藏手账</span></div>
  <div class="top-badges">${badges}
  </div>
</header>
<nav class="tabs" aria-label="主导航">${nav}</nav>
<div class="banners">${banners}</div>
<main id="view">${viewHtml}</main>
<footer class="foot">Tenno Ledger  /  本机保存 · 经验记录与当前持有分开统计</footer>
<div class="toasts">${toasts.map((t) => `<p class="toast ${esc(t.kind)}">${esc(t.msg)}</p>`).join('')}</div>`;
}

// 设置页：只保留一个「一键获取」。
// 开游戏 → 点一下：读会话令牌、拉完整仓库、自动绑定账号、顺手同步段位资料。
// 账号 ID、采集开关、导入导出、估算参数都不再需要用户手动设置。

import { esc, fmtAgo } from '../lib/format.mjs';
import { section, tag, button } from '../lib/ui.mjs';

function row(label, value) {
  return `<div class="settings-oneclick-row"><span class="settings-oneclick-label">${esc(label)}</span><span class="settings-oneclick-value">${value}</span></div>`;
}

function statusBlock(ctx) {
  const { state, ui } = ctx;
  const s = state.settings;
  const last = ui.lastCapture;
  const profile = state.profile;
  const capturing = Boolean(state.capturingInventory);

  const account = s.accountId
    ? tag('已绑定', 'ok') + (profile?.displayName ? ` · ${esc(profile.displayName)}` : '')
    : tag('首次获取时自动绑定', 'muted');

  const stock = last?.ok
    ? `${esc(String(last.items))} 条 · ${last.route === 'official' ? '官方接口' : '内存扫描'} · ${esc(last.at || '')}`
    : esc(state.stockInfo || '尚未获取');

  const profileSrc = state.profileSource === 'api' ? tag('接口', 'ok')
    : state.profileSource === 'cache' ? tag('本地缓存', 'info')
    : state.profileSource === 'mock' ? tag('示例', 'warn') : '';
  const profileText = profile
    ? `MR${profile.masteryRank ?? '—'} · ${esc(fmtAgo(profile.fetchedAt, state.now))}${profile.stale ? '（缓存）' : ''}${profileSrc ? ' ' + profileSrc : ''}`
    : last?.ok && last.profilePulled
      ? tag('已同步', 'ok')
      : '首次获取时自动同步';

  return `<div class="settings-oneclick">
  <p class="settings-oneclick-lead">启动 Warframe 并登录到飞船，然后点下面的按钮。会自动读取会话令牌、拉取完整仓库、绑定账号并同步段位资料——不用填账号 ID，也不用开开关。</p>
  <div class="settings-oneclick-action">
    ${button('set-capture', capturing ? '⏳ 正在获取…' : '一键获取全部数据', { cls: 'primary settings-oneclick-btn', disabled: capturing, title: '读取游戏会话令牌 → 官方库存 + 账号资料' })}
  </div>
  ${state.mode === 'mock' ? '<p class="msg warn">当前是示例数据模式，不会请求真实接口。</p>' : ''}
  ${ui.msg ? `<p class="msg ${esc(ui.msgKind || 'info')}">${esc(ui.msg)}</p>` : ''}
  ${last && !last.ok ? `<p class="msg warn">上次获取失败：${esc(last.error)}</p>` : ''}
  <div class="settings-oneclick-status">
    ${row('账号', account)}
    ${row('库存', stock)}
    ${row('段位资料', profileText)}
  </div>
  <details class="settings-help"><summary>获取不到？点这里看原因</summary>
    <ul>
      <li>游戏要先启动并<b>登录到飞船</b>，再点按钮。</li>
      <li>提示令牌不存在：可能还在登录，进飞船后重试。</li>
      <li>提示超时或读取失败：直接再点一次即可。</li>
      <li>成功后数据保存在本机，关掉游戏也能继续看。</li>
    </ul>
    <p class="hint">程序只读取游戏进程里的会话令牌，调用 DE 官方接口；令牌用完即丢、不落盘。账号 ID 由令牌自动带出，段位资料同步受 10 分钟冷却限制。</p>
  </details>
</div>`;
}

export default {
  id: 'settings',
  title: '设置',

  render(ctx) {
    return section('一键获取', { sub: '开游戏 · 点一下 · 全自动', body: statusBlock(ctx) });
  },

  handle(ctx, action) {
    switch (action) {
      case 'set-capture': ctx.captureInventory(); return true;
      default: return false;
    }
  },
};

// 入口：加载数据 → 渲染外壳 + 当前视图 → 事件委托。
// 设计原则：任何一步失败都只降级（横幅 / 空态 / 示例数据），绝不白屏。

import {nextSnapshot, watchSnapshots} from './lib/snapshot-sync.mjs';
import { normalizeStock, selectStock } from './lib/stock.mjs';
import { computeDerived } from './lib/derived.mjs';
import { shellHtml as shellRender, bannersHtml, topBadgesHtml } from './lib/shell.mjs';
import { createApi } from './lib/api.mjs';
import * as store from './lib/store.mjs';
import * as M from './lib/model.mjs';
import { esc, fmtAgo, fmtRank, fmtDuration } from './lib/format.mjs';
import { tag } from './lib/ui.mjs';

import baro from './views/baro.mjs';
import overview from './views/overview.mjs';
import xpView from './views/xp.mjs';
import relicsView from './views/relics.mjs';
import inventoryView from './views/inventory.mjs';
import gallery from './views/gallery.mjs';
import settingsView from './views/settings.mjs';

const VIEWS = [gallery, baro, inventoryView, relicsView, xpView, overview, settingsView];
const VIEW_BY_ID = new Map(VIEWS.map((v) => [v.id, v]));
const DEFAULT_ROUTE = 'collection';

const PROFILE_COOLDOWN_MS = 10 * 60 * 1000; // 契约：force=1 距上次 ≥10min 才真正请求
const FISSURES_COOLDOWN_MS = 30 * 1000; // 服务端 60s 缓存，前端再保守一点

const root = document.getElementById('app');

/** 旧版收藏页筛选状态 → 新版单选 filter（stSet[0] / st → filter；无效 key 回落 all） */
const GALLERY_FILTERS = new Set(['all', 'kit', 'held', 'partial', 'one', 'mastered', 'devoured', 'collected', 'return', 'vaulted']);
function migrateGallery(g) {
  const { stSet, st, ...rest } = g || {};
  if (rest.filter !== undefined) return rest;
  const cand = Array.isArray(stSet) ? stSet.find((k) => GALLERY_FILTERS.has(k)) : (typeof st === 'string' ? st : null);
  return { ...rest, filter: GALLERY_FILTERS.has(cand) ? cand : 'all' };
}

const state = {
  mode: 'auto',
  mockReason: '',
  loading: true,
  refreshingProfile: false,
  health: null,
  stock: null, importedStock: null, stockInfo: '', drops: [],
  items: [],
  relics: [],
  sources: [],
  mastery: [],
  fissures: [],
  profile: null,
  profileSource: 'none',
  status: {},
  settings: store.loadSettings(),
  inventory: store.loadInventory(),
  wish: store.loadWish(),
  foundry: store.loadFoundry(),
  now: Date.now(),
  storageOk: store.persistent(),
  keys: [],
  route: DEFAULT_ROUTE,
  ui: {
    xp: { cat: 'all', sort: 'runs', rankOnly: false, q: '', showAllOwned: false, open: {}, moreGroups: {} },
    sets: { q: '', hideOwned: false, onlyMissing: false, open: {} },
    relics: { q: '', era: 'all', onlyUnowned: false, onlyLive: false, focus: '', limit: 20, fissureEra: 'all', showAllFissures: false },
    baro: {},
    // 收藏页筛选状态：单选 filter。迁移旧版的多选 stSet / 单选 st —— 取第一个仍有效的 key，否则 'all'
    collection: migrateGallery(store.read('tl_gallery', {}) || {}),
    inventory: { tab: 'stock', q: '', hours: 12 },
    settings: { accountId: '', platform: 'pc', importText: '', msg: '', msgKind: 'info', confirmClear: false, m1Confirm: false, memoryResult: null },
  },
  toasts: [],
};

let bootId=0;
let unmount;
function activateBook() {
  state.syncIssue='';
  const previous=store.currentBook();
  store.selectBook(state.settings,state.mode==='mock');
  if(previous!==store.currentBook()) {
    state.ui.inventory={tab:'stock',q:'',hours:12};
    state.ui.baro={};
    state.ui.collection.focus='';
    state.inventoryUndo=null;
    state.ui.settings.totalInput=state.settings.masteryTotal ?? '';
  }
  state.inventory=store.loadInventory();
  state.wish=store.loadWish();
  state.foundry=store.loadFoundry();
  state.keys=store.listKeys();
}
let version = 0;
let baseCounts = new Map();
function resolveStock() {
  // 纯计算在 lib/stock.mjs 的 selectStock；这里只做状态写入
  const r = selectStock({
    importedStock: state.importedStock, aleca: state.aleca, ignoreSnapshot: state.settings.ignoreSnapshot,
    serverSnapshot: state.ui.inventory.m1?.data, relics: state.relics, mode: state.mode,
    overrides: Object.keys(state.inventory).length, syncIssue: state.syncIssue,
  });
  state.stock = r.stock;
  state.stockInfo = r.info;
  baseCounts = r.baseCounts;
}
let cache = { version: -1, value: null };
let lastRenderedRoute = null;

function touch() {
  version += 1;
}

function derived() {
  // 纯计算在 lib/derived.mjs 的 computeDerived；这里只做缓存与传参
  if (cache.version === version) return cache.value;
  cache = { version, value: computeDerived({
    items: state.items, ducats: state.ducats, resurgence: state.status.fissures?.resurgence, rotation: state.rotation,
    relics: state.relics, profile: state.profile, mastery: state.mastery, settings: state.settings, sources: state.sources,
    stock: state.stock, inventory: state.inventory, drops: state.drops, now: state.now,
  }) };
  return cache.value;
}

/* ---------------------------------- 提示 ---------------------------------- */

function toast(msg, kind = 'info') {
  const id = `${Date.now()}-${Math.random()}`;
  state.toasts.push({ id, msg, kind });
  if (state.toasts.length > 4) state.toasts.shift();
  render();
  setTimeout(() => {
    state.toasts = state.toasts.filter((t) => t.id !== id);
    render();
  }, 4500);
}

/* ---------------------------------- ctx ---------------------------------- */

const ctx = {
  state,
  api: null,
  derived,
  get ui() {
    if (!state.ui[state.route]) state.ui[state.route] = {};
    return state.ui[state.route];
  },
  invCount(key) {
    return Object.hasOwn(state.inventory,key) ? store.inventoryCount(state.inventory,key) : baseCounts.get(key) || 0;
  },
  applyStock(snapshot) {
    state.inventoryUndo=null;
    const normalized = snapshot ? normalizeStock(snapshot) : null;
    if (normalized) {
      state.storageOk = store.write(store.KEY.stock, normalized);
      if (!state.storageOk) toast('空间不足，快照仅在当前页面有效，请先保留原文件。','warn');
    }
    else store.remove(store.KEY.stock);
    state.importedStock = normalized;
    state.keys = store.listKeys();
    resolveStock(); touch(); render();
    return true;
  },
  applyCounts(rows) {
    const allowed = new Set(state.ducats.map(item=>item.key));
    const next = {...state.inventory};
    const seen = new Set();
    const before = new Map();
    const checkedAt=Date.now();
    for (const {key,count} of rows) {
      if (!allowed.has(key) || seen.has(key) || !Number.isSafeInteger(count) || count<0 || count>999999) throw new Error('散件标识或数量异常，请重新核对。');
      seen.add(key);
      before.set(key,state.inventory[key]);
      next[key] = {...next[key],count,override:true,checkedAt};
    }
    if (!seen.size || state.mode==='mock') return false;
    state.inventoryUndo={before,checkedAt};
    state.storageOk = store.write(store.KEY.inventory,next);
    state.inventory = next;
    resolveStock(); touch(); render();
    return true;
  },
  undoReview() {
    const undo=state.inventoryUndo;
    if(!undo)return;
    const next={...state.inventory};let restored=0;
    for(const [key,old] of undo.before){
      if(next[key]?.checkedAt!==undo.checkedAt)continue;
      if(old)next[key]=old;else delete next[key];
      restored++;
    }
    state.inventoryUndo=null;
    state.storageOk=store.write(store.KEY.inventory,next);
    state.inventory=next;resolveStock();touch();
    toast('已还原 '+restored+' 项，后续手动修改未覆盖。','ok');
  },
  resetInventory(key) {
    delete state.inventory[key];
    store.saveInventory(state.inventory);
    resolveStock(); touch(); render();
  },
  setUI(patch) {
    Object.assign(ctx.ui, patch);
    if (state.route === 'collection' && ['cat','sort','variant','st'].some(k=>k in patch)) {
      const {cat,sort,variant,st} = ctx.ui;
      store.write('tl_gallery', {cat,sort,variant,st});
    }
    render();
  },
  go(route, params) {
    if (!VIEW_BY_ID.has(route)) return;
    if (params) Object.assign(state.ui[route] || (state.ui[route] = {}), params);
    if (state.route !== route) {
      state.route = route;
      const hash = `#/${route}`;
      if (location.hash !== hash) history.replaceState(null, '', hash);
    }
    render();
  },
  saveSettings(patch) {
    const previousId=state.settings.accountId;
    let changed=false;
    if (('accountId' in patch && patch.accountId !== state.settings.accountId) || ('platform' in patch && patch.platform !== state.settings.platform)) {
      changed=true;
      if (previousId || store.currentBook() !== '') patch.ignoreSnapshot=true;
      state.ui.settings.totalInput='';
      state.inventoryUndo=null;
      state.profile = null; state.profileSource = 'none';
      state.status.profile = {source:'empty'};
      patch.masteryTotal = null;
    }
    store.saveSettings(patch);
    state.settings = store.loadSettings();
    if(changed){
      activateBook();
      if (state.settings.ignoreSnapshot) state.ui.inventory.m1=null;
      const old=store.loadProfileCache();
      if(old?.accountId===state.settings.accountId){state.profile=old.profile;state.profileSource='cache';state.status.profile={source:'cache',fetchedAt:old.savedAt};}
      const imported=store.read(store.KEY.stock);
      try{state.importedStock=imported ? normalizeStock(imported):null;}catch{state.importedStock=null;}
      resolveStock();
    }
    state.keys = store.listKeys();
    touch();
    render();
  },
  setInventory(key, count) {
    state.inventory = store.setInventoryCount(key, count);
    resolveStock();
    touch();
    render();
  },
  bumpInventory(key, delta) {
    ctx.setInventory(key, ctx.invCount(key) + delta);
  },
  toggleWish(key) {
    store.toggleWish(key);
    state.wish = store.loadWish();
    touch();
    render();
  },
  addFoundry(key, hours) {
    const h = Math.max(0, Number(hours) || 0);
    store.addFoundry({ key, finishAt: Date.now() + h * 3600 * 1000 });
    state.foundry = store.loadFoundry();
    touch();
    render();
    toast(`已加入铸造：${M.describeKey(derived().index, derived().relicIndex, key).name}（${h} 小时）`, 'ok');
  },
  finishFoundry(id) {
    const entry = state.foundry.find((e) => e.id === id);
    if (!entry) return;
    store.setInventoryCount(entry.key, ctx.invCount(entry.key) + 1);
    store.removeFoundry(id);
    state.inventory = store.loadInventory();
    resolveStock();
    state.foundry = store.loadFoundry();
    touch();
    render();
    toast(`已入库 +1：${M.describeKey(derived().index, derived().relicIndex, entry.key).name}`, 'ok');
  },
  removeFoundry(id) {
    store.removeFoundry(id);
    state.foundry = store.loadFoundry();
    touch();
    render();
  },
  exportJson() {
    const payload = store.exportAll();
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `tenno-ledger-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast(`已导出 ${Object.keys(payload.data).length} 个本地键`, 'ok');
  },
  importJson(payload) {
    const incoming=(payload?.data||payload)?.[store.KEY.settings];
    if (incoming && ((incoming.accountId||'')!==state.settings.accountId || (incoming.platform||'pc')!==state.settings.platform)) {
      toast('请先切换到备份对应的账号与平台，避免覆盖当前账本。','warn');
      return {ok:false,count:0,skipped:0};
    }
    state.inventoryUndo=null;
    const res = store.importAll(payload);
    if (res.ok) {state.ui.collection=store.read('tl_gallery',{})||{};ctx.reload();}
    return res;
  },
  clearLocal() {
    state.inventoryUndo=null;
    store.clearAll();
    state.ui.collection = {};
    state.ui.settings.totalInput = '';
    state.profile = null;
    state.ui.inventory = {tab:'stock',q:'',hours:12};
    ctx.reload();
  },
  async readMemoryInventory() {
    void pollAleca(true);
    if (state.mode === 'mock') return;
    const r = await ctx.api.memoryInventory();
    state.ui.settings.memoryResult = r;
    state.ui.inventory.m1 = r;
    resolveStock(); touch(); render();
  },
  /**
   * 手动触发只读内存采集（游戏需运行中）。约 30-90 秒，期间按钮置灰提示等待；
   * 成功后整页重载（新库存成为收藏页/水经验页的拥有证据）。
   * 重置语义：导入快照清空、AlecaFrame 本机缓存让位——以本次 M1 采集为最新事实
   * （卖出/吞噬的物品不再被旧数据"捞回来"）。
   */
  async captureInventory() {
    if (state.mode === 'mock') { toast('示例数据模式下不采集。', 'warn'); return; }
    if (state.capturingInventory) return;
    state.capturingInventory = true;
    toast('正在准备自动获取…', 'info');
    touch(); render();
    try {
      // 一键自动获取：采集开关默认关闭（server 契约），这里自动打开，用户无需再找开关。
      if (!state.health?.features?.memory) {
        await ctx.setMemoryReader(true);
        if (!state.health?.features?.memory) {
          state.ui.settings.lastCapture = { ok: false, error: '无法自动开启采集器，请确认本地服务已启动', at: new Date().toLocaleTimeString('zh-CN', { hour12: false }) };
          toast('无法自动开启采集器：请确认本地服务已启动。', 'warn');
          return;
        }
      }
      toast('正在读取游戏会话令牌并拉取官方完整仓库（约 10-30 秒，期间请勿关游戏）…', 'info');
      render();
      const r = await ctx.api.captureInventory();
      state.ui.settings.memoryResult = r;
      state.ui.inventory.m1 = r;
      if (r.ok) {
        // 重置库存状态：新采集是唯一事实源（导入快照清空；AlecaFrame/服务器旧快照让位）
        store.remove(store.KEY.stock);
        state.settings.ignoreSnapshot = true;
        store.saveSettings({ ignoreSnapshot: true });
        const n = r.data?.items?.length ?? 0;
        const route = r.data?.capture?.route === 'official' ? 'official' : 'docscan';
        const cap = r.data?.capture || {};
        state.ui.settings.lastCapture = { ok: true, items: n, route, at: new Date().toLocaleTimeString('zh-CN', { hour12: false }), autoBound: Boolean(cap.autoBound), profilePulled: Boolean(cap.profilePulled) };
        const extras = [
          cap.autoBound ? `已自动绑定账号${cap.displayName ? `「${cap.displayName}」` : ''}` : '',
          cap.profilePulled ? '段位资料已同步' : '',
        ].filter(Boolean).join('，');
        toast(`采集完成（${route === 'official' ? '官方接口' : '内存扫描·降级'}）：${n} 条${extras ? '，' + extras : ''}。正在刷新页面…`, 'ok');
        await boot();
      } else {
        const msg = String(r.error || '');
        const hint = /GAME_NOT_RUNNING/.test(msg) ? '游戏没在运行——先启动 Warframe 并登录到飞船再点采集。'
          : /TOKEN_NOT_FOUND/.test(msg) ? '内存里没有会话令牌——游戏可能还在登录中，进到飞船后重试。'
          : /MEMORY_READER_DISABLED/.test(msg) ? '采集器未启用，设置页点「一键获取全部数据」会自动打开。'
          : /TIMEOUT/.test(msg) ? '采集超时：直接重试即可。'
          : msg;
        state.ui.settings.lastCapture = { ok: false, error: hint, at: new Date().toLocaleTimeString('zh-CN', { hour12: false }) };
        toast(`采集失败：${hint} 可直接重采。`, 'warn');
        touch(); render();
      }
    } catch (err) {
      state.ui.settings.lastCapture = { ok: false, error: String(err?.message || err), at: new Date().toLocaleTimeString('zh-CN', { hour12: false }) };
      toast(`采集异常：${err?.message || err} 可直接重采。`, 'warn');
    } finally {
      state.capturingInventory = false; // 无论成败/异常都释放锁，保证可重采
      touch(); render();
    }
  },
  /** server 侧采集开关（持久化）。切换后刷新 health 以反映新状态。 */
  async setMemoryReader(on) {
    try {
      await fetch('/api/settings', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ memoryReader: Boolean(on) }) });
      const h = await ctx.api.health();
      state.health = h.data;
      state.status.health = h;
      toast(on ? '库存采集已启用（已持久化，重启不丢）。' : '库存采集已关闭。', on ? 'ok' : 'info');
    } catch (err) {
      toast(`切换开关失败：${err?.message || err}`, 'warn');
    }
    touch(); render();
  },
  async refreshProfile() {
    if (state.refreshingProfile || state.mode === 'mock') return;
    const s = state.settings;
    const wait = s.lastProfileFetchAt + PROFILE_COOLDOWN_MS - Date.now();
    if (wait > 0) {
      toast(`冷却中，还需 ${fmtDuration(Math.ceil(wait / 1000))}（避免反复请求 DE 接口）`, 'warn');
      return;
    }
    if (!s.accountId) {
      toast('先填 account id 再刷新。', 'warn');
      return;
    }
    state.refreshingProfile = true;
    render();
    const previousBook=store.currentBook();
    const r = await ctx.api.profile({ force: true, accountId: s.accountId, platform: s.platform });
    if (previousBook!==store.currentBook() || s.accountId !== state.settings.accountId || s.platform !== state.settings.platform) {
      state.refreshingProfile = false; render(); return;
    }
    // 只有"真的发往 DE 的尝试"才消耗 10 分钟冷却。
    // 本地校验失败（账号缺失/非法）根本没有出网，不应该惩罚用户。
    const LOCAL_FAIL_RE = /ACCOUNT_ID_MISSING|ACCOUNT_ID_INVALID|PLATFORM_INVALID/;
    const localFail = LOCAL_FAIL_RE.test(String(r.error || '')) || LOCAL_FAIL_RE.test(String(r.data?.warning?.code || ''));
    if (!localFail) store.saveSettings({ lastProfileFetchAt: Date.now() });
    state.settings = store.loadSettings();

    const data = r.data;
    const warn = data?.warning || null;
    const notFetched = warn?.code === 'PROFILE_NOT_FETCHED' || /PROFILE_NOT_FETCHED/.test(String(r.error || ''));

    if (r.source === 'api' && data && data.hasData) {
      state.profile = data;
      state.profileSource = 'api';
      state.status.profile = { ...r, source: 'api', fetchedAt: Date.now(), stale: Boolean(data.stale) };
      store.saveProfileCache(data, s.accountId);
      if (warn || data.stale) {
        toast(`profile 已更新，但有降级：${warn?.message || 'stale（用的是缓存）'}`, 'warn');
      } else {
        toast('profile 已刷新。', 'ok');
      }
    } else if (notFetched) {
      // 后端冷启动不会自动请求 DE：这不是错误，是"还没取过"
      state.status.profile = {
        ...(state.status.profile || {}),
        source: 'empty',
        error: '服务端还没取过 profile（冷启动不自动请求）',
        notFetched: true,
      };
      toast('服务端还没取过 profile：确认 account id 后再点一次「手动刷新 profile」。', 'info');
    } else if (localFail) {
      state.status.profile = { ...(state.status.profile || {}), source: 'empty', error: r.error };
      toast(`本地校验失败，没有请求 DE：${r.error}。填好 24 位十六进制账号 ID（gid cookie）后可直接再点刷新。`, 'warn');
    } else {
      const extra = r.retryAfter ? `（服务端要求 ${r.retryAfter} 秒后再试）` : '';
      // 错误码翻译成人话；DE 的 403/空响应（PROFILE_UPSTREAM_BLOCKED/FAILED）不重试是纪律
      const HUMAN = {
        PROFILE_COOLDOWN: '服务端冷却中（10 分钟内不重复请求 DE）',
        PROFILE_UPSTREAM_BLOCKED: 'DE 返回 403/空响应：客户端可能被限流，已自动退避，期间只用缓存',
        PROFILE_UPSTREAM_FAILED: 'DE 接口暂时不可用',
        ACCOUNT_ID_INVALID: '账号 ID 格式不对：要 24 位十六进制（warframe.com 登录后的 gid cookie）',
        ACCOUNT_ID_MISSING: '还没填账号 ID',
      };
      const rawMsg = String(r.error || warn?.message || '未知错误');
      const code = rawMsg.split(':')[1] || rawMsg;
      const human = HUMAN[code] || (rawMsg.startsWith('HTTP_') ? `接口返回错误（${rawMsg}）` : rawMsg);
      state.status.profile = { ...(state.status.profile || {}), error: rawMsg };
      toast(`拉取失败：${human}${extra}。继续用${state.profile ? '现有数据' : '空态'}，不重试。`, 'warn');
    }
    state.refreshingProfile = false;
    touch();
    render();
  },
  async refreshFissures() {
    const s = state.settings;
    const wait = s.lastFissuresFetchAt + FISSURES_COOLDOWN_MS - Date.now();
    if (wait > 0) {
      toast(`刚拉过，${Math.ceil(wait / 1000)} 秒后再试。`, 'info');
      return;
    }
    store.saveSettings({ lastFissuresFetchAt: Date.now() });
    state.settings = store.loadSettings();
    const r = await ctx.api.fissures();
    state.fissures = r.data;
    state.status.fissures = r;
    updateVisit(r);
    state.now = Date.now();
    touch();
    render();
    toast(r.source === 'api' ? '裂缝已刷新。' : `裂缝刷新失败：${r.error || '降级到示例数据'}`, r.source === 'api' ? 'ok' : 'warn');
  },
  async reload() {
    await boot();
  },
};

/* ---------------------------------- 加载 ---------------------------------- */

function updateVisit(result) {
  const current = result.baro;
  const saved = state.savedVisit;
  const fallback = saved && Date.now()>=saved.start && Date.now()<saved.end;
  state.baro = current || (fallback ? saved : null);
  state.visitSource = current ? '官方世界状态' : fallback ? '本期货单快照' : '暂无有效货单';
}
let nextWorld = 0;
async function refreshVisit() {
  if (document.hidden || state.loading || state.mode==='mock' || Date.now()<nextWorld) return;
  nextWorld=Date.now()+5*60000;
  const api=ctx.api;
  const result=await api.fissures();
  if (api!==ctx.api || state.loading) return;
  updateVisit(result);
  state.fissures=result.data;
  state.status.fissures=result;
  state.now=Date.now(); touch();
  if (['baro','overview'].includes(state.route) && !['INPUT','SELECT'].includes(document.activeElement?.tagName) && !root.querySelector('details.overview-health[open]')) render();
}
async function boot() {
  const id=++bootId;
  state.loading = true;
  state.now = Date.now();
  state.settings = store.loadSettings();
  const params = new URLSearchParams(location.search);
  const forcedMock = params.get('mock') === '1' || params.get('source') === 'mock';
  state.mode = forcedMock || state.settings.mockOnly ? 'mock' : 'auto';
  activateBook();
  state.storageOk = store.persistent();
  state.keys = store.listKeys();
  state.ui.settings.accountId = state.settings.accountId;
  state.ui.settings.platform = state.settings.platform;
  render();
  const saved = store.loadProfileCache();
  const cached = saved && saved.accountId === state.settings.accountId ? saved : null;

  let mode = 'auto';
  let mockReason = '';
  if (forcedMock) {
    mode = 'mock';
    mockReason = '地址栏指定了 ?mock=1';
  } else if (state.settings.mockOnly) {
    mode = 'mock';
    mockReason = '设置里勾了「只用示例数据」';
  }
  state.mode = mode;
  state.mockReason = mockReason;
  ctx.api = createApi(mode);

  const localData = async name => {
    if(mode==='mock')return null;
    try { const response=await fetch('./'+name+'.json',{cache:'no-store'}); return response.ok?await response.json():null; }
    catch {return null;}
  };
  const [health, items, relics, sources, mastery, fissures, drops, snapshot, dropDate, rotation, ducats, visit, aleca] = await Promise.all([

    ctx.api.health(), ctx.api.items(), ctx.api.relics(), ctx.api.sources(), ctx.api.mastery(), ctx.api.fissures(), ctx.api.drops(),
    mode === 'mock' || state.settings.ignoreSnapshot ? null : ctx.api.memoryInventory(), ctx.api.dropDate(), ctx.api.rotation(), localData('ducats'), localData('baro-stock'), ctx.api.aleca(),
  ]);

  if(id!==bootId)return;
  state.health = health.data;
  state.items = items.data;
  state.relics = relics.data;
  state.sources = sources.data;
  state.mastery = mastery.data;
  state.fissures = fissures.data;
  state.status = { health, items, relics, sources, mastery, fissures };

  if (mode === 'mock') {
    const p = await ctx.api.profile({});
    if(id!==bootId)return;
    state.profile = p.data;
    state.profileSource = 'mock';
    state.status.profile = p;
  } else if (cached) {
    // 纪律：不自动轮询 profile。启动只读本地缓存，刷新由用户手动触发。
    state.profile = cached.profile;
    state.profileSource = 'cache';
    state.status.profile = { source: 'cache', error: null, fetchedAt: cached.savedAt, degraded: false, label: '账号 profile' };
  } else {
    state.profile = null;
    state.profileSource = 'none';
    state.status.profile = { source: 'empty', error: '尚未手动刷新（不自动轮询）', degraded: false, label: '账号 profile' };
  }

  state.ducats = Array.isArray(ducats)?ducats:[];
  state.savedVisit = visit;
  updateVisit(fissures);
  nextWorld=Date.now()+5*60000;
  state.drops = drops;
  state.dropDate = dropDate;
  state.aleca = aleca;
  state.rotation = rotation;
  state.syncIssue = '';
  state.ui.inventory.m1 = snapshot;
  const imported = mode === 'mock' ? null : store.read(store.KEY.stock);
  state.importedStock = null;
  if (imported) {
    try { state.importedStock = normalizeStock(imported); }
    catch { state.toasts.push({kind:'warn',msg:'本机导入快照无效，请在库存页重新导入。'}); }
  }
  resolveStock();
  state.loading = false;
  state.now = Date.now();
  touch();
  render();
}

/* ---------------------------------- 渲染 ---------------------------------- */
// 外壳纯函数在 lib/shell.mjs；这里只做 state → 入参 的投影

function shellHtml(view) {
  const d = derived();
  return shellRender({
    views: VIEWS, route: state.route, baro: state.baro,
    badges: topBadgesHtml({ mode: state.mode, status: state.status, profile: state.profile, rank: d.rank, now: state.now, storageOk: state.storageOk }),
    banners: bannersHtml({ mode: state.mode, mockReason: state.mockReason, status: state.status, profile: state.profile, route: state.route, storageOk: state.storageOk }),
    viewHtml: viewHtml(view), toasts: state.toasts, now: state.now,
  });
}

function viewHtml(view) {
  if (state.loading) return '<div class="card"><div class="card-body"><p class="loading">正在加载数据…</p></div></div>';
  try {
    return view.render(ctx);
  } catch (err) {
    console.error('[tenno-ledger] 视图渲染失败', view.id, err);
    return `<div class="card"><div class="card-body"><p class="banner bad">「${esc(view.title)}」渲染出错：${esc(err?.message || err)}</p><p class="note muted">其他页面仍可使用；这是前端 bug，请把控制台报错交给 ui-dev。</p></div></div>`;
  }
}

function currentView() {
  return VIEW_BY_ID.get(state.route) || overview;
}

function render() {
  if (typeof unmount === 'function') unmount();
  unmount = null;
  const view = currentView();
  const active = document.activeElement;
  const fkey = active?.dataset?.fkey || null;
  const selStart = typeof active?.selectionStart === 'number' ? active.selectionStart : null;
  const selEnd = typeof active?.selectionEnd === 'number' ? active.selectionEnd : null;
  const scrollY = window.scrollY;
  const routeChanged = lastRenderedRoute !== state.route;

  try {
    root.innerHTML = shellHtml(view);
  } catch (err) {
    console.error('[tenno-ledger] 外壳渲染失败', err);
    root.innerHTML = `<div class="card"><div class="card-body"><p class="banner bad">页面渲染出错：${esc(err?.message || err)}</p><p class="note muted">请把控制台报错交给 ui-dev。数据仍在本地，刷新不会丢。</p></div></div>`;
  }
  lastRenderedRoute = state.route;

  // 视图可选的 mount 钩子：渲染后挂事件（如收藏图鉴的悬停信息卡）
  try {
    unmount = view.mount?.(ctx, root);
  } catch (err) {
    console.error('[tenno-ledger] 视图 mount 失败', err);
  }

  if (fkey) {
    const el = root.querySelector(`[data-fkey="${fkey.replace(/"/g, '\\"')}"]`);
    if (el) {
      el.focus();
      if (selStart !== null && typeof el.setSelectionRange === 'function') {
        try { el.setSelectionRange(selStart, selEnd ?? selStart); } catch { /* number input 不支持，忽略 */ }
      }
    }
  }
  if (routeChanged) window.scrollTo(0, 0);
  else window.scrollTo(0, scrollY);
}

/* ---------------------------------- 事件委托 ---------------------------------- */

const GLOBAL_ACTIONS = {
  go: (arg) => ctx.go(arg),
  'inv-bump': (arg, el) => ctx.bumpInventory(arg, Number(el.dataset.delta || 1)),
  'wish-toggle': (arg) => ctx.toggleWish(arg),
  /**
   * 刷新数据：重新拉取所有接口（库存/裂缝/资料缓存/世界状态），不重载页面。
   * 请求带时间戳绕过任何中间缓存；本地校对/心愿/设置不受影响。
   */
  'reload-data': async () => {
    if (state.reloading) return;
    state.reloading = true;
    toast('正在重新拉取数据…', 'info');
    touch(); render();
    try {
      // 让每个 /api 请求都绕过缓存：fetchJson 已带 cache:no-store，这里再加时间戳保险
      await boot();
      toast('数据已刷新。', 'ok');
    } catch (err) {
      toast(`刷新失败：${err?.message || err}`, 'bad');
    } finally {
      state.reloading = false;
      touch(); render();
    }
  },
  /**
   * 强制刷新（真·硬刷新）：
   *  1. 注销 Service Worker、清 Cache Storage
   *  2. 用 fetch(cache:'reload') 强制从网络重新拉取入口链（app.mjs + index.html），覆盖 HTTP 缓存
   *     —— 这是关键：ES module map 在文档生命周期内记住旧 URL，只换 query 不会重新请求；
   *        cache:'reload' 会绕过缓存并更新缓存条目，下次文档加载就能拿到新代码
   *  3. 清掉 URL 上的 _v 参数后 location.reload()（避免同 query 复用模块映射）
   * localStorage（校对/心愿/设置）不受影响。
   */
  'hard-reload': async () => {
    toast('正在清缓存并强制刷新…', 'info');
    try {
      if ('serviceWorker' in navigator) {
        const regs = await navigator.serviceWorker.getRegistrations();
        await Promise.all(regs.map((r) => r.unregister().catch(() => {})));
      }
      if (window.caches?.keys) {
        const keys = await window.caches.keys();
        await Promise.all(keys.map((k) => window.caches.delete(k).catch(() => {})));
      }
    } catch { /* 清理失败不影响重载 */ }
    // 预热：强制从网络拉入口链，覆盖 HTTP 缓存里的旧副本
    try {
      const index = await fetch('/', { cache: 'reload' });
      const html = await index.text();
      const entry = /app\.mjs\?v=([a-z0-9]+)/.exec(html)?.[0];
      await fetch('/' + (entry || 'app.mjs'), { cache: 'reload' });
    } catch { /* 预热失败也继续重载 */ }
    const url = new URL(location.href);
    url.searchParams.delete('_v');
    // 先跳到无 _v 的干净 URL（不同 URL ⇒ 新文档 ⇒ 新模块映射），再 reload
    history.replaceState(null, '', url.toString());
    location.reload();
  },
};

// 刷新类动作绕过 loading 守卫（它们本身就是用来从卡住状态恢复的）
const BYPASS_LOADING = new Set(['reload-data', 'hard-reload']);

function shouldHandle(ev, el) {
  const tagName = el.tagName;
  if (ev.type === 'click') return tagName === 'BUTTON' || tagName === 'A';
  if (ev.type === 'input') {
    return tagName === 'TEXTAREA' || (tagName === 'INPUT' && !['checkbox', 'radio', 'file', 'button', 'submit'].includes(el.type));
  }
  if (ev.type === 'change') {
    return tagName === 'SELECT' || (tagName === 'INPUT' && ['checkbox', 'radio', 'file'].includes(el.type));
  }
  return false;
}

function onEvent(ev) {
  const el = ev.target?.closest?.('[data-act]');
  if (!el || !root.contains(el) || el.disabled) return;
  if (!shouldHandle(ev, el)) return;
  const action = el.dataset.act;
  const arg = el.dataset.arg ?? '';
  if (state.loading && !BYPASS_LOADING.has(action)) return;
  if (GLOBAL_ACTIONS[action]) {
    GLOBAL_ACTIONS[action](arg, el, ev);
    return;
  }
  const view = currentView();
  try {
    view.handle?.(ctx, action, arg, el, ev);
  } catch (err) {
    console.error('[tenno-ledger] 交互处理失败', action, err);
    toast(`操作失败：${err?.message || err}`, 'bad');
  }
}

root.addEventListener('click', onEvent);
root.addEventListener('input', onEvent);
root.addEventListener('change', onEvent);

/* ---------------------------------- 路由 ---------------------------------- */

function routeFromHash() {
  const id = location.hash.replace(/^#\/?/, '').split('?')[0];
  return VIEW_BY_ID.has(id) ? id : DEFAULT_ROUTE;
}

window.addEventListener('hashchange', () => {
  const next = routeFromHash();
  if (next !== state.route) {
    state.route = next;
    render();
  }
});

/* ---------------------------------- 启动 ---------------------------------- */

state.route = routeFromHash();

// 只监听当前账本的本机快照；不在导入、输入或校对期间重绘。
// AlecaFrame：插件读到新库存会重写 lastData.dat，这里轮询 /api/aleca 的条数与内容签名，
// 签名变化才重绘；未安装或无变化不刷屏。
if (typeof document.addEventListener==='function') {
  let alecaSig = '';
  let alecaBusy = false;
  const alecaActive = () => !document.hidden && !state.loading && !state.settings.ignoreSnapshot &&
    state.mode!=='mock' && !state.importedStock &&
    !['TEXTAREA','INPUT','SELECT'].includes(document.activeElement?.tagName) &&
    !(state.route==='inventory' && ['ocr','import'].includes(state.ui.inventory.tab));
  const pollAleca = async () => {
    if (alecaBusy || !alecaActive()) return;
    alecaBusy = true;
    try {
      const result = await ctx.api.aleca();
      if (!alecaActive()) return;
      const signature = result?.available
        ? result.items.map(i=>i.uniqueName+':'+i.count).join('|')+'#'+result.foundry.length
        : '';
      if (signature === alecaSig) return;
      const first = !alecaSig;
      alecaSig = signature;
      state.aleca = result.available ? result : { available:false, items:[], foundry:[] };
      resolveStock(); touch();
      if (!first || !['INPUT','SELECT'].includes(document.activeElement?.tagName)) render();
      if (first) console.log('[tenno-ledger] AlecaFrame 数据已接入');
    } catch { /* 网络抖动等下轮 */ }
    finally { alecaBusy = false; }
  };
  const sync = watchSnapshots({
    active:()=>!document.hidden && !state.loading && !state.settings.ignoreSnapshot && state.mode!=='mock' && !state.importedStock &&
      !['TEXTAREA','INPUT','SELECT'].includes(document.activeElement?.tagName) &&
      !(state.route==='inventory' && ['ocr','import'].includes(state.ui.inventory.tab)),
    source:()=>state.ui.inventory,
    read:()=>ctx.api.memoryInventory(),
    apply:result=>{
      const {next,issue=''}=nextSnapshot(state.ui.inventory.m1?.data,result);
      if (!next && issue===state.syncIssue) return;
      if (next) state.ui.inventory.m1=next;
      state.syncIssue=issue;
      state.now=Date.now();resolveStock();touch();render();
    },
  });
  document.addEventListener('visibilitychange',()=>{sync();void pollAleca();});
  window.addEventListener('focus',sync);
  setInterval(()=>{sync();void pollAleca();},5000);
}

// 每 30 秒刷新一次倒计时；正在输入时不打断
setInterval(() => {
  if (['baro','overview'].includes(state.route)) void refreshVisit();
  if (!['inventory','settings','relics'].includes(state.route) || (state.route === 'inventory' && state.ui.inventory.tab !== 'foundry')) return;
  const active = document.activeElement;
  if (active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA')) return;
  state.now = Date.now();
  touch();
  render();
}, 30_000);

boot().catch((err) => {
  console.error('[tenno-ledger] 启动失败', err);
  state.loading = false;
  root.innerHTML = `<div class="card"><div class="card-body"><p class="banner bad">启动失败：${esc(err?.message || err)}</p><p class="note muted">这通常是数据加载阶段出了未预料的异常。请把控制台报错交给 ui-dev；页面不会白屏，但你可能需要刷新。</p></div></div>`;
});

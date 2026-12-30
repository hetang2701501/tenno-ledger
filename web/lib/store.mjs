// 本地存储：所有键名前缀 tl_，只存浏览器 localStorage，不落服务端。
// localStorage 不可用（隐私模式 / 配额满 / 被禁用）时自动降级为内存存储，页面照常可用。

const PREFIX = 'tl_';
const PROBE_KEY = '__tl_probe__';

export const KEY = Object.freeze({
  settings: 'tl_settings',
  inventory: 'tl_inventory',
  stock: 'tl_imported_stock',
  wish: 'tl_wish',
  foundry: 'tl_foundry',
  profile: 'tl_profile_cache',
});

// 旧版无前缀数据保留为首个真实账本；其余账号只使用自己的编号目录。
// 演示写入只留在当前标签页，不能成为真实持有证据。
let scope = '';
const memory = new Map();
const globalKeys = new Set([KEY.settings,'tl_books','tl_gallery']);
const physical = key => globalKeys.has(key) ? key : scope+key;
export function selectBook(settings,demo=false) {
  if (demo) { scope='tl_book_demo_';return; }
  const id = String(settings.accountId||'').trim().toLowerCase();
  const books = read('tl_books',[]);
  const names = Array.isArray(books) ? books.filter(x=>typeof x==='string') : [];
  if (!id) {scope=names.length?'tl_book_guest_':'';return;}
  const name = String(settings.platform || 'pc')+':'+id;
  if (!names.includes(name)) {names.push(name);write('tl_books',names);}
  const n=names.indexOf(name);
  scope = n ? 'tl_book_'+n+'_' : '';
}
export function currentBook(){return scope;}
let lsCache;
let lsChecked = false;

function storage() {
  if (lsChecked) return lsCache;
  lsChecked = true;
  try {
    const s = globalThis.localStorage;
    if (!s) { lsCache = null; return null; }
    s.setItem(PROBE_KEY, '1');
    s.removeItem(PROBE_KEY);
    lsCache = s;
  } catch {
    lsCache = null;
  }
  return lsCache;
}

/** localStorage 是否真正可用（false ⇒ 当前是内存降级，刷新页面会丢数据） */
export function persistent() {
  return storage() !== null;
}

export function read(key, fallback = null) {
  if (!key.startsWith(PREFIX)) throw new Error(`存储键必须以 ${PREFIX} 开头：${key}`);
  key = physical(key);
  const s = storage();
  let raw = null;
  try {
    raw = memory.has(key) ? memory.get(key) : s?.getItem(key);
  } catch {
    raw = memory.has(key) ? memory.get(key) : null;
  }
  if (raw === null || raw === undefined) return fallback;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

export function write(key, value) {
  if (!key.startsWith(PREFIX)) throw new Error(`存储键必须以 ${PREFIX} 开头：${key}`);
  key = physical(key);
  const raw = JSON.stringify(value ?? null);
  memory.set(key, raw);
  if (key.startsWith('tl_book_demo_')) return true;
  const s = storage();
  if (!s) return false;
  try {
    s.setItem(key, raw);
    return true;
  } catch {
    return false; // 配额满：内存里仍然有，页面不崩
  }
}

export function remove(key) {
  key = physical(key);
  memory.delete(key);
  const s = storage();
  try { s?.removeItem(key); } catch { /* ignore */ }
}

export function listKeys() {
  const s = storage();
  const keys = new Set(memory.keys());
  try {
    if (s) for (let i = 0; i < s.length; i += 1) {
      const k = s.key(i);
      if (k && k.startsWith(PREFIX)) keys.add(k);
    }
  } catch { /* ignore */ }
  return [...keys].flatMap(k=>{
    if (k==='tl_books') return [];
    if (globalKeys.has(k)) return [k];
    if (k.startsWith('tl_book_')) return scope && k.startsWith(scope) ? [k.slice(scope.length)] : [];
    return scope ? [] : [k];
  }).sort();
}

/* ---------------------------------- 设置 ---------------------------------- */

export const DEFAULT_SETTINGS = Object.freeze({
  accountId: '',
  platform: 'pc',
  mockOnly: false,
  memoryOptIn: false,
  lastProfileFetchAt: 0,
  lastFissuresFetchAt: 0,
  // 「预估场次」用的每局亲和估值（契约里没有权威值，做成可调参数并在界面上标注为估算）
  xpPerRun: { warframe: 40000, companion: 20000, weapon: 25000 },
});

export function loadSettings() {
  const saved = read(KEY.settings, {}) || {};
  const s = { ...DEFAULT_SETTINGS, ...saved };
  s.xpPerRun = { ...DEFAULT_SETTINGS.xpPerRun, ...(saved.xpPerRun || {}) };
  for (const k of Object.keys(s.xpPerRun)) {
    const v = Number(s.xpPerRun[k]);
    s.xpPerRun[k] = Number.isFinite(v) && v > 0 ? Math.round(v) : DEFAULT_SETTINGS.xpPerRun[k];
  }
  s.accountId = typeof s.accountId === 'string' ? s.accountId.trim() : '';
  s.mockOnly = Boolean(s.mockOnly);
  s.memoryOptIn = Boolean(s.memoryOptIn);
  return s;
}

export function saveSettings(patch) {
  const next = { ...loadSettings(), ...patch };
  if (patch && patch.xpPerRun) next.xpPerRun = { ...loadSettings().xpPerRun, ...patch.xpPerRun };
  write(KEY.settings, next);
  return next;
}

/* ---------------------------------- 库存 ---------------------------------- */

/** @returns {Record<string, {count:number, note?:string}>} key = uniqueName 或 `relic:<遗物名>` */
export function loadInventory() {
  const raw = read(KEY.inventory, {}) || {};
  const out = {};
  for (const [k, v] of Object.entries(raw)) {
    if (!k.startsWith('/Lotus/') && !k.startsWith('relic:')) continue;
    const count = Math.max(0, Math.floor(Number(v?.count ?? v) || 0));
    if (count > 0 || v?.note || v?.override === true) out[k] = { count, checkedAt: Number(v?.checkedAt) || 0, override: true, ...(v?.note ? { note: String(v.note) } : {}) };
  }
  return out;
}

export function saveInventory(inv) {
  write(KEY.inventory, inv);
  return inv;
}

export function inventoryCount(inv, key) {
  return Math.max(0, Math.floor(Number(inv?.[key]?.count) || 0));
}

export function setInventoryCount(key, count) {
  const inv = loadInventory();
  const n = Math.max(0, Math.floor(Number(count) || 0));
  inv[key] = { ...(inv[key] || {}), count: n, checkedAt: Date.now(), override: true };
  saveInventory(inv);
  return inv;
}

export function bumpInventory(key, delta) {
  const inv = loadInventory();
  return setInventoryCount(key, inventoryCount(inv, key) + delta);
}

/** 遗物在库存里的键（契约 Relic 没有 uniqueName，用名字做键） */
export function relicKey(relicName) {
  return `relic:${relicName}`;
}

/* ---------------------------------- 想要清单 ---------------------------------- */

export function loadWish() {
  const raw = read(KEY.wish, []) || [];
  return Array.isArray(raw) ? raw.filter((k) => typeof k === 'string' && k) : [];
}

export function saveWish(list) {
  write(KEY.wish, [...new Set(list)]);
  return loadWish();
}

export function toggleWish(key) {
  const list = loadWish();
  const has = list.includes(key);
  return saveWish(has ? list.filter((k) => k !== key) : [...list, key]);
}

/* ---------------------------------- 铸造中 ---------------------------------- */

/** @returns {Array<{id:string, key:string, finishAt:number, note?:string}>} */
export function loadFoundry() {
  const raw = read(KEY.foundry, []) || [];
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((e) => e && typeof e.key === 'string' && e.key)
    .map((e) => ({
      id: String(e.id || `${e.key}-${e.finishAt || 0}`),
      key: e.key,
      finishAt: Number(e.finishAt) || 0,
      ...(e.note ? { note: String(e.note) } : {}),
    }));
}

export function saveFoundry(list) {
  write(KEY.foundry, list);
  return list;
}

export function addFoundry(entry) {
  const list = loadFoundry();
  const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
  list.push({ id, key: entry.key, finishAt: entry.finishAt, ...(entry.note ? { note: entry.note } : {}) });
  return saveFoundry(list);
}

export function removeFoundry(id) {
  return saveFoundry(loadFoundry().filter((e) => e.id !== id));
}

/* ---------------------------------- profile 缓存 ---------------------------------- */

/**
 * 缓存最近一次 profile。**落盘前丢弃 displayName 等身份字段**（风险纪律 §4/§5：采集即脱敏）。
 * @returns {{profile:object, savedAt:number, accountId:string}|null}
 */
export function loadProfileCache() {
  const raw = read(KEY.profile, null);
  if (!raw || typeof raw !== 'object' || !raw.profile) return null;
  return { profile: raw.profile, savedAt: Number(raw.savedAt) || 0, accountId: String(raw.accountId || '') };
}

export function saveProfileCache(profile, accountId = '') {
  if (!profile || typeof profile !== 'object') return false;
  const { displayName, ...rest } = profile; // eslint-disable-line no-unused-vars -- 明确丢弃身份字段
  return write(KEY.profile, { profile: rest, savedAt: Date.now(), accountId });
}

export function clearProfileCache() {
  remove(KEY.profile);
}

/* ---------------------------------- 导入 / 导出 ---------------------------------- */

export function exportAll() {
  const out = { __app: 'tenno-ledger', __version: 1, __exportedAt: new Date().toISOString(), data: {} };
  for (const k of listKeys()) out.data[k] = read(k, null);
  return out;
}

/** 只接受 tl_ 前缀键；返回写入条数 */
export function importAll(payload) {
  const data = payload && typeof payload === 'object' && payload.data && typeof payload.data === 'object'
    ? payload.data
    : payload;
  if (!data || typeof data !== 'object') return { ok: false, count: 0, skipped: 0 };
  let count = 0;
  let skipped = 0;
  for (const [k, v] of Object.entries(data)) {
    if (!k.startsWith(PREFIX) || k==='tl_books' || k.startsWith('tl_book_')) { skipped += 1; continue; }
    write(k, v);
    count += 1;
  }
  return { ok: count > 0, count, skipped };
}

export function clearAll() {
  for (const k of listKeys()) remove(k);
  // 清空仅限本账本；保留其他账号的编号与数据，避免串号。
  scope='';
}

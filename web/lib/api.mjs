// API 客户端：契约 §2 的 /api/*，任何失败都降级到 web/mock/*.json，绝不抛给视图。
// 返回值统一是 { data, source: 'api'|'mock'|'empty', error, degraded, fetchedAt, label, stale?, upstreamSource?, retryAfter? }。
//   source='api'   → 真数据
//   source='mock'  → 本地示例数据（开发期 / 上游不可用）
//   source='empty' → 连 mock 都没有（或不允许用 mock）：视图必须显示空态，不许白屏
//
// 与 proxy-dev 的 server 对齐的细节（实测 + 对方说明）：
//   - /api/fissures 默认返回数组；降级信息在响应头 x-tl-stale / x-tl-source
//   - /api/data/* 缺快照时返回 200 + [] + 头 x-tl-missing: <name> ⇒ 这里当作"上游缺失"，降级到示例并标 degraded
//   - /api/profile 失败时返回 200 + stale:true + warning:{code,message}；冷却内不真请求（retry-after 头）
//   - 裂缝时间可能是 epoch 毫秒，也可能是 ISO（activationIso / expiryIso），两种都吃
//   - 节点没解析出来时 node 是原始 ID 且 unresolved:true

const MOCK_BASE = new URL('../mock/', import.meta.url);
const DEFAULT_TIMEOUT_MS = 8000;

async function fetchJson(url, { timeout = DEFAULT_TIMEOUT_MS, noStore = true } = {}) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeout);
  try {
    const res = await fetch(url, {
      signal: ac.signal,
      headers: { accept: 'application/json' },
      cache: noStore ? 'no-store' : 'default',
    });
    if (!res.ok) {
      let code = `HTTP_${res.status}`;
      try {
        const body = await res.json();
        if (body?.error?.code) code = `${code}:${body.error.code}`;
      } catch { /* 错误体不是 JSON 也无所谓 */ }
      throw new Error(code);
    }
    const data = await res.json();
    const headers = {
      stale: res.headers.get('x-tl-stale') === '1',
      upstreamSource: res.headers.get('x-tl-source') || null,
      missing: res.headers.get('x-tl-missing') || null,
      retryAfter: Number(res.headers.get('retry-after')) || 0,
    };
    return { data, headers };
  } finally {
    clearTimeout(timer);
  }
}

function toArray(payload, ...keys) {
  if (Array.isArray(payload)) return payload;
  for (const k of keys) {
    if (Array.isArray(payload?.[k])) return payload[k];
  }
  return [];
}

const isObj = (v) => v && typeof v === 'object';

/** epoch 毫秒 / ISO 字符串 / 已有 *Iso 字段 → 统一 ISO 字符串 */
function toIso(value, iso) {
  if (typeof iso === 'string' && iso) return iso;
  if (typeof value === 'number' && Number.isFinite(value)) return new Date(value).toISOString();
  if (typeof value === 'string' && value) {
    const t = Date.parse(value);
    return Number.isFinite(t) ? new Date(t).toISOString() : value;
  }
  return null;
}

/* -------------------------------- 形状校验（宽容但不乱吞） -------------------------------- */

function normalizeItems(payload) {
  return toArray(payload, 'items', 'data').filter((it) => isObj(it) && typeof it.uniqueName === 'string' && it.uniqueName);
}

function normalizeRelics(payload) {
  return toArray(payload, 'relics', 'data')
    .filter((r) => isObj(r) && typeof r.name === 'string' && r.name)
    .map((r) => ({
      uniqueName: r.uniqueName, uniqueNames: r.uniqueNames,
      name: r.name,
      era: String(r.era ?? ''),
      code: String(r.code ?? ''),
      vaulted: Boolean(r.vaulted),
      rewards: toArray(r.rewards).filter((w) => isObj(w) && typeof w.uniqueName === 'string'),
      drops: toArray(r.drops).filter((d) => isObj(d)),
    }));
}

function normalizeSources(payload) {
  return toArray(payload, 'sources', 'data').filter((s) => isObj(s) && typeof s.uniqueName === 'string' && s.uniqueName);
}

function normalizeMastery(payload) {
  return toArray(payload, 'mastery', 'rows', 'data')
    .filter((r) => isObj(r) && Number.isFinite(Number(r.rank)) && Number.isFinite(Number(r.totalXp)))
    .map((r) => ({ rank: Number(r.rank), totalXp: Number(r.totalXp) }))
    .sort((a, b) => a.rank - b.rank);
}

function normalizeFissures(payload) {
  return toArray(payload, 'fissures', 'data').filter(isObj).map((f) => ({
    era: String(f.era ?? ''),
    node: String(f.node ?? ''),
    nodeId: f.nodeId ?? null,
    system: f.system ?? null,
    missionType: String(f.missionType ?? ''),
    enemy: String(f.enemy ?? ''),
    activation: toIso(f.activation, f.activationIso),
    expiry: toIso(f.expiry, f.expiryIso),
    expired: Boolean(f.expired),
    steelPath: Boolean(f.steelPath),
    railjack: Boolean(f.railjack),
    unresolved: Boolean(f.unresolved),
    // localized 语义未在契约里定义：字符串就当可读名用，其他类型忽略
    localized: typeof f.localized === 'string' && f.localized ? f.localized : null,
  }));
}

function normalizeHealth(payload) {
  const h = isObj(payload) ? payload : {};
  return {
    ok: Boolean(h.ok),
    profile: { cachedAt: h.profile?.cachedAt ?? null, stale: Boolean(h.profile?.stale) },
    data: isObj(h.data) ? { ...h.data } : {},
    features: { eelog: Boolean(h.features?.eelog), memory: Boolean(h.features?.memory) },
  };
}

function normalizeProfile(payload) {
  if (!isObj(payload)) return null;
  const xpInfo = toArray(payload.xpInfo).filter((e) => isObj(e) && typeof e.uniqueName === 'string');
  const items = toArray(payload.items).filter((it) => isObj(it) && typeof it.uniqueName === 'string');
  return {
    // 冷启动 / 上游失败时 server 仍返回 200，但只有 warning 没有数据 ⇒ hasData=false，页面走空态引导
    hasData: xpInfo.length > 0 || items.length > 0,
    displayName: typeof payload.displayName === 'string' ? payload.displayName : undefined,
    masteryRank: Number.isFinite(Number(payload.masteryRank)) ? Number(payload.masteryRank) : null,
    fetchedAt: payload.fetchedAt ?? null,
    stale: Boolean(payload.stale),
    // server 的降级说明（PROFILE_NOT_FETCHED / PROFILE_CACHE_STALE / PROFILE_COOLDOWN /
    // PROFILE_UPSTREAM_BLOCKED / PROFILE_UPSTREAM_FAILED）
    warning: isObj(payload.warning)
      ? { code: String(payload.warning.code ?? ''), message: String(payload.warning.message ?? '') }
      : null,
    xpInfo,
    items,
    mains: isObj(payload.mains) ? payload.mains : {},
    totals: isObj(payload.totals) ? payload.totals : {},
  };
}

/** mock 的裂缝时间是写死的：整体平移到"现在"，否则几分钟后全部过期，评审时看不出效果 */
function rebaseMockFissures(list, now) {
  const anchor = list
    .map((f) => Date.parse(f.activation))
    .filter((t) => Number.isFinite(t))
    .sort((a, b) => a - b)[0] ?? now;
  return list.map((f, i) => {
    const exp = Date.parse(f.expiry);
    const dur = Number.isFinite(exp) ? Math.max(60_000, exp - Date.parse(f.activation) || 30 * 60_000) : 30 * 60_000;
    if (f.expired) {
      const expiry = now - (3 + i) * 60_000;
      return { ...f, activation: new Date(expiry - dur).toISOString(), expiry: new Date(expiry).toISOString(), expired: true, mockRebased: true };
    }
    const remaining = Math.min(90, Math.max(5, Math.round((exp - anchor) / 60_000) || 30));
    const expiry = now + remaining * 60_000;
    return {
      ...f,
      activation: new Date(expiry - dur).toISOString(),
      expiry: new Date(expiry).toISOString(),
      expired: false,
      mockRebased: true,
    };
  });
}

/* -------------------------------- 客户端 -------------------------------- */

export function createApi(mode = 'auto') {
  const mockOnly = mode === 'mock';

  /**
   * @param {{path:string, mock:string, normalize:Function, transform?:Function, meta?:Function,
   *          label:string, allowMockFallback?:boolean}} o
   */
  async function loadOne({ path, mock, normalize, transform, meta, label, allowMockFallback = mockOnly }) {
    let apiError = null;
    let retryAfter = 0;
    if (!mockOnly) {
      try {
        const { data, headers } = await fetchJson(path);
        if (headers.missing) throw new Error(`快照缺失(x-tl-missing: ${headers.missing})`);
        const bodyMeta = meta ? (meta(data) || {}) : {};
        return {
          data: normalize(data),
          resurgence: bodyMeta.resurgence, baro: bodyMeta.baro,
          source: 'api',
          error: null,
          degraded: false,
          fetchedAt: bodyMeta.fetchedAt ?? Date.now(),
          label,
          stale: bodyMeta.stale ?? headers.stale,
          upstreamSource: bodyMeta.source ?? headers.upstreamSource,
          retryAfter: headers.retryAfter,
        };
      } catch (err) {
        apiError = err?.name === 'AbortError' ? '请求超时' : String(err?.message || err);
      }
    }

    if (!allowMockFallback) {
      // 真账号路径：宁可空态也不拿示例 profile 冒充（否则用户会看到"自己的"假数据）
      return { data: normalize(null), source: 'empty', error: apiError || '未请求', degraded: true, fetchedAt: Date.now(), label, retryAfter };
    }

    try {
      const { data } = await fetchJson(new URL(mock, MOCK_BASE).href, { noStore: false });
      const normalized = normalize(data);
      return {
        data: transform ? transform(normalized) : normalized,
        source: 'mock',
        error: apiError,
        degraded: !mockOnly,
        fetchedAt: Date.now(),
        label,
      };
    } catch (err) {
      return {
        data: normalize(null),
        source: 'empty',
        error: apiError || String(err?.message || err),
        degraded: true,
        fetchedAt: Date.now(),
        label,
      };
    }
  }

  return {
    mode,
    mockOnly,
    health: () => loadOne({ label: '健康检查', path: '/api/health', mock: 'health.json', normalize: normalizeHealth }),
    items: () => loadOne({ label: '物品索引', path: '/api/data/items', mock: 'items.json', normalize: normalizeItems }),
    async rotation() {
      if (mockOnly) return null;
      try { return (await fetchJson(new URL('../rotation.json',import.meta.url).href)).data; }
      catch { return null; }
    },
    async aleca() {
      if (mockOnly) return { available:false };
      try { return await (await fetchJson('/api/aleca')).data; } catch { return { available:false, error:'unreachable' }; }
    },
    async dropDate() {
      if (mockOnly) return '';
      try {return (await fetchJson('/api/data/manifest')).data?.versions?.droptablesLastUpdate || '';}
      catch {return '';}
    },
    async drops() {
      if (mockOnly) return [];
      try { return toArray((await fetchJson('/api/data/drops')).data, 'drops'); }
      catch { return []; }
    },
    relics: () => loadOne({ label: '遗物表', path: '/api/data/relics', mock: 'relics.json', normalize: normalizeRelics }),
    sources: () => loadOne({ label: '来源分类', path: '/api/data/sources', mock: 'sources.json', normalize: normalizeSources }),
    mastery: () => loadOne({ label: '段位表', path: '/api/data/mastery', mock: 'mastery.json', normalize: normalizeMastery }),
    fissures: () => loadOne({
      label: '当前裂缝',
      // lead 约定：前端统一用 envelope=1，拿 { fissures, stale, source, fetchedAt }
      path: '/api/fissures?envelope=1',
      mock: 'fissures.json', allowMockFallback: mockOnly,
      normalize: normalizeFissures,
      meta: (payload) => (isObj(payload) && !Array.isArray(payload)
        ? { baro:payload.baro, resurgence:payload.resurgence, stale: Boolean(payload.stale), source: payload.source ?? null, fetchedAt: payload.fetchedAt ?? null }
        : null),
      transform: (list) => rebaseMockFissures(list, Date.now()),
    }),
    /**
     * 仅由手动刷新触发。
     * auto 模式下**不做 mock 降级**：真账号拿不到就空态，避免示例数据冒充本人数据。
     */
    profile: ({ force = false, accountId = '', platform = 'pc' } = {}) => {
      const qs = new URLSearchParams();
      if (force) qs.set('force', '1');
      if (accountId) qs.set('accountId', accountId);
      if (platform) qs.set('platform', platform);
      return loadOne({
        label: '账号 profile',
        path: `/api/profile?${qs.toString()}`,
        mock: 'profile.json',
        normalize: normalizeProfile,
        allowMockFallback: mockOnly,
      });
    },
    /**
     * M1 只读内存库存。默认 501 ⇒ 不做 mock 降级（没有 mock 就没有 mock），
     * 直接把错误交给界面提示"未启用"。
     */
    async memoryInventory() {
      try {
        const { data } = await fetchJson('/api/inventory');
        return { ok: true, data, error: null };
      } catch (err) {
        return { ok: false, data: null, error: String(err?.message || err) };
      }
    },
    /**
     * 触发一次只读内存采集（游戏需运行中）。服务端拉起 docscan，约 30-90 秒；
     * 成功后返回的就是最新库存（前端无需再请求 /api/inventory）。
     * fetch 不设超时（默认超时 8s 会掐死长采集）。
     */
    async captureInventory() {
      try {
        const res = await fetch('/api/inventory/capture', { method: 'POST', headers: { accept: 'application/json' }, cache: 'no-store' });
        const data = await res.json().catch(() => null);
        if (!res.ok || !data || data.ok === false) {
          const err = data?.error || {};
          return { ok: false, data: null, error: `${err.code || `HTTP_${res.status}`}${err.message ? '：' + err.message : ''}` };
        }
        return { ok: true, data, error: null };
      } catch (err) {
        return { ok: false, data: null, error: String(err?.message || err) };
      }
    },
    /** 只读拉取 EE.log 摘要（契约 §2，失败即空） */
    async eelogSummary() {
      try {
        const { data } = await fetchJson('/api/eelog/summary');
        return { ok: true, data, error: null };
      } catch (err) {
        return { ok: false, data: null, error: String(err?.message || err) };
      }
    },
  };
}

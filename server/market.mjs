// warframe.market v2 只读匿名查价。
// 端点（已实测 200）：GET https://api.warframe.market/v2/orders/item/<url_name>
//   Header: Platform: pc / Language: en / Accept: application/json
// 纪律：3 rps 令牌桶；10 分钟缓存；429 退避；只读、不登录；**不保留任何卖家身份字段**。

import { TokenBucket } from './cache.mjs';

export const MARKET_BASE = 'https://api.warframe.market/v2';
export const MARKET_TTL_MS = 10 * 60 * 1000;
/** 令牌桶：3 rps */
export const MARKET_RPS = 3;
/** 429 默认退避 60s，指数增长到 10 分钟 */
export const MARKET_BACKOFF_MS = 60 * 1000;
export const MARKET_BACKOFF_MAX_MS = 10 * 60 * 1000;

/** url_name 只允许字母数字下划线（防止把路径拼坏 / SSRF）。 */
export const ITEM_URL_NAME_RE = /^[a-z0-9_]{2,80}$/i;

export function normalizeItemName(input) {
  if (typeof input !== 'string') return null;
  const v = input.trim().toLowerCase();
  return ITEM_URL_NAME_RE.test(v) ? v : null;
}

export function buildOrdersUrl(item) {
  return `${MARKET_BASE}/orders/item/${encodeURIComponent(item)}`;
}

function positiveInteger(value) {
  if (typeof value === 'string' && /^\d+$/.test(value)) value = Number(value);
  return Number.isSafeInteger(value) && value > 0 ? value : null;
}

function median(sorted) {
  if (!sorted.length) return null;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

/**
 * 汇总订单 → 契约 §2 的 { item, minSell, median, count, updatedAt }（+ 少量附加字段）。
 * 纯函数：只取 price / quantity / status / platform，**绝不读取 user.id / ingameName 等身份字段**。
 * @param {any} ordersPayload warframe.market 返回的 { data: [...] }（或直接数组）
 * @param {{item:string, platform?:string, updatedAt?:string|number}} opts
 */
export function summarizeOrders(ordersPayload, { item, platform = 'pc', updatedAt = Date.now() } = {}) {
  const orders = Array.isArray(ordersPayload)
    ? ordersPayload
    : Array.isArray(ordersPayload?.data)
      ? ordersPayload.data
      : [];
  const wanted = String(platform || 'pc').toLowerCase();

  const sells = [];
  const online = [];
  let quantity = 0;
  let maxBuyOnline = null;
  let buyOnlineCount = 0;
  for (const order of orders) {
    if (!order || typeof order !== 'object') continue;
    const type = typeof order.type === 'string' ? order.type.toLowerCase() : null;
    if (type !== 'sell' && type !== 'buy') continue;
    if (order.visible !== undefined && order.visible !== true) continue;
    if (typeof order.user?.platform !== 'string' || order.user.platform.toLowerCase() !== wanted) continue;
    const platinum = positiveInteger(order.platinum);
    const qty = order.quantity === undefined ? 1 : positiveInteger(order.quantity);
    if (!platinum || !qty) continue;
    const status = typeof order.user.status === 'string' ? order.user.status.toLowerCase() : '';
    const isOnline = status === 'ingame' || status === 'online';
    if (type === 'buy') {
      if (isOnline) {
        buyOnlineCount++;
        maxBuyOnline = Math.max(maxBuyOnline ?? 0, platinum);
      }
      continue;
    }
    sells.push(platinum);
    quantity += qty;
    if (isOnline) online.push(platinum);
  }

  sells.sort((a, b) => a - b);
  online.sort((a, b) => a - b);
  const low = online.slice(0, 5);

  return {
    item,
    minSell: sells.length ? sells[0] : null,
    median: median(sells),
    count: sells.length,
    updatedAt: typeof updatedAt === 'number' ? new Date(updatedAt).toISOString() : updatedAt,
    // 附加：只看在线/游戏内卖家的价格，前端可以先用它做「现在能买到」的估价
    minSellOnline: online.length ? online[0] : null,
    medianOnline: median(online),
    onlineCount: online.length,
    avgLowSellOnline: low.length ? low.reduce((sum, price) => sum + price, 0) / low.length : null,
    maxBuyOnline,
    buyOnlineCount,
    quantity,
    platform: wanted,
  };
}

/**
 * @param {{fetchJson:Function, cache:import('./cache.mjs').TtlCache, logger?:any,
 *          now?:()=>number, platform?:string}} deps
 */
export function createMarketService({ fetchJson, cache, logger = console, now = () => Date.now(), platform = 'pc' }) {
  const bucket = new TokenBucket({ capacity: MARKET_RPS, refillPerSec: MARKET_RPS, now });
  const inFlight = new Map();
  const starts = [];

  // 令牌桶允许突发；再按实际发出时间限制任意连续一秒内的请求数。
  function slots(time) {
    while (starts.length && starts[0] <= time - 1000) starts.shift();
    return MARKET_RPS - starts.length;
  }
  const state = { blockedUntil: null, backoffMs: MARKET_BACKOFF_MS, lastStatus: null, lastError: null, requests: 0, rateLimited: 0 };

  function status(nowMs = now()) {
    return {
      blockedUntil: state.blockedUntil && state.blockedUntil > nowMs ? new Date(state.blockedUntil).toISOString() : null,
      tokensAvailable: MARKET_RPS - starts.filter(time => time > nowMs - 1000).length,
      lastStatus: state.lastStatus,
      lastError: state.lastError,
      requests: state.requests,
      rateLimited: state.rateLimited,
      cachedItems: cache.size,
    };
  }

  function degraded(item, cached, warning) {
    if (cached) {
      return { ...cached.value, stale: true, source: 'cache-stale', warning };
    }
    return {
      ...summarizeOrders([], { item, platform, updatedAt: null }),
      stale: true,
      source: 'empty',
      warning,
    };
  }

  /**
   * @param {string} rawItem url_name
   * @returns {Promise<{status:number, body:any, headers?:Record<string,string>}>}
   */
  async function price(rawItem) {
    const item = normalizeItemName(rawItem);
    if (!item) {
      return {
        status: 400,
        body: {
          error: {
            code: 'ITEM_REQUIRED',
            message: '需要 ?item=<warframe.market 的 url_name>（小写字母/数字/下划线，例如 nikana_prime_set）',
          },
        },
      };
    }

    const nowMs = now();
    const cached = cache.read(item, nowMs);
    if (cached && cached.fresh) {
      return { status: 200, body: { ...cached.value, stale: false, source: 'cache' }, headers: { 'x-tl-stale': '0', 'x-tl-source': 'cache' } };
    }

    if (inFlight.has(item)) return inFlight.get(item);
    const pending = refresh(item, cached).finally(() => inFlight.delete(item));
    inFlight.set(item, pending);
    return pending;
  }

  async function refresh(item, cached, remaining = 1500) {
    const nowMs = now();
    // 排队醒来时也要重新检查退避和限速。
    // 429 退避期
    if (state.blockedUntil && nowMs < state.blockedUntil) {
      const waitSec = Math.ceil((state.blockedUntil - nowMs) / 1000);
      return {
        status: 200,
        headers: { 'x-tl-stale': '1', 'retry-after': String(waitSec) },
        body: degraded(item, cached, {
          code: 'MARKET_RATE_LIMITED',
          message: `warframe.market 之前返回 429，退避中（约 ${waitSec} 秒），返回${cached ? '缓存' : '空'}数据`,
        }),
      };
    }

    // 本地令牌桶：最多等 1.5 秒，等不到就降级（不让请求堆积）
    const waitMs = slots(nowMs) ? bucket.take() : starts[0] + 1000 - nowMs;
    if (waitMs > 0) {
      if (waitMs > remaining) {
        return {
          status: 200,
          headers: { 'x-tl-stale': '1' },
          body: degraded(item, cached, {
            code: 'MARKET_LOCAL_RATE_LIMIT',
            message: `本地限速（${MARKET_RPS} rps）排队已满，返回${cached ? '缓存' : '空'}数据`,
          }),
        };
      }
      await new Promise((resolve) => setTimeout(resolve, waitMs));
      return refresh(item, cached, remaining - waitMs);
    }
    starts.push(nowMs);

    const result = await fetchJson(buildOrdersUrl(item), {
      timeoutMs: 20_000,
      headers: { platform, language: 'en', accept: 'application/json' },
    });
    state.requests += 1;
    state.lastStatus = result.status;
    state.lastError = result.error;

    if (result.status === 429) {
      state.rateLimited += 1;
      const retryAfter = Number(result.headers?.get?.('retry-after'));
      const delay = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : state.backoffMs;
      const receivedAt = now();
      state.blockedUntil = Math.max(state.blockedUntil ?? 0, receivedAt + delay);
      const wait = state.blockedUntil - receivedAt;
      state.backoffMs = Math.min(MARKET_BACKOFF_MAX_MS, state.backoffMs * 2);
      logger.warn?.(`[market] 429 限流，退避 ${Math.round(wait / 1000)}s（${item}）`);
      return {
        status: 200,
        headers: { 'x-tl-stale': '1', 'retry-after': String(Math.ceil(wait / 1000)) },
        body: degraded(item, cached, {
          code: 'MARKET_RATE_LIMITED',
          message: `warframe.market 返回 429，已退避 ${Math.ceil(wait / 1000)} 秒，返回${cached ? '缓存' : '空'}数据`,
        }),
      };
    }

    if (!result.ok || !result.json) {
      logger.warn?.(`[market] 上游失败 status=${result.status} error=${result.error?.code || '-'}（${item}）`);
      return {
        status: 200,
        headers: { 'x-tl-stale': '1' },
        body: degraded(item, cached, {
          code: 'MARKET_UPSTREAM_FAILED',
          message: `warframe.market 暂时不可用（${result.error?.message || `HTTP ${result.status}`}），返回${cached ? '缓存' : '空'}数据`,
        }),
      };
    }

    // 已在途的成功响应不能清除其他请求触发的退避。
    if (state.blockedUntil === null || nowMs >= state.blockedUntil) {
      state.backoffMs = MARKET_BACKOFF_MS;
      state.blockedUntil = null;
    }
    const summary = summarizeOrders(result.json, { item, platform, updatedAt: now() });
    cache.set(item, summary, now(), MARKET_TTL_MS);
    return { status: 200, body: { ...summary, stale: false, source: 'upstream' }, headers: { 'x-tl-stale': '0', 'x-tl-source': 'upstream' } };
  }

  return { price, status, state, bucket };
}

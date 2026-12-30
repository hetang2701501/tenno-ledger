// 带 TTL 的内存缓存 + stale 标记。
// 纯内存，不落盘；任何上游挂掉时都能靠它降级（返回旧值 + stale:true）。

/**
 * @typedef {{value:any, cachedAt:number, expiresAt:number, hits:number}} CacheEntry
 */

export class TtlCache {
  /**
   * @param {{name?:string, ttlMs?:number, maxEntries?:number}} [opts]
   */
  constructor({ name = 'cache', ttlMs = 60_000, maxEntries = 500 } = {}) {
    this.name = name;
    this.ttlMs = ttlMs;
    this.maxEntries = maxEntries;
    /** @type {Map<string, CacheEntry>} */
    this.entries = new Map();
  }

  /**
   * 写入一条缓存。
   * @param {string} key
   * @param {any} value
   * @param {number} [now]
   * @param {number} [ttlMs] 覆盖默认 TTL
   */
  set(key, value, now = Date.now(), ttlMs = this.ttlMs) {
    // Map 保持插入序：删掉再写即可把它移到队尾，配合下面的淘汰做 LRU。
    this.entries.delete(key);
    this.entries.set(key, { value, cachedAt: now, expiresAt: now + ttlMs, hits: 0 });
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next();
      if (oldest.done) break;
      this.entries.delete(oldest.value);
    }
    return value;
  }

  /**
   * 读取一条缓存，**不论是否过期**都返回，由调用方决定用不用（降级需要旧值）。
   * @param {string} key
   * @param {number} [now]
   * @returns {{value:any, cachedAt:number, expiresAt:number, ageMs:number, fresh:boolean}|null}
   */
  read(key, now = Date.now()) {
    const entry = this.entries.get(key);
    if (!entry) return null;
    entry.hits += 1;
    return {
      value: entry.value,
      cachedAt: entry.cachedAt,
      expiresAt: entry.expiresAt,
      ageMs: Math.max(0, now - entry.cachedAt),
      fresh: now < entry.expiresAt,
    };
  }

  /** 只要值（不论新鲜度）。 */
  peek(key) {
    const entry = this.entries.get(key);
    return entry ? entry.value : null;
  }

  /** 只要「上次成功的时间」，没有则 null。 */
  cachedAt(key) {
    const entry = this.entries.get(key);
    return entry ? entry.cachedAt : null;
  }

  has(key) {
    return this.entries.has(key);
  }

  delete(key) {
    return this.entries.delete(key);
  }

  clear() {
    this.entries.clear();
  }

  get size() {
    return this.entries.size;
  }

  /** 调试用：条目数与每条的年龄。 */
  stats(now = Date.now()) {
    const out = [];
    for (const [key, entry] of this.entries) {
      out.push({ key, ageMs: now - entry.cachedAt, fresh: now < entry.expiresAt, hits: entry.hits });
    }
    return { name: this.name, size: this.entries.size, ttlMs: this.ttlMs, entries: out };
  }
}

/**
 * 简单的令牌桶（market 用：3 rps）。
 * 纯逻辑、注入时间，方便单测。
 */
export class TokenBucket {
  /**
   * @param {{capacity?:number, refillPerSec?:number, now?:()=>number}} [opts]
   */
  constructor({ capacity = 3, refillPerSec = 3, now = () => Date.now() } = {}) {
    this.capacity = capacity;
    this.refillPerSec = refillPerSec;
    this.now = now;
    this.tokens = capacity;
    this.updatedAt = now();
  }

  _refill() {
    const t = this.now();
    const elapsedSec = Math.max(0, (t - this.updatedAt) / 1000);
    if (elapsedSec > 0) {
      this.tokens = Math.min(this.capacity, this.tokens + elapsedSec * this.refillPerSec);
      this.updatedAt = t;
    }
  }

  /** 现在能不能取到令牌（不消耗）。 */
  available() {
    this._refill();
    return this.tokens >= 1;
  }

  /** 取一个令牌；成功返回 0，失败返回还需要等多少毫秒。 */
  take() {
    this._refill();
    if (this.tokens >= 1) {
      this.tokens -= 1;
      return 0;
    }
    return Math.ceil(((1 - this.tokens) / this.refillPerSec) * 1000);
  }

  /** 需要等多久才能取到令牌（毫秒），不消耗。 */
  waitMs() {
    this._refill();
    if (this.tokens >= 1) return 0;
    return Math.ceil(((1 - this.tokens) / this.refillPerSec) * 1000);
  }
}

/** ISO 字符串（缓存时间戳统一用它，前端好显示）。 */
export function isoOrNull(ms) {
  return Number.isFinite(ms) && ms > 0 ? new Date(ms).toISOString() : null;
}

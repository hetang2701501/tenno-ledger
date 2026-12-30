// 采集即脱敏：丢掉账号 ID / 昵称 / 邮箱 / 白金余额等身份字段。
// server 只做转发+缓存，但仍然再过一遍筛子，防止 collector 未来把身份字段写进摘要。

const IDENTITY_KEY_RE =
  /^(account_?id|player_?id|user_?id|profile_?id|nick_?name|display_?name|in-?game_?name|ingamename|email|e-?mail|mail|steam_?id|plat_?balance|platinum_?balance|balance|platinum|player|account|user)$/i;

/** 单个对象：删掉身份字段，其余原样保留。纯函数。 */
export function scrubIdentity(value) {
  if (Array.isArray(value)) return value.map(scrubIdentity);
  if (!value || typeof value !== 'object') return value;
  const out = {};
  for (const [key, val] of Object.entries(value)) {
    if (IDENTITY_KEY_RE.test(key)) continue;
    out[key] = val && typeof val === 'object' ? scrubIdentity(val) : val;
  }
  return out;
}

/** 时间归一化：数字（秒/毫秒）→ ISO 字符串，字符串原样保留。纯函数。 */
export function normalizeTimestamp(value) {
  if (value == null) return null;
  if (typeof value === 'string') return value;
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) return null;
  const ms = num < 1e12 ? num * 1000 : num;
  return new Date(ms).toISOString();
}

/** 非负整数，否则返回 fallback。 */
export function toCount(value, fallback = 0) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(0, Math.floor(num));
}

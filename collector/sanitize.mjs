// 采集即脱敏 —— 唯一实现处（F1 日志与 M1 内存共用）。
//
// 设计原则：**白名单**而不是黑名单。
// 输出记录只允许出现下面 shape 里声明过的字段；任何其它字段一律丢弃，
// 之后再用 assertClean() 做一次"如果真有身份字段漏出来就拒绝落盘"的兜底。

/** 物品路径（uniqueName）唯一允许的形状 */
export const ITEM_PATH_RE = /^\/Lotus\/[A-Za-z0-9_\-./]{1,200}$/;

/** 字段名黑名单（兜底用；正常情况下白名单已经把这些字段挡掉了） */
const IDENTITY_KEY_RE =
  /^(?:account_?id|player_?id|member_?account_?id|user_?id|profile_?id|display_?name|player_?name|nick_?name|nickname|email|e_?mail|mail|plat(?:inum)?(?:_?balance)?|balance|credits_?balance|ducats?_?balance|ip|ip_?address|host_?name|user_?name|windows_?user_?name|steam_?id|avatar_?name|partner(?:_?name)?|session_?id)$/i;

/** 值形状黑名单（兜底用） */
const IDENTITY_VALUE_RES = [
  { id: 'account-id-24hex', re: /\b[0-9a-f]{24}\b/i },
  // IPv4：前后不能紧跟数字或点，避免把 build 号（2026.12.16.14.24）误判成 IP
  { id: 'ipv4', re: /(?<![\d.])(?:\d{1,3}\.){3}\d{1,3}(?![\d.])/ },
  { id: 'email', re: /[^\s@]+@[^\s@]+\.[^\s@]+/ },
];

export function isItemPath(v) {
  if (typeof v !== 'string' || !ITEM_PATH_RE.test(v)) return false;
  // 不允许空段 / "." / ".." 段，也不允许结尾是点的文件名（避免路径穿越与歧义）
  const segments = v.split('/');
  segments.shift(); // 开头的斜杠会产生一个空段，不算
  return !segments.some((seg) => seg === '' || seg === '.' || seg === '..' || seg.endsWith('.'));
}

/** 只接受合法物品路径，其它一律 null（而不是"清洗后保留"） */
export function sanitizeItem(v) {
  if (typeof v !== 'string') return null;
  const t = v.trim();
  return isItemPath(t) ? t : null;
}

export function toInt(v, { min = 0, max = Number.MAX_SAFE_INTEGER } = {}) {
  const n = typeof v === 'number' ? v : Number.parseInt(String(v ?? ''), 10);
  if (!Number.isFinite(n) || !Number.isInteger(n)) return null;
  if (n < min || n > max) return null;
  return n;
}

export function toIso(v) {
  if (typeof v !== 'string' || v.length === 0) return null;
  const t = Date.parse(v);
  if (!Number.isFinite(t)) return null;
  return new Date(t).toISOString();
}

export function toStr(v, max = 120) {
  if (typeof v !== 'string') return null;
  const s = v.trim();
  if (s.length === 0 || s.length > max) return null;
  return s;
}

/** 只保留 shape 里列出的键，其余丢弃；validator 返回 null 表示该字段不写入 */
export function pick(obj, shape) {
  const out = {};
  for (const [key, validate] of Object.entries(shape)) {
    const v = validate(obj?.[key]);
    if (v !== null && v !== undefined) out[key] = v;
  }
  return out;
}

/** 记录形状（F1 / M1 共用），新增字段必须先在这里登记 */
export const ITEM_SHAPE = {
  item: sanitizeItem,
  count: (v) => toInt(v, { min: 0, max: 1_000_000_000 }),
};

export const RECORD_SHAPE = {
  item: sanitizeItem,
  count: (v) => toInt(v, { min: 0, max: 1_000_000_000 }),
  amount: (v) => toInt(v, { min: 0, max: 1_000_000_000_000 }),
  at: toIso,
  elapsed: (v) => {
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? Math.round(n * 1000) / 1000 : null;
  },
  session: (v) => toIso(v),
  source: (v) => toStr(v, 40),
  confidence: (v) => toStr(v, 40),
  note: (v) => toStr(v, 80),
};

export const TRADE_SHAPE = {
  at: toIso,
  elapsed: RECORD_SHAPE.elapsed,
  session: toIso,
  confidence: (v) => toStr(v, 40),
  note: (v) => toStr(v, 80),
  items: (v) => {
    if (!Array.isArray(v)) return [];
    return v.slice(0, 64).map((it) => pick(it, ITEM_SHAPE));
  },
};

export const INVENTORY_ITEM_SHAPE = {
  uniqueName: sanitizeItem,
  count: (v) => toInt(v, { min: 0, max: 1_000_000_000 }),
  xp: (v) => toInt(v, { min: 0, max: 1_000_000_000_000 }),
};

export const INVENTORY_FOUNDRY_SHAPE = {
  uniqueName: sanitizeItem,
  remainingSec: (v) => toInt(v, { min: 0, max: 31_536_000 }),
};

/**
 * 兜底断言：深扫对象，发现身份字段名或身份形状的值就抛错。
 * 调用方（写盘前）必须调用它；抛错就**不写盘**。
 */
export function assertClean(value, path = '$') {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') {
    for (const { id, re } of IDENTITY_VALUE_RES) {
      if (re.test(value)) {
        throw new Error(`脱敏断言失败：${path} 的值疑似身份信息（${id}）`);
      }
    }
    return value;
  }
  if (typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    value.forEach((v, i) => assertClean(v, `${path}[${i}]`));
    return value;
  }
  for (const [k, v] of Object.entries(value)) {
    if (IDENTITY_KEY_RE.test(k)) {
      throw new Error(`脱敏断言失败：${path}.${k} 是身份字段`);
    }
    assertClean(v, `${path}.${k}`);
  }
  return value;
}

/** 给人看的日志用：把疑似身份内容替换掉（仅用于控制台输出，不用于落盘数据） */
export function redactText(s) {
  let out = String(s ?? '');
  for (const { re } of IDENTITY_VALUE_RES) out = out.replace(new RegExp(re.source, 'g'), '[redacted]');
  return out;
}

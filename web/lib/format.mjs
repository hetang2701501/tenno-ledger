// 纯格式化工具：不碰 DOM、不碰存储。所有输出都经过 esc()，上游数据一律当不可信文本处理。

const ESC_MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

/** HTML 转义（上游 API / localStorage 内容都可能带尖括号） */
export function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ESC_MAP[ch]);
}

/** 千分位整数 */
export function fmtNum(n) {
  if (!Number.isFinite(n)) return '—';
  return Math.round(n).toLocaleString('en-US');
}

/** 百分比显示。**入参已经是百分数**（0–100）：model 会按数据源统一换算（见 model.scalePercent）。 */
export function fmtPct(percent, digits = 1) {
  const p = Number(percent);
  if (!Number.isFinite(p) || p <= 0) return '0%';
  return `${p.toFixed(digits)}%`;
}

/** uniqueName 兜底显示名：取最后一段路径 */
export function tailName(uniqueName) {
  const s = String(uniqueName ?? '');
  const parts = s.split('/').filter(Boolean);
  return parts.length ? parts[parts.length - 1] : s || '未知物品';
}

export function num(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

export function clamp(v, lo, hi) {
  return Math.min(hi, Math.max(lo, v));
}

function toDate(value) {
  if (!value) return null;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** 本地时间 'MM-DD HH:mm' */
export function fmtClock(value) {
  const d = toDate(value);
  if (!d) return '—';
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** 相对时间：'3 分钟前' / '2 小时前' / '12 天前' */
export function fmtAgo(value, now = Date.now()) {
  const d = toDate(value);
  if (!d) return '—';
  const diff = Math.round((now - d.getTime()) / 1000);
  if (diff < 0) return fmtIn(value, now);
  if (diff < 60) return '刚刚';
  if (diff < 3600) return `${Math.floor(diff / 60)} 分钟前`;
  if (diff < 86400) return `${Math.floor(diff / 3600)} 小时前`;
  return `${Math.floor(diff / 86400)} 天前`;
}

/** 倒计时：'还剩 1 小时 5 分' */
export function fmtIn(value, now = Date.now()) {
  const d = toDate(value);
  if (!d) return '—';
  const diff = Math.round((d.getTime() - now) / 1000);
  if (diff <= 0) return '已结束';
  return `还剩 ${fmtDuration(diff)}`;
}

/** 秒 → '1 小时 5 分' */
export function fmtDuration(sec) {
  const s = Math.max(0, Math.round(num(sec)));
  if (s < 60) return `${s} 秒`;
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (h === 0) return `${m} 分`;
  if (h >= 24) {
    const d = Math.floor(h / 24);
    const rh = h % 24;
    return rh ? `${d} 天 ${rh} 小时` : `${d} 天`;
  }
  return m ? `${h} 小时 ${m} 分` : `${h} 小时`;
}

/** 秒 → 小时（用于 equipTime） */
export function fmtHours(sec) {
  const h = num(sec) / 3600;
  if (!Number.isFinite(h) || h <= 0) return '—';
  return `${h >= 100 ? Math.round(h).toLocaleString('en-US') : h.toFixed(1)} 小时`;
}

/** 段位显示：MR8 / MR0 */
export function fmtRank(rank) {
  return Number.isFinite(Number(rank)) ? `MR${Number(rank)}` : 'MR—';
}

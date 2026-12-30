// 小工具：HTML 文本清洗、稳定序列化、哈希。零依赖（只用 Node 内置模块）。
import { createHash } from 'node:crypto';

const ENTITIES = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

/** 解码常见 HTML 实体（含数字实体） */
export function decodeEntities(str) {
  if (!str || str.indexOf('&') === -1) return str;
  return str.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (all, body) => {
    if (body[0] === '#') {
      const code = body[1] === 'x' || body[1] === 'X'
        ? Number.parseInt(body.slice(2), 16)
        : Number.parseInt(body.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : all;
    }
    return ENTITIES[body.toLowerCase()] ?? all;
  });
}

/** 去掉标签、解码实体、压缩空白 */
export function stripTags(html) {
  if (!html) return '';
  return decodeEntities(String(html).replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
}

/** 规范化键名：去空白、统一大小写，用于跨源匹配 */
export function normKey(s) {
  return String(s ?? '').trim().replace(/\s+/g, ' ').toUpperCase();
}

/** relic 显示名归一（"Requiem Ii" 与 "Requiem II" 视为同一个） */
export function normRelicName(s) {
  return normKey(s).replace(/\s+RELIC$/, '').trim();
}

export function sha256(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

/** 稳定 JSON：对象键按字母序，输出可复现（同一份输入 ⇒ 同一份字节） */
export function stableStringify(value, indent = 0) {
  return JSON.stringify(sortKeys(value), null, indent);
}

function sortKeys(value) {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === 'object') {
    const out = {};
    for (const k of Object.keys(value).sort()) out[k] = sortKeys(value[k]);
    return out;
  }
  return value;
}

/** 数组去重（按 keyFn） */
export function uniqueBy(arr, keyFn) {
  const seen = new Set();
  const out = [];
  for (const item of arr) {
    const k = keyFn(item);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(item);
  }
  return out;
}

export function round2(n) {
  return Math.round(Number(n) * 100) / 100;
}

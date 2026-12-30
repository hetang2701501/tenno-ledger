// EE.log 摘要对接层（F1）。
// collector 负责 tail %LOCALAPPDATA%\Warframe\EE.log 并把摘要写到
// collector/state/eelog-summary.json；本文件只负责读 + 归一化 + 脱敏。
// collector 未就绪 / 文件缺失 / JSON 损坏 ⇒ 返回契约规定的空结构（不报错、不 5xx）。

import path from 'node:path';
import { readJsonFile } from './fsjson.mjs';
import { normalizeTimestamp, scrubIdentity, toCount } from './scrub.mjs';

/** 按优先级尝试的摘要文件（相对 rootDir）。 */
export const EELOG_CANDIDATES = Object.freeze([
  path.join('collector', 'state', 'eelog-summary.json'),
  path.join('collector', 'eelog-summary.json'),
]);

function asArray(raw, key) {
  if (Array.isArray(raw)) return raw;
  if (raw && typeof raw === 'object' && Array.isArray(raw[key])) return raw[key];
  return [];
}

function normalizeFoundryEntry(entry) {
  if (!entry || typeof entry !== 'object') return null;
  const item = entry.item ?? entry.uniqueName ?? entry.name ?? entry.itemName;
  if (typeof item !== 'string' || !item) return null;
  return {
    item,
    count: toCount(entry.count ?? entry.quantity, 1),
    at: normalizeTimestamp(entry.at ?? entry.time ?? entry.timestamp ?? entry.date),
  };
}

function normalizeGenericEntry(entry) {
  if (!entry || typeof entry !== 'object') return null;
  const scrubbed = scrubIdentity(entry);
  return {
    ...scrubbed,
    at: normalizeTimestamp(entry.at ?? entry.time ?? entry.timestamp ?? entry.date),
  };
}

/**
 * 归一化为契约 §2 的 { since, foundry, trades, purchases }。纯函数。
 * @param {any} raw collector 写出的摘要（形状宽容）
 */
export function normalizeEeLogSummary(raw) {
  const foundry = asArray(raw, 'foundry').map(normalizeFoundryEntry).filter(Boolean);
  const trades = asArray(raw, 'trades').map(normalizeGenericEntry).filter(Boolean);
  const purchases = asArray(raw, 'purchases').map(normalizeGenericEntry).filter(Boolean);
  return {
    since: normalizeTimestamp(raw?.since ?? raw?.startedAt ?? raw?.firstSeenAt),
    foundry,
    trades,
    purchases,
  };
}

/** collector 未就绪时的空结构。纯函数。 */
export function emptyEeLogSummary({ warning = null } = {}) {
  const body = { since: null, foundry: [], trades: [], purchases: [], available: false, stale: true };
  if (warning) body.warning = warning;
  return body;
}

/**
 * @param {{rootDir:string, logger?:any}} deps
 */
export function createEeLogService({ rootDir, logger = console }) {
  const state = { lastReadAt: null, lastError: null, source: null };

  async function readSummaryFile() {
    for (const rel of EELOG_CANDIDATES) {
      const filePath = path.join(rootDir, rel);
      const parsed = await readJsonFile(filePath);
      if (parsed.ok) return { ok: true, data: parsed.data, path: filePath };
      if (parsed.missing) continue;
      logger.warn?.(`[eelog] ${rel} 读取/解析失败：${parsed.error?.message || parsed.error}`);
      return { ok: false, data: null, path: filePath, error: parsed.error };
    }
    return { ok: false, data: null, path: null, error: null };
  }

  async function available() {
    const r = await readSummaryFile();
    return r.ok;
  }

  async function summary() {
    const r = await readSummaryFile();
    state.lastReadAt = Date.now();
    if (!r.ok) {
      state.lastError = r.error ? { code: 'EELOG_BROKEN', message: r.error.message } : { code: 'EELOG_MISSING', message: 'collector 尚未产出 eelog-summary.json' };
      state.source = null;
      return {
        status: 200,
        body: emptyEeLogSummary({
          warning: {
            code: state.lastError.code,
            message: r.error
              ? 'EE.log 摘要文件损坏，已降级为空数据'
              : 'EE.log 采集器尚未产出摘要（collector 未就绪或未运行），返回空数据',
          },
        }),
      };
    }
    const normalized = normalizeEeLogSummary(r.data);
    state.lastError = null;
    state.source = path.relative(rootDir, r.path);
    return {
      status: 200,
      body: { ...normalized, available: true, stale: false, source: state.source },
    };
  }

  return { summary, available, state };
}

// EE.log 解析器：纯函数 + 可序列化状态，不做任何 I/O。
// 增量喂行（feed），随时 snapshot()；tail 断点续跑用 export()/restore()。

import { LINE_RE, NEAR_LINE_RE, PATH_TOKEN_RE, RULES } from './eelog-patterns.mjs';
import { pick, RECORD_SHAPE, TRADE_SHAPE, sanitizeItem, toInt } from './sanitize.mjs';

const MONTHS = {
  Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5,
  Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11,
};

export const DEFAULT_LIMITS = {
  /** 每类记录最多保留多少条（超出丢最旧的） */
  perKind: 2000,
  /** PopulateInfo 与 PurchaseCelebration 的最大配对间隔（秒） */
  purchaseWindowSec: 180,
  /** 铸造厂窗口"开着"的有效时长（秒），超时自动关闭 */
  foundryWindowSec: 900,
};

/** "Thu Dec 17 10:54:34 2026" → epoch ms（按 UTC 解释） */
export function parseUtcStamp(s) {
  const m = /^([A-Za-z]{3}) ([A-Za-z]{3}) (\d{1,2}) (\d{2}):(\d{2}):(\d{2}) (\d{4})$/.exec(String(s ?? '').trim());
  if (!m) return null;
  const mon = MONTHS[m[2]];
  if (mon === undefined) return null;
  return Date.UTC(Number(m[7]), mon, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6]));
}

export function createParser(options = {}) {
  const rules = options.rules ?? RULES;
  const limits = { ...DEFAULT_LIMITS, ...(options.limits ?? {}) };

  const records = { foundry: [], trades: [], purchases: [], credits: [], rewards: [] };
  const stats = {
    lines: 0,
    entries: 0,
    continuation: 0,
    unrecognized: 0,
    malformed: 0,
    matched: {},
    dropped: {},
  };
  const state = {
    sessionStartMs: null,
    sessionStart: null,
    build: null,
    pendingPurchase: null,
    foundryOpenAt: null,
    lastElapsed: 0,
  };

  function countDropped(id) {
    stats.dropped[id] = (stats.dropped[id] ?? 0) + 1;
  }

  function emit(kind, rec) {
    const list = records[kind];
    if (!list) return;
    list.push(rec);
    if (list.length > limits.perKind) {
      list.splice(0, list.length - limits.perKind);
      countDropped(`${kind}.overflow`);
    }
  }

  function stamp(elapsed) {
    return state.sessionStartMs === null
      ? null
      : new Date(state.sessionStartMs + Math.round(elapsed * 1000)).toISOString();
  }

  function baseRecord(elapsed, confidence) {
    return pick(
      {
        at: stamp(elapsed),
        elapsed,
        session: state.sessionStart,
        confidence,
      },
      RECORD_SHAPE,
    );
  }

  function apply(rule, m, elapsed, body) {
    switch (rule.kind) {
      case 'meta-session-start': {
        const ms = parseUtcStamp(m[1]);
        if (ms !== null) {
          state.sessionStartMs = ms;
          state.sessionStart = new Date(ms).toISOString();
        }
        return;
      }
      case 'meta-build':
        state.build = String(m[1]);
        return;
      case 'purchase-pending':
        state.pendingPurchase = { item: sanitizeItem(m[1]), elapsed };
        return;
      case 'purchase-confirm': {
        const pending = state.pendingPurchase;
        state.pendingPurchase = null;
        const within =
          pending !== null &&
          pending.item !== null &&
          elapsed - pending.elapsed >= 0 &&
          elapsed - pending.elapsed <= limits.purchaseWindowSec;
        const rec = baseRecord(elapsed, within ? 'verified-format' : 'verified-format');
        const shaped = pick(
          {
            item: within ? pending.item : null,
            count: 1,
            at: rec.at,
            elapsed: rec.elapsed,
            session: rec.session,
            confidence: 'verified-format',
            note: within ? null : 'item-unknown',
          },
          RECORD_SHAPE,
        );
        emit('purchases', shaped);
        if (!within) countDropped('purchase.unpaired');
        return;
      }
      case 'credits': {
        const amount = toInt(m[1], { min: 0, max: 1_000_000_000_000 });
        if (amount === null || amount === 0) {
          if (amount === 0) countDropped('credits.zero');
          return;
        }
        const rec = baseRecord(elapsed, 'verified-format');
        emit('credits', pick({ ...rec, amount, source: rule.id }, RECORD_SHAPE));
        return;
      }
      case 'foundry-open':
        state.foundryOpenAt = elapsed;
        return;
      case 'foundry-close':
        state.foundryOpenAt = null;
        return;
      case 'foundry-candidate': {
        const open = state.foundryOpenAt;
        if (open === null || elapsed - open > limits.foundryWindowSec || elapsed < open) {
          countDropped('foundry.outside-window');
          return;
        }
        const rec = baseRecord(elapsed, 'heuristic');
        emit('foundry', pick({ ...rec, item: sanitizeItem(m[1]), count: 1 }, RECORD_SHAPE));
        return;
      }
      case 'reward': {
        const count = toInt(m[2], { min: 0, max: 1_000_000_000 });
        const item = sanitizeItem(m[1]);
        if (item === null || count === null) {
          countDropped('reward.invalid');
          return;
        }
        const rec = baseRecord(elapsed, 'unverified-format');
        emit('rewards', pick({ ...rec, item, count }, RECORD_SHAPE));
        return;
      }
      case 'trade': {
        const paths = (body.match(PATH_TOKEN_RE) ?? []).map(sanitizeItem).filter((p) => p !== null);
        const rec = baseRecord(elapsed, 'unverified-format');
        emit(
          'trades',
          pick(
            {
              ...rec,
              items: paths.slice(0, 64).map((p) => ({ item: p, count: null })),
              note: 'partner-not-collected',
            },
            TRADE_SHAPE,
          ),
        );
        return;
      }
      case 'dialog-currency':
        // 默认关闭（见 eelog-patterns.mjs）；打开后也只是计数，不产出金额记录
        countDropped('dialog-currency.ignored');
        return;
      default:
        countDropped(`unknown-kind:${rule.kind}`);
    }
  }

  function feed(line) {
    const text = String(line ?? '').replace(/\r$/, '');
    stats.lines += 1;
    const m = LINE_RE.exec(text);
    if (!m) {
      if (NEAR_LINE_RE.test(text)) stats.malformed += 1;
      else stats.continuation += 1;
      return;
    }
    stats.entries += 1;
    const elapsed = Number(m[1]);
    state.lastElapsed = elapsed;
    const body = `${m[2]} [${m[3]}]: ${m[4]}`;
    let matched = false;
    for (const rule of rules) {
      if (rule.enabled === false) continue;
      const rm = rule.re.exec(body);
      if (!rm) continue;
      matched = true;
      stats.matched[rule.id] = (stats.matched[rule.id] ?? 0) + 1;
      apply(rule, rm, elapsed, body);
    }
    if (!matched) stats.unrecognized += 1;
  }

  function feedLines(lines) {
    for (const l of lines) feed(l);
  }

  /** 换会话（游戏重启、日志被重置）：保留已采集记录，清掉会话内状态 */
  function resetSession() {
    state.sessionStartMs = null;
    state.sessionStart = null;
    state.build = null;
    state.pendingPurchase = null;
    state.foundryOpenAt = null;
    state.lastElapsed = 0;
  }

  function exportAll() {
    return {
      records: JSON.parse(JSON.stringify(records)),
      stats: JSON.parse(JSON.stringify(stats)),
      state: { ...state },
    };
  }

  function restore(snapshot) {
    if (!snapshot || typeof snapshot !== 'object') return;
    for (const kind of Object.keys(records)) {
      if (Array.isArray(snapshot.records?.[kind])) {
        records[kind].length = 0;
        records[kind].push(...snapshot.records[kind]);
      }
    }
    if (snapshot.stats && typeof snapshot.stats === 'object') {
      for (const k of Object.keys(stats)) {
        if (k === 'matched' || k === 'dropped') {
          stats[k] = { ...(snapshot.stats[k] ?? {}) };
        } else if (Number.isFinite(snapshot.stats[k])) {
          stats[k] = snapshot.stats[k];
        }
      }
    }
    if (snapshot.state && typeof snapshot.state === 'object') {
      Object.assign(state, snapshot.state);
    }
  }

  return {
    feed,
    feedLines,
    resetSession,
    export: exportAll,
    restore,
    get records() {
      return records;
    },
    get stats() {
      return stats;
    },
    get state() {
      return state;
    },
    snapshot: exportAll,
  };
}

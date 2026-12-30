// 极简 HTTP 客户端：只包一层 fetch，**永不抛异常**。
// 上游失败一律变成 { ok:false, status, error }，由调用方决定降级策略。

export const DEFAULT_USER_AGENT = 'tenno-ledger/0.1 (local read-only proxy)';

/**
 * @typedef {{ok:boolean, status:number, json:any, text:string, headers:Headers|null,
 *            ms:number, error:{code:string,message:string}|null}} FetchResult
 */

function describeError(err) {
  const name = err?.name || 'Error';
  const message = err?.message || String(err);
  if (name === 'TimeoutError' || name === 'AbortError') return { code: 'TIMEOUT', message };
  if (name === 'TypeError' && /fetch failed/i.test(message)) return { code: 'NETWORK', message };
  return { code: name.toUpperCase(), message };
}

/**
 * 取 JSON。永不 throw。
 * @param {string} url
 * @param {{method?:string, headers?:Record<string,string>, timeoutMs?:number, accept?:string}} [opts]
 * @returns {Promise<FetchResult>}
 */
export async function fetchJson(url, opts = {}) {
  const { method = 'GET', headers = {}, timeoutMs = 15_000, accept = 'application/json' } = opts;
  const startedAt = Date.now();
  try {
    const res = await fetch(url, {
      method,
      headers: { 'user-agent': DEFAULT_USER_AGENT, accept, ...headers },
      signal: AbortSignal.timeout(timeoutMs),
      redirect: 'follow',
    });
    let text = '';
    try {
      text = await res.text();
    } catch {
      text = '';
    }
    let json = null;
    if (text) {
      try {
        json = JSON.parse(text);
      } catch {
        json = null;
      }
    }
    return {
      ok: res.ok,
      status: res.status,
      json,
      text,
      headers: res.headers,
      ms: Date.now() - startedAt,
      error: null,
    };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      json: null,
      text: '',
      headers: null,
      ms: Date.now() - startedAt,
      error: describeError(err),
    };
  }
}

/** 脱敏：账号 ID 只留头尾各 4 位，日志里不许出现完整 ID。 */
export function maskAccountId(id) {
  if (typeof id !== 'string' || !id) return null;
  if (id.length <= 8) return `${id[0]}***`;
  return `${id.slice(0, 4)}…${id.slice(-4)}`;
}

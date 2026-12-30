// 带本地缓存的 HTTP 拉取。零依赖（全局 fetch + node:fs）。
// 纪律：每个上游每轮最多请求一次；缓存默认 24h，重复运行不会重复打上游。
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { sha256 } from './text.mjs';

export const USER_AGENT = 'tenno-ledger-datagen/0.1 (+local snapshot builder; zero-dependency)';

export function defaultCacheDir() {
  return path.join(os.tmpdir(), 'tenno-ledger-cache');
}

function cachePaths(cacheDir, url) {
  const key = sha256(Buffer.from(url, 'utf8')).slice(0, 32);
  return {
    bin: path.join(cacheDir, `${key}.bin`),
    meta: path.join(cacheDir, `${key}.json`),
  };
}

async function download(url, { ua, timeoutMs }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      headers: { 'user-agent': ua, accept: '*/*' },
      redirect: 'follow',
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText} for ${url}`);
    const buf = Buffer.from(await res.arrayBuffer());
    return { buf, finalUrl: res.url || url, contentType: res.headers.get('content-type') ?? null };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 拉取一个 URL（带缓存 + 多镜像兜底）。
 * @returns {Promise<{buf:Buffer, url:string, finalUrl:string, fetchedAt:string, fromCache:boolean, sha256:string, bytes:number}>}
 */
export async function fetchCached(url, opts = {}) {
  const {
    cacheDir = defaultCacheDir(),
    maxAgeMs = 24 * 60 * 60 * 1000,
    ua = USER_AGENT,
    force = false,
    timeoutMs = 120000,
    mirrors = [],
    label = url,
  } = opts;

  fs.mkdirSync(cacheDir, { recursive: true });
  const { bin, meta } = cachePaths(cacheDir, url);

  if (!force && fs.existsSync(bin) && fs.existsSync(meta)) {
    try {
      const m = JSON.parse(fs.readFileSync(meta, 'utf8'));
      const age = Date.now() - Date.parse(m.fetchedAt);
      if (Number.isFinite(age) && age >= 0 && age < maxAgeMs) {
        const buf = fs.readFileSync(bin);
        return { buf, url, finalUrl: m.finalUrl ?? url, fetchedAt: m.fetchedAt, fromCache: true, sha256: sha256(buf), bytes: buf.length };
      }
    } catch {
      // 缓存损坏：忽略，重新拉
    }
  }

  const candidates = [url, ...mirrors];
  let lastErr = null;
  for (const candidate of candidates) {
    try {
      const { buf, finalUrl, contentType } = await download(candidate, { ua, timeoutMs });
      const fetchedAt = new Date().toISOString();
      fs.writeFileSync(bin, buf);
      fs.writeFileSync(meta, JSON.stringify({ url, finalUrl, contentType, fetchedAt, bytes: buf.length }, null, 2));
      return { buf, url, finalUrl, fetchedAt, fromCache: false, sha256: sha256(buf), bytes: buf.length };
    } catch (err) {
      lastErr = err;
      console.warn(`  ! ${label}: ${candidate} 失败（${err.message}）`);
    }
  }
  throw new Error(`${label}: 所有源都失败：${lastErr?.message ?? 'unknown'}`);
}

/** npm registry 镜像：官方 + npmmirror 兜底 */
export function npmTarballUrls(pkg, version) {
  const enc = pkg.startsWith('@') ? pkg.replace('/', '%2f') : pkg;
  const short = pkg.startsWith('@') ? pkg.split('/')[1] : pkg;
  return {
    primary: `https://registry.npmjs.org/${enc}/-/${short}-${version}.tgz`,
    mirrors: [
      `https://registry.npmmirror.com/${enc}/-/${short}-${version}.tgz`,
    ],
  };
}

/** 解析 npm 包的 latest 版本（仅在 --latest 时调用） */
export async function resolveLatestVersion(pkg) {
  const enc = pkg.startsWith('@') ? pkg.replace('/', '%2f') : pkg;
  const urls = [
    `https://registry.npmjs.org/${enc}/latest`,
    `https://registry.npmmirror.com/${enc}/latest`,
  ];
  let lastErr = null;
  for (const u of urls) {
    try {
      const res = await fetch(u, { headers: { 'user-agent': USER_AGENT } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      if (!json?.version) throw new Error('no version field');
      return json.version;
    } catch (err) {
      lastErr = err;
    }
  }
  throw new Error(`无法解析 ${pkg} 的最新版本：${lastErr?.message ?? 'unknown'}`);
}

/** 清理缓存目录（脚本结束默认清理，避免把大包留在磁盘上） */
export function cleanupCacheDir(cacheDir) {
  try {
    fs.rmSync(cacheDir, { recursive: true, force: true });
    return true;
  } catch {
    return false;
  }
}

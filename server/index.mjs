// Tenno Ledger 本地代理服务（零依赖，只用 Node 内置模块）。
//
//   node server/index.mjs        # http://127.0.0.1:8787
//
// 路由见 docs/ARCHITECTURE.md §2；降级原则：任何上游挂掉 ⇒ 缓存或空数据 + stale，绝不 5xx 崩前端。
// 静态托管 web/（SPA 兜底到 index.html），并把 /shared/* 映射到仓库的 shared/（前端要 import 公式）。

import http from 'node:http';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readFile, stat, readdir } from 'node:fs/promises';

import { TtlCache } from './cache.mjs';
import { fetchJson } from './http.mjs';
import { createDataStore, DATA_FILES, EMPTY_SHAPE } from './datastore.mjs';
import { createSettings, normalizeAccountId, normalizePlatform, PLATFORMS } from './settings.mjs';
import { createProfileService, PROFILE_TTL_MS } from './profile.mjs';
import { createWorldStateService, FISSURES_TTL_MS } from './worldstate.mjs';
import { createMarketService, MARKET_TTL_MS } from './market.mjs';
import { createEeLogService } from './eelog.mjs';
import { createInventoryService } from './inventory.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
export const SERVER_VERSION = '0.2.0';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
};

/** 只给本机开发用的 CORS（ui-dev 可能用别的端口起静态预览）。 */
const LOCAL_ORIGIN_RE = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i;

function sendJson(res, status, body, headers = {}) {
  const text = JSON.stringify(body ?? null);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(text),
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    ...headers,
  });
  res.end(text);
}

function sendError(res, status, code, message, headers = {}) {
  sendJson(res, status, { error: { code, message } }, headers);
}

async function readBody(req, maxBytes = 64 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBytes) throw Object.assign(new Error('请求体过大'), { code: 'BODY_TOO_LARGE' });
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  if (!text.trim()) return {};
  try {
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('请求体必须是 JSON 对象');
    }
    return parsed;
  } catch {
    throw Object.assign(new Error('请求体不是合法 JSON 对象'), { code: 'BODY_INVALID_JSON' });
  }
}

function truthyParam(value) {
  return value === '1' || value === 'true' || value === 'yes';
}

const PLACEHOLDER_HTML = `<!doctype html><meta charset="utf-8"><title>Tenno Ledger</title>
<body style="font-family:system-ui;max-width:42rem;margin:3rem auto;line-height:1.6">
<h1>Tenno Ledger 后端已就绪</h1>
<p>前端 <code>web/</code> 尚未生成或不可读（ui-dev 还在写）。后端接口可用：</p>
<ul>
  <li><a href="/api/health">/api/health</a></li>
  <li><a href="/api/fissures">/api/fissures</a></li>
  <li><a href="/api/routes">/api/routes</a></li>
</ul>
</body>`;

/**
 * @param {{rootDir?:string, env?:Record<string,string|undefined>, logger?:any}} [opts]
 */
export function createApp({ rootDir = ROOT, env = process.env, logger = console } = {}) {
  const startedAt = Date.now();
  const dataStore = createDataStore({ rootDir, logger });
  const settings = createSettings({ env, logger });

  const profileCache = new TtlCache({ name: 'profile', ttlMs: PROFILE_TTL_MS, maxEntries: 8 });
  const fissuresCache = new TtlCache({ name: 'fissures', ttlMs: FISSURES_TTL_MS, maxEntries: 4 });
  const marketCache = new TtlCache({ name: 'market', ttlMs: MARKET_TTL_MS, maxEntries: 500 });

  const profile = createProfileService({ settings, dataStore, fetchJson, cache: profileCache, logger, env });
  const worldstate = createWorldStateService({ dataStore, fetchJson, cache: fissuresCache, logger });
  const market = createMarketService({ fetchJson, cache: marketCache, logger, platform: settings.platform });
  const eelog = createEeLogService({ rootDir, logger });
  const inventory = createInventoryService({ rootDir, settings, logger, profile });

  // 账号 / 平台变了 ⇒ 旧缓存作废（否则会把上一个账号的数据当成当前账号）。
  settings.onChange((_state, changed) => {
    if (changed.includes('accountId') || changed.includes('platform')) profile.invalidate();
  });

  const webRoot = path.join(rootDir, 'web');
  const sharedRoot = path.join(rootDir, 'shared');

  async function handleHealth(req, res) {
    const data = await dataStore.status();
    const profileStatus = profile.status();
    const body = {
      ok: true,
      profile: {
        // —— 契约 §2 要求的两个字段 ——
        cachedAt: profileStatus.cachedAt,
        stale: profileStatus.stale,
        // —— 附加诊断信息 ——
        fresh: profileStatus.fresh,
        hasData: profileStatus.hasData,
        blockedUntil: profileStatus.blockedUntil,
        cooldownRemainingSec: profileStatus.cooldownRemainingSec,
        lastStatus: profileStatus.lastStatus,
        lastError: profileStatus.lastError,
        upstreamRequests: profileStatus.upstreamRequests,
        accountIdSet: profileStatus.accountIdSet,
        fixture: profileStatus.fixture,
        upstreamDisabled: profileStatus.upstreamDisabled,
        // 冷却 / 403 退避守卫：时间戳落盘在 server/.cache/profile-guard.json，跨重启保持
        guard: profileStatus.guard,
      },
      data: {
        // —— 契约 §2：版本号（manifest 没有就退回文件 mtime 毫秒）——
        items: data.versions.items,
        relics: data.versions.relics,
        sources: data.versions.sources,
        mastery: data.versions.mastery,
        // —— 附加 ——
        missing: data.missing,
        counts: data.counts,
        nodes: data.nodes,
        manifestVersion: data.manifestVersion,
      },
      features: {
        eelog: await eelog.available(),
        memory: settings.memoryReader,
        // collector 的 M1 状态原样透出（记录启用与否 / 降级原因，如「签名不可用」「游戏没跑」）
        memoryStatus: await inventory.m1Status(),
      },
      // —— 以下都是附加诊断 ——
      worldstate: worldstate.status(),
      market: market.status(),
      settings: settings.publicView(),
      uptimeSec: Math.round((Date.now() - startedAt) / 1000),
      version: SERVER_VERSION,
    };
    return sendJson(res, 200, body);
  }

  async function handleData(req, res, url, name) {
    const result = await dataStore.load(name);
    const headers = {};
    if (result.ok) {
      const version = await dataStore.version(name);
      if (version != null) headers['x-tl-version'] = String(version);
      headers['x-tl-stale'] = '0';
      return sendJson(res, 200, result.data, headers);
    }
    // 缺失 / 损坏：默认给同构空数据（前端不崩），响应头说明原因；
    // 需要严格语义时加 ?strict=1 拿 404 错误体。
    if (truthyParam(url.searchParams.get('strict'))) {
      return sendError(res, result.missing ? 404 : 503, result.error?.code || 'DATA_UNAVAILABLE', result.error?.message || '数据不可用');
    }
    headers['x-tl-stale'] = '1';
    headers['x-tl-missing'] = name;
    headers['x-tl-warning'] = result.error?.code || 'DATA_UNAVAILABLE';
    logger.warn?.(`[data] ${name}: ${result.error?.code} — 返回空数据`);
    return sendJson(res, 200, EMPTY_SHAPE[name] ?? null, headers);
  }

  async function handleApi(req, res, url) {
    const p = url.pathname.replace(/\/+$/, '') || '/';
    const method = req.method || 'GET';

    if (p === '/api/health') {
      if (method !== 'GET' && method !== 'HEAD') return sendError(res, 405, 'METHOD_NOT_ALLOWED', '只支持 GET');
      return handleHealth(req, res);
    }

    if (p === '/api/routes') {
      return sendJson(res, 200, {
        version: SERVER_VERSION,
        routes: [
          'GET /api/health',
          'GET /api/profile[?force=1]  （不带 force 绝不请求 DE：没取过数据返 400 PROFILE_NOT_FETCHED）',
          'GET /api/data/{items,relics,drops,sources,mastery,manifest,nodes}[?strict=1]',
          'GET /api/fissures[?envelope=1&includeExpired=1]',
          'GET /api/market/price?item=<url_name>',
          'GET /api/eelog/summary',
          'GET /api/inventory',
          'POST /api/ocr',
          'GET|POST /api/settings',
          'GET /shared/* （映射到仓库 shared/，前端 import 公式用）',
          'GET /* （静态 web/，SPA 兜底 index.html）',
        ],
      });
    }

    if (p === '/api/settings') {
      if (method === 'GET') return sendJson(res, 200, settings.publicView());
      if (method === 'POST') {
        let body;
        try {
          body = await readBody(req);
        } catch (err) {
          return sendError(res, 400, err.code || 'BODY_INVALID', err.message);
        }
        const result = settings.update(body);
        if (!result.ok) return sendError(res, 400, result.error.code, result.error.message);
        return sendJson(res, 200, { ok: true, changed: result.changed, ...settings.publicView() });
      }
      return sendError(res, 405, 'METHOD_NOT_ALLOWED', '只支持 GET / POST');
    }

    if (p === '/api/profile') {
      if (method !== 'GET') return sendError(res, 405, 'METHOD_NOT_ALLOWED', '只支持 GET');
      const force = truthyParam(url.searchParams.get('force'));
      // 前端把 accountId / platform 附在查询参数里（契约只写了 force，这里做兼容接收）：
      // 合法 ⇒ 写入内存设置（onChange 会自动失效 profile 缓存）；提供了但非法 ⇒ 明确 400，不静默忽略。
      const qAccount = url.searchParams.get('accountId');
      if (qAccount) {
        const id = normalizeAccountId(qAccount);
        if (!id) return sendError(res, 400, 'ACCOUNT_ID_INVALID', 'accountId 必须是 24 位十六进制（来自 warframe.com 的 gid / user_id）');
        settings.update({ accountId: id });
      }
      const qPlatform = url.searchParams.get('platform');
      if (qPlatform) {
        const plat = normalizePlatform(qPlatform);
        if (!plat) return sendError(res, 400, 'PLATFORM_INVALID', `platform 必须是 ${PLATFORMS.join(' / ')} 之一`);
        settings.update({ platform: plat });
      }
      const result = await profile.get({ force });
      return sendJson(res, result.status, result.body, result.headers || {});
    }

    if (p.startsWith('/api/data/')) {
      const name = p.slice('/api/data/'.length);
      if (!Object.prototype.hasOwnProperty.call(DATA_FILES, name)) {
        return sendError(res, 404, 'NOT_FOUND', `未知数据文件：${name}`);
      }
      return handleData(req, res, url, name);
    }

    if (p === '/api/fissures') {
      if (method !== 'GET') return sendError(res, 405, 'METHOD_NOT_ALLOWED', '只支持 GET');
      const result = await worldstate.fissures({
        envelope: truthyParam(url.searchParams.get('envelope')),
        includeExpired: truthyParam(url.searchParams.get('includeExpired')),
      });
      return sendJson(res, result.status, result.body, result.headers || {});
    }

    if (p === '/api/market/price') {
      if (method !== 'GET') return sendError(res, 405, 'METHOD_NOT_ALLOWED', '只支持 GET');
      const result = await market.price(url.searchParams.get('item'));
      return sendJson(res, result.status, result.body, result.headers || {});
    }

    if (p === '/api/eelog/summary') {
      if (method !== 'GET') return sendError(res, 405, 'METHOD_NOT_ALLOWED', '只支持 GET');
      const result = await eelog.summary();
      return sendJson(res, result.status, result.body);
    }

    if (p === '/api/aleca') {
      const { handleAleca } = await import('./aleca.mjs');
      const result = handleAleca();
      return sendJson(res, result.status, result.body);
    }

    if (p === '/api/ocr') {
      if (method !== 'POST') return sendError(res, 405, 'METHOD_NOT_ALLOWED', '请选择本地截图');
      const { handleOcr } = await import('./ocr.mjs');
      const result = await handleOcr(req);
      return sendJson(res, result.status, result.body);
    }

    if (p === '/api/inventory') {
      if (method !== 'GET') return sendError(res, 405, 'METHOD_NOT_ALLOWED', '只支持 GET');
      const result = await inventory.get();
      return sendJson(res, result.status, result.body);
    }

    if (p === '/api/inventory/capture') {
      // 手动触发一次只读内存采集（游戏需运行中）。耗时 30-90 秒，请求会保持等待。
      if (method !== 'POST') return sendError(res, 405, 'METHOD_NOT_ALLOWED', '只支持 POST');
      const result = await inventory.capture();
      return sendJson(res, result.status, result.body);
    }

    return sendError(res, 404, 'NOT_FOUND', `未知接口：${url.pathname}`);
  }

  /**
   * 资源版本号：取 web/ 下**所有** .mjs/.js/.css/.html 的最新 mtime（递归）。
   * 任一模块改动 ⇒ 版本变 ⇒ index.html 的 ?v= 变 ⇒ 入口重新拉取。
   * 之前只看 app.mjs + styles.css：改 views/*.mjs 或 lib/*.mjs 时版本不变，
   * 浏览器继续用缓存的入口，入口里裸路径 import 的子模块也跟着用缓存（"改了没效果"事故根因）。
   * 子模块的裸路径 import 由 index.html 的入口版本 + 下方的 import 重写保证一并刷新。
   */
  async function assetVersion() {
    let latest = 0;
    async function walk(dir, depth = 0) {
      if (depth > 4) return;
      let entries;
      try { entries = await readdir(dir, { withFileTypes: true }); } catch { return; }
      for (const e of entries) {
        if (e.name === 'icons' || e.name === 'mock' || e.name.startsWith('.')) continue;
        const p = path.join(dir, e.name);
        if (e.isDirectory()) await walk(p, depth + 1);
        else if (/\.(mjs|js|css|html)$/.test(e.name)) {
          try { latest = Math.max(latest, (await stat(p)).mtimeMs); } catch { /* ignore */ }
        }
      }
    }
    await walk(path.join(rootDir, 'web'));
    return latest ? Math.floor(latest / 1000).toString(36) : String(Date.now());
  }

  /** 给 ES module 的裸相对 import 注入版本号，确保子模块也随入口一起刷新（缓存穿透） */
  function stampImports(code, version) {
    return code.replace(/(from\s+['"]|import\s*\(\s*['"])(\.{1,2}\/[^'"?]+)(['"])/g, (m, pre, spec, post) => `${pre}${spec}?v=${version}${post}`);
  }

  async function serveFile(res, filePath, method, extraHeaders = {}) {
    const ext = path.extname(filePath).toLowerCase();
    let body = await readFile(filePath);
    // index.html：注入资源版本号（__TL_V__），让 CSS/JS 的 ?v= 随文件改动变化
    if (ext === '.html' && body.includes('__TL_V__')) {
      const v = await assetVersion();
      body = Buffer.from(body.toString('utf8').replace(/__TL_V__/g, v), 'utf8');
    }
    // ES module：给裸相对 import 也打上同一版本号，整条 import 链随任一文件改动一起刷新
    // （否则入口刷新了，子模块仍按旧 URL 命中缓存——"改了 views/*.mjs 页面没变"的根因）
    if ((ext === '.mjs' || ext === '.js') && filePath.startsWith(path.join(rootDir, 'web'))) {
      const v = await assetVersion();
      body = Buffer.from(stampImports(body.toString('utf8'), v), 'utf8');
    }
    res.writeHead(200, {
      'content-type': MIME[ext] || 'application/octet-stream',
      'content-length': body.length,
      'x-content-type-options': 'nosniff',
      // 本地服务不实现条件请求验证（If-None-Match 等），no-cache 会让部分浏览器
      // 在"不能验证"时继续用旧缓存（旧 CSS + 新 HTML = 图片铺满屏幕的事故）。
      // 一律 no-store：每次都拿最新。图片目录大（21MB）但本机回环带宽无碍。
      'cache-control': 'no-store',
      ...extraHeaders,
    });
    res.end(method === 'HEAD' ? undefined : body);
  }

  async function handleStatic(req, res, url) {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return sendError(res, 405, 'METHOD_NOT_ALLOWED', '静态资源只支持 GET / HEAD');
    }
    let rel;
    try {
      rel = decodeURIComponent(url.pathname);
    } catch {
      return sendError(res, 400, 'BAD_PATH', '路径不是合法 UTF-8');
    }
    const normalized = path.posix.normalize(rel);
    if (normalized.includes('\0')) return sendError(res, 400, 'BAD_PATH', '路径含非法字符');

    const isShared = normalized === '/shared' || normalized.startsWith('/shared/');
    const base = isShared ? sharedRoot : webRoot;
    const sub = isShared ? normalized.slice('/shared'.length) : normalized;
    const candidate = path.resolve(base, '.' + (sub || '/'));
    const safe = candidate === base || candidate.startsWith(base + path.sep);

    if (safe) {
      try {
        const st = await stat(candidate);
        if (st.isDirectory()) {
          await serveFile(res, path.join(candidate, 'index.html'), req.method);
          return;
        }
        await serveFile(res, candidate, req.method);
        return;
      } catch {
        /* 落到 SPA 兜底 */
      }
    }

    if (isShared) {
      return sendError(res, 404, 'NOT_FOUND', `shared 下没有 ${normalized}`);
    }

    // SPA 兜底：无扩展名的路径一律回 index.html；web/ 还没生成就回一个占位页（不 5xx）。
    if (!path.extname(normalized)) {
      try {
        await serveFile(res, path.join(webRoot, 'index.html'), req.method);
        return;
      } catch {
        const body = Buffer.from(PLACEHOLDER_HTML, 'utf8');
        res.writeHead(200, {
          'content-type': 'text/html; charset=utf-8',
          'content-length': body.length,
          'cache-control': 'no-store',
          'x-tl-placeholder': '1',
        });
        res.end(req.method === 'HEAD' ? undefined : body);
        return;
      }
    }

    return sendError(res, 404, 'NOT_FOUND', `没有这个文件：${normalized}`);
  }

  const server = http.createServer(async (req, res) => {
    const origin = req.headers.origin;
    if (typeof origin === 'string' && LOCAL_ORIGIN_RE.test(origin)) {
      res.setHeader('access-control-allow-origin', origin);
      res.setHeader('vary', 'origin');
      res.setHeader('access-control-allow-headers', 'content-type');
      res.setHeader('access-control-allow-methods', 'GET, POST, HEAD, OPTIONS');
    }
    try {
      if (req.method === 'OPTIONS') {
        res.writeHead(204);
        res.end();
        return;
      }
      const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
      if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
        await handleApi(req, res, url);
      } else {
        await handleStatic(req, res, url);
      }
    } catch (err) {
      // 这里只兜「路由本身写坏了」的意外错误；上游失败都已经在各自模块里降级了。
      logger.error?.(`[server] 未捕获错误：${err?.stack || err}`);
      if (!res.headersSent) sendError(res, 500, 'INTERNAL', '服务器内部错误');
      else res.end();
    }
  });

  return { server, settings, dataStore, profile, worldstate, market, eelog, inventory };
}

/**
 * 起服务 + 优雅退出（SIGINT / SIGTERM：停止接收新连接，最多等 3 秒后强关 socket）。
 */
export function start({
  port = Number(process.env.PORT || 8787),
  host = process.env.HOST || '127.0.0.1',
  env = process.env,
  logger = console,
} = {}) {
  const app = createApp({ env, logger });
  const sockets = new Set();
  app.server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  app.server.on('error', (err) => {
    if (err?.code === 'EADDRINUSE') {
      logger.error?.(`[server] 端口 ${port} 已被占用；换端口：$env:PORT=8790; node server/index.mjs`);
    } else {
      logger.error?.(`[server] 监听失败：${err?.message || err}`);
    }
    process.exitCode = 1;
  });
  app.server.listen(port, host, () => {
    const view = app.settings.publicView();
    const guardPath = app.profile.status().guard?.path ?? '(内存)';
    logger.info?.(`[server] Tenno Ledger v${SERVER_VERSION} 已启动：http://${host}:${port}`);
    logger.info?.(
      `[server] account id：${view.accountIdSet ? `已配置（${view.accountIdMasked}）` : '未配置'}；平台 ${view.platform}；` +
        'profile 只在 ?force=1（手动刷新）时才请求 DE 接口',
    );
    logger.info?.(`[server] profile 守卫文件：${guardPath}`);
    if (env.WF_PROFILE_GUARD_FILE) {
      logger.warn?.('[server] ⚠️ 正在使用非默认守卫文件（WF_PROFILE_GUARD_FILE）——这通常是测试/调试实例，不要当作生产实例验收');
    }
    logger.info?.('[server] Ctrl+C 退出。DE profile 接口不会自动轮询。');
  });

  let closing = false;
  const shutdown = (signal) => {
    if (closing) return;
    closing = true;
    logger.info?.(`[server] 收到 ${signal}，正在优雅退出…`);
    const timer = setTimeout(() => {
      for (const socket of sockets) socket.destroy();
      logger.warn?.('[server] 超时，已强制关闭连接');
      process.exit(0);
    }, 3000);
    timer.unref?.();
    app.server.close(() => {
      clearTimeout(timer);
      logger.info?.('[server] 已关闭');
      process.exit(0);
    });
    // keep-alive 连接不会自己结束，主动断开
    for (const socket of sockets) socket.end?.();
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));

  return app;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  start();
}

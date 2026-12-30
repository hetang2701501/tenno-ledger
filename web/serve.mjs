// 开发用静态服务器（零依赖）：让 web/ 在没有 server/ 的情况下也能跑通 mock 模式。
//   node web/serve.mjs [port]              默认 8788（避开 server 的 8787），以 /web/ 为前缀
//   node web/serve.mjs 8789 --root-mount   以 web/ 为站点根（模拟 server 的根托管）
// 特性：
//   - 只做静态文件；/api/* 一律 404 JSON ⇒ 前端 api 客户端自动降级到 web/mock
//   - 同时暴露 /shared/*（页面要 import ../shared/formulas.mjs）
//   - 只允许访问项目根目录内的文件（防目录穿越）
// 注意：这是**前端自测**用的，不是生产入口；生产入口是 server/index.mjs（proxy-dev 负责）。

import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const WEB_DIR = join(ROOT, 'web');
const ROOT_MOUNT = process.argv.includes('--root-mount');
const PORT = Number(process.argv.slice(2).find((a) => /^\d+$/.test(a)) || process.env.PORT || 8788);

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
};

function send(res, status, body, type = 'text/plain; charset=utf-8') {
  res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' });
  res.end(body);
}

function notFound(res, message = 'not found') {
  send(res, 404, JSON.stringify({ error: { code: 'NOT_FOUND', message } }), 'application/json; charset=utf-8');
}

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host || '127.0.0.1'}`);
    const pathname = decodeURIComponent(url.pathname);

    if (pathname.startsWith('/api/')) {
      notFound(res, 'dev 静态服务器不提供 /api；前端会自动降级到 web/mock');
      return;
    }

    let file;
    if (pathname.startsWith('/shared/')) {
      file = normalize(join(ROOT, pathname));
    } else if (ROOT_MOUNT) {
      const rel = pathname.startsWith('/web/') ? pathname.slice('/web'.length) : pathname;
      file = normalize(join(WEB_DIR, rel === '' || rel === '/' ? 'index.html' : rel));
    } else if (pathname.startsWith('/web/')) {
      file = normalize(join(ROOT, pathname));
    } else if (pathname === '/' || pathname === '/index.html') {
      res.writeHead(302, { location: '/web/index.html' });
      res.end();
      return;
    } else {
      notFound(res, '只暴露 /web/ 与 /shared/（加 --root-mount 可改为以 web/ 为根）');
      return;
    }

    if (file !== ROOT && !file.startsWith(ROOT + sep)) {
      send(res, 403, 'forbidden');
      return;
    }

    const info = await stat(file).catch(() => null);
    if (!info || !info.isFile()) {
      notFound(res, `没有这个文件：${pathname}`);
      return;
    }

    const body = await readFile(file);
    send(res, 200, body, TYPES[extname(file).toLowerCase()] || 'application/octet-stream');
  } catch (err) {
    send(res, 500, JSON.stringify({ error: { code: 'DEV_SERVER_ERROR', message: String(err?.message || err) } }), 'application/json; charset=utf-8');
  }
});

server.listen(PORT, '127.0.0.1', () => {
  console.log('Tenno Ledger 前端自测服务已启动：');
  if (ROOT_MOUNT) {
    console.log(`  http://127.0.0.1:${PORT}/            （以 web/ 为根，模拟 server 根托管）`);
    console.log(`  http://127.0.0.1:${PORT}/?mock=1     （强制示例数据）`);
  } else {
    console.log(`  http://127.0.0.1:${PORT}/web/index.html         （/api 不存在 ⇒ 自动降级到 mock）`);
    console.log(`  http://127.0.0.1:${PORT}/web/index.html?mock=1  （强制示例数据）`);
  }
  console.log(`根目录：${ROOT}`);
});

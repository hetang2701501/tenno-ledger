// Fandom 立绘填充：从 static.wikia.nocookie.net（官方 Warframe Wiki 图库 CDN，国内可达）
// 按「文件名模式枚举 + MD5 路径规则」补齐 wfm 没有的物品立绘（基础款战甲/武器等）。
//
//   node tools/fill-icons-fandom.mjs            # 只补 manifest.icons[fname] === null 的
//   node tools/fill-icons-fandom.mjs --all      # 尝试补所有没有真图的（含 reconciled）
//
// 路径规律（实测 2026-12-25）：/warframe/images/<md5[0]>/<md5[0:2]>/<文件名>
// 文件名枚举："<Name>.png"、"<Name>Render.png" 等；物品名取快照英文名去空格。
// 命中结果仍写 web/icons/<uniqueName 编码>.png + manifest.icons（full:true），页面无需改动。

import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');
const ICONS_DIR = path.join(ROOT, 'web', 'icons');
const MANIFEST_FILE = path.join(ICONS_DIR, 'manifest.json');
const BASE = 'https://static.wikia.nocookie.net/warframe/images';
const UA = 'Mozilla/5.0 TennoLedger/0.2';
const GAP_MS = 300;

const iconFileName = (uniqueName) => `${uniqueName.replace(/\//g, '_')}.png`;
const md5Path = (name) => {
  const h = createHash('md5').update(name).digest('hex');
  return `${h[0]}/${h.slice(0, 2)}/${name}`;
};
const candidatesFor = (it) => {
  const base = String(it.name || '').replace(/\s+/g, '');
  const spaced = String(it.name || '').replace(/\s+/g, ' ').trim(); // Fandom 文件名常保留空格："Ash Prime.png"
  const out = [`${base}.png`, `${spaced}.png`, `${base}Render.png`, `${spaced}Render.png`];
  return [...new Set(out)];
};

async function tryFetch(url) {
  try {
    const r = await fetch(url, { headers: { 'User-Agent': UA } });
    if (!r.ok) return null;
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.length < 800) return null; // 太小＝占位图
    return buf;
  } catch { return null; }
}

async function main() {
  const all = process.argv.includes('--all');
  const manifest = JSON.parse(fs.readFileSync(MANIFEST_FILE, 'utf8'));
  const items = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'items.json'), 'utf8'));
  const targets = items.filter((i) => i.masterable || i.isPrime || (i.components?.length || 0) > 0);

  const queue = [];
  for (const it of targets) {
    const fname = iconFileName(it.uniqueName);
    const cur = manifest.icons[fname];
    const hasReal = cur && cur !== null && cur.recorded !== 'reconciled' && cur.full !== false;
    const hasFile = fs.existsSync(path.join(ICONS_DIR, fname));
    if (hasReal && hasFile) continue;
    if (!all && cur === undefined && hasFile) continue; // reconciled 桶除非 --all 才重试
    queue.push({ it, fname, cur });
  }
  console.log(`待补：${queue.length} / 目标 ${targets.length}`);

  let hit = 0;
  let miss = 0;
  for (const { it, fname } of queue) {
    let saved = false;
    for (const cand of candidatesFor(it)) {
      const url = `${BASE}/${md5Path(cand)}`;
      const buf = await tryFetch(url);
      if (!buf) continue;
      fs.writeFileSync(path.join(ICONS_DIR, fname), buf);
      manifest.icons[fname] = { slug: it.name || '', zh: it.nameZh || '', thumb: cand, bytes: buf.length, full: true, via: 'fandom' };
      hit += 1;
      saved = true;
      break;
    }
    if (!saved) miss += 1;
    if ((hit + miss) % 40 === 0) console.log(`  进度 ${hit + miss}/${queue.length}（命中 ${hit}）`);
    await new Promise((r) => setTimeout(r, GAP_MS));
  }

  manifest.generatedAt = new Date().toISOString();
  manifest.counts.fandomHit = hit;
  manifest.counts.fandomMiss = miss;
  manifest.sources.push({ id: 'fandom-nocookie', url: BASE, note: '官方 Wiki 图库 CDN；MD5 路径规则；WebP' });
  fs.writeFileSync(MANIFEST_FILE, JSON.stringify(manifest, null, 2));
  console.log(`Fandom 补齐：命中 ${hit}，未命中 ${miss}`);
}

main().then(
  () => { process.exitCode = 0; },
  (err) => { console.error('fill-icons-fandom 失败：', err?.message ?? err); process.exitCode = 1; },
);

// 图标快照构建：从 warframe.market v2 拉取物品列表与 128px 缩略图，落地到 web/icons/。
// 运行时零外链：页面只引用本地文件；游戏更新后重跑即可。
//
//   node tools/fetch-icons.mjs            # 增量：缺的才下（幂等）
//   node tools/fetch-icons.mjs --force    # 强制重下全部
//
// 来源契约（v2 /items，已实测）：data[] = { id, slug, gameRef, tags, i18n.en.icon/.thumb, i18n['zh-hans'].name }
// 速率：约 3 rps（遵守 wfm ToS）；失败项记录在 manifest.icons[fname] = null。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');
const ICONS_DIR = path.join(ROOT, 'web', 'icons');
const MANIFEST_FILE = path.join(ICONS_DIR, 'manifest.json');
const WFM_ITEMS_URL = 'https://api.warframe.market/v2/items';
const THUMB_BASE = 'https://warframe.market/static/assets/';
const UA = 'TennoLedger/0.2 (local inventory viewer; personal use)';
const GAP_MS = 350; // ~3 rps

const iconFileName = (uniqueName) => `${uniqueName.replace(/\//g, '_')}.png`;

/* ---------------------------------- 主流程 ---------------------------------- */

async function main() {
  const force = process.argv.includes('--force');
  const fullSize = process.argv.includes('--full'); // 下载完整尺寸（立绘）而不是 128px 缩略图

  // 1) 拉物品列表（一次）
  const listRes = await fetch(WFM_ITEMS_URL, { headers: { 'User-Agent': UA, Platform: 'pc' } });
  if (!listRes.ok) throw new Error(`wfm items list HTTP ${listRes.status}`);
  const listJson = await listRes.json();
  const list = Array.isArray(listJson?.data) ? listJson.data : [];
  console.log(`wfm items: ${list.length}`);

  // 2) gameRef → { slug, thumb, zh }（同名 gameRef 取第一个）
  const byRef = new Map();
  for (const it of list) {
    if (!it || typeof it.gameRef !== 'string' || byRef.has(it.gameRef)) continue;
    byRef.set(it.gameRef, {
      slug: it.slug || '',
      thumb: it.i18n?.en?.thumb || it.i18n?.en?.icon || '',
      zh: it.i18n?.['zh-hans']?.name || it.i18n?.en?.name || '',
      en: it.i18n?.en?.name || '',
    });
  }
  console.log(`gameRef 映射: ${byRef.size} 条`);

  // 2b) 名称级联：DE 内部代号 ≠ 显示名（Lavos 的内部代号是 Alchemist），
  //     精确 gameRef 未命中时用「英文显示名」对齐 wfm 的 en/zh 名称。
  const normName = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const byEnName = new Map();
  for (const it of list) {
    const en = it?.i18n?.en?.name;
    if (!en || byEnName.has(normName(en))) continue;
    byEnName.set(normName(en), it);
  }
  let nameMatched = 0;
  function resolveRef(it) {
    const direct = byRef.get(it.uniqueName);
    if (direct?.thumb) return direct;
    // 依次试：name（英文名）、nameZh（中文兜底，绝大多数 wfm 名称是英文或形如 "X Prime 一套"）
    for (const nm of [it.name, it.nameZh]) {
      const hit = byEnName.get(normName(nm));
      const thumb = hit?.i18n?.en?.thumb || hit?.i18n?.en?.icon;
      if (hit && thumb) { nameMatched += 1; return { slug: hit.slug, thumb, zh: hit.i18n?.['zh-hans']?.name || '', en: hit.i18n?.en?.name || '', via: 'name' }; }
    }
    return null;
  }

  // 3) 目标：快照里 masterable / Prime / 带部件的物品
  const items = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'items.json'), 'utf8'));
  const targets = items.filter((i) => i.masterable || i.isPrime || (i.components?.length || 0) > 0);
  fs.mkdirSync(ICONS_DIR, { recursive: true });

  const manifest = fs.existsSync(MANIFEST_FILE)
    ? JSON.parse(fs.readFileSync(MANIFEST_FILE, 'utf8'))
    : { schemaVersion: 1, generatedAt: null, base: 'icons/', icons: {} };
  manifest.icons ||= {};

  // 4) 增量队列
  const queue = [];
  let skippedNoRef = 0;
  for (const it of targets) {
    const ref = resolveRef(it);
    if (!ref?.thumb) { skippedNoRef += 1; continue; }
    const fname = iconFileName(it.uniqueName);
    if (!force && fs.existsSync(path.join(ICONS_DIR, fname))) continue;
    queue.push({ it, ref, fname });
  }
  console.log(`目标 ${targets.length}，缺映射 ${skippedNoRef}，其中名称级联补上 ${nameMatched}，需要下载 ${queue.length}`);

  // 5) 顺序下载（~3 rps），404 记 null，其他失败重试 1 次
  //    --full 模式：thumb 路径 items/images/en/thumbs/X.HASH.128x128.png → 大图 items/images/en/X.HASH.png（404 回落缩略图）
  let done = 0;
  let failed = 0;
  let missing = 0;
  for (const { it, ref, fname } of queue) {
    let assetPath = ref.thumb;
    if (fullSize && ref.thumb.includes('/thumbs/') && ref.thumb.includes('.128x128.png')) {
      assetPath = ref.thumb.replace('/thumbs/', '/').replace('.128x128.png', '.png');
    }
    let ok = false;
    for (let attempt = 0; attempt < 2 && !ok; attempt++) {
      try {
        const r = await fetch(THUMB_BASE + assetPath, { headers: { 'User-Agent': UA } });
        if (r.status === 404 && fullSize && assetPath !== ref.thumb) {
          const r2 = await fetch(THUMB_BASE + ref.thumb, { headers: { 'User-Agent': UA } });
          if (r2.ok) {
            fs.writeFileSync(path.join(ICONS_DIR, fname), Buffer.from(await r2.arrayBuffer()));
            manifest.icons[fname] = { slug: ref.slug, zh: ref.zh, thumb: ref.thumb, bytes: 0, full: false };
            done += 1; ok = true; break;
          }
          manifest.icons[fname] = null; missing += 1; break;
        }
        if (r.status === 404) { manifest.icons[fname] = null; missing += 1; break; }
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const buf = Buffer.from(await r.arrayBuffer());
        fs.writeFileSync(path.join(ICONS_DIR, fname), buf);
        manifest.icons[fname] = { slug: ref.slug, zh: ref.zh, thumb: assetPath, bytes: buf.length, full: fullSize };
        ok = true;
      } catch (err) {
        if (attempt === 1) { manifest.icons[fname] = null; failed += 1; console.log(`  失败 ${fname}: ${err.message}`); }
        else await new Promise((r2) => setTimeout(r2, 800));
      }
    }
    done += 1;
    if (done % 50 === 0) console.log(`  进度 ${done}/${queue.length}`);
    await new Promise((r2) => setTimeout(r2, GAP_MS));
  }

  // 6) 孤儿对账：中途被打断的运行可能已落盘但没写 manifest（下次因"文件存在"被跳过）。
  //    把目录里存在但 manifest 没记录的 png 补记为最小条目（文件本身来自同一管线，可信）。
  let reconciled = 0;
  for (const f of fs.readdirSync(ICONS_DIR)) {
    if (!f.endsWith('.png') || manifest.icons[f] !== undefined) continue;
    const stat = fs.statSync(path.join(ICONS_DIR, f));
    manifest.icons[f] = { recorded: 'reconciled', bytes: stat.size };
    reconciled += 1;
  }

  // 7) manifest 落盘
  manifest.generatedAt = new Date().toISOString();
  manifest.counts = { mapped: byRef.size, downloaded: done, failed, missing, reconciled };
  manifest.sources = [{ id: 'wfm-v2', url: WFM_ITEMS_URL, thumbs: THUMB_BASE, note: '遵守 3 rps' }];
  fs.writeFileSync(MANIFEST_FILE, JSON.stringify(manifest, null, 2));
  console.log(`完成：下载 ${done}，成功 ${done - failed - missing}，404 缺图 ${missing}，失败 ${failed}，孤儿补记 ${reconciled}`);
  console.log(`manifest → ${path.relative(ROOT, MANIFEST_FILE)}`);
}

main().then(
  () => { process.exitCode = 0; },
  (err) => { console.error('fetch-icons 失败：', err?.message ?? err); process.exitCode = 1; },
);

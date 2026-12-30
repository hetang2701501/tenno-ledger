// 库存链路一键体检：文件 → GET /api/inventory → buildCollection → 判定
// 用法：node tools/inventory-audit.mjs [--json]
// 任何一环字段丢失（xp / instance / trainedOnly / consumedSuits）都会在这里暴露。
// 前提：server 在 8787 运行且采集开关已开；采集后跑一次。

import { readFileSync } from 'node:fs';
import * as M from '../web/lib/model.mjs';

const BASE = process.env.TL_BASE || 'http://127.0.0.1:8787';
const json = process.argv.includes('--json');
const out = {};
const say = (k, v) => { out[k] = v; if (!json) console.log(`  ${k.padEnd(28)} ${v}`); };

// ── 1. 文件层 ──
const file = 'collector/state/inventory.json';
let fileData;
try { fileData = JSON.parse(readFileSync(file, 'utf8')); } catch { fileData = null; }
console.log('=== 1. 文件层 collector/state/inventory.json ===');
if (!fileData) { say('文件', '缺失或损坏'); if (!json) console.log('  ⇒ 先在收藏页点「采集库存」'); process.exit(1); }
say('source', fileData.source);
say('capturedAt', fileData.capturedAt);
say('items', fileData.items?.length ?? 0);
say('xp>0', (fileData.items || []).filter((i) => i.xp > 0).length);
say('instance', (fileData.items || []).filter((i) => i.instance).length);
say('trainedOnly', (fileData.items || []).filter((i) => i.trainedOnly).length);
say('consumedSuits', (fileData.consumedSuits || []).length);
say('foundry', fileData.foundry?.length ?? 0);

// ── 2. GET 层 ──
console.log('\n=== 2. GET /api/inventory（server 透传）===');
let api;
try { api = await (await fetch(`${BASE}/api/inventory`, { signal: AbortSignal.timeout(8000) })).json(); } catch (err) { api = { error: { message: err.message } }; }
if (!api?.available) {
  say('GET', `不可用：${api?.error?.code || ''} ${api?.error?.message || ''}`);
  if (!json) console.log('  ⇒ 检查：server 运行中？设置页「启用库存采集」已勾选？');
  process.exit(1);
}
say('available', api.available);
say('items', api.items.length);
say('xp>0', api.items.filter((i) => i.xp > 0).length);
say('instance', api.items.filter((i) => i.instance).length);
say('trainedOnly', api.items.filter((i) => i.trainedOnly).length);
say('consumedSuits', (api.consumedSuits || []).length);
// 字段守恒：GET 层不能比文件层少（少 = 透传丢了）
const loss = [];
if (api.items.length !== (fileData.items?.length ?? 0)) loss.push(`items ${fileData.items?.length}→${api.items.length}`);
if (api.items.filter((i) => i.trainedOnly).length !== (fileData.items || []).filter((i) => i.trainedOnly).length) loss.push('trainedOnly 丢失');
if (api.items.filter((i) => i.instance).length !== (fileData.items || []).filter((i) => i.instance).length) loss.push('instance 丢失');
if ((api.consumedSuits || []).length !== (fileData.consumedSuits || []).length) loss.push('consumedSuits 丢失');
say('透传守恒', loss.length ? `✗ ${loss.join('；')}` : '✓ 无丢失');
if (loss.length) out.LOSS = loss;

// ── 3. 模型层 ──
console.log('\n=== 3. buildCollection（页面同一条管线）===');
const items = JSON.parse(readFileSync('data/items.json', 'utf8'));
const relics = JSON.parse(readFileSync('data/relics.json', 'utf8'));
const sources = JSON.parse(readFileSync('data/sources.json', 'utf8'));
const cats = M.buildCollection({
  index: M.buildIndex(items), profile: null, inventoryM1: api.items, inventoryManual: {},
  relicIndex: M.buildRelicIndex(relics), sourceMapRaw: M.buildSourceMap(sources), consumedSuits: api.consumedSuits || [],
});
let owned = 0, partial = 0, set = 0, mastered = 0, devoured = 0, collected = 0, multi = 0;
for (const c of cats) for (const e of c.entries) {
  if (e.state === 'owned') owned++;
  if (e.state === 'partial') partial++;
  if (e.setCount > 0) set++;
  if (e.mastered) mastered++;
  if (e.devoured) devoured++;
  if (e.mastered && (e.finishedCount || 0) === 0 && !e.devoured) collected++;
  if ((e.finishedCount || 0) > 1) multi++;
}
say('已拥有', owned); say('差件中', partial); say('成套', set);
say('已掌握', mastered); say('吞噬（官方）', devoured); say('未收集·已掌握', collected); say('成品>1', multi);
out.devouredList = cats.flatMap((c) => c.entries).filter((e) => e.devoured).map((e) => e.name);
if (!json) console.log('  吞噬清单:', out.devouredList.join(', ') || '（无）');

// ── 4. 脱敏审计 ──
console.log('\n=== 4. 脱敏审计（GET 响应）===');
const s = JSON.stringify(api);
const leaks = ['Nonce', 'PremiumCredits', 'RegularCredits', 'GuildId', 'Mailbox', '"Token"', 'NRS', 'IRC'].filter((k) => s.includes(k));
say('敏感字段泄漏', leaks.length ? `✗ ${leaks.join(', ')}` : '✓ 无');
if (leaks.length) out.LEAKS = leaks;

// ── 结论 ──
const ok = !out.LOSS && !out.LEAKS;
console.log(`\n${ok ? '✓ 体检通过' : '✗ 体检有问题'}${ok ? '' : '：' + [...(out.LOSS || []), ...(out.LEAKS || [])].join('；')}`);
if (json) console.log(JSON.stringify(out, null, 2));
process.exitCode = ok ? 0 : 1;

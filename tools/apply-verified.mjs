// 把已核实的清单合并进本机库存快照（union，同路径数量取大）。
//   node tools/apply-verified.mjs [清单.txt]        默认 Prime-18.txt
// 清单格式：每行 "名称 × 数量"；名称必须能在 web/ducats.json 精确匹配（防误写）。
// 合并前自动备份 collector/state/inventory.json。
import fs from 'node:fs';

const ROOT = process.cwd();
const SNAP = ROOT + '/collector/state/inventory.json';
const listFile = process.argv[2] || 'Prime-18.txt';

const catalog = JSON.parse(fs.readFileSync(ROOT + '/web/ducats.json', 'utf8'));
const byName = new Map(catalog.map(p => [p.name, p]));

const text = fs.readFileSync(ROOT + '/' + listFile, 'utf8').trim().split(/\r?\n/);
const rows = text.map(line => {
  const m = line.match(/^(.+?)\s*[×xX✕]\s*(\d+)$/);
  const name = (m ? m[1] : line).trim();
  const part = byName.get(name);
  if (!part) throw new Error(`目录里找不到「${name}」，请核对名称`);
  return { uniqueName: part.key, count: m ? Number(m[2]) : 1 };
});

const snap = JSON.parse(fs.readFileSync(SNAP, 'utf8'));
fs.writeFileSync(SNAP.replace('inventory.json', 'inventory.backup.json'), JSON.stringify(snap, null, 2));

const byKey = new Map(snap.items.map(i => [i.uniqueName, i]));
let added = 0, raised = 0;
for (const row of rows) {
  const cur = byKey.get(row.uniqueName);
  if (!cur) { byKey.set(row.uniqueName, { ...row, xp: 0, instance: false }); added += 1; }
  else if (row.count > cur.count) { cur.count = row.count; raised += 1; }
}
snap.items = [...byKey.values()].sort((a, b) => a.uniqueName.localeCompare(b.uniqueName));
snap.capturedAt = new Date().toISOString();
snap.source = 'm1-docscan+verified-import';
snap.verifiedSource = listFile;
snap.verifiedAdded = added;
snap.verifiedRaised = raised;
fs.writeFileSync(SNAP, JSON.stringify(snap, null, 2));
console.log(`合并 ${rows.length} 条：新增 ${added}，数量上调 ${raised}。快照共 ${snap.items.length} 条，旧快照已备份。`);

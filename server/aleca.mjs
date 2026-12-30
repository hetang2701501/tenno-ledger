// AlecaFrame 本地缓存读取：解密 %LOCALAPPDATA%\AlecaFrame\lastData.dat。
// 算法与官方开源解析器一致（github.com/Sainan/alecaframe-inventory-parser）：
//   AES-128-CBC + PKCS7，key "LEO-ALEC\tEO-ALEC"，iv "12FGB36-LE3-k=9\0"。
// 结果里的 InventoryJson 是 DE 库存文档（Recipes/MiscItems/Suits/... 分区），
// 复用 web 端同一套分区规则在服务端归一化。只读文件，不碰进程，不落盘图片或账号资料。
import fs from 'node:fs';
import crypto from 'node:crypto';
import os from 'node:os';
import path from 'node:path';

export const ALECA_FILE = path.join(os.tmpdir().includes('Temp') ? process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local') : process.env.LOCALAPPDATA || '', 'AlecaFrame', 'lastData.dat');
export const ALECA_KEY = Buffer.from('LEO-ALEC\tEO-ALEC', 'binary');
export const ALECA_IV = Buffer.from([49, 50, 70, 71, 66, 51, 54, 45, 76, 69, 51, 45, 113, 61, 57, 0]);

const BUCKETS = ['Recipes', 'MiscItems', 'RawUpgrades', 'Suits', 'LongGuns', 'Pistols', 'Melee', 'SentinelWeapons', 'Sentinels'];
const positiveInt = v => Number.isSafeInteger(v) && v >= 0 ? v : null;

function flatten(document, out = new Map(), seen = new Set()) {
  if (!document || typeof document !== 'object' || seen.has(document)) return out;
  seen.add(document);
  for (const [key, value] of Object.entries(document)) {
    if (/^[A-Z]/.test(key) && Array.isArray(value)) {
      for (const row of value) {
        if (!row || typeof row !== 'object') continue;
        const id = row.ItemType ?? row.uniqueName ?? row.type;
        if (typeof id !== 'string' || !id.startsWith('/Lotus/')) continue;
        const count = Number(row.ItemCount ?? row.count);
        out.set(id, Math.max(out.get(id) || 0, Number.isSafeInteger(count) && count >= 0 ? count : 1));
      }
    } else if (value && typeof value === 'object') flatten(value, out, seen);
  }
  return out;
}

/** 解密 lastData.dat → { items, foundry, capturedAt }。文件缺失返回 {available:false}。 */
export function readAlecaFrame(file = ALECA_FILE, now = Date.now()) {
  let raw;
  try { raw = fs.readFileSync(file); } catch (err) {
    if (err.code === 'ENOENT') return { available: false, reason: 'ALECA_NOT_INSTALLED', message: '未找到 AlecaFrame 数据文件' };
    return { available: false, reason: 'ALECA_UNREADABLE', message: '数据文件无法读取' };
  }
  if (raw.length < 32 || raw.length > 64 * 1024 * 1024) return { available: false, reason: 'ALECA_INVALID', message: '数据文件大小异常' };
  let document;
  try {
    const decipher = crypto.createDecipheriv('aes-128-cbc', ALECA_KEY, ALECA_IV);
    const plain = Buffer.concat([decipher.update(raw), decipher.final()]).toString('utf8');
    document = JSON.parse(plain);
    if (typeof document?.InventoryJson === 'string') document = JSON.parse(document.InventoryJson);
  } catch {
    return { available: false, reason: 'ALECA_DECRYPT_FAILED', message: '解密失败：文件可能来自不同版本' };
  }
  const counts = flatten(document);
  const items = [...counts.entries()].map(([uniqueName, count]) => ({ uniqueName, count }))
    .filter(i => /^\/Lotus\/(?:[\w.-]+\/)*[\w.-]+$/.test(i.uniqueName))
    .sort((a, b) => a.uniqueName.localeCompare(b.uniqueName));
  const foundry = [];
  for (const bucket of BUCKETS) {
    const pending = document?.[bucket];
    void pending;
  }
  const pending = document?.PendingRecipes;
  if (Array.isArray(pending)) for (const row of pending) {
    if (typeof row?.ItemType === 'string') foundry.push({ uniqueName: row.ItemType, remainingSec: null });
  }
  let mtime = null;
  try { mtime = fs.statSync(file).mtime.getTime(); } catch { /* 文件刚被替换 */ }
  return {
    available: items.length > 0 || foundry.length > 0,
    reason: items.length ? null : 'ALECA_EMPTY',
    message: items.length ? null : '文件存在但没有库存条目（游戏内同步尚未完成）',
    capturedAt: Number.isFinite(mtime) && mtime > 0 ? new Date(mtime).toISOString() : null,
    source: 'alecaframe',
    items, foundry,
    raw: { bytes: raw.length, entries: counts.size },
  };
}

export function handleAleca() {
  const result = readAlecaFrame();
  if (!result.available && result.reason === 'ALECA_NOT_INSTALLED') {
    return { status: 200, body: { available: false, reason: result.reason, message: result.message } };
  }
  return { status: 200, body: result };
}

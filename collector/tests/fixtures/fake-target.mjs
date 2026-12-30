// 只读采集链路的**自测靶子**（不是游戏，也不模拟游戏内存布局）。
// mem-read.mjs --selftest 会启动它，然后只读扫描它的内存，验证：
//   打开句柄的权限位 → 扫描 → 读取 → 解码 → 脱敏 全链路可用。
//
// 用法：node fake-target.mjs <marker> <readyFile>

import fs from 'node:fs';

const marker = process.argv[2] ?? 'TENNO_SELFTEST_MARKER';
const readyFile = process.argv[3] ?? null;

const ITEM_STRIDE = 128;
const ITEM_BASE = 128;
const FOUNDRY_BASE = 640;
const FOUNDRY_STRIDE = 128;
const SIZE = 4096;

const buf = Buffer.alloc(SIZE, 0);

// 0..64：标记（ASCII）
buf.write(marker, 0, 'ascii');

// 64：物品数量；68：铸造队列数量（固定偏移，布局描述里会声明）
buf.writeInt32LE(2, 64);
buf.writeInt32LE(1, 68);

function writeUtf16(text, offset, maxBytes) {
  const bytes = Buffer.from(text, 'utf16le');
  bytes.copy(buf, offset, 0, Math.min(bytes.length, maxBytes));
}

function writeItem(index, uniqueName, count, xp) {
  const base = ITEM_BASE + index * ITEM_STRIDE;
  writeUtf16(uniqueName, base, 96);
  buf.writeInt32LE(count, base + 96);
  buf.writeInt32LE(xp, base + 100);
}

function writeFoundry(index, uniqueName, remainingSec) {
  const base = FOUNDRY_BASE + index * FOUNDRY_STRIDE;
  writeUtf16(uniqueName, base, 96);
  buf.writeInt32LE(remainingSec, base + 96);
}

writeItem(0, '/Lotus/Types/Items/MiscItems/ExampleResource', 25, 0);
writeItem(1, '/Lotus/Powersuits/Example/ExampleSuit', 1, 123456);
writeFoundry(0, '/Lotus/Types/Recipes/ExampleBlueprint', 3600);

// 故意放一段"身份信息"进去：解码器只读布局里声明的字段，绝不该把它带出来
buf.write('accountId=0123456789abcdef01234567 mail=someone@example.com', 2048, 'ascii');

globalThis.__tennoSelftestBuffer = buf;

if (readyFile) fs.writeFileSync(readyFile, 'ready', 'utf8');

setInterval(() => {}, 1000);

// M1 / 自检 / 解码器的单元测试（qa 可复用）。
//   node --test collector/
//
// 说明：
//   - 默认**不**跑 native 自测（需要 PowerShell + 扫描一个进程的全部内存，比较慢）。
//     需要时：TENNO_RUN_NATIVE_TESTS=1 node --test collector/
//   - 本文件刻意不写出任何被禁 API 的字面量：禁令清单从 selfcheck.mjs 导入，
//     这样 selfcheck 扫描本文件时不会误报。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { readGate, sanitizeInventory, READ_ONLY_ACCESS, FORBIDDEN_ACCESS_BITS, selftest } from '../mem-read.mjs';
import { decodeInt32LE, decodePointer, decodeTable, decodeUtf16, followPointerChain } from '../mem-decode.mjs';
import { DENY_APIS, scanTextForDenied, runSelfcheck } from '../selfcheck.mjs';
import { assertClean } from '../sanitize.mjs';

test('M1 门禁：默认关闭（不请求 / 只请求 / 缺确认 都必须关闭）', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tenno-m1-'));
  const off = readGate([], {}, dir);
  assert.equal(off.enabled, false);
  assert.equal(off.reason, 'not-requested');

  const noConsent = readGate(['--enable-memory'], {}, dir);
  assert.equal(noConsent.enabled, false);
  assert.equal(noConsent.reason, 'no-consent');

  const both = readGate(['--enable-memory', '--i-accept-policy-risk'], {}, dir);
  assert.equal(both.enabled, true);
  assert.equal(both.reason, null);

  const viaEnv = readGate([], { TENNO_M1_ENABLE: '1', TENNO_M1_CONSENT: '1' }, dir);
  assert.equal(viaEnv.enabled, true);

  fs.writeFileSync(path.join(dir, 'M1_DISABLED'), 'off', 'utf8');
  const killed = readGate(['--enable-memory', '--i-accept-policy-risk'], {}, dir);
  assert.equal(killed.enabled, false);
  assert.equal(killed.reason, 'kill-switch');

  fs.rmSync(dir, { recursive: true, force: true });
});

test('只读权限掩码：0x1010，且与写/控制类权限位没有交集', () => {
  assert.equal(READ_ONLY_ACCESS, 0x1010);
  assert.equal(READ_ONLY_ACCESS & FORBIDDEN_ACCESS_BITS, 0);
  assert.equal(READ_ONLY_ACCESS & 0x0020, 0); // 写内存位
  assert.equal(READ_ONLY_ACCESS & 0x0008, 0); // 内存操作位
  assert.equal(READ_ONLY_ACCESS & 0x0002, 0); // 建线程位
});

test('sanitizeInventory：只保留白名单字段，脏记录丢弃', () => {
  const out = sanitizeInventory({
    items: [
      { uniqueName: '/Lotus/Types/Items/MiscItems/ExampleResource', count: 25, xp: 0, accountId: 'x', displayName: 'y' },
      { uniqueName: 'not-a-path', count: 1, xp: 1 },
      { uniqueName: '/Lotus/Powersuits/Example/ExampleSuit', count: 1, xp: 123456 },
      { uniqueName: '/Lotus/Types/Items/MiscItems/Negative', count: -5, xp: 1 },
    ],
    foundry: [
      { uniqueName: '/Lotus/Types/Recipes/ExampleBlueprint', remainingSec: 3600, email: 'a@b.c' },
      { uniqueName: '/Lotus/../etc/passwd', remainingSec: 10 },
    ],
  });

  assert.deepEqual(out.items, [
    { uniqueName: '/Lotus/Types/Items/MiscItems/ExampleResource', count: 25, xp: 0 },
    { uniqueName: '/Lotus/Powersuits/Example/ExampleSuit', count: 1, xp: 123456 },
  ]);
  assert.deepEqual(out.foundry, [{ uniqueName: '/Lotus/Types/Recipes/ExampleBlueprint', remainingSec: 3600 }]);
  assert.equal(out.droppedItems, 2);
  assert.equal(out.droppedFoundry, 1);

  const json = JSON.stringify(out);
  assert.ok(!json.includes('accountId'));
  assert.ok(!json.includes('displayName'));
  assert.ok(!json.includes('a@b.c'));
  assert.doesNotThrow(() => assertClean(out));
});

test('解码器：int32 / utf16 / 指针 / 表', () => {
  const buf = Buffer.alloc(64, 0);
  buf.writeInt32LE(-7, 0);
  buf.writeInt32LE(0x7fffffff, 4);
  buf.write('/Lotus/X', 8, 'utf16le');
  buf.writeUInt32LE(0x00001000, 40);
  buf.writeUInt32LE(0x00000001, 44);

  assert.equal(decodeInt32LE(buf, 0), -7);
  assert.equal(decodeInt32LE(buf, 4), 0x7fffffff);
  assert.equal(decodeInt32LE(buf, 61), null);
  assert.equal(decodeUtf16(buf, 8, 64), '/Lotus/X');
  assert.equal(decodePointer(buf, 40), 0x100000000 + 0x1000);

  const table = {
    countOffset: 0,
    headerSize: 8,
    stride: 32,
    maxCount: 4,
    fields: { uniqueName: { offset: 0, type: 'utf16', max: 32 } },
  };
  const big = Buffer.alloc(8 + 32 * 2, 0);
  big.writeInt32LE(2, 0);
  big.write('/Lotus/A', 8, 'utf16le');
  big.write('/Lotus/B', 40, 'utf16le');
  assert.deepEqual(decodeTable(big, 0, table), [{ uniqueName: '/Lotus/A' }, { uniqueName: '/Lotus/B' }]);

  // 数量不可信 ⇒ null（调用方必须降级，而不是当成空表）
  big.writeInt32LE(999, 0);
  assert.equal(decodeTable(big, 0, table), null);
  big.writeInt32LE(-1, 0);
  assert.equal(decodeTable(big, 0, table), null);
});

test('指针链：任一步解不开就返回 null', async () => {
  const read = async (addr) => (addr === 0x1000 ? 0x2000 : addr === 0x2010 ? 0x3000 : null);
  assert.equal(await followPointerChain(read, 0x1000, [0x0, 0x10]), 0x3000);
  assert.equal(await followPointerChain(read, 0x1000, [0x0, 0x20]), null);
  assert.equal(await followPointerChain(read, 0x1000, []), 0x1000);
});

test('自检扫描器：能识别禁令标识符及其变体，干净文本不误报', () => {
  const token = DENY_APIS[0];
  assert.ok(scanTextForDenied(`x${token}y`).length > 0);
  assert.ok(scanTextForDenied(`x${token.split('').join('_')}y`).length > 0);
  assert.ok(scanTextForDenied(`X${token.toUpperCase()}Y`).length > 0);
  assert.equal(scanTextForDenied('const x = ReadProcessMemory(h, 0x1000, buf, n, out);').length, 0);
  assert.equal(scanTextForDenied('PROCESS_VM_READ | PROCESS_QUERY_LIMITED_INFORMATION').length, 0);
});

test('selfcheck：整个 collector/ 通过（无写内存 API、native 入口白名单、M1 默认关闭）', () => {
  const r = runSelfcheck();
  if (!r.ok) {
    process.stderr.write(`${JSON.stringify(r.failures, null, 2)}\n`);
  }
  assert.equal(r.ok, true);
  assert.ok(r.scanned.some((f) => f === 'native/ReadOnlyMemory.cs'));
  assert.ok(r.scanned.some((f) => f === 'mem-read.mjs'));
  const native = r.checks.find((c) => c.id === 'native-allowlist');
  assert.ok(native);
  assert.deepEqual(native.declared.sort(), ['CloseHandle', 'NtQueryObject', 'OpenProcess', 'ReadProcessMemory', 'VirtualQueryEx'].sort());
});

test('native 自测（可选）：对自建靶子进程跑通 只读打开 → 扫描 → 读 → 解码 → 脱敏', { skip: process.env.TENNO_RUN_NATIVE_TESTS !== '1' }, async () => {
  const r = await selftest({});
  process.stderr.write(`${JSON.stringify(r)}\n`);
  assert.equal(r.ok, true);
  assert.equal(r.grantedAccess, READ_ONLY_ACCESS);
  assert.equal(r.writeBitsPresent, false);
  assert.equal(r.items.length, 2);
  assert.equal(r.foundry.length, 1);
});

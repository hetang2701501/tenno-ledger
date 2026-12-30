import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import inventory from '../web/views/inventory.mjs';

function mockNavigator(t, value) {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'navigator', original);
    else delete globalThis.navigator;
  });
}

function setup() {
  const writes = [];
  const ctx = {
    ui: { tab: 'ocr' }, state: { inventory: {}, foundry: [], wish: [], ducats: [
      { key: 'a', name: '样刀 Prime 刀刃', en: 'Test Prime Blade' },
    ] }, invCount: () => 0, setUI() {}, applyCounts: rows => writes.push(rows),
  };
  const act = (action, el = {}, arg = '') => assert.equal(inventory.handle(ctx, `ocr-${action}`, arg, el), true);
  return { ctx, writes, act, html: () => inventory.render(ctx), parse(value) { act('text', { value }); act('parse'); } };
}

test('库存委托：覆盖按去重前计，复制只含可疑原文，定位保留空行及 UTF-16 偏移', async t => {
  const { ctx, act, parse, html, writes } = setup();
  const copy = t.mock.fn(async () => {});
  mockNavigator(t, { clipboard: { writeText: copy } });
  const misses = ['样刀 ＰＲＩＭＥ 刀刀 ×9', 'P r i m e </textarea><script>'];
  const input = ['', '菜单 🔍', '样刀Prime刀刃2', ...misses, 'Test Prime Blade 2'].join('\n');
  parse(input.replaceAll('\n', '\r\n'));
  assert.match(html(), /Prime 候选 4 条 · 匹配 2 条（去重前） · 未匹配 2 行/);
  assert.match(html(), /<button [^>]*data-act="ocr-copy"/);
  assert.match(html(), /<button [^>]*data-act="ocr-locate" data-arg="1"[^>]*>第 5 行/);
  assert.doesNotMatch(html(), /<script>| checked/);
  assert.doesNotMatch(JSON.stringify(ctx), /刀刀/);
  assert.equal(copy.mock.callCount(), 0);
  act('copy');
  await setImmediate();
  assert.deepEqual(copy.mock.calls[0].arguments, [misses.join('\n')]);
  assert.match(html(), /已复制 2 行/);
  let selected;
  const editor = { focus() {}, setSelectionRange(a, b) { selected = input.slice(a, b); } };
  act('locate', { closest: selector => selector === 'section' && { querySelector: s => s === 'textarea[data-act="ocr-text"]' && editor } }, '1');
  assert.equal(selected, misses[1]);
  assert.deepEqual(writes, []);
});

test('全未匹配可手动复制；改文立即撤销旧预览，修正产生冲突须逐项确认', async t => {
  const { act, parse, html, writes } = setup();
  mockNavigator(t, {});
  parse('未知 Prime 件 ×9');
  act('copy');
  await setImmediate();
  assert.match(html(), /textarea readonly[^>]*>未知 Prime 件 ×9/);
  act('text', { value: 'Test Prime Blade 9\n样刀 Prime 刀刃 3' });
  assert.doesNotMatch(html(), /未知|ocr-copy|ocr-locate/);
  act('parse');
  assert.match(html(), /数量冲突/);
  act('safe');
  act('apply');
  act('pick', { checked: true }, '0');
  act('apply');
  assert.deepEqual(writes, []);
  act('count', { value: '3' }, '0');
  act('apply');
  assert.deepEqual(writes, [[{ key: 'a', count: 3 }]]);
});

test('合成截图：拼行只算一次；可疑行与匹配项共用附近角标时不填数', async t => {
  const { act, html, writes } = setup();
  const lines = ['×5', 'Test Prime', 'Blade', '未知 Prime'].map((text, i) => ({ text, x: 0, y: i * 15, w: 80, h: 12 }));
  t.mock.method(globalThis, 'fetch', async () => ({ ok: true, json: async () => ({ lines }) }));
  act('files', { files: [{ size: 5, type: 'image/png' }] });
  await setImmediate();
  assert.match(html(), /Prime 候选 2 条 · 匹配 1 条（去重前） · 未匹配 1 行/);
  assert.match(html(), /data-act="ocr-count"[^>]*value=""/);
  act('safe');
  act('apply');
  assert.deepEqual(writes, []);
});

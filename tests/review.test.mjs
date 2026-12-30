import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { review, handleReview } from '../web/lib/review.mjs';

function fixture() {
  const calls = [], renders = [];
  const ctx = {
    ui: { tab: 'ocr' }, state: { ducats: [
      { key: 'a', name: '样甲 Prime 系统 蓝图', en: 'Dummy Prime Systems Blueprint', slug: 'dummy_prime_systems_blueprint', d: 45 },
      { key: 'b', name: '样刀 Prime 刀刃', en: 'Demo Prime Blade', slug: 'demo_prime_blade', d: 15 },
      { key: 'c', name: '样刀 Prime 握柄', en: 'Demo Prime Handle', slug: 'demo_prime_handle', d: 15 },
    ] },
    invCount: key => key === 'b' ? 37 : 0,
    setUI: () => renders.push(ctx.ui), applyCounts: rows => calls.push(rows),
  };
  const act = (name, el = {}, i = 0) => assert.equal(handleReview(ctx, `ocr-${name}`, String(i), el), true);
  return { ctx, calls, renders, act, html: () => review(ctx), parse(value) { act('text', { value }); act('parse'); } };
}

test('中英、全角、前后数量和 slug 去重；只有明确勾选才覆盖', () => {
  const { ctx, calls, act, html, parse } = fixture();
  assert.equal(handleReview(ctx, 'inv-tab', 'stock'), false);
  parse('样甲 ＰＲＩＭＥ 系统蓝图 × ３\n3x DUMMY Prime Systems Blueprint\ndemo_prime_blade 2\n样刀Prime握柄\n</textarea><script>');
  assert.match(html(), /重复 2 次/);
  assert.match(html(), /<td>37<\/td>/);
  assert.match(html(), /待核对/);
  assert.doesNotMatch(html(), /<script>| checked/);
  assert.doesNotMatch(JSON.stringify(ctx), /textarea/);
  act('apply');
  assert.deepEqual(calls, []);
  act('safe');
  assert.match(html(), /勾选的 2 项/);
  act('pick', { checked: false }, 1);
  act('apply');
  assert.deepEqual(calls, [[{ key: 'a', count: 3 }]]);
  assert.doesNotMatch(html(), /&lt;script/);
});

test('冲突不猜数，拒绝非法校正，明确确认可以覆盖为零', () => {
  const { calls, act, html, parse } = fixture();
  parse('样刀Prime刀刃4\nDemo Prime Blade ×8\nDemo Prime Handle 0');
  assert.match(html(), /数量冲突/);
  act('safe');
  assert.doesNotMatch(html(), / checked/);
  act('pick', { checked: true });
  for (const value of ['', '-1', '1.5', '1e3', '1000000', '" onfocus="']) {
    act('count', { value });
    act('apply');
  }
  assert.deepEqual(calls, []);
  assert.doesNotMatch(html(), / onfocus="/);
  act('count', { value: '0' });
  act('apply');
  assert.deepEqual(calls, [[{ key: 'b', count: 0 }]]);
});

test('拒绝写入时保留预览，修改原文后废弃旧的勾选', () => {
  const { ctx, act, parse, html } = fixture();
  parse('Demo Prime Blade ×2');
  act('safe');
  ctx.applyCounts = () => false;
  act('apply');
  assert.match(html(), /未写入库存/);
  assert.match(html(), / checked/);
  act('text', { value: 'Demo Prime Handle ×3' });
  assert.doesNotMatch(html(), /ocr-apply/);
});

const png = { size: 12, type: 'image/png' };
const jpg = { size: 18, type: 'image/jpeg' };
const response = (...lines) => ({ ok: true, json: async () => ({ width: 600, height: 400, lines }) });
const line = (text, x, y) => ({ text, x, y, w: 80, h: 12 });

test('模拟逐张原图 POST、坐标推断、跨图冲突和部分失败', async t => {
  const { act, html, calls } = fixture();
  const requests = [];
  const responses = [
    response(line('×5', 10, 10), line('样刀 Prime 刀刃', 10, 60), line('Demo Prime Handle 2', 200, 60)),
    response(line('样刀 Prime 握柄 ×3', 10, 60)),
    { ok: false, json: async () => ({ error: { code: 'bad', message: '错误 <img>' } }) },
  ];
  t.mock.method(globalThis, 'fetch', async (...args) => { requests.push(args); return responses.shift(); });
  const files = [png, jpg, png];
  act('files', { files });
  await setImmediate();
  assert.equal(requests.length, 3);
  requests.forEach(([url, opts], i) => {
    assert.equal(url, '/api/ocr');
    assert.equal(opts.method, 'POST');
    assert.equal(opts.body, files[i]);
    assert.equal(opts.headers['x-ledger-ocr'], '1');
    assert.equal(opts.headers['content-type'], files[i].type);
    assert.equal(opts.redirect, 'error');
    assert.equal(opts.mode, 'same-origin');
  });
  assert.match(html(), /错误 &lt;img&gt;/);
  assert.match(html(), /数量冲突/);
  assert.match(html(), /value="5"/);
  act('safe');
  act('apply');
  assert.deepEqual(calls, []);
  act('pick', { checked: true });
  act('apply');
  assert.deepEqual(calls, [[{ key: 'b', count: 5 }]]);
});

test('图片限额、非本机页面不发送', t => {
  const { act, html } = fixture();
  const mock = t.mock.method(globalThis, 'fetch', () => {});
  const large = { ...png, size: 6 * 1024 * 1024 };
  for (const files of [[{ ...png, type: 'text/plain' }], [{ ...png, size: large.size + 1 }], Array(9).fill(png), Array(6).fill(large)]) {
    act('files', { files });
    assert.match(html(), /请选择最多/);
  }
  globalThis.location = { hostname: 'example.invalid' };
  try { act('files', { files: [png] }); } finally { delete globalThis.location; }
  assert.match(html(), /仅支持本机/);
  assert.equal(mock.mock.callCount(), 0);
});

test('切换页面丢弃异步回调；清空中止请求且旧结果不污染新预览', async t => {
  let finish;
  const mock = t.mock.method(globalThis, 'fetch', () => new Promise(resolve => { finish = resolve; }));
  const { ctx, renders, act, html, parse } = fixture();
  const original = ctx.ui;
  act('files', { files: [png, jpg] });
  ctx.ui = { tab: 'other' };
  finish(response(line('Demo Prime Blade 1', 0, 0)));
  await setImmediate();
  assert.deepEqual(renders, [original]);
  assert.equal(mock.mock.callCount(), 1);
  ctx.ui = original;
  act('files', { files: [png] });
  act('clear');
  assert.ok(mock.mock.calls[1].arguments[1].signal.aborted);
  parse('样刀Prime握柄 ×2');
  finish(response(line('Demo Prime Blade 9', 0, 0)));
  await setImmediate();
  assert.match(html(), /value="2"/);
  assert.doesNotMatch(html(), /Blade 9/);
});

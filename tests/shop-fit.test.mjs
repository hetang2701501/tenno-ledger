import test from 'node:test';
import assert from 'node:assert/strict';
import { basket, handleShopping, shopping } from '../web/lib/shopping.mjs';
import { buildRelicIndex } from '../web/lib/model.mjs';

// 全部为合成货单和内存状态，不读取真实库存或浏览器缓存。
Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: undefined });
let start = Date.now() - 60000;
const item = (key, kind = '模组', priority = 1, ducats = 5, credits = 20) =>
  ({ key, name: key, kind, priority, ducats, credits, reason: '原建议' });

function fixture(items, data = {}) {
  const visit = { start: start++, end: Date.now() + 60000, items };
  const stock = new Map();
  const ctx = { state: { baro: visit, wish: [] }, ui: {}, invCount: key => stock.get(key) || 0,
    derived: () => data, setUI: patch => Object.assign(ctx.ui, patch) };
  const act = (name, arg, value) => handleShopping(ctx, `baro-${name}`, arg,
    { value, checked: true, closest: () => ({ id: `baro-${visit.start}` }) });
  const html = () => shopping(ctx, visit);
  const rows = () => [...html().matchAll(/data-act="baro-pick" data-arg="([^"]+)"/g)].map(m => m[1]);
  const extra = () => html().match(/data-act="baro-add" data-arg="([^"]+)"/)[1].replaceAll('&quot;', '"');
  const preference = value => act('preference', '', value);
  return { ctx, stock, act, html, rows, extra, preference, cart: () => basket(visit) };
}

test('偏好只调整推荐，想要靠前，库存和历史分别展示', () => {
  const f = fixture([item('实用'), item('新枪', '武器', 2), item('涂装', '外观', 3),
    item('旧枪', '武器'), item('旧剑', '武器'), item('库存'), item('目标', '其他', 3)]);
  f.preference('practical');
  f.ctx.state.profile = { items: [{ uniqueName: '旧枪', xp: 100 }], xpInfo: [{ uniqueName: '旧剑', xp: 1 }] };
  f.ctx.state.wish = ['目标', '库存'];
  f.stock.set('库存', 2);
  assert.deepEqual(f.rows(), ['目标', '实用', '新枪', '涂装', '旧枪', '旧剑', '库存']);
  assert.equal(f.html().match(/持有 ×2/g)?.length, 1);
  assert.equal(f.html().match(/历史经验<\/span>/g)?.length, 2);
  f.preference('mastery');
  assert.deepEqual(JSON.parse(f.extra()), ['目标', '新枪', '实用']);
  assert.match(f.html(), /未见训练记录/);
  f.preference('collection');
  assert.deepEqual(JSON.parse(f.extra()), ['目标', '涂装', '实用']);
  assert.match(f.html(), /符合收藏偏好/);
  assert.doesNotMatch(f.html(), /未拥有|从未训练/);
  assert.equal(f.cart().size, 0);
});

test('只按遗物路径关联缺件；同名商品不猜测，库存别名可阻止补选', () => {
  const relicIndex = buildRelicIndex([{ name: 'A1', uniqueName: '/R1' }]);
  const sets = [{ uniqueName: '/Set', missingRelevant: [{ name: '<连接器>', relics: [{ name: 'A1' }] }] }];
  const f = fixture([item('实用'), item('A1', '遗物', 2), item('/R1', '遗物', 2)], { relicIndex, sets });
  f.preference('practical');
  assert.deepEqual(JSON.parse(f.extra()), ['实用']); // 记录空白不等于确定需要。
  sets[0].haveParts = 1;
  assert.deepEqual(JSON.parse(f.extra()), ['/R1', '实用']);
  sets[0].haveParts = 0;
  f.ctx.state.wish.push('/Set');
  assert.deepEqual(JSON.parse(f.extra()), ['/R1', '实用']);
  assert.equal(f.html().match(/可能开出&lt;连接器&gt;/g)?.length, 1);
  f.stock.set('relic:A1', 1);
  assert.deepEqual(JSON.parse(f.extra()), ['实用']);
  sets[0].finishedCount = 1;
  assert.doesNotMatch(f.html(), /可能开出/);
});

test('双币分别限制，保留筛选外勾选，拒绝过期或篡改的补选列表', () => {
  const f = fixture([item('原选', '其他', 2), item('超现金', '模组', 1, 1, 21),
    item('超杜卡德', '模组', 1, 6, 1), item('合适'), item('已有'), item('隐藏', '其他')]);
  f.preference('practical');
  f.stock.set('已有', 1);
  f.act('pick', '原选');
  f.act('kind', '', '模组');
  f.act('budget', 'ducats', '10');
  f.act('budget', 'credits', '40');
  const arg = f.extra();
  assert.deepEqual(JSON.parse(arg), ['合适']);
  f.act('add', '["超现金"]');
  assert.equal(f.cart().size, 1);
  f.act('budget', 'credits', '0');
  f.act('add', arg);
  assert.equal(f.cart().size, 1);
  f.act('budget', 'credits', '40');
  f.act('add', f.extra());
  assert.deepEqual(f.cart(), { size: 2, ducats: 10, credits: 40, need: 0, missingCredits: 0 });
});

test('显式零不同于空白，重复键不参与批量补选', () => {
  const f = fixture([item('普通'), item('只收现金', '模组', 1, 0, 5), item('重复'), item('重复')]);
  f.act('budget', 'ducats', '0');
  assert.deepEqual(JSON.parse(f.extra()), ['只收现金']);
  f.act('budget', 'ducats', '');
  assert.deepEqual(JSON.parse(f.extra()), ['只收现金', '普通']);
  assert.equal(f.cart().size, 0);
});

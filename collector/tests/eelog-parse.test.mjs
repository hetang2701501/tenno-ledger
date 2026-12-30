// EE.log 解析器单元测试（自造样例，qa 可复用）。
//   node --test collector/
//
// 样例来源说明：
//   - fixtures/sample-ee.log 里"已验证格式"的行，形状抄自本机真实 EE.log
//     （build 2026.12.16.14.24），但物品路径、伙伴名、金额都是自造的。
//   - reward / trade 两类行是**自造样例**（真实日志本会话里没出现），测试只保证
//     "规则按预期工作"，不代表真实格式已验证。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createParser, parseUtcStamp } from '../eelog-parse.mjs';
import { LINE_RE, RULES } from '../eelog-patterns.mjs';
import { tailOnce } from '../eelog-tail.mjs';
import { assertClean, sanitizeItem } from '../sanitize.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE = path.join(HERE, 'fixtures', 'sample-ee.log');

function fixtureLines() {
  return fs.readFileSync(FIXTURE, 'utf8').split('\n').filter((l) => l.length > 0);
}

function parseFixture() {
  const p = createParser();
  p.feedLines(fixtureLines());
  return p;
}

test('行头正则：时间戳 / 来源 / 级别 / 正文', () => {
  const m = LINE_RE.exec('875.630 Sys [Info]: Created /Lotus/Interface/PurchaseCelebration.swf');
  assert.ok(m);
  assert.equal(m[1], '875.630');
  assert.equal(m[2], 'Sys');
  assert.equal(m[3], 'Info');
  assert.equal(m[4], 'Created /Lotus/Interface/PurchaseCelebration.swf');
});

test('行头正则：容忍行首杂字符与 CRLF', () => {
  assert.ok(LINE_RE.exec('!1236.512 Script [Info]: EndOfMatch.lua - Close\r'));
  assert.equal(LINE_RE.exec('   missionType=MT_DEFENSE'), null);
});

test('parseUtcStamp 解析日志里的 UTC 起点', () => {
  assert.equal(parseUtcStamp('Thu Dec 17 10:54:34 2026'), Date.UTC(2026, 11, 17, 10, 54, 34));
  assert.equal(parseUtcStamp('乱码'), null);
});

test('样例解析：各类记录数量与内容', () => {
  const p = parseFixture();
  const { records, stats, state } = p;

  assert.equal(state.build, '2026.12.16.14.24');
  assert.equal(state.sessionStart, '2026-12-17T10:54:34.000Z');

  // 铸造：只有"铸造厂窗口打开期间"的 spot-build 才算，且标 heuristic
  assert.equal(records.foundry.length, 1);
  assert.deepEqual(
    { item: records.foundry[0].item, count: records.foundry[0].count, confidence: records.foundry[0].confidence },
    { item: '/Lotus/Types/Recipes/WarframeRecipes/ExampleSuitBlueprint', count: 1, confidence: 'heuristic' },
  );
  assert.equal(stats.dropped['foundry.outside-window'], 1);

  // 购买：配对成功 1 条；超时未配对 1 条（没有 item 字段，只有 note）
  assert.equal(records.purchases.length, 2);
  assert.equal(records.purchases[0].item, '/Lotus/StoreItems/Upgrades/Mods/Pistol/ExampleMod');
  assert.equal(records.purchases[0].at, '2026-12-17T10:58:04.000Z');
  assert.equal(records.purchases[1].item, undefined);
  assert.equal(records.purchases[1].note, 'item-unknown');
  assert.equal(stats.dropped['purchase.unpaired'], 1);

  // 现金：只收 >0 的变动
  assert.equal(records.credits.length, 1);
  assert.equal(records.credits[0].amount, 4800);
  assert.equal(records.credits[0].source, 'mission-credits');
  assert.equal(stats.dropped['credits.zero'], 1);

  // 未验证规则：奖励 / 交易
  assert.equal(records.rewards.length, 1);
  assert.equal(records.rewards[0].item, '/Lotus/StoreItems/Types/Recipes/Weapons/ExampleBlueprint');
  assert.equal(records.rewards[0].count, 2);
  assert.equal(records.rewards[0].confidence, 'unverified-format');

  assert.equal(records.trades.length, 1);
  assert.equal(records.trades[0].confidence, 'unverified-format');
  assert.deepEqual(records.trades[0].items, [{ item: '/Lotus/Types/Items/MiscItems/ExampleItem' }]);
});

test('样例解析：统计计数（无法识别的行只计数，不抛错）', () => {
  const { stats } = parseFixture();
  assert.equal(stats.lines, 20);
  assert.equal(stats.entries, 17);
  assert.equal(stats.continuation, 3); // 多行弹窗的后续 3 行
  assert.equal(stats.malformed, 0);
  assert.equal(stats.unrecognized, 3); // 1 行渲染日志 + 2 行纯 UI 弹窗（含默认关闭的 dialog-currency）
  assert.equal(stats.matched['purchase-dialog'], 2);
  assert.equal(stats.matched['purchase-confirm'], 2);
  assert.equal(stats.matched['mission-credits'], 1);
  assert.equal(stats.matched['foundry-open'], 1);
  assert.equal(stats.matched['recipe-spot-build'], 2);
  assert.equal(stats.matched['trade-dialog'], 1);
  assert.equal(stats.matched['got-reward'], 1);
});

test('输出里不出现身份信息（伙伴名 / 本地化弹窗文本都不采集）', () => {
  const p = parseFixture();
  const json = JSON.stringify(p.records);
  assert.ok(!json.includes('ExamplePartnerName'));
  assert.ok(!json.includes('FUSION_POINTS'));
  assert.ok(!json.includes('融铸'));
  assert.doesNotThrow(() => assertClean(p.records));
});

test('未知 / 乱码行不会让解析器崩掉', () => {
  const p = createParser();
  const junk = [
    '',
    '这不是日志',
    '99999999999.9 Sys [Info]: x',
    '12.5 Sys [Info]: Created /Lotus/Interface/PurchaseCelebration.swf',
    ' ',
    '\u0000\u0001',
  ];
  assert.doesNotThrow(() => p.feedLines(junk));
  assert.equal(p.records.purchases.length, 1);
  assert.equal(p.records.purchases[0].note, 'item-unknown');
});

test('sanitizeItem 只放行 /Lotus/ 路径', () => {
  assert.equal(sanitizeItem('/Lotus/Types/Items/MiscItems/FormaUmbra'), '/Lotus/Types/Items/MiscItems/FormaUmbra');
  assert.equal(sanitizeItem('Forma Umbra'), null);
  assert.equal(sanitizeItem('/Lotus/../etc/passwd'), null);
  assert.equal(sanitizeItem('/Lotus/x y'), null);
  assert.equal(sanitizeItem('/Lotus/Types/Items/'), null);
  assert.equal(sanitizeItem(42), null);
});

test('assertClean 拒绝身份字段与身份形状的值', () => {
  assert.throws(() => assertClean({ accountId: 'x' }), /身份字段/);
  assert.throws(() => assertClean({ item: '0123456789abcdef01234567' }), /身份信息/);
  assert.throws(() => assertClean({ note: 'host 45.195.23.87:16639' }), /身份信息/);
  assert.throws(() => assertClean({ note: 'someone@example.com' }), /身份信息/);
  assert.doesNotThrow(() => assertClean({ build: '2026.12.16.14.24' }));
  assert.doesNotThrow(() => assertClean({ item: '/Lotus/Types/Items/MiscItems/FormaUmbra' }));
});

test('规则表自检：每条规则都有 id / kind / re / verified / sample', () => {
  for (const r of RULES) {
    assert.equal(typeof r.id, 'string');
    assert.equal(typeof r.kind, 'string');
    assert.ok(r.re instanceof RegExp);
    assert.equal(typeof r.verified, 'boolean');
    assert.equal(typeof r.sample, 'string');
  }
});

test('tailOnce：增量、幂等、轮转', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tenno-eelog-'));
  const logPath = path.join(dir, 'EE.log');
  const stateDir = path.join(dir, 'state');
  fs.writeFileSync(logPath, `${fixtureLines().join('\n')}\n`, 'utf8');

  const first = tailOnce({ logPath, stateDir });
  assert.equal(first.ok, true);
  assert.equal(first.newLines, 20);
  assert.equal(first.summary.purchases.length, 2);
  assert.equal(first.summary.credits.length, 1);

  // 第二次跑：没有新行，记录不重复
  const second = tailOnce({ logPath, stateDir });
  assert.equal(second.newLines, 0);
  assert.equal(second.summary.purchases.length, 2);

  // 追加新行：只处理增量
  fs.appendFileSync(
    logPath,
    '700.000 Script [Info]: EndOfMatch.lua: NotifyTagMultiple(MISSION_REWARD_CREDITS): 100\n',
    'utf8',
  );
  const third = tailOnce({ logPath, stateDir });
  assert.equal(third.newLines, 1);
  assert.equal(third.summary.credits.length, 2);
  assert.equal(third.summary.credits[1].amount, 100);

  // 游戏重启：日志被重置（文件变短）⇒ 新会话，旧记录保留
  fs.writeFileSync(
    logPath,
    [
      '0.071 Sys [Diag]: Build Label: 2026.12.20.10.00 Retail Windows x64 [Stripped]',
      '0.074 Sys [Diag]: Current time: Sun Dec 20 10:00:00 2026 [UTC: Sun Dec 20 02:00:00 2026]',
      '10.000 Script [Info]: EndOfMatch.lua: NotifyTagMultiple(MISSION_REWARD_CREDITS): 200',
      '',
    ].join('\n'),
    'utf8',
  );
  const fourth = tailOnce({ logPath, stateDir });
  assert.equal(fourth.rotated, true);
  assert.equal(fourth.summary.credits.length, 3);
  assert.equal(fourth.summary.build, '2026.12.20.10.00');
  assert.equal(fourth.summary.session, '2026-12-20T02:00:00.000Z');
  assert.equal(fourth.summary.since, '2026-12-17T10:54:34.000Z'); // since 不随轮转改变

  // 半行不算完整行：写到一半的日志不会产生记录，也不会丢数据
  fs.appendFileSync(logPath, '20.000 Script [Info]: EndOfMatch.lua: NotifyTag', 'utf8');
  const fifth = tailOnce({ logPath, stateDir });
  assert.equal(fifth.newLines, 0);
  fs.appendFileSync(logPath, 'Multiple(MISSION_REWARD_CREDITS): 300\n', 'utf8');
  const sixth = tailOnce({ logPath, stateDir });
  assert.equal(sixth.newLines, 1);
  assert.equal(sixth.summary.credits.at(-1).amount, 300);

  // 落盘内容里没有日志路径（路径含 Windows 用户名）
  const stateText = fs.readFileSync(path.join(stateDir, 'eelog-state.json'), 'utf8');
  assert.ok(!stateText.includes(dir));
  assert.doesNotThrow(() => assertClean(JSON.parse(stateText)));

  fs.rmSync(dir, { recursive: true, force: true });
});

test('tailOnce：日志不存在时不写盘、返回 log-not-found', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tenno-eelog-'));
  const r = tailOnce({ logPath: path.join(dir, 'nope.log'), stateDir: path.join(dir, 'state') });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'log-not-found');
  assert.equal(fs.existsSync(path.join(dir, 'state')), false);
  fs.rmSync(dir, { recursive: true, force: true });
});

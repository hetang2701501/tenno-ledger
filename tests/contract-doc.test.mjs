// 契约文档漂移守卫：docs/ARCHITECTURE.md 是唯一契约，测试里固化的每一条"坑"都必须在文档里找得到出处。
// 谁改了契约而没同步测试（或反过来），这里会红。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { repoPath, repoRel } from './helpers/env.mjs';
import { CONTRACT_ROUTES, missingRoutes } from './helpers/routes.mjs';

const docPath = repoPath('docs', 'ARCHITECTURE.md');
const doc = existsSync(docPath) ? readFileSync(docPath, 'utf8') : null;

const SKIP_NO_DOC = 'docs/ARCHITECTURE.md 不存在。解除条件：lead 恢复契约文档';

test('契约文档存在且仍声明"子代理不得擅自修改"', (t) => {
  if (!doc) {
    t.skip(SKIP_NO_DOC);
    return;
  }
  assert.match(doc, /不得擅自修改本文件的契约/);
  assert.match(doc, /架构与契约/);
});

test('契约 §4 公式条款仍在文档里（K=1000/500、cap=40、守护武器路径、equipTime、6·K）', (t) => {
  if (!doc) {
    t.skip(SKIP_NO_DOC);
    return;
  }
  const clauses = [
    ['K = 1000', '战甲 / Archwing / Sentinel / Pet 的亲和系数'],
    ['K = 500', '其余武器类的亲和系数'],
    ['rankOf', '等级公式'],
    ['xpForRank', 'K·n²'],
    ['xpForMax', '满级所需累计亲和'],
    ['maxLevelCap = 40', '30 级 ≠ 满级'],
    ['/Lotus/Types/Sentinels/SentinelWeapons/', '守护武器路径段'],
    ['equipTime', '主力判定按 equipTime 降序'],
    ['6 * K', '单件满级段位贡献'],
    ['isqrt', '整数平方根'],
  ];
  const missing = clauses.filter(([needle]) => !doc.includes(needle)).map(([needle, why]) => `${needle}（${why}）`);
  assert.deepEqual(missing, [], `契约文档缺少这些条款，测试与契约可能已经漂移：\n${missing.join('\n')}`);
});

test('契约 §2 路由表与测试里的 CONTRACT_ROUTES 一致（防契约漂移）', (t) => {
  if (!doc) {
    t.skip(SKIP_NO_DOC);
    return;
  }
  // 文档把 /api/data/* 写成 `/api/data/{items,relics,...}`，用宽容匹配
  const missing = missingRoutes(doc);
  assert.deepEqual(missing, [], `契约 §2 缺少路由：${missing.join(', ')}`);
  assert.equal(CONTRACT_ROUTES.length, 10);
});

test('契约 §2/§3 关键字段名仍在文档里（ProfileView / MasteryRow / MEMORY_READER_DISABLED / stale）', (t) => {
  if (!doc) {
    t.skip(SKIP_NO_DOC);
    return;
  }
  const needles = [
    'ProfileView', 'MasteryRow', 'MEMORY_READER_DISABLED', 'stale',
    'xpInfo', 'mains', 'totals', 'unmasteredOwnedCount', 'formaHint',
    'maxLevelCap', 'masterable', 'tradable', 'vaulted',
  ];
  const missing = needles.filter((needle) => !doc.includes(needle));
  assert.deepEqual(missing, [], `契约文档缺少字段名：${missing.join(', ')}`);
});

test('契约 §6 测试约定仍要求 node --test 与只读自检', (t) => {
  if (!doc) {
    t.skip(SKIP_NO_DOC);
    return;
  }
  assert.match(doc, /node --test tests\//);
  assert.match(doc, /只读自检/);
  assert.match(doc, /守护武器不抢主力槽/);
});

test('README 的分工表仍把 tests/ 划给 qa（防止写作用域漂移）', (t) => {
  const readmePath = repoPath('README.md');
  if (!existsSync(readmePath)) {
    t.skip('README.md 不存在。解除条件：lead 恢复 README');
    return;
  }
  const readme = readFileSync(readmePath, 'utf8');
  assert.match(readme, /`qa`/);
  assert.match(readme, /`tests\/`/);
  assert.match(readme, /node --test tests\//);
});

test('共享公式文件仍在 shared/formulas.mjs，且声明自己是唯一实现', (t) => {
  const path = repoPath('shared', 'formulas.mjs');
  if (!existsSync(path)) {
    t.skip('shared/formulas.mjs 不存在。解除条件：lead 恢复共享公式');
    return;
  }
  const source = readFileSync(path, 'utf8');
  assert.match(source, /唯一实现/);
  assert.match(source, /export function rankOf/);
  assert.match(source, /export function xpForRank/);
  assert.match(source, /export function xpForMax/);
  assert.match(source, /export function isMaxed/);
  assert.match(source, /export function xpToNextRank/);
  assert.match(source, /export function xpToMax/);
  assert.match(source, /export function formaCount/);
  assert.match(source, /export function masteryProgress/);
  assert.match(source, /export function isSentinelWeapon/);
  assert.equal(repoRel(path), 'shared/formulas.mjs');
});

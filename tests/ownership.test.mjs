// 拥有状态唯一真源的语义回归（ARCHITECTURE §6.3）。
// 这里的每条断言都对应一次"用户指出标错"的事故——别改语义，改了先改文档。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isHeld, isMastered, isDevoured, isCollected, productCount, cornerBadge, ownershipKind, summarizeOwnership } from '../web/lib/ownership.mjs';

const base = { state: 'missing', finishedCount: 0, setCount: 0, mastered: false, devoured: false, offer: null, vaulted: false };

test('已掌握 = 满经验，与是否持有无关', () => {
  assert.equal(isMastered({ ...base, mastered: true }), true);
  assert.equal(isMastered({ ...base }), false);
});

test('吞噬 = 官方记录确认；成品在库时仍标吞噬（官方记录优先）', () => {
  assert.equal(isDevoured({ ...base, devoured: true }), true);
  assert.equal(isDevoured({ ...base, finishedCount: 1 }), false, '成品在库但无记录 ⇒ 不是吞噬');
});

test('Caliban Prime 事故回归：成品在库 + 已掌握 ⇒ 不是吞噬，也不是未收集', () => {
  const caliban = { ...base, state: 'owned', finishedCount: 1, mastered: true, xp: 21532929 };
  assert.equal(isDevoured(caliban), false);
  assert.equal(isCollected(caliban), false);
  assert.equal(isHeld(caliban), true);
  assert.equal(ownershipKind(caliban), 'held-mastered');
});

test('未收集·已掌握 = 已掌握 + 成品 0 + 不是吞噬', () => {
  assert.equal(isCollected({ ...base, mastered: true }), true);
  assert.equal(isCollected({ ...base, mastered: true, devoured: true }), false, '吞噬的不算未收集');
  assert.equal(isCollected({ ...base, mastered: true, finishedCount: 1 }), false, '在库的不算未收集');
  assert.equal(isCollected({ ...base }), false, '未掌握的不算');
});

test('持有 = 成品 ≥ 1 或 部件齐套', () => {
  assert.equal(isHeld({ ...base, finishedCount: 1 }), true);
  assert.equal(isHeld({ ...base, setCount: 1 }), true);
  assert.equal(isHeld({ ...base }), false);
});

test('右上角徽标优先级：吞噬 > 未收集 > ×N > 重生 > 入库', () => {
  assert.equal(cornerBadge({ ...base, devoured: true, offer: {}, vaulted: true }), 'devoured');
  assert.equal(cornerBadge({ ...base, mastered: true, offer: {} }), 'collected');
  assert.equal(cornerBadge({ ...base, finishedCount: 3, offer: {}, vaulted: true }), 'count');
  assert.equal(cornerBadge({ ...base, offer: { aya: 1 }, vaulted: true }), 'resurgence');
  assert.equal(cornerBadge({ ...base, vaulted: true }), 'vaulted');
  assert.equal(cornerBadge({ ...base }), null);
  assert.equal(productCount({ ...base, finishedCount: 2 }), 2);
});

test('批量统计与单个判定一致', () => {
  const entries = [
    { ...base, state: 'owned', finishedCount: 1 },               // held
    { ...base, state: 'owned', setCount: 1 },                    // held + set
    { ...base, state: 'owned', finishedCount: 1, mastered: true }, // held + mastered
    { ...base, mastered: true, devoured: true },                 // mastered + devoured
    { ...base, mastered: true },                                 // mastered + collected
    { ...base, state: 'owned', finishedCount: 2 },               // held + multi
    { ...base, state: 'partial' },                               // partial
  ];
  const s = summarizeOwnership(entries);
  assert.equal(s.total, 7);
  assert.equal(s.held, 4);
  assert.equal(s.set, 1);
  assert.equal(s.mastered, 3);
  assert.equal(s.devoured, 1);
  assert.equal(s.collected, 1);
  assert.equal(s.multi, 1);
  assert.equal(s.partial, 1);
});

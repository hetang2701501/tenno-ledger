// 只读自检（必测重点 4）：
//   1. 静态扫描整个仓库（除 tests/ 自身）不得出现写内存 / 注入 / 提权类 API；
//   2. 凡是要开进程句柄的文件，必须能证明"只申请读权限"；
//   3. collector/selfcheck.mjs 必须能跑通（不存在则 skip，并写明解除条件）。
//
// 边界说明：静态扫描只能证伪"引用了写内存 API"，无法证明"申请的权限位是只读"——
// 后者靠 collector 的运行时断言（readmem.ps1 读回 GrantedAccess 掩码）与 selfcheck。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join, sep } from 'node:path';
import { repoPath, repoRel, walkRepo, tryRead, runNode, testsDir, importOptional, exportOf, clip } from './helpers/env.mjs';
import { NETWORK_CALL_PATTERNS, UPSTREAM_HOSTS, WRITE_MEMORY_APIS } from './helpers/patterns.mjs';

/** tests/ 之外的仓库文本文件（tests/ 里的模式清单会命中自己，必须排除） */
function repoTextFiles() {
  const { files, skippedLarge } = walkRepo({ roots: ['.'] });
  const targets = files.filter((file) => !file.startsWith(testsDir + sep));
  return { targets, skippedLarge };
}

/** 白名单：某文件确实需要在源码里提到某个 API 时，由 lead 评审后登记到这里 */
function readAllowlist() {
  const path = repoPath('tests', 'readonly-allowlist.json');
  if (!existsSync(path)) return [];
  try {
    const parsed = JSON.parse(tryRead(path) ?? '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

const ALLOWLIST = readAllowlist();

function isAllowed(rel, api) {
  return ALLOWLIST.some((entry) => {
    if (entry?.file !== rel) return false;
    const apis = Array.isArray(entry.apis) ? entry.apis : [];
    return apis.includes('*') || apis.includes(api);
  });
}

function allowlistedFile(rel) {
  return ALLOWLIST.some((entry) => entry?.file === rel);
}

test('只读自检：全仓库没有任何文件引用写内存 / 注入 / 提权 API', () => {
  const { targets, skippedLarge } = repoTextFiles();
  const hits = [];

  for (const file of targets) {
    const text = tryRead(file);
    if (text === null) continue;
    const rel = repoRel(file);
    for (const api of WRITE_MEMORY_APIS) {
      if (!text.includes(api)) continue;
      if (isAllowed(rel, api)) continue;
      hits.push(`${rel} 引用了 ${api}`);
    }
  }

  assert.deepEqual(hits, [], `发现禁止的写内存/注入 API：\n${hits.join('\n')}`);
  assert.ok(targets.length > 0, '扫描范围不应为空（至少应包含 docs/ shared/ README.md package.json）');
  if (skippedLarge.length) {
    // 超过 8MB 的文本文件没被扫描；data/ 巨型快照如果真含这些 API 字符串会被漏掉
    assert.ok(skippedLarge.length < 20, `有 ${skippedLarge.length} 个大文件未扫描：${skippedLarge.join(', ')}`);
  }
});

test('只读自检：白名单文件必须写明理由，且理由不能为空', () => {
  for (const entry of ALLOWLIST) {
    assert.ok(typeof entry?.file === 'string' && entry.file, '白名单条目必须有 file');
    assert.ok(typeof entry?.reason === 'string' && entry.reason.trim().length >= 10, `${entry.file} 的白名单条目缺少理由`);
    assert.ok(Array.isArray(entry.apis) && entry.apis.length > 0, `${entry.file} 的白名单条目缺少 apis`);
    assert.ok(existsSync(repoPath(entry.file)), `白名单里的 ${entry.file} 已不存在，请删除该条目`);
  }
});

test('只读自检：凡是要开进程句柄的文件，都必须能证明"只申请读权限"', () => {
  const { targets } = repoTextFiles();
  const offenders = [];
  const evidence = [];

  for (const file of targets) {
    const text = tryRead(file);
    if (text === null) continue;
    if (!/OpenProcess|ReadProcessMemory/.test(text)) continue;
    const rel = repoRel(file);
    if (allowlistedFile(rel)) continue; // 只读自检脚本自己会在清单里提到这些名字
    const readOnly = /PROCESS_VM_READ|0x0010|PROCESS_QUERY_LIMITED_INFORMATION/.test(text);
    if (!readOnly) offenders.push(`${rel} 开了进程句柄但没有任何只读权限位证据`);
    else evidence.push(rel);
  }

  assert.deepEqual(offenders, [], offenders.join('\n'));
  // 没有 M1 实现时 evidence 为空也允许（默认完全不碰游戏进程）
  if (evidence.length) {
    assert.ok(
      evidence.every((rel) => !rel.includes('node_modules')),
      'native 辅助不应来自 node_modules',
    );
  }
});

test('只读自检：仓库里不得出现自带的 node_modules / 第三方依赖目录', () => {
  const { targets } = repoTextFiles();
  const offenders = targets.filter((file) => /(^|[\\/])node_modules[\\/]/.test(file));
  assert.deepEqual(offenders.map(repoRel), [], '契约 §0.1 零依赖：不应提交 node_modules');
});

const selfcheckPath = repoPath('collector', 'selfcheck.mjs');
const selfcheckSource = existsSync(selfcheckPath) ? tryRead(selfcheckPath) : null;
const selfcheckLooksOnline = selfcheckSource
  ? NETWORK_CALL_PATTERNS.some((re) => re.test(selfcheckSource)) || UPSTREAM_HOSTS.some((host) => selfcheckSource.includes(host))
  : false;

test('只读自检：collector/selfcheck.mjs 可执行且退出码为 0', {
  skip: !selfcheckSource
    ? 'collector/selfcheck.mjs 尚未交付（collector 代理正在写 native/ 与 M1）。解除条件：collector 提供 `node collector/selfcheck.mjs`，自检通过时退出码 0'
    : selfcheckLooksOnline
      ? 'collector/selfcheck.mjs 含联网调用特征，QA 不得触发上游请求。解除条件：自检脚本改为纯离线（只做静态核验）'
      : false,
}, (t) => {
  const result = runNode(selfcheckPath, [], { timeout: 120_000 });
  t.diagnostic(`selfcheck 输出：${clip(result.stdout || result.stderr, 600)}`);
  assert.equal(result.timedOut, false, 'selfcheck 不应超时');
  assert.equal(result.status, 0, `selfcheck 失败（status=${result.status}）：\n${clip(result.stdout)}\n${clip(result.stderr)}`);
});

test('只读自检：collector/selfcheck.mjs 若导出自检函数，调用它不得抛错', async (t) => {
  const loaded = await importOptional('collector/selfcheck.mjs');
  if (!loaded.ok) {
    t.skip(loaded.reason.includes('不存在')
      ? 'collector/selfcheck.mjs 尚未交付。解除条件：collector 提供自检模块'
      : `collector/selfcheck.mjs 无法 import：${loaded.reason}。解除条件：模块可被 Node 直接 import`);
    return;
  }
  const candidates = ['selfcheck', 'runSelfcheck', 'run', 'check', 'main'].filter((name) => typeof exportOf(loaded.mod, name) === 'function');
  if (!candidates.length) {
    t.skip('collector/selfcheck.mjs 没有导出可调用的自检函数（selfcheck/runSelfcheck/run/check/main）。解除条件：导出其一，或由 lead 在契约里固定导出名');
    return;
  }
  const fn = exportOf(loaded.mod, candidates[0]);
  const result = await fn();
  if (result && typeof result === 'object' && 'ok' in result) {
    assert.notEqual(result.ok, false, `自检未通过：${clip(JSON.stringify(result))}`);
  }
});

test('只读自检：采集器脱敏白名单不接收身份字段（契约 §0.5）', async (t) => {
  const loaded = await importOptional('collector/sanitize.mjs');
  if (!loaded.ok) {
    t.skip(`collector/sanitize.mjs 不可用（${loaded.reason}）。解除条件：collector 交付脱敏模块`);
    return;
  }
  const { assertClean, pick, RECORD_SHAPE, INVENTORY_ITEM_SHAPE } = loaded.mod;
  if (typeof assertClean !== 'function' || typeof pick !== 'function') {
    t.skip('collector/sanitize.mjs 缺少 assertClean / pick 导出。解除条件：补齐导出');
    return;
  }

  // 白名单：不在 shape 里的键一律丢弃
  const dirty = {
    item: '/Lotus/Types/Weapons/SyntheticPrimary',
    count: 2,
    accountId: '0'.repeat(24),
    displayName: 'SyntheticTenno',
    email: 'x@example.invalid',
    platinum: 999,
  };
  const cleaned = pick(dirty, RECORD_SHAPE);
  assert.deepEqual(Object.keys(cleaned).sort(), ['count', 'item']);
  assert.equal(cleaned.item, '/Lotus/Types/Weapons/SyntheticPrimary');
  assert.equal(cleaned.count, 2);

  // 兜底：真漏了身份字段就抛错（写盘前调用）
  assert.throws(() => assertClean({ accountId: 'x' }), /身份/);
  assert.throws(() => assertClean({ note: '0'.repeat(24) }), /身份/);
  assert.throws(() => assertClean({ note: 'a@b.co' }), /身份/);
  assert.doesNotThrow(() => assertClean(cleaned));

  // M1 采集结果的形状
  const inv = pick({ uniqueName: '/Lotus/Types/Weapons/SyntheticPrimary', count: 3, xp: 450000, player: 'x' }, INVENTORY_ITEM_SHAPE);
  assert.deepEqual(inv, { uniqueName: '/Lotus/Types/Weapons/SyntheticPrimary', count: 3, xp: 450000 });
});

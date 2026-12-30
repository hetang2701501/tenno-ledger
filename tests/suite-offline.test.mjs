// 测试套件自身的纪律：**回归测试绝不能请求任何上游 API**（尤其 DE profile 接口，DE 按客户端指纹封禁）。
// 本文件扫描 tests/ 下的全部 .mjs（除存放模式清单的 helpers/patterns.mjs）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { repoRel, testsDir, walkRepo, tryRead } from './helpers/env.mjs';
import { UPSTREAM_HOSTS } from './helpers/patterns.mjs';

const { files } = walkRepo({ roots: ['tests'] });
const sources = files.filter((file) => /\.(mjs|js|cjs)$/.test(file));
const SELF = 'tests/helpers/patterns.mjs';

test('tests/ 里不得出现任何上游主机名', () => {
  const offenders = [];
  for (const file of sources) {
    const rel = repoRel(file);
    if (rel === SELF) continue; // 模式清单本身要列出这些主机名
    const text = tryRead(file) ?? '';
    for (const host of UPSTREAM_HOSTS) {
      if (text.includes(host)) offenders.push(`${rel} 出现上游主机 ${host}`);
    }
  }
  assert.deepEqual(offenders, [], `测试套件不得硬编码上游主机：\n${offenders.join('\n')}`);
});

test('tests/ 里出现的 http(s) URL 只能是 127.0.0.1 / localhost', () => {
  const offenders = [];
  for (const file of sources) {
    const rel = repoRel(file);
    if (rel === SELF) continue;
    const text = tryRead(file) ?? '';
    for (const match of text.match(/https?:\/\/[^\s'"`)]+/g) ?? []) {
      if (/^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])/.test(match)) continue;
      offenders.push(`${rel} → ${match}`);
    }
  }
  assert.deepEqual(offenders, [], `测试里只允许本机地址：\n${offenders.join('\n')}`);
});

test('tests/ 里任何 fetch( 调用都必须只用于本机（同一文件必须出现 127.0.0.1）', () => {
  const offenders = [];
  for (const file of sources) {
    const rel = repoRel(file);
    if (rel === SELF) continue;
    const text = tryRead(file) ?? '';
    if (!/fetch\s*\(/.test(text)) continue;
    if (!text.includes('127.0.0.1') && !text.includes('localhost')) {
      offenders.push(`${rel} 调用了 fetch( 但没有任何本机地址`);
    }
  }
  assert.deepEqual(offenders, [], offenders.join('\n'));
});

test('tests/ 不直接 import node:https（只允许 server 自己用）', () => {
  const offenders = [];
  for (const file of sources) {
    const rel = repoRel(file);
    const text = tryRead(file) ?? '';
    if (/from\s+['"]node:https['"]/.test(text)) offenders.push(rel);
  }
  assert.deepEqual(offenders, []);
});

test('tests/ 自己的 import 全部是相对路径或 node: 内置模块（零依赖）', () => {
  const offenders = [];
  const patterns = [
    /(?:^|\n)\s*import\s+[^'"\n]*?from\s*['"]([^'"]+)['"]/g,
    /(?:^|\n)\s*export\s+[^'"\n]*?from\s*['"]([^'"]+)['"]/g,
    /import\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
  ];
  for (const file of sources) {
    const text = tryRead(file) ?? '';
    for (const pattern of patterns) {
      pattern.lastIndex = 0;
      let match;
      while ((match = pattern.exec(text)) !== null) {
        const spec = match[1];
        if (spec.startsWith('.') || spec.startsWith('node:')) continue;
        offenders.push(`${repoRel(file)} → ${spec}`);
      }
    }
  }
  assert.deepEqual(offenders, []);
});

test('子进程调用只允许跑仓库内的 node 脚本（不得跑 curl / Invoke-WebRequest 等联网命令）', () => {
  const offenders = [];
  for (const file of sources) {
    const rel = repoRel(file);
    if (rel === 'tests/suite-offline.test.mjs') continue; // 本文件自己要在模式里写出这些命令名
    const text = tryRead(file) ?? '';
    for (const bad of ['curl ', 'Invoke-WebRequest', 'wget ', 'Invoke-RestMethod']) {
      if (text.includes(bad)) offenders.push(`${rel} 出现 ${bad.trim()}`);
    }
  }
  assert.deepEqual(offenders, []);
});

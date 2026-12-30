// 契约 §0.1 零依赖 / 不打包 / 不用 CDN，以及 §4「公式唯一实现」的静态守卫。
// 这些都是"结构性"约束，只能靠扫描源码证明。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import { repoPath, repoRel, walkRepo, tryRead, testsDir } from './helpers/env.mjs';
import {
  FORMULA_DEFINITION_RE,
  FORMULA_IMPORT_RE,
  FORMULA_MATH_PATTERNS,
  IMPORT_SPECIFIER_PATTERNS,
  XP_TOKEN_RE,
} from './helpers/patterns.mjs';

function sourceFiles(roots) {
  const { files } = walkRepo({ roots });
  return files.filter((file) => /\.(mjs|js|cjs|ts)$/.test(file));
}

function importSpecifiers(text) {
  const found = [];
  for (const pattern of IMPORT_SPECIFIER_PATTERNS) {
    pattern.lastIndex = 0;
    let match;
    while ((match = pattern.exec(text)) !== null) {
      if (match[1]) found.push(match[1]);
    }
  }
  return found;
}

test('§0.1 零依赖：所有 import/require 说明符必须是相对路径或 node: 内置模块', () => {
  const files = sourceFiles(['shared', 'server', 'tools', 'collector', 'web', 'tests']);
  const offenders = [];
  for (const file of files) {
    const text = tryRead(file);
    if (text === null) continue;
    for (const spec of importSpecifiers(text)) {
      const ok = spec.startsWith('.') || spec.startsWith('/') || spec.startsWith('node:');
      if (!ok) offenders.push(`${repoRel(file)} → ${spec}`);
    }
  }
  assert.deepEqual(offenders, [], `发现非内置依赖（契约 §0.1 零依赖）：\n${offenders.join('\n')}`);
});

test('§0.1 零依赖：package.json 不声明任何 dependencies，仓库里没有 node_modules', () => {
  const pkgPath = repoPath('package.json');
  assert.ok(existsSync(pkgPath), 'package.json 应存在');
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
  for (const field of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) {
    const deps = pkg[field];
    if (!deps) continue;
    assert.deepEqual(Object.keys(deps), [], `package.json 不得声明 ${field}`);
  }
  assert.equal(pkg.type, 'module', '前后端都用原生 ES modules');
  assert.equal(existsSync(repoPath('node_modules')), false, '不应存在 node_modules');
});

test('§0.1 前端不用 CDN：web/ 的 HTML/CSS/JS 不得引用外链资源', (t) => {
  const webRoot = repoPath('web');
  if (!existsSync(webRoot)) {
    t.skip('web/ 尚未生成。解除条件：ui-dev 交付 web/');
    return;
  }
  const { files } = walkRepo({ roots: ['web'] });
  const offenders = [];
  for (const file of files) {
    const text = tryRead(file);
    if (text === null) continue;
    const rel = repoRel(file);
    text.split('\n').forEach((line, i) => {
      // 只看真正会加载资源的写法：<script src> / <link href> / @import / url() / import from
      if (/(src|href)\s*=\s*["']https?:\/\//i.test(line)) offenders.push(`${rel}:${i + 1} ${line.trim()}`);
      if (/@import\s+url\(\s*["']?https?:\/\//i.test(line)) offenders.push(`${rel}:${i + 1} ${line.trim()}`);
      if (/\bfrom\s+["']https?:\/\//.test(line)) offenders.push(`${rel}:${i + 1} ${line.trim()}`);
    });
  }
  assert.deepEqual(offenders, [], `发现外链资源（契约 §0.1 不用 CDN）：\n${offenders.join('\n')}`);
});

test('§4 公式唯一实现：shared/ 与 tests/ 之外不得重算等级公式', (t) => {
  const roots = ['server', 'tools', 'collector', 'web'].filter((root) => existsSync(repoPath(root)));
  if (!roots.length) {
    t.skip('server/ tools/ collector/ web/ 都不存在。解除条件：任一目录有源码后本检查自动生效');
    return;
  }
  const offenders = [];
  for (const file of sourceFiles(roots)) {
    if (file.startsWith(join(repoPath('shared'), sep))) continue;
    if (file.startsWith(testsDir + sep)) continue;
    const text = tryRead(file);
    if (text === null) continue;
    const rel = repoRel(file);
    const importsFormulas = FORMULA_IMPORT_RE.test(text);

    // 1) 自己开平方 / 自己算 cap² —— 只有同文件里出现 xp/affinity 才算重算
    if (XP_TOKEN_RE.test(text)) {
      for (const pattern of FORMULA_MATH_PATTERNS) {
        const match = text.match(pattern);
        if (match) {
          offenders.push(`${rel} 命中 ${pattern}（${match[0].trim()}）`);
          break;
        }
      }
    }

    // 2) 自己定义公式函数（哪怕名字一样）⇒ 另起炉灶
    const defined = text.match(FORMULA_DEFINITION_RE);
    if (defined) {
      offenders.push(`${rel} 自行定义了 ${defined[0].trim()}（必须 import shared/formulas.mjs）`);
    }
  }
  assert.deepEqual(
    offenders,
    [],
    '等级/经验公式只能在 shared/formulas.mjs 实现（契约 §4）。' +
      '若确属误报，请 lead 收窄 tests/helpers/patterns.mjs 里的 FORMULA_* 模式：\n' +
      offenders.join('\n'),
  );
});

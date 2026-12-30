// 重新生成 tests/fixtures/profile-view.expected.json（golden）。
// 用法：node tests/tools/regen-golden.mjs
//
// golden 由 tests/reference/profile-view.mjs + shared/formulas.mjs 计算得到，
// 是"契约参考输出"，**不是** server 的实际输出；server 就绪后应由 lead 决定
// 是否改为以 server 的纯函数输出为准（见 tests/README.md）。
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildProfileView } from '../reference/profile-view.mjs';

const testsDir = dirname(dirname(fileURLToPath(import.meta.url)));
const fixtures = join(testsDir, 'fixtures');

const profile = JSON.parse(readFileSync(join(fixtures, 'profile.synthetic.json'), 'utf8'));
const index = JSON.parse(readFileSync(join(fixtures, 'items-index.synthetic.json'), 'utf8'));

const { view, diagnostics } = buildProfileView(profile, index, {
  fetchedAt: 1700000000000,
  stale: false,
  displayName: 'SyntheticTenno',
  masteryRank: 7,
});

const out = {
  _synthetic: true,
  _note:
    '合成数据（由 tests/reference/profile-view.mjs + shared/formulas.mjs 生成，非真实账号、非 server 实际输出）。' +
    '固定 fetchedAt=1700000000000 / masteryRank=7 / stale=false 以便逐字节比对。',
  _diagnostics: diagnostics,
  view,
};

writeFileSync(join(fixtures, 'profile-view.expected.json'), `${JSON.stringify(out, null, 2)}\n`, 'utf8');
process.stdout.write(`golden 已写入 tests/fixtures/profile-view.expected.json（items=${view.items.length}）\n`);

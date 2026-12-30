// CSS 健康守卫：neo.css 曾因 PowerShell 写坏编码（"✓" 变乱码、引号被吃），
// 浏览器解析到第 43 条就停 ⇒ 后面 179 条规则全丢 ⇒ 立绘铺满屏幕。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

const cssFiles = ['web/styles.css', ...readdirSync('web/styles').filter((f) => f.endsWith('.css')).map((f) => 'web/styles/' + f)];

for (const file of cssFiles) {
  test(`CSS 完整性：${file}`, () => {
    const css = readFileSync(file, 'utf8');
    const quotes = (css.match(/"/g) || []).length;
    assert.equal(quotes % 2, 0, `双引号数为奇数（${quotes}）——有字符串没闭合，浏览器会吞掉后面所有规则`);
    const open = (css.match(/\{/g) || []).length, close = (css.match(/\}/g) || []).length;
    assert.equal(open, close, `花括号不配平 ${open}/${close}`);
    const ctrl = [...css].filter((c) => c.charCodeAt(0) < 32 && !'\n\r\t'.includes(c));
    assert.equal(ctrl.length, 0, '含控制字符');
    assert.ok(!css.includes('\uFFFD'), '含替换字符 U+FFFD（编码损坏）');
    // content 字符串只允许 ASCII 或 \ 转义（防止编码问题再次吃掉引号）
    for (const m of css.matchAll(/content:\s*"([^"]*)"/g)) {
      const v = m[1];
      const nonAscii = [...v].filter((c) => c.charCodeAt(0) > 126 && c !== '\\');
      assert.equal(nonAscii.length, 0, `content 字符串含非 ASCII 字符 "${v}"——请改用 \\XXXX 转义`);
    }
  });
}

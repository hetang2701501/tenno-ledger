// 便携包构建：把服务、网页、数据快照、图标和 Node 运行时打成一个免安装目录 + zip。
//   node tools/build-portable.mjs            # 输出到 dist/TennoLedger-portable/
//   node tools/build-portable.mjs --zip      # 额外生成 TennoLedger-portable.zip
// 目标机器只需要 Windows x64：解压后双击「启动收藏手账.bat」即可，无需装 Node 或其他依赖。
// 打包 collector/ 的采集代码（session-token / docscan / native 只读辅助），「采集库存」按钮在便携版可用；
// 不打包：tests/、node_modules、.bak、运行时产物（collector/state、server/.cache、调试 dump）。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist');
const OUT = path.join(DIST, 'TennoLedger-portable');
const START_BAT = `@echo off\r
title Tenno Ledger 收藏手账\r
cd /d "%~dp0"\r
if not exist "runtime\\node.exe" (\r
  echo [错误] 缺少 runtime\\node.exe，请重新解压完整压缩包。& pause & exit /b 1\r
)\r
set "TL_MEMORY_READER=1"\r
set "PORT=8787"\r
start "" http://127.0.0.1:8787/\r
"runtime\\node.exe" server\\index.mjs\r
echo.\r
echo 服务已退出。窗口可以关闭。\r
pause\r
`;
const README_BAT = `# Tenno Ledger 便携版

1. 双击「启动收藏手账.bat」——自动打开浏览器。
2. 关闭黑色窗口即停止服务。
3. 库存数据、收藏校对、购物清单保存在这台电脑的浏览器里，换电脑不自动带走。

## 采集库存（推荐）

游戏运行中并登录到飞船后，在「设置」页点一次「一键获取全部数据」：
程序自动读取游戏内存里的会话令牌（不碰账号密码、不碰登录、不踢号），
调用官方接口拉取完整仓库（战甲/部件/蓝图/Mod/资源/铸造队列），
并自动绑定账号、同步段位资料。不需要填写账号 ID 或打开采集开关。
令牌用完即丢，不落盘。吞噬记录来自官方，卖出或吞噬的装备会正确标记。

## AlecaFrame 自动库存（可选）

如果这台电脑也装了 AlecaFrame（游戏内同步库存的工具），本程序会自动读取它的本地缓存
（%LOCALAPPDATA%\\AlecaFrame\\lastData.dat），库存变化无需手动更新。

## 端口占用

默认端口 8787。如被占用，编辑启动脚本，把 set "PORT=8787" 改成其他数字，然后访问
http://127.0.0.1:改成 的端口/
`;

function copy(src, dest) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(src, dest);
}
function copyTree(src, dest, filter = () => true) {
  fs.mkdirSync(dest, { recursive: true });
  let n = 0;
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name), d = path.join(dest, entry.name);
    if (!filter(entry.name, s)) continue;
    if (entry.isDirectory()) n += copyTree(s, d, filter);
    else { copy(s, d); n += 1; }
  }
  return n;
}

console.log('构建便携包…');
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });

// 运行时产物 / 调试文件：任何目录层级都排除（含 server/.cache、collector/state/*.json）
const EXCLUDE_NAMES = new Set(['.cache', '.scratch', 'state', 'hunt', 'selftest.mjs', 'build-mock-profile.mjs', 'official-icons.py', 'get-aleca-link.mjs']);
const EXCLUDE_EXT = /\.(log|tgz|tar|zip|bak)$/i;
const keep = (name, src) => !EXCLUDE_NAMES.has(name) && !EXCLUDE_EXT.test(name);

let files = 0;
for (const dir of ['server', 'shared', 'data', 'docs', 'collector']) {
  files += copyTree(path.join(ROOT, dir), path.join(OUT, dir), keep);
}
// collector/ 只带采集代码与 native 只读辅助；tests 子目录不带
fs.rmSync(path.join(OUT, 'collector', 'tests'), { recursive: true, force: true });
// web/ 除开发专用自测与 mock 构建脚本；保留 mock 目录（?mock=1 演示可用）
files += copyTree(path.join(ROOT, 'web'), path.join(OUT, 'web'), keep);
files += copyTree(path.join(ROOT, 'tools'), path.join(OUT, 'tools'), keep);
files += copy(path.join(ROOT, 'package.json'), path.join(OUT, 'package.json'));
copy(path.join(ROOT, 'README.md'), path.join(OUT, 'README.md'));
copy(path.join(ROOT, 'docs', 'RUNBOOK.md'), path.join(OUT, 'docs', 'RUNBOOK.md'));
copy(path.join(ROOT, 'docs', 'ARCHITECTURE.md'), path.join(OUT, 'docs', 'ARCHITECTURE.md'));
// 网页会请求 web/baro-stock.json 与 web/ducats.json（已含在 web/ 内）
fs.writeFileSync(path.join(OUT, '启动收藏手账.bat'), START_BAT);
fs.writeFileSync(path.join(OUT, '说明.txt'), README_BAT);
files += 2;

// Node 运行时：只带 node.exe，零依赖不需要 npm
const nodeExe = process.execPath;
copy(nodeExe, path.join(OUT, 'runtime', 'node.exe'));
console.log('runtime: node.exe', Math.round(fs.statSync(path.join(OUT, 'runtime', 'node.exe')).size / 1048576) + 'MB');

// 冒烟测试：便携包里的服务必须能起，且「采集库存」依赖的采集器文件齐全
const smoke = path.join(OUT, 'server', 'index.mjs');
const required = ['collector/session-token.mjs', 'collector/docscan.mjs', 'collector/mem-read.mjs', 'collector/native/ReadOnlyMemory.cs', 'collector/native/readmem.ps1'];
const missing = required.filter((r) => !fs.existsSync(path.join(OUT, r)));
if (missing.length) { console.error('便携包缺采集器文件：', missing.join(', ')); process.exitCode = 1; process.exit(); }
const { spawn } = await import('node:child_process');
const child = spawn(path.join(OUT, 'runtime', 'node.exe'), [smoke], { stdio: 'ignore' });
await new Promise(resolve => setTimeout(resolve, 3500));
let ok = false;
try {
  const res = await fetch('http://127.0.0.1:8787/api/health', { signal: AbortSignal.timeout(4000) });
  const health = await res.json();
  ok = health.ok === true && Number(health.data?.counts?.items) > 800;
  console.log('冒烟测试:', ok ? `通过（items ${health.data.counts.items}）` : '异常', JSON.stringify(health.data?.counts ?? {}));
} catch (err) { console.log('冒烟测试: 失败', err.message); }
child.kill();
if (!ok) { console.error('便携包冒烟测试未通过，已中止打包'); process.exitCode = 1; process.exit(); }

const size = MB(OUT);
console.log(`完成：${size}MB → ${path.relative(ROOT, OUT)}`);

if (process.argv.includes('--zip')) {
  const zip = path.join(DIST, 'TennoLedger-portable.zip');
  fs.rmSync(zip, { force: true });
  // PowerShell Compress-Archive 对中文文件名稳妥；zip 输出不含 exe 时也可用 tar。
  execFileSync('powershell', ['-NoProfile', '-Command',
    `Compress-Archive -Path '${OUT}\\*' -DestinationPath '${zip}' -Force`], { stdio: 'inherit' });
  console.log('zip →', zip, Math.round(fs.statSync(zip).size / 1048576) + 'MB');
}

function MB(dir) {
  let total = 0;
  const walk = d => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else total += fs.statSync(p).size; } };
  walk(dir);
  return Math.round(total / 1048576);
}

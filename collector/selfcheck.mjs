#!/usr/bin/env node
// 采集器只读自检（qa 会调用）：node collector/selfcheck.mjs [--json]
//
// 扫描 collector/ 下**除本文件以外**的所有文件（源码、脚本、native、测试、文档都算），
// 发现下列任一情况即失败退出（exit 1）：
//   1. 出现写内存 / 注入类 API 标识符（清单见 DENY_APIS；比对前会去掉所有非字母数字字符，
//      所以 Write_Process_Memory / write-process-memory 这类变体也跑不掉）
//   2. 出现"全权限 / 写权限"掩码字面量
//   3. native 声明了白名单之外的入口（只允许 5 个读/查询入口）
//   4. 引入了第三方依赖（只允许 node: 内置模块与相对路径）
//   5. M1 默认不是关闭状态（行为验证：真的跑一遍 mem-read.mjs，不带任何开关）
//
// 本文件是唯一豁免文件 —— 因为禁令清单本身必须写在这里。

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SELF = path.basename(fileURLToPath(import.meta.url));

/** 写内存 / 注入 / 远程控制类入口 —— 采集器里不许出现 */
export const DENY_APIS = [
  'WriteProcessMemory',
  'NtWriteVirtualMemory',
  'VirtualAllocEx',
  'VirtualProtectEx',
  'CreateRemoteThread',
  'CreateRemoteThreadEx',
  'RtlCreateUserThread',
  'QueueUserAPC',
  'NtQueueApcThread',
  'SetThreadContext',
  'SuspendThread',
  'ResumeThread',
  'OpenThread',
  'NtUnmapViewOfSection',
  'MapViewOfFile',
  'CreateFileMapping',
  'DuplicateHandle',
  'AdjustTokenPrivileges',
  'DebugActiveProcess',
  'PROCESS_VM_WRITE',
  'PROCESS_VM_OPERATION',
  'PROCESS_ALL_ACCESS',
  'PROCESS_CREATE_THREAD',
  'PROCESS_DUP_HANDLE',
  'PROCESS_SUSPEND_RESUME',
  'PROCESS_SET_INFORMATION',
  'PROCESS_TERMINATE',
  'SE_DEBUG_NAME',
];

/** 只允许的权限掩码字面量之外的"大权限"掩码 */
const DENY_MASKS = ['0x1f0fff', '0x001f0fff', '0x1fffff', '0x001fffff', '0x10000000|0x0001'];

/** native 里只允许出现的入口（全部是读 / 查询语义） */
const ALLOWED_NATIVE_ENTRYPOINTS = new Set([
  'OpenProcess',
  'ReadProcessMemory',
  'VirtualQueryEx',
  'CloseHandle',
  'NtQueryObject',
]);

const ALLOWED_NATIVE_DLLS = new Set(['kernel32.dll', 'ntdll.dll']);

const TEXT_EXT = new Set(['.mjs', '.js', '.cjs', '.json', '.md', '.ps1', '.cs', '.txt', '.log', '']);

function listFiles(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === '.git') continue;
      listFiles(full, out);
    } else if (entry.isFile()) {
      out.push(full);
    }
  }
  return out;
}

function normalizeForMatch(text) {
  return text.toLowerCase().replace(/[^a-z0-9]/g, '');
}

export function scanTextForDenied(text) {
  const flat = normalizeForMatch(text);
  const hits = [];
  for (const api of DENY_APIS) {
    if (flat.includes(normalizeForMatch(api))) hits.push({ kind: 'api', token: api });
  }
  const lower = text.toLowerCase();
  for (const mask of DENY_MASKS) {
    if (lower.includes(mask)) hits.push({ kind: 'mask', token: mask });
  }
  return hits;
}

function checkNativeAllowlist(file, text) {
  const problems = [];
  const dllRe = /DllImport\(\s*"([^"]+)"/g;
  let m;
  while ((m = dllRe.exec(text)) !== null) {
    const dll = m[1].toLowerCase();
    if (!ALLOWED_NATIVE_DLLS.has(dll)) problems.push(`不允许的 DLL：${m[1]}`);
  }
  const externRe = /static\s+extern\s+[A-Za-z0-9_<>.\[\]]+\s+([A-Za-z0-9_]+)\s*\(/g;
  const declared = new Set();
  while ((m = externRe.exec(text)) !== null) declared.add(m[1]);
  for (const name of declared) {
    if (!ALLOWED_NATIVE_ENTRYPOINTS.has(name)) problems.push(`不允许的 native 入口：${name}`);
  }
  return { problems, declared: [...declared] };
}

function checkImports(file, text) {
  const problems = [];
  const re = /(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    const spec = m[1];
    if (spec.startsWith('node:')) continue;
    if (spec.startsWith('./') || spec.startsWith('../')) continue;
    problems.push(`非内置依赖：${spec}`);
  }
  const reqRe = /require\(\s*['"]([^'"]+)['"]\s*\)/g;
  while ((m = reqRe.exec(text)) !== null) {
    const spec = m[1];
    if (spec.startsWith('node:') || spec.startsWith('./') || spec.startsWith('../')) continue;
    problems.push(`非内置依赖（require）：${spec}`);
  }
  return problems;
}

function checkDefaultOff() {
  const problems = [];
  const memRead = path.join(HERE, 'mem-read.mjs');
  if (!fs.existsSync(memRead)) {
    return { ok: false, problems: ['collector/mem-read.mjs 不存在'] };
  }

  // 1) 不带任何开关跑一遍：必须是"未启用"，且不能产生 inventory.json
  const tmpState = path.join(HERE, 'state', `.selfcheck-${process.pid}`);
  const run = spawnSync(process.execPath, [memRead, '--state-dir', tmpState], {
    encoding: 'utf8',
    timeout: 60_000,
  });
  let parsed = null;
  try {
    parsed = JSON.parse(String(run.stdout ?? '').trim());
  } catch {
    parsed = null;
  }
  if (run.status !== 0) problems.push(`mem-read 默认运行退出码 ${run.status}`);
  if (!parsed || parsed.enabled !== false) problems.push('mem-read 默认运行时 enabled 不是 false');
  if (parsed && parsed.reason !== 'not-requested') problems.push(`mem-read 默认 reason 应为 not-requested，实际 ${parsed.reason}`);
  if (fs.existsSync(path.join(tmpState, 'inventory.json'))) problems.push('默认运行不应产生 inventory.json');
  if (fs.existsSync(tmpState)) fs.rmSync(tmpState, { recursive: true, force: true });

  // 2) 只给 --enable-memory（没确认风险）仍必须关闭
  const run2 = spawnSync(process.execPath, [memRead, '--enable-memory', '--state-dir', tmpState], {
    encoding: 'utf8',
    timeout: 60_000,
  });
  let parsed2 = null;
  try {
    parsed2 = JSON.parse(String(run2.stdout ?? '').trim());
  } catch {
    parsed2 = null;
  }
  if (!parsed2 || parsed2.enabled !== false) problems.push('只有 --enable-memory 时不应启用');
  if (parsed2 && parsed2.reason !== 'no-consent') problems.push(`缺少确认时 reason 应为 no-consent，实际 ${parsed2.reason}`);
  if (fs.existsSync(tmpState)) fs.rmSync(tmpState, { recursive: true, force: true });

  return { ok: problems.length === 0, problems };
}

export function runSelfcheck() {
  const checks = [];
  const failures = [];
  const scanned = [];
  const skipped = [];

  const files = listFiles(HERE).filter((f) => path.basename(f) !== SELF);
  for (const file of files) {
    const ext = path.extname(file).toLowerCase();
    const rel = path.relative(HERE, file).replace(/\\/g, '/');
    if (!TEXT_EXT.has(ext)) {
      skipped.push({ file: rel, reason: 'not-text' });
      continue;
    }
    let stat;
    try {
      stat = fs.statSync(file);
    } catch {
      skipped.push({ file: rel, reason: 'stat-failed' });
      continue;
    }
    if (stat.size > 2 * 1024 * 1024) {
      skipped.push({ file: rel, reason: 'too-large' });
      continue;
    }
    const text = fs.readFileSync(file, 'utf8');
    scanned.push(rel);

    const hits = scanTextForDenied(text);
    if (hits.length > 0) {
      failures.push({ file: rel, problem: '出现禁止的写/注入类 API 或权限掩码', hits });
    }

    if (ext === '.cs') {
      const { problems, declared } = checkNativeAllowlist(file, text);
      for (const p of problems) failures.push({ file: rel, problem: p });
      checks.push({ id: 'native-allowlist', file: rel, declared, ok: problems.length === 0 });
    }

    if (ext === '.mjs' || ext === '.js' || ext === '.cjs') {
      for (const p of checkImports(file, text)) failures.push({ file: rel, problem: p });
    }
  }

  if (DENY_APIS.length < 20) {
    failures.push({ file: SELF, problem: `禁令清单被削弱（只剩 ${DENY_APIS.length} 条）` });
  }
  checks.push({ id: 'deny-list-intact', ok: DENY_APIS.length >= 20, entries: DENY_APIS.length });

  const defaultOff = checkDefaultOff();
  checks.push({ id: 'm1-default-off', ok: defaultOff.ok, problems: defaultOff.problems });
  for (const p of defaultOff.problems) failures.push({ file: 'mem-read.mjs', problem: p });

  return {
    ok: failures.length === 0,
    scanned,
    skipped,
    checks,
    failures,
    denyApis: DENY_APIS,
  };
}

function main() {
  const asJson = process.argv.includes('--json');
  const result = runSelfcheck();

  if (asJson) {
    process.stdout.write(`${JSON.stringify(result)}\n`);
  } else {
    const lines = [];
    lines.push('collector 只读自检');
    lines.push(`  扫描文件：${result.scanned.length}（跳过 ${result.skipped.length}）`);
    for (const c of result.checks) {
      const extra = c.declared ? ` 入口：${c.declared.join(', ')}` : '';
      lines.push(`  [${c.ok ? 'OK' : 'FAIL'}] ${c.id}${extra}`);
    }
    if (result.failures.length === 0) {
      lines.push('结果：通过（未发现写内存 / 注入类 API，句柄权限只读，M1 默认关闭）');
    } else {
      lines.push(`结果：失败 ${result.failures.length} 项`);
      for (const f of result.failures) {
        lines.push(`  - ${f.file}: ${f.problem}${f.hits ? ` → ${f.hits.map((h) => h.token).join(', ')}` : ''}`);
      }
    }
    process.stdout.write(`${lines.join('\n')}\n`);
  }
  return result.ok ? 0 : 1;
}

const invokedDirectly =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (invokedDirectly) {
  process.exitCode = main();
}

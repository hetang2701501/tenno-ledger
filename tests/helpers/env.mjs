// 测试公共工具：仓库路径、存在性判断、skip 理由、静态扫描、离线子进程调用。
// 零依赖：只用 Node 内置模块。
import { existsSync, readFileSync, readdirSync, statSync, openSync, closeSync, mkdtempSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const helpersDir = dirname(fileURLToPath(import.meta.url));
export const testsDir = dirname(helpersDir);
export const repoRoot = dirname(testsDir);
export const fixturesDir = join(testsDir, 'fixtures');

/** 仓库内绝对路径 */
export const repoPath = (...parts) => join(repoRoot, ...parts);

/** 仓库内相对路径（统一用 / 分隔，方便放进断言消息） */
export const repoRel = (abs) => relative(repoRoot, abs).split(sep).join('/');

export const exists = (...parts) => existsSync(repoPath(...parts));

export function readText(...parts) {
  return readFileSync(repoPath(...parts), 'utf8');
}

export function readJson(...parts) {
  return JSON.parse(readText(...parts));
}

/** 目录存在且至少有一个条目 */
export function dirHasEntries(...parts) {
  const dir = repoPath(...parts);
  if (!existsSync(dir)) return false;
  try {
    return readdirSync(dir).length > 0;
  } catch {
    return false;
  }
}

/** 构造 node:test 的 skip 选项值：条件成立时返回理由字符串，否则 false */
export function skipIf(cond, reason) {
  return cond ? reason : false;
}

const TEXT_EXT = new Set([
  '.mjs', '.js', '.cjs', '.json', '.md', '.txt', '.html', '.css',
  '.ps1', '.bat', '.cmd', '.sh', '.yml', '.yaml', '.toml', '.ts',
  '.cs', '.csproj', '.sln', '.xml',
]);

const DEFAULT_IGNORE_DIRS = new Set([
  'node_modules', '.git', '.hg', '.svn', '.idea', '.vscode', 'dist', 'build', 'coverage',
]);

/** 单个文件大小上限：超过就跳过扫描（并在结果里记账），避免 data/ 巨型快照拖慢测试 */
export const MAX_SCAN_BYTES = 8 * 1024 * 1024;

/**
 * 递归收集仓库里的文本文件。
 * @returns {{files: string[], skippedLarge: string[], missingDirs: string[]}}
 */
export function walkRepo({ roots = ['.'], ignoreDirs = DEFAULT_IGNORE_DIRS, maxBytes = MAX_SCAN_BYTES } = {}) {
  const files = [];
  const skippedLarge = [];
  const missingDirs = [];

  const walk = (absDir) => {
    let entries;
    try {
      entries = readdirSync(absDir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const abs = join(absDir, entry.name);
      if (entry.isDirectory()) {
        if (ignoreDirs.has(entry.name)) continue;
        walk(abs);
        continue;
      }
      if (!entry.isFile()) continue;
      const dot = entry.name.lastIndexOf('.');
      const ext = dot < 0 ? '' : entry.name.slice(dot).toLowerCase();
      if (!TEXT_EXT.has(ext)) continue;
      let size = 0;
      try {
        size = statSync(abs).size;
      } catch {
        continue;
      }
      if (size > maxBytes) {
        skippedLarge.push(repoRel(abs));
        continue;
      }
      files.push(abs);
    }
  };

  for (const root of roots) {
    const abs = repoPath(root);
    if (!existsSync(abs)) {
      missingDirs.push(root);
      continue;
    }
    if (statSync(abs).isDirectory()) walk(abs);
    else files.push(abs);
  }
  return { files, skippedLarge, missingDirs };
}

/** 读取文件文本，失败返回 null（用于"文件可能还不存在"的场景） */
export function tryRead(absPath) {
  try {
    return readFileSync(absPath, 'utf8');
  } catch {
    return null;
  }
}

/**
 * 以子进程运行 node 脚本，**不经过管道**（stdout/stderr 重定向到临时文件），
 * 这样在受限沙箱下也不会踩 EPERM。
 * @returns {{status:number|null, signal:string|null, stdout:string, stderr:string, error?:Error, timedOut:boolean}}
 */
export function runNode(scriptAbsPath, args = [], { timeout = 120000, cwd = repoRoot, env = {} } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'tenno-qa-'));
  const outPath = join(dir, 'stdout.txt');
  const errPath = join(dir, 'stderr.txt');
  const outFd = openSync(outPath, 'w');
  const errFd = openSync(errPath, 'w');
  let res;
  try {
    res = spawnSync(process.execPath, [scriptAbsPath, ...args], {
      cwd,
      env: { ...process.env, ...env },
      stdio: ['ignore', outFd, errFd],
      timeout,
      windowsHide: true,
    });
  } finally {
    closeSync(outFd);
    closeSync(errFd);
  }
  const stdout = tryRead(outPath) ?? '';
  const stderr = tryRead(errPath) ?? '';
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    /* 临时目录清理失败不影响结论 */
  }
  return {
    status: res.status ?? null,
    signal: res.signal ?? null,
    stdout,
    stderr,
    error: res.error,
    timedOut: res.error?.code === 'ETIMEDOUT' || res.signal === 'SIGTERM',
  };
}

/** 断言消息里用的短摘要 */
export function clip(text, max = 400) {
  const s = String(text ?? '').trim();
  return s.length <= max ? s : `${s.slice(0, max)}…(共 ${s.length} 字符)`;
}

/**
 * 可选模块导入：文件不存在 / import 失败都不抛错，返回 {ok:false, reason}。
 * 其他代理正在并行写 server/ tools/ collector/，必须容忍"半成品"状态。
 */
export async function importOptional(relPath) {
  const abs = repoPath(relPath);
  if (!existsSync(abs)) return { ok: false, reason: `${relPath} 不存在` };
  try {
    const mod = await import(pathToFileURL(abs).href);
    return { ok: true, mod };
  } catch (err) {
    return { ok: false, reason: `${relPath} import 失败：${err?.message || err}` };
  }
}

/** 取导出；缺导出返回 null（配合 skip 用，避免"模块在但导出名变了"直接崩） */
export function exportOf(mod, name) {
  const value = mod?.[name];
  return value === undefined ? null : value;
}

/** 静音 logger：测试里不要往 stdout 灌日志 */
export const silentLogger = {
  info() {},
  warn() {},
  error() {},
  debug() {},
};


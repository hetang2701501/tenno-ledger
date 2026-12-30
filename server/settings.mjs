// 运行时设置：只存在内存里，**不落盘**。
// account id 可以来自环境变量 WF_ACCOUNT_ID，也可以由前端 POST /api/settings 写入（进程退出即消失）。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { maskAccountId } from './http.mjs';

export const PLATFORMS = Object.freeze(['pc', 'ps4', 'xbox', 'switch', 'mobile']);

/** 持久化文件：只存非敏感的开关（memoryReader），**绝不存账号 ID**。与 profile-guard 同目录。
 *  可用 TL_SETTINGS_FILE 覆盖（测试隔离用：指向不存在的路径 ⇒ 不读不写）。 */
export const SETTINGS_FILE = process.env.TL_SETTINGS_FILE
  || path.join(path.dirname(fileURLToPath(import.meta.url)), '.cache', 'settings.json');

/** 读持久化开关（文件缺失/损坏 ⇒ 空对象，不抛；文件名为 '-' 表示禁用持久化） */
export function loadPersistedSettings(file = SETTINGS_FILE) {
  if (file === '-') return {};
  try {
    const raw = fs.readFileSync(file, 'utf8');
    const obj = JSON.parse(raw);
    return obj && typeof obj === 'object' ? obj : {};
  } catch {
    return {};
  }
}

/** 写持久化开关（只写 memoryReader；失败只记日志不影响运行；'-' 表示禁用） */
export function persistSettings(patch, file = SETTINGS_FILE, logger = console) {
  if (file === '-') return false;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const cur = loadPersistedSettings(file);
    const next = { ...cur, ...patch, updatedAt: new Date().toISOString() };
    fs.writeFileSync(file, JSON.stringify(next, null, 2));
    return true;
  } catch (err) {
    logger.warn?.(`[settings] 持久化失败：${err?.message || err}`);
    return false;
  }
}

/** 24 位十六进制账号 ID（来自 https://www.warframe.com/api/user-data 的 user_id）。 */
export const ACCOUNT_ID_RE = /^[0-9a-fA-F]{24}$/;

/** 平台名归一化：容忍 xb1 / swi / mob / and 这类别名。 */
export function normalizePlatform(input) {
  if (typeof input !== 'string') return null;
  const v = input.trim().toLowerCase();
  switch (v) {
    case 'pc':
    case 'steam':
      return 'pc';
    case 'ps4':
    case 'ps5':
    case 'psn':
    case 'playstation':
      return 'ps4';
    case 'xbox':
    case 'xb1':
    case 'xb':
      return 'xbox';
    case 'switch':
    case 'swi':
    case 'ns':
      return 'switch';
    case 'mobile':
    case 'mob':
    case 'and':
    case 'android':
    case 'ios':
      return 'mobile';
    default:
      return null;
  }
}

/** 校验账号 ID：非法返回 null。 */
export function normalizeAccountId(input) {
  if (typeof input !== 'string') return null;
  const v = input.trim();
  return ACCOUNT_ID_RE.test(v) ? v.toLowerCase() : null;
}

/**
 * @param {{env?:Record<string,string|undefined>, logger?:{info?:Function,warn?:Function}}} [opts]
 */
export function createSettings({ env = process.env, logger = console, settingsFile = SETTINGS_FILE } = {}) {
  // memoryReader 开关持久化：之前只在内存，服务一重启就回到默认关闭，
  // /api/inventory 变 501 ⇒ 前端 stock 为 null ⇒ 所有库存计数归零（"0/xxx" 事故根因）。
  // 优先级：环境变量 > 持久化文件 > 默认 false。accountId 仍只在内存（契约：账号数据不落盘）。
  const persisted = loadPersistedSettings(settingsFile);
  const state = {
    accountId: normalizeAccountId(env.WF_ACCOUNT_ID || ''),
    platform: normalizePlatform(env.WF_PLATFORM || 'pc') ?? 'pc',
    memoryReader: env.TL_MEMORY_READER === '1' || env.TL_MEMORY_READER === 'true'
      ? true
      : typeof persisted.memoryReader === 'boolean' ? persisted.memoryReader : false,
  };
  if (env.WF_ACCOUNT_ID && !state.accountId) {
    logger.warn?.('[settings] 环境变量 WF_ACCOUNT_ID 不是 24 位十六进制，已忽略（请到设置页重填）');
  }

  /** @type {Set<(state:any, changed:string[])=>void>} */
  const listeners = new Set();

  function onChange(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  }

  function emit(changed) {
    for (const fn of listeners) {
      try {
        fn(state, changed);
      } catch (err) {
        logger.warn?.(`[settings] 监听器出错：${err?.message || err}`);
      }
    }
  }

  return {
    get accountId() {
      return state.accountId;
    },
    get platform() {
      return state.platform;
    },
    get memoryReader() {
      return state.memoryReader;
    },
    hasAccountId: () => Boolean(state.accountId),
    onChange,
    /**
     * 更新设置（只内存）。
     * @param {{accountId?:string|null, platform?:string, memoryReader?:boolean}} patch
     * @returns {{ok:boolean, changed:string[], error?:{code:string,message:string}}}
     */
    update(patch = {}) {
      const changed = [];
      if ('accountId' in patch) {
        if (patch.accountId === null || patch.accountId === '') {
          if (state.accountId) changed.push('accountId');
          state.accountId = null;
        } else {
          const id = normalizeAccountId(patch.accountId);
          if (!id) {
            return { ok: false, changed, error: { code: 'ACCOUNT_ID_INVALID', message: '账号 ID 必须是 24 位十六进制（来自 warframe.com/api/user-data 的 user_id）' } };
          }
          if (id !== state.accountId) changed.push('accountId');
          state.accountId = id;
        }
      }
      if ('platform' in patch && patch.platform != null) {
        const p = normalizePlatform(patch.platform);
        if (!p) {
          return { ok: false, changed, error: { code: 'PLATFORM_INVALID', message: `平台必须是 ${PLATFORMS.join(' / ')} 之一` } };
        }
        if (p !== state.platform) changed.push('platform');
        state.platform = p;
      }
      if ('memoryReader' in patch && typeof patch.memoryReader === 'boolean') {
        if (patch.memoryReader !== state.memoryReader) changed.push('memoryReader');
        state.memoryReader = patch.memoryReader;
        persistSettings({ memoryReader: state.memoryReader }, settingsFile, logger);
      }
      if (changed.length) emit(changed);
      return { ok: true, changed };
    },
    /** 对外可见的脱敏视图：绝不回显完整 account id。 */
    publicView() {
      return {
        platform: state.platform,
        accountIdSet: Boolean(state.accountId),
        accountIdMasked: maskAccountId(state.accountId),
        memoryReader: state.memoryReader,
      };
    },
  };
}

// 读 JSON 文件的统一入口：容忍 ENOENT、BOM（PowerShell 的 Out-File 会写 BOM）、空文件、损坏。
// 永不 throw —— 调用方按 {ok,data,error} 决定降级。

import { readFile } from 'node:fs/promises';

/**
 * @param {string} filePath
 * @returns {Promise<{ok:boolean, data:any, error:{code:string,message:string}|null, missing:boolean}>}
 */
export async function readJsonFile(filePath) {
  let text;
  try {
    text = await readFile(filePath, 'utf8');
  } catch (err) {
    if (err?.code === 'ENOENT' || err?.code === 'ENOTDIR') {
      return { ok: false, data: null, missing: true, error: { code: 'ENOENT', message: `${filePath} 不存在` } };
    }
    return { ok: false, data: null, missing: false, error: { code: err?.code || 'READ_ERROR', message: err?.message || String(err) } };
  }
  const cleaned = text.replace(/^\uFEFF/, '').trim();
  if (!cleaned) return { ok: false, data: null, missing: false, error: { code: 'EMPTY_FILE', message: `${filePath} 是空文件` } };
  try {
    return { ok: true, data: JSON.parse(cleaned), missing: false, error: null };
  } catch (err) {
    return { ok: false, data: null, missing: false, error: { code: 'JSON_INVALID', message: `${filePath} 不是合法 JSON：${err?.message || err}` } };
  }
}

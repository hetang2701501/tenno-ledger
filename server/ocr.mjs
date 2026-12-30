import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('./ocr.ps1', import.meta.url));
const MAX_BYTES = 6 * 1024 * 1024;
const PNG = Buffer.from('89504e470d0a1a0a', 'hex');
const JPEG = Buffer.from('ffd8ff', 'hex');
let busy = false;

const fail = (status, code, message) => ({ status, body: { error: { code, message } } });
const tooLarge = () => fail(413, 'IMAGE_TOO_LARGE', '图片不能超过 6 MiB');
const unavailable = () => fail(503, 'OCR_UNAVAILABLE', '本机 Windows 中文 OCR 不可用，请检查简体中文 OCR 语言包');
const invalidImage = () => fail(422, 'INVALID_IMAGE', '无法解码图片，请使用完整的 PNG 或 JPEG');
const failed = () => fail(500, 'OCR_FAILED', '本机图片识别失败');

function sameOrigin(req) {
  const { host, origin } = req.headers;
  const match = /^(localhost|127\.0\.0\.1|\[::1\])(?::([1-9]\d{0,4}))?$/i.exec(host);
  if (!match || !origin || req.headersDistinct?.host?.length > 1) return false;
  const { encrypted, localPort, remoteAddress } = req.socket ?? {};
  if (remoteAddress && !['::1', '127.0.0.1', '::ffff:127.0.0.1'].includes(remoteAddress)) return false;
  const port = Number(match[2] ?? (encrypted ? 443 : 80));
  if (port > 65535 || (localPort && port !== localPort)) return false;
  return origin.toLowerCase() === new URL(`${encrypted ? 'https' : 'http'}://${host}`).origin;
}

// 计时覆盖整个上传过程。超限时丢弃剩余数据，不销毁正在返回错误的 HTTP 连接。
function readImage(req) {
  return new Promise(resolve => {
    const chunks = [];
    let size = 0;
    const timer = setTimeout(() => finish(fail(408, 'UPLOAD_TIMEOUT', '图片上传超时')), 10_000);
    function finish(result) {
      clearTimeout(timer);
      req.off('data', data).off('end', end).off('error', abort).off('close', abort);
      resolve(result);
    }
    function data(chunk) {
      size += chunk.length;
      if (size > MAX_BYTES) return finish(tooLarge());
      chunks.push(chunk);
    }
    function end() { finish(Buffer.concat(chunks, size)); }
    function abort() { finish(fail(400, 'UPLOAD_ABORTED', '图片上传中断')); }
    req.once('error', abort).once('close', abort).once('end', end).on('data', data);
  });
}

function recognize(image, format) {
  if (process.platform !== 'win32') return unavailable();
  return new Promise(resolve => {
    const exe = join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const child = spawn(exe, [
      '-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', SCRIPT, format,
    ], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    let failure;
    let output = '';
    function stop(reason) {
      failure ??= reason;
      child.kill();
    }
    const timer = setTimeout(() => stop(fail(504, 'OCR_TIMEOUT', '本机识别超时，请裁剪图片后重试')), 15_000);
    child.on('error', () => { failure ??= unavailable(); });
    child.stdin.on('error', () => { failure ??= unavailable(); });
    child.stdout.on('error', () => stop(failed()));
    child.stdout.setEncoding('utf8').on('data', chunk => {
      if (failure) return;
      output += chunk;
      if (output.length > 1024 * 1024) stop(failed());
    });
    // 等待进程真正退出后再释放并发名额。
    child.once('close', code => {
      clearTimeout(timer);
      if (failure) return resolve(failure);
      if (code !== 0 || output === 'UNAVAILABLE') return resolve(unavailable());
      if (output === 'INVALID_IMAGE') return resolve(invalidImage());
      if (output === 'DIMENSIONS') return resolve(fail(413, 'IMAGE_DIMENSIONS', '图片单边不得超过 8192 像素，总像素不得超过 16777216'));
      try {
        const { lines, width, height } = JSON.parse(output);
        if (Array.isArray(lines) && width > 0 && height > 0) return resolve({ status: 200, body: { lines, width, height } });
      } catch { /* 不回传进程输出或系统路径 */ }
      resolve(failed());
    });
    child.stdin.end(image);
  });
}

export async function handleOcr(req) {
  if (req.method !== 'POST') return fail(405, 'METHOD_NOT_ALLOWED', '仅支持 POST');
  if (!sameOrigin(req) || req.headers['x-ledger-ocr'] !== '1') return fail(403, 'OCR_FORBIDDEN', '仅允许本机同源识别请求');
  const type = req.headers['content-type']?.toLowerCase();
  if (!['image/png', 'image/jpeg'].includes(type) || req.headers['content-encoding']) {
    return fail(415, 'IMAGE_TYPE', '请直接上传 PNG 或 JPEG 二进制图片');
  }
  if (Number(req.headers['content-length']) > MAX_BYTES) return tooLarge();
  if (busy) return fail(429, 'OCR_BUSY', '正在识别其他图片，请稍后重试');
  busy = true;
  try {
    const image = await readImage(req);
    if (!Buffer.isBuffer(image)) return image;
    const signature = type === 'image/png' ? PNG : JPEG;
    if (!image.subarray(0, signature.length).equals(signature)) return fail(415, 'IMAGE_TYPE', '图片内容与声明格式不符');
    return await recognize(image, type === 'image/png' ? 'png' : 'jpeg');
  } catch {
    return failed();
  } finally {
    busy = false;
  }
}

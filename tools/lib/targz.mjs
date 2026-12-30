// 纯 Node 实现 tar.gz 解包（只用 node:zlib），只取出需要的文件，避免把整包落地。
// npm tarball 由 node-tar 生成，常见 ustar + pax（长路径）格式，这里两种都处理。
import zlib from 'node:zlib';

const BLOCK = 512;

function readString(buf, offset, length) {
  let end = offset;
  const max = offset + length;
  while (end < max && buf[end] !== 0) end += 1;
  return buf.subarray(offset, end).toString('utf8');
}

function readOctal(buf, offset, length) {
  const raw = readString(buf, offset, length).trim();
  if (!raw) return 0;
  if (raw[0] === '\u0080' || raw[0] === '\u00ff') {
    // base-256 编码（极大文件），这里用不到，按 0 处理
    return 0;
  }
  const n = Number.parseInt(raw.replace(/[^0-7]/g, ''), 8);
  return Number.isFinite(n) ? n : 0;
}

function parsePax(text) {
  const out = {};
  let i = 0;
  while (i < text.length) {
    const sp = text.indexOf(' ', i);
    if (sp < 0) break;
    const len = Number.parseInt(text.slice(i, sp), 10);
    if (!Number.isFinite(len) || len <= 0) break;
    const record = text.slice(sp + 1, i + len).replace(/\n$/, '');
    const eq = record.indexOf('=');
    if (eq > 0) out[record.slice(0, eq)] = record.slice(eq + 1);
    i += len;
  }
  return out;
}

function normalizePath(p) {
  return p.replace(/\\/g, '/').replace(/^\.\//, '');
}

/**
 * @param {Buffer} tgz gzip 压缩的 tar
 * @param {Set<string>} wanted 需要的文件路径（相对包根，已 normalizePath）
 * @returns {Map<string, Buffer>}
 */
export function extractTarGz(tgz, wanted) {
  const tar = zlib.gunzipSync(tgz);
  const out = new Map();
  let offset = 0;
  let overrideName = null;

  while (offset + BLOCK <= tar.length) {
    const header = tar.subarray(offset, offset + BLOCK);
    let empty = true;
    for (let i = 0; i < BLOCK; i += 1) {
      if (header[i] !== 0) { empty = false; break; }
    }
    if (empty) break; // 结束块

    const size = readOctal(header, 124, 12);
    const typeflag = header[156] === 0 ? '0' : String.fromCharCode(header[156]);
    const prefix = readString(header, 345, 155);
    let name = readString(header, 0, 100);
    if (prefix) name = `${prefix}/${name}`;

    const dataStart = offset + BLOCK;
    const dataEnd = dataStart + size;

    if (typeflag === 'L') {
      // GNU 长文件名
      overrideName = tar.subarray(dataStart, dataEnd).toString('utf8').replace(/\0+$/, '');
    } else if (typeflag === 'x' || typeflag === 'X') {
      // pax 扩展头，作用于下一个条目
      const pax = parsePax(tar.subarray(dataStart, dataEnd).toString('utf8'));
      if (pax.path) overrideName = pax.path;
    } else if (typeflag === 'g') {
      // 全局 pax 头，忽略
    } else {
      if (overrideName) { name = overrideName; overrideName = null; }
      if (typeflag === '0' || typeflag === '7') {
        const key = normalizePath(name);
        if (wanted.has(key)) out.set(key, Buffer.from(tar.subarray(dataStart, dataEnd)));
      }
    }

    const padding = (BLOCK - (size % BLOCK)) % BLOCK;
    offset = dataEnd + padding;
  }

  return out;
}

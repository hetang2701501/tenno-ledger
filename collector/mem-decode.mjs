// 内存字节 → 结构的解码器（纯函数，无 I/O）。
// 布局完全由签名文件 / 自测布局描述驱动：本项目**没有**任何针对游戏逆向出来的偏移，
// 所有字段都必须在布局里显式声明；解不出来就返回 null，由调用方降级。

export function decodeInt32LE(buf, offset) {
  if (!buf || offset < 0 || offset + 4 > buf.length) return null;
  return buf.readInt32LE(offset);
}

export function decodeUInt32LE(buf, offset) {
  if (!buf || offset < 0 || offset + 4 > buf.length) return null;
  return buf.readUInt32LE(offset);
}

/** UTF-16LE、以 NUL 结尾的字符串；超过 maxBytes 截断 */
export function decodeUtf16(buf, offset, maxBytes = 128) {
  if (!buf || offset < 0 || offset >= buf.length) return null;
  const end = Math.min(buf.length, offset + maxBytes);
  let s = '';
  for (let i = offset; i + 1 < end; i += 2) {
    const code = buf.readUInt16LE(i);
    if (code === 0) break;
    s += String.fromCharCode(code);
  }
  return s;
}

/** 64 位小端指针 → JS number（超出 2^53 时精度不足，返回 null 以示不可信） */
export function decodePointer(buf, offset) {
  if (!buf || offset < 0 || offset + 8 > buf.length) return null;
  const lo = buf.readUInt32LE(offset);
  const hi = buf.readUInt32LE(offset + 4);
  const value = hi * 0x100000000 + lo;
  return Number.isSafeInteger(value) ? value : null;
}

export function decodeValue(buf, offset, field) {
  switch (field.type) {
    case 'int32':
      return decodeInt32LE(buf, offset);
    case 'uint32':
      return decodeUInt32LE(buf, offset);
    case 'utf16':
      return decodeUtf16(buf, offset, field.max ?? 128);
    case 'pointer':
      return decodePointer(buf, offset);
    default:
      return null;
  }
}

/**
 * 解一张表。
 *   table = { countOffset, headerSize, stride, maxCount?, fields: { name: {offset,type,max?} } }
 *   base  = 这张表所在结构的起始地址在 buf 里的偏移
 * 返回 null 表示"读不出来 / 不可信"（调用方必须降级，不能当成空表）。
 */
export function decodeTable(buf, base, table) {
  if (!buf || !table || typeof table.stride !== 'number' || table.stride <= 0) return null;
  const count = decodeInt32LE(buf, base + (table.countOffset ?? 0));
  if (count === null || count < 0) return null;
  const maxCount = table.maxCount ?? 5000;
  if (count > maxCount) return null;

  const out = [];
  for (let i = 0; i < count; i += 1) {
    const recBase = base + (table.headerSize ?? 0) + i * table.stride;
    const rec = {};
    for (const [name, field] of Object.entries(table.fields ?? {})) {
      rec[name] = decodeValue(buf, recBase + field.offset, field);
    }
    out.push(rec);
  }
  return out;
}

/** 按指针链走：offsets = [偏移1, 偏移2, ...]，最后返回终点地址；任一步失败返回 null。
 *  readPointerAt 必须是 async（每次读内存都要走 native）。 */
export async function followPointerChain(readPointerAt, startAddress, offsets) {
  let addr = startAddress;
  for (const off of offsets ?? []) {
    const next = await readPointerAt(addr + off);
    if (next === null || next === undefined || next <= 0) return null;
    addr = next;
  }
  return addr;
}

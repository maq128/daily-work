'use strict';
const zlib = require('zlib');

const LIMIT = {
  entries: 20000,
  packageBytes: 256 * 1024 * 1024,
  totalBytes: 512 * 1024 * 1024,
  entryBytes: 256 * 1024 * 1024,
};

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function fail(code, message) {
  throw Object.assign(new Error(message || code), { code, http: 400 });
}

function validName(name) {
  return name === 'manifest.json'
    || name === 'data.json'
    || /^media\/[a-f0-9]{64}(?:\.[a-z0-9]{1,8})?$/.test(name);
}

function createDw(entries) {
  if (!Array.isArray(entries) || entries.length === 0 || entries.length > LIMIT.entries) {
    fail('DW_ARCHIVE_LIMIT', '压缩包条目数量不合法');
  }
  const names = new Set();
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of entries) {
    const name = String(entry && entry.name || '');
    if (!validName(name) || names.has(name)) fail('DW_ARCHIVE_NAME', `压缩包条目名称不合法：${name}`);
    names.add(name);
    const data = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data || '');
    if (data.length > LIMIT.entryBytes) fail('DW_ARCHIVE_LIMIT', `压缩包条目过大：${name}`);
    const deflated = entry.store === true ? data : zlib.deflateRawSync(data, { level: 6 });
    const method = deflated.length < data.length ? 8 : 0;
    const payload = method === 8 ? deflated : data;
    const nameBytes = Buffer.from(name, 'utf8');
    const crc = crc32(data);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0x0021, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(payload.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    local.writeUInt16LE(0, 28);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0x0021, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(payload.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);

    localParts.push(local, nameBytes, payload);
    centralParts.push(central, nameBytes);
    offset += local.length + nameBytes.length + payload.length;
    if (offset > LIMIT.packageBytes) fail('DW_ARCHIVE_LIMIT', '导出包超过大小限制');
  }

  const centralSize = centralParts.reduce((sum, part) => sum + part.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);
  return Buffer.concat([...localParts, ...centralParts, end]);
}

function findEnd(buffer) {
  const min = Math.max(0, buffer.length - 22 - 0xffff);
  for (let offset = buffer.length - 22; offset >= min; offset -= 1) {
    if (buffer.readUInt32LE(offset) !== 0x06054b50) continue;
    if (offset + 22 + buffer.readUInt16LE(offset + 20) !== buffer.length) continue;
    return offset;
  }
  fail('DW_ARCHIVE_INVALID', '不是有效的 .dw 压缩包');
}

function readDw(buffer) {
  const input = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer || []);
  if (input.length < 22 || input.length > LIMIT.packageBytes) fail('DW_ARCHIVE_LIMIT', '.dw 文件大小不合法');
  const endOffset = findEnd(input);
  const disk = input.readUInt16LE(endOffset + 4);
  const centralDisk = input.readUInt16LE(endOffset + 6);
  const count = input.readUInt16LE(endOffset + 10);
  const centralSize = input.readUInt32LE(endOffset + 12);
  const centralOffset = input.readUInt32LE(endOffset + 16);
  if (disk !== 0 || centralDisk !== 0 || count === 0 || count > LIMIT.entries
    || input.readUInt16LE(endOffset + 8) !== count
    || centralOffset + centralSize > endOffset) {
    fail('DW_ARCHIVE_INVALID', '.dw 压缩包目录结构不合法');
  }

  const files = new Map();
  let cursor = centralOffset;
  let totalBytes = 0;
  for (let index = 0; index < count; index += 1) {
    if (cursor + 46 > centralOffset + centralSize || input.readUInt32LE(cursor) !== 0x02014b50) {
      fail('DW_ARCHIVE_INVALID', '.dw 压缩包目录项损坏');
    }
    const flags = input.readUInt16LE(cursor + 8);
    const method = input.readUInt16LE(cursor + 10);
    const crc = input.readUInt32LE(cursor + 16);
    const compressedSize = input.readUInt32LE(cursor + 20);
    const uncompressedSize = input.readUInt32LE(cursor + 24);
    const nameLength = input.readUInt16LE(cursor + 28);
    const extraLength = input.readUInt16LE(cursor + 30);
    const commentLength = input.readUInt16LE(cursor + 32);
    const localOffset = input.readUInt32LE(cursor + 42);
    const next = cursor + 46 + nameLength + extraLength + commentLength;
    if (next > centralOffset + centralSize) fail('DW_ARCHIVE_INVALID', '.dw 压缩包目录项越界');
    const name = input.subarray(cursor + 46, cursor + 46 + nameLength).toString('utf8');
    if (!validName(name) || files.has(name) || (flags & 0x0001) !== 0
      || ![0, 8].includes(method) || uncompressedSize > LIMIT.entryBytes) {
      fail('DW_ARCHIVE_INVALID', `不允许的压缩包条目：${name}`);
    }
    totalBytes += uncompressedSize;
    if (totalBytes > LIMIT.totalBytes) fail('DW_ARCHIVE_LIMIT', '压缩包解压后超过大小限制');
    if (localOffset + 30 > centralOffset || input.readUInt32LE(localOffset) !== 0x04034b50) {
      fail('DW_ARCHIVE_INVALID', `条目本地头损坏：${name}`);
    }
    const localFlags = input.readUInt16LE(localOffset + 6);
    const localMethod = input.readUInt16LE(localOffset + 8);
    const localNameLength = input.readUInt16LE(localOffset + 26);
    const localExtraLength = input.readUInt16LE(localOffset + 28);
    const localName = input.subarray(localOffset + 30, localOffset + 30 + localNameLength).toString('utf8');
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    const dataEnd = dataStart + compressedSize;
    if (localName !== name || localFlags !== flags || localMethod !== method || dataEnd > centralOffset) {
      fail('DW_ARCHIVE_INVALID', `条目元数据不一致：${name}`);
    }
    const compressed = input.subarray(dataStart, dataEnd);
    let data;
    try {
      data = method === 8
        ? zlib.inflateRawSync(compressed, { maxOutputLength: uncompressedSize + 1 })
        : Buffer.from(compressed);
    } catch {
      fail('DW_ARCHIVE_INVALID', `条目解压失败：${name}`);
    }
    if (data.length !== uncompressedSize || crc32(data) !== crc) {
      fail('DW_ARCHIVE_INVALID', `条目校验失败：${name}`);
    }
    files.set(name, data);
    cursor = next;
  }
  if (cursor !== centralOffset + centralSize) fail('DW_ARCHIVE_INVALID', '.dw 压缩包目录长度不一致');
  return files;
}

module.exports = { createDw, readDw, crc32, LIMIT };

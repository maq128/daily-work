'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const outDir = path.resolve(__dirname, '..', 'desktop', 'assets');
fs.mkdirSync(outDir, { recursive: true });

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
function chunk(type, data) {
  const name = Buffer.from(type, 'ascii');
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([name, data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}
function insideRoundedRect(x, y, left, top, right, bottom, radius) {
  if (x < left || x > right || y < top || y > bottom) return false;
  const cx = Math.max(left + radius, Math.min(x, right - radius));
  const cy = Math.max(top + radius, Math.min(y, bottom - radius));
  return ((x - cx) ** 2 + (y - cy) ** 2) <= radius ** 2;
}
function pixelSample(size, x, y) {
  const s = size;
  if (!insideRoundedRect(x, y, s * 0.08, s * 0.08, s * 0.92, s * 0.92, s * 0.2)) {
    return { alpha: 0, foreground: 0 };
  }
  const thickness = Math.max(1, s * 0.065);
  const left = s * 0.27;
  const right = s * 0.73;
  const top = s * 0.22;
  const bottom = s * 0.78;
  const boxBorder = (
    ((x >= left && x <= right) && ((y >= top && y <= top + thickness) || (y >= bottom - thickness && y <= bottom)))
    || ((y >= top && y <= bottom) && ((x >= left && x <= left + thickness) || (x >= right - thickness && x <= right)))
  );
  const middle = x >= left && x <= right && Math.abs(y - s * 0.5) <= thickness / 2;
  return { alpha: 1, foreground: boxBorder || middle ? 1 : 0 };
}
function renderPng(size) {
  const pixels = Buffer.alloc(size * (1 + size * 4));
  for (let y = 0; y < size; y += 1) {
    const row = y * (1 + size * 4);
    pixels[row] = 0;
    for (let x = 0; x < size; x += 1) {
      let alphaSum = 0;
      let foregroundSum = 0;
      for (let sy = 0; sy < 3; sy += 1) {
        for (let sx = 0; sx < 3; sx += 1) {
          const sampleX = x + (sx + 0.5) / 3;
          const sampleY = y + (sy + 0.5) / 3;
          const sample = pixelSample(size, sampleX, sampleY);
          alphaSum += sample.alpha;
          if (sample.alpha) foregroundSum += sample.foreground;
        }
      }
      const bgAlpha = alphaSum / 9;
      const fgMix = alphaSum ? foregroundSum / alphaSum : 0;
      const offset = row + 1 + x * 4;
      const base = [35, 111, 103];
      const white = [245, 251, 250];
      for (let c = 0; c < 3; c += 1) {
        pixels[offset + c] = Math.round(base[c] * (1 - fgMix) + white[c] * fgMix);
      }
      pixels[offset + 3] = Math.round(255 * bgAlpha);
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(pixels, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
function createIco(images) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  const entries = [];
  let offset = 6 + images.length * 16;
  for (const { size, png } of images) {
    const entry = Buffer.alloc(16);
    entry[0] = size >= 256 ? 0 : size;
    entry[1] = size >= 256 ? 0 : size;
    entry[2] = 0;
    entry[3] = 0;
    entry.writeUInt16LE(1, 4);
    entry.writeUInt16LE(32, 6);
    entry.writeUInt32LE(png.length, 8);
    entry.writeUInt32LE(offset, 12);
    entries.push(entry);
    offset += png.length;
  }
  return Buffer.concat([header, ...entries, ...images.map((item) => item.png)]);
}

const tray = renderPng(32);
const icon = renderPng(256);
fs.writeFileSync(path.join(outDir, 'tray.png'), tray);
fs.writeFileSync(path.join(outDir, 'icon.png'), icon);
const icoImages = [16, 24, 32, 48, 64, 128, 256].map((size) => ({ size, png: renderPng(size) }));
fs.writeFileSync(path.join(outDir, 'icon.ico'), createIco(icoImages));
process.stdout.write(`generated desktop icons in ${outDir}\n`);

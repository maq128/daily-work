'use strict';
// 媒体快照：dws 下载到 DATA_DIR 内的临时目录后，按内容哈希移入 MEDIA_DIR。
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

function sha256File(file) {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.allocUnsafe(1024 * 1024);
    let n;
    while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) hash.update(buf.subarray(0, n));
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}

function inside(root, file) {
  const rel = path.relative(root, file);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

function persistMediaList(items, { dataDir, mediaDir, stagedRoot }) {
  fs.mkdirSync(mediaDir, { recursive: true });
  const out = [];
  const failures = [];
  for (const item of items || []) {
    if (!item || !item.localPath) {
      out.push({ ...item, localPath: undefined });
      continue;
    }
    const absolute = path.resolve(dataDir, String(item.localPath));
    if (!inside(stagedRoot, absolute) || !fs.existsSync(absolute) || !fs.statSync(absolute).isFile()) {
      failures.push({ stage: 'media-persist', code: 'MEDIA_PATH_INVALID', mediaId: item.mediaId || null });
      out.push({ mediaId: item.mediaId || null, type: item.type || null });
      continue;
    }
    const sha256 = sha256File(absolute);
    const rawExt = path.extname(absolute).toLowerCase();
    const ext = /^\.[a-z0-9]{1,8}$/.test(rawExt) ? rawExt : '';
    const key = sha256 + ext;
    const destination = path.join(mediaDir, key);
    if (!fs.existsSync(destination)) {
      const temp = path.join(mediaDir, `.${key}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`);
      fs.copyFileSync(absolute, temp);
      fs.renameSync(temp, destination);
    }
    out.push({
      mediaId: item.mediaId || null,
      type: item.type || null,
      key,
      sha256,
      size: fs.statSync(destination).size,
    });
  }
  return { items: out, failures };
}

function contentIdentity(item) {
  if (!item || typeof item !== 'object') return null;
  const sha256 = typeof item.sha256 === 'string' ? item.sha256.toLowerCase() : '';
  if (/^[a-f0-9]{64}$/.test(sha256)) return sha256;
  const key = typeof item.key === 'string' ? item.key.toLowerCase() : '';
  const match = /^([a-f0-9]{64})(?:\.[a-z0-9]{1,8})?$/.exec(key);
  return match ? match[1] : null;
}

function referencedByText(item, text) {
  const mediaId = item && item.mediaId != null ? String(item.mediaId) : '';
  return mediaId !== '' && text.includes(mediaId);
}

// 同一消息里的多个资源引用可能下载为相同内容，按内容哈希去重；正文 mediaId 引用的那条优先。
function dedupeMediaList(items, text) {
  const list = Array.isArray(items) ? items : [];
  const body = typeof text === 'string' ? text : '';
  const slots = [];
  const byContent = new Map();
  for (const item of list) {
    const identity = contentIdentity(item);
    if (!identity) { slots.push({ item }); continue; }
    const slot = byContent.get(identity);
    if (!slot) {
      const created = { item };
      byContent.set(identity, created);
      slots.push(created);
      continue;
    }
    if (referencedByText(item, body) && !referencedByText(slot.item, body)) slot.item = item;
  }
  return slots.map((slot) => slot.item);
}

function resolveMedia(mediaDir, key) {
  if (!/^[a-f0-9]{64}(?:\.[a-z0-9]{1,8})?$/.test(String(key || ''))) return null;
  const file = path.resolve(mediaDir, key);
  return inside(path.resolve(mediaDir), file) && fs.existsSync(file) ? file : null;
}

module.exports = { persistMediaList, dedupeMediaList, resolveMedia, sha256File, inside };

#!/usr/bin/env node
'use strict';
// npm run backup · 数据库与媒体目录的成套一致性备份，滚动保留 N 份。
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { cfg } = require('../src/config');
const dbm = require('../src/db');

const keep = Number(process.env.DWQ_BACKUP_KEEP || 7);
if (!Number.isInteger(keep) || keep < 1) {
  console.error('DWQ_BACKUP_KEEP 必须是正整数');
  process.exit(2);
}

const dir = path.resolve(cfg.root, process.env.DWQ_BACKUP_DIR || path.join(cfg.dataDir, '..', 'backups'));
fs.mkdirSync(dir, { recursive: true });

const stamp = new Date().toISOString().replace(/[-:]/g, '').slice(0, 11); // YYYYMMDDTHH
const finalDir = path.join(dir, `worklog-${stamp}`);
const stagingDir = path.join(dir, `.worklog-${stamp}-${process.pid}.tmp`);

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

function listFiles(root, base = root) {
  if (!fs.existsSync(root)) return [];
  const out = [];
  for (const entry of fs.readdirSync(root, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (entry.name.startsWith('.')) continue;
    const full = path.join(root, entry.name);
    if (entry.isDirectory()) out.push(...listFiles(full, base));
    else if (entry.isFile()) out.push(path.relative(base, full).replace(/\\/g, '/'));
  }
  return out;
}

function copyTree(source, target, { skipHidden = false } = {}) {
  fs.mkdirSync(target, { recursive: true });
  for (const entry of fs.readdirSync(source, { withFileTypes: true })) {
    if (skipHidden && entry.name.startsWith('.')) continue;
    const from = path.join(source, entry.name);
    const to = path.join(target, entry.name);
    if (entry.isDirectory()) copyTree(from, to, { skipHidden });
    else if (entry.isFile()) fs.copyFileSync(from, to);
  }
}

function verifyDatabase(file) {
  let handle;
  try {
    const Better = require('better-sqlite3');
    handle = new Better(file, { readonly: true, fileMustExist: true });
  } catch {
    const { DatabaseSync } = require('node:sqlite');
    handle = new DatabaseSync(file, { readOnly: true });
  }
  try {
    const row = handle.prepare('PRAGMA integrity_check').get();
    const ok = Object.values(row)[0];
    const meta = handle.prepare('SELECT COUNT(*) AS n FROM dwq_meta').get().n;
    return { ok: ok === 'ok', metaRows: Number(meta) };
  } finally {
    handle.close();
  }
}

let code = 0;
try {
  const handle = dbm.db();
  if (handle.prepare('SELECT COUNT(*) AS n FROM dwq_meta').get().n === 0) {
    throw new Error('数据库尚未迁移，请先 npm run migrate');
  }

  fs.rmSync(stagingDir, { recursive: true, force: true });
  fs.mkdirSync(path.join(stagingDir, 'media'), { recursive: true });
  const dbTarget = path.join(stagingDir, 'worklog.db');
  handle.exec(`VACUUM INTO '${dbTarget.replace(/'/g, "''")}'`);

  if (fs.existsSync(cfg.mediaDir)) {
    copyTree(cfg.mediaDir, path.join(stagingDir, 'media'), { skipHidden: true });
  }
  const mediaFiles = listFiles(path.join(stagingDir, 'media')).map((rel) => {
    const file = path.join(stagingDir, 'media', rel);
    return { path: rel, size: fs.statSync(file).size, sha256: sha256File(file) };
  });
  const manifest = {
    format: 'dwq-backup/1',
    createdAt: new Date().toISOString(),
    database: { path: 'worklog.db', size: fs.statSync(dbTarget).size, sha256: sha256File(dbTarget) },
    media: { path: 'media', files: mediaFiles },
  };
  fs.writeFileSync(path.join(stagingDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');

  const verified = verifyDatabase(dbTarget);
  if (!verified.ok || verified.metaRows === 0) throw new Error('备份数据库完整性校验失败');

  fs.rmSync(finalDir, { recursive: true, force: true });
  fs.renameSync(stagingDir, finalDir);

  const backups = fs.readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && /^worklog-\d{8}T\d{2}$/.test(e.name))
    .map((e) => e.name)
    .sort();
  while (backups.length > keep) {
    const old = backups.shift();
    fs.rmSync(path.join(dir, old), { recursive: true, force: true });
    console.log(`pruned ${old}`);
  }
  console.log(`backup ok  → ${finalDir}`);
  console.log(`database   → ${(manifest.database.size / 1024).toFixed(1)} KB, integrity=ok`);
  console.log(`media      → ${mediaFiles.length} files`);
  console.log(`kept       → ${backups.length} 份 (保留上限 ${keep})`);
  console.log('提醒：备份目录包含全部聊天原文与图片，按私密处理，不要提交到仓库或公开共享。');
} catch (error) {
  console.error(`backup failed: ${error.code || error.message}`);
  code = 1;
} finally {
  try { fs.rmSync(stagingDir, { recursive: true, force: true }); } catch { /* 清理失败不覆盖主错误 */ }
  dbm.close();
}
process.exit(code);

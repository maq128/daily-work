#!/usr/bin/env node
'use strict';
// npm run restore -- --from <备份目录> --to <空数据目录> [--force]
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

function arg(name) {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : null;
}

const from = arg('--from');
const to = arg('--to');
const force = process.argv.includes('--force');
if (!from || !to) {
  console.error('用法：npm run restore -- --from <备份目录> --to <空数据目录> [--force]');
  process.exit(2);
}

function sha256File(file) {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.allocUnsafe(1024 * 1024);
    let n;
    while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) hash.update(buf.subarray(0, n));
  } finally { fs.closeSync(fd); }
  return hash.digest('hex');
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
    return Object.values(handle.prepare('PRAGMA integrity_check').get())[0] === 'ok'
      && Number(handle.prepare('SELECT COUNT(*) AS n FROM dwq_meta').get().n) > 0;
  } finally { handle.close(); }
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

let code = 0;
try {
  const source = path.resolve(from);
  const target = path.resolve(to);
  if (path.parse(target).root === target) throw new Error('拒绝恢复到磁盘根目录');
  if (target === source || target.startsWith(source + path.sep)) throw new Error('恢复目标不能位于备份目录内');
  const manifest = JSON.parse(fs.readFileSync(path.join(source, 'manifest.json'), 'utf8'));
  if (manifest.format !== 'dwq-backup/1') throw new Error('不支持的备份格式');
  const sourceDb = path.join(source, manifest.database.path);
  if (sha256File(sourceDb) !== manifest.database.sha256) throw new Error('备份数据库哈希不匹配');
  for (const f of manifest.media.files) {
    const file = path.join(source, manifest.media.path, ...f.path.split('/'));
    if (!fs.existsSync(file) || sha256File(file) !== f.sha256) throw new Error(`媒体哈希不匹配: ${f.path}`);
  }
  if (!verifyDatabase(sourceDb)) throw new Error('备份数据库完整性校验失败');

  if (fs.existsSync(target)) {
    if (!force && fs.readdirSync(target).length) throw new Error('目标目录非空；确认覆盖请加 --force');
    if (force) {
      for (const name of ['worklog.db', 'worklog.db-wal', 'worklog.db-shm']) {
        fs.rmSync(path.join(target, name), { force: true });
      }
      fs.rmSync(path.join(target, 'media'), { recursive: true, force: true });
    }
  }
  fs.mkdirSync(path.join(target, 'media'), { recursive: true });
  fs.copyFileSync(sourceDb, path.join(target, 'worklog.db'));
  copyTree(path.join(source, manifest.media.path), path.join(target, 'media'), { skipHidden: true });
  if (!verifyDatabase(path.join(target, 'worklog.db'))) throw new Error('恢复后的数据库完整性校验失败');
  console.log(`restore ok → ${target}`);
  console.log('database   → worklog.db, integrity=ok');
  console.log(`media      → ${manifest.media.files.length} files`);
} catch (error) {
  console.error(`restore failed: ${error.message}`);
  code = 1;
}
process.exit(code);

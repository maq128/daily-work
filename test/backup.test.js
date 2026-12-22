'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const assert = require('node:assert/strict');
const { test } = require('node:test');

const ROOT = path.resolve(__dirname, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dwq-backup-test-'));
const dataDir = path.join(tmp, 'data');
const backupDir = path.join(tmp, 'backups');
const restoreDir = path.join(tmp, 'restored');
Object.assign(process.env, { DATA_DIR: dataDir, DWQ_BACKUP_DIR: backupDir, DWQ_BACKUP_KEEP: '2' });
delete process.env.MEDIA_DIR;

test('数据库与媒体成套备份，并可在新目录完整恢复', () => {
  const dbm = require('../src/db');
  dbm.migrate();
  dbm.db().prepare('INSERT INTO dwq_meta (key, value) VALUES (?, ?)').run('backup-probe', 'present');
  dbm.close();
  fs.mkdirSync(path.join(dataDir, 'media', 'nested'), { recursive: true });
  fs.writeFileSync(path.join(dataDir, 'media', 'nested', 'snapshot.bin'), Buffer.from([0, 1, 2, 3, 255]));
  fs.writeFileSync(path.join(dataDir, 'media', '.dwq-write-probe-test.tmp'), 'ok');

  const backup = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'backup.js')], {
    cwd: ROOT, encoding: 'utf8', env: process.env,
  });
  assert.equal(backup.status, 0, backup.stderr || backup.stdout);
  assert.match(backup.stdout, /backup ok/);
  const backupName = fs.readdirSync(backupDir).find((n) => /^worklog-\d{8}T\d{2}$/.test(n));
  assert.ok(backupName);
  const artifact = path.join(backupDir, backupName);
  const manifest = JSON.parse(fs.readFileSync(path.join(artifact, 'manifest.json'), 'utf8'));
  assert.equal(manifest.format, 'dwq-backup/1');
  assert.equal(manifest.media.files.length, 1);
  assert.equal(fs.existsSync(path.join(artifact, 'media', '.dwq-write-probe-test.tmp')), false);
  assert.equal(fs.readFileSync(path.join(artifact, 'media', 'nested', 'snapshot.bin')).at(-1), 255);

  const restore = spawnSync(process.execPath, [
    path.join(ROOT, 'scripts', 'restore.js'), '--from', artifact, '--to', restoreDir,
  ], { cwd: ROOT, encoding: 'utf8', env: process.env });
  assert.equal(restore.status, 0, restore.stderr || restore.stdout);
  assert.match(restore.stdout, /restore ok/);
  assert.equal(fs.readFileSync(path.join(restoreDir, 'media', 'nested', 'snapshot.bin')).at(-1), 255);
  const Better = require('better-sqlite3');
  const db = new Better(path.join(restoreDir, 'worklog.db'), { readonly: true });
  try {
    assert.equal(db.pragma('integrity_check', { simple: true }), 'ok');
    assert.equal(db.prepare('SELECT value FROM dwq_meta WHERE key = ?').get('backup-probe').value, 'present');
  } finally { db.close(); }
});

test('非法保留份数被拒绝', () => {
  const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'backup.js')], {
    cwd: ROOT, encoding: 'utf8', env: { ...process.env, DWQ_BACKUP_KEEP: '0' },
  });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /正整数/);
});

test('teardown', () => { fs.rmSync(tmp, { recursive: true, force: true }); });

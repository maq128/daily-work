'use strict';
process.env.USER_TZ = 'UTC';
process.env.DWQ_PROFILE = 'corp-sync-test:user-sync-test';
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { test } = require('node:test');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dwq-sync-'));
process.env.DATA_DIR = tmp;
process.env.DWQ_BACKUP_DIR = path.join(tmp, 'backups');

const dbm = require('../src/db');
const { cfg } = require('../src/config');
const sm = require('../src/state-machine');
const tags = require('../src/tags');
const sync = require('../src/sync');
const { readDw } = require('../src/dw-archive');
dbm.migrate();

const db = () => dbm.db();
const at = '2026-12-25T01:00:00.000Z';
const mediaData = Buffer.from('sync-media-content');
const mediaSha = crypto.createHash('sha256').update(mediaData).digest('hex');
const mediaKey = `${mediaSha}.png`;
fs.mkdirSync(cfg.mediaDir, { recursive: true });
fs.writeFileSync(path.join(cfg.mediaDir, mediaKey), mediaData);

const task = sm.createTask({
  title: '同步任务', note: '跨设备备注', sourceKind: 'external', sourceProviderId: 'dingtalk', at: new Date(at),
});
sm.openWorkday('2026-12-25', new Date('2026-12-25T00:30:00.000Z'));
sm.enterWorkday(task.id, '2026-12-25', new Date('2026-12-25T01:00:00.000Z'));
tags.saveForTask(task.id, [
  { id: null, name: '同步标签', selected: true },
  { id: null, name: '保留标签', selected: false },
]);
db().prepare(
  `INSERT INTO external_item
     (id, provider_id, external_id, container_id, container_name, sender_name, sender_id, item_time, item_type,
      text, media, locator, source_valid, fetched_at, degraded)
   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
).run(
  'sync-message', 'dingtalk', 'sync-open-message', 'sync-conv', '同步群', '成员甲', 'u1',
  at, 'image', '需要同步的原文',
  JSON.stringify([{ mediaId: 'm1', type: 'image', key: mediaKey, sha256: mediaSha, size: mediaData.length }]),
  '同步词', 1, at, null
);
db().prepare(
  `INSERT INTO task_external_item (task_id, item_id, role, added_at)
   VALUES (?, ?, 'source', ?)`
).run(task.id, 'sync-message', at);

// 本地专属数据：队列、忽略名单、界面偏好、采集映射、审计日志。
db().prepare(
  `INSERT INTO external_item
     (id, provider_id, external_id, container_id, container_name, sender_name, item_time, item_type,
      text, media, locator, source_valid, fetched_at)
   VALUES (?, 'dingtalk', ?, ?, ?, ?, ?, ?, ?, '[]', ?, 1, ?)`
).run('queue-message', 'queue-open-message', 'queue-conv', '队列群', '成员乙', at, 'text', '队列原文', '队列词', at);
db().prepare(
  `INSERT INTO external_item_state
     (provider_id, external_id, container_id, first_seen_at, last_seen_at, ignored, item_id)
   VALUES (?, ?, ?, ?, ?, ?, ?)`
).run('dingtalk', 'queue-open-message', 'queue-conv', at, at, 0, 'queue-message');
db().prepare(
  `INSERT INTO external_item_state
     (provider_id, external_id, container_id, first_seen_at, last_seen_at, ignored)
   VALUES ('dingtalk', 'ignored-open-message', 'ignored-conv', ?, ?, 1)`
).run(at, at);
db().prepare('INSERT INTO ui_preference (key, value, updated_at) VALUES (?, ?, ?)')
  .run('splitter', '{"vRatio":0.4,"hRatio":0.6}', at);
db().prepare('INSERT INTO external_container (provider_id, container_id, title, updated_at) VALUES (?, ?, ?, ?)')
  .run('dingtalk', 'local-conv', '本地群', at);
db().prepare('INSERT INTO provider_audit (id, at, provider_id, external_id, actor, outcome) VALUES (?, ?, ?, ?, ?, ?)')
  .run('audit-1', at, 'dingtalk', 'sync-open-message', 'test', 'ok');

const exported = sync.exportPackage({ at: new Date('2026-12-25T02:00:00.000Z') });

test('导出 .dw 只包含受管同步数据与媒体并计算内容版本', () => {
  const files = readDw(exported.buffer);
  assert.deepEqual(Array.from(files.keys()).sort(), ['data.json', 'manifest.json', `media/${mediaKey}`].sort());
  const manifest = JSON.parse(files.get('manifest.json').toString('utf8'));
  const data = JSON.parse(files.get('data.json').toString('utf8'));
  assert.equal(manifest.format, 'daily-work-dw');
  assert.equal(manifest.formatVersion, 2);
  assert.equal(manifest.schemaVersion, '008_provider_model');
  assert.equal(manifest.providerIdentities.dingtalk, sync.providerIdentities().dingtalk);
  assert.equal(manifest.media.length, 1);
  assert.equal(manifest.media[0].key, mediaKey);
  assert.deepEqual(Object.keys(data.tables).sort(), Object.keys(sync.TABLES).sort());
  assert.equal(data.tables.task.length, 1);
  assert.equal(data.tables.external_item.length, 1, '队列条目不进入同步数据');
  assert.equal(JSON.stringify(data).includes('queue-open-message'), false);
  assert.equal(JSON.stringify(data).includes('ignored-open-message'), false);
  assert.equal(JSON.stringify(data).includes('splitter'), false);
  assert.equal(JSON.stringify(data).includes('audit-1'), false);

  const snapshot = sync.localSnapshot();
  assert.equal(manifest.revision, snapshot.revision);
  assert.equal(sync.exportPackage({ at: new Date('2026-12-25T02:01:00.000Z') }).manifest.revision, manifest.revision);
});

function clearSyncedData() {
  dbm.tx(() => {
    db().prepare('DELETE FROM task_external_item').run();
    db().prepare('DELETE FROM status_history').run();
    db().prepare('DELETE FROM session').run();
    db().prepare('DELETE FROM work_log').run();
    db().prepare('DELETE FROM task_tag').run();
    db().prepare('DELETE FROM task').run();
    db().prepare('DELETE FROM tag').run();
    db().prepare('DELETE FROM workday').run();
    db().prepare(
      `DELETE FROM external_item
        WHERE NOT EXISTS (SELECT 1 FROM task_external_item tei WHERE tei.item_id = external_item.id)
          AND NOT EXISTS (SELECT 1 FROM external_item_state eis WHERE eis.item_id = external_item.id)`
    ).run();
    db().prepare('DELETE FROM sync_state').run();
  });
}

test('空同步数据首次导入为种子，并保留本地队列、偏好和日志', () => {
  clearSyncedData();
  const plan = sync.inspectPackage(exported.buffer);
  assert.equal(plan.mode, 'seed');
  const result = sync.applyImportPackage(exported.buffer);
  assert.equal(result.mode, 'seed');
  assert.equal(result.backup, null);
  assert.equal(sm.byId(task.id).title, '同步任务');
  assert.deepEqual(tags.listTags().map((item) => item.name), ['同步标签', '保留标签']);
  assert.equal(db().prepare('SELECT COUNT(*) n FROM session WHERE task_id = ?').get(task.id).n, 1);
  assert.equal(db().prepare('SELECT COUNT(*) n FROM task_external_item WHERE task_id = ?').get(task.id).n, 1);
  assert.equal(db().prepare('SELECT COUNT(*) n FROM external_item_state').get().n, 2);
  assert.equal(db().prepare("SELECT item_id FROM external_item_state WHERE provider_id = 'dingtalk' AND external_id = 'queue-open-message'").get().item_id, 'queue-message');
  assert.equal(db().prepare("SELECT COUNT(*) n FROM external_item WHERE id = 'queue-message'").get().n, 1);
  assert.equal(db().prepare('SELECT COUNT(*) n FROM ui_preference WHERE key = ?').get('splitter').n, 1);
  assert.equal(db().prepare("SELECT COUNT(*) n FROM external_container WHERE provider_id = 'dingtalk' AND container_id = 'local-conv'").get().n, 1);
  assert.equal(db().prepare("SELECT COUNT(*) n FROM provider_audit WHERE id = 'audit-1'").get().n, 1);
  assert.equal(sync.inspectPackage(exported.buffer).mode, 'already-current');
});

test('正常交替快进；并行或旧快照必须明确覆盖并先备份', () => {
  const seedRevision = sync.localSnapshot().revision;
  const currentState = db().prepare('SELECT * FROM sync_state WHERE id = 1').get();

  dbm.tx(() => {
    db().prepare("UPDATE task SET title = '远端修改' WHERE id = ?").run(task.id);
  });
  const peerPackage = sync.exportPackage({ at: new Date('2026-12-25T03:00:00.000Z') });
  assert.equal(peerPackage.manifest.baseRevision, seedRevision);
  assert.notEqual(peerPackage.manifest.revision, seedRevision);
  assert.equal(peerPackage.manifest.datasetId, currentState.dataset_id);

  const restored = sync.applyImportPackage(exported.buffer, { allowOverwrite: true });
  assert.equal(restored.mode, 'overwrite-required');
  assert.equal(sync.inspectPackage(peerPackage.buffer).mode, 'fast-forward');
  const applied = sync.applyImportPackage(peerPackage.buffer);
  assert.equal(applied.mode, 'fast-forward');
  assert.equal(sm.byId(task.id).title, '远端修改');

  dbm.tx(() => {
    db().prepare("UPDATE task SET title = '本机并行修改' WHERE id = ?").run(task.id);
  });
  const localDirtyRevision = sync.localSnapshot().revision;
  assert.notEqual(localDirtyRevision, peerPackage.manifest.revision);
  assert.equal(sync.inspectPackage(exported.buffer).mode, 'overwrite-required');
  assert.throws(
    () => sync.applyImportPackage(exported.buffer),
    (error) => error.code === 'SYNC_OVERWRITE_REQUIRED' && error.http === 409
  );
  const overwritten = sync.applyImportPackage(exported.buffer, { allowOverwrite: true });
  assert.equal(overwritten.mode, 'overwrite-required');
  assert.ok(overwritten.backup && fs.existsSync(path.join(overwritten.backup, 'worklog.db')));
  assert.ok(fs.existsSync(path.join(overwritten.backup, 'media', mediaKey)));
  assert.equal(sm.byId(task.id).title, '同步任务');
  const backupDb = new (require('better-sqlite3'))(path.join(overwritten.backup, 'worklog.db'), { readonly: true });
  assert.equal(backupDb.prepare('SELECT title FROM task WHERE id = ?').get(task.id).title, '本机并行修改');
  backupDb.close();
});

test('导入校验钉钉身份并拒绝不匹配的包', () => {
  const original = cfg.profile;
  try {
    cfg.profile = 'another-corp:another-user';
    assert.throws(
      () => sync.inspectPackage(exported.buffer),
      (error) => error.code === 'PROVIDER_IDENTITY_MISMATCH' && error.http === 403
    );
  } finally {
    cfg.profile = original;
  }
});

test('teardown', () => {
  dbm.close();
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore */ }
});

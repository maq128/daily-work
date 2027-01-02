'use strict';
process.env.USER_TZ = process.env.USER_TZ || 'UTC';
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { test } = require('node:test');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dwq-delete-task-'));
process.env.DATA_DIR = tmp;
const dbm = require('../src/db');
const sm = require('../src/state-machine');
dbm.migrate();

test('删除任务需标题二次确认，并级联清理独占记录同时保留共享消息', () => {
  try {
    const at = new Date('2026-12-22T01:00:00.000Z');
    const task = sm.createTask({ title: '待彻底删除', note: '备注', at });
    sm.openWorkday('2026-12-22', at);
    sm.enterWorkday(task.id, '2026-12-22', at);
    sm.complete(task.id, new Date('2026-12-22T02:00:00.000Z'));
    const other = sm.createTask({ title: '保留任务', at });

    const ownKey = 'a'.repeat(64) + '.bin';
    const sharedKey = 'b'.repeat(64) + '.bin';
    const insertMessage = dbm.db().prepare(
      `INSERT INTO external_item (id, provider_id, external_id, container_id, media, fetched_at)
       VALUES (?, 'dingtalk', ?, 'cid-delete==', ?, ?)`
    );
    insertMessage.run('cm-own', 'msg-own==', JSON.stringify([{ key: ownKey }]), at.toISOString());
    insertMessage.run('cm-shared', 'msg-shared==', JSON.stringify([{ key: sharedKey }]), at.toISOString());
    const link = dbm.db().prepare(
      'INSERT INTO task_external_item (task_id, item_id, role, added_at) VALUES (?, ?, ?, ?)'
    );
    link.run(task.id, 'cm-own', 'source', at.toISOString());
    link.run(task.id, 'cm-shared', 'context', at.toISOString());
    link.run(other.id, 'cm-shared', 'source', at.toISOString());
    dbm.db().prepare(
      `INSERT INTO external_item_state (provider_id, external_id, container_id, first_seen_at, last_seen_at, item_id)
       VALUES ('dingtalk', 'msg-own==', 'cid-delete==', ?, ?, 'cm-own')`
    ).run(at.toISOString(), at.toISOString());

    assert.throws(
      () => sm.deleteTask(task.id, '错误标题'),
      (error) => error.code === 'CONFIRM_MISMATCH' && error.http === 400,
    );
    assert.ok(sm.byId(task.id), '确认失败不得删除任务');

    const result = sm.deleteTask(task.id, task.title);
    assert.equal(sm.byId(task.id), undefined);
    for (const table of ['session', 'work_log', 'task_external_item', 'status_history']) {
      assert.equal(dbm.db().prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE task_id = ?`).get(task.id).n, 0);
    }
    assert.deepEqual(result.deletedItems, [{ providerId: 'dingtalk', externalId: 'msg-own==' }]);
    assert.deepEqual(result.mediaKeys, [ownKey]);
    assert.equal(dbm.db().prepare('SELECT 1 AS x FROM external_item WHERE id = ?').get('cm-own'), undefined);
    assert.ok(dbm.db().prepare('SELECT 1 AS x FROM external_item WHERE id = ?').get('cm-shared'));
    assert.ok(dbm.db().prepare('SELECT 1 AS x FROM task_external_item WHERE task_id = ? AND item_id = ?').get(other.id, 'cm-shared'));
    const state = dbm.db().prepare('SELECT item_id FROM external_item_state WHERE provider_id = ? AND external_id = ?').get('dingtalk', 'msg-own==');
    assert.equal(state.item_id, null, '删除快照后仅解除来源状态引用');
  } finally {
    dbm.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

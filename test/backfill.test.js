'use strict';
// 0.2.7 的遗留数据处理：升级前入库的行 msg_time 仍是裸墙面时间，
// 而这些收藏可能已被取消/打标签（§7 结论17），无法靠重新采集覆盖，只能回填。
process.env.USER_TZ = 'Asia/Shanghai';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dwq-backfill-'));
process.env.DATA_DIR = tmp;

const dbm = require('../src/db');
const backfill = require('../src/backfill');
const { localDateStr } = require('../src/config');
const stateMachine = require('../src/state-machine');
dbm.migrate();

function insertMsg(id, t) {
  dbm.db().prepare(
    `INSERT INTO chat_message (id, open_message_id, open_conversation_id, snapshot_text, msg_time, fetched_at)
     VALUES (?, ?, 'cidB==', 'x', ?, '2026-12-22T00:00:00.000Z')`
  ).run(id, 'm-' + id, t);
}
const read = (id) => dbm.db().prepare('SELECT msg_time FROM chat_message WHERE id = ?').get(id).msg_time;

test('裸墙面时间 → 补成带 USER_TZ 偏移的 ISO', () => {
  insertMsg('a', '2026-12-21 17:26:51');
  const r = backfill.normalizeMsgTimes();
  assert.equal(read('a'), '2026-12-21T17:26:51+08:00');
  assert.ok(r.changed >= 1);
});

test('已带标记与日期-only 的值不动', () => {
  insertMsg('b', '2026-12-21T09:26:51Z');
  insertMsg('c', '2026-12-21T09:26:51+05:45');
  insertMsg('d', '2026-12-21');
  const before = [read('b'), read('c')];
  backfill.normalizeMsgTimes();
  assert.deepEqual([read('b'), read('c')], before);
  assert.equal(read('d'), '2026-12-21', '日期-only 不参与时间归一');
});

test('isNaive 判定：裸串 true，带标记/空值 false', () => {
  assert.equal(backfill.isNaive('2026-12-21 17:26:51'), true);
  assert.equal(backfill.isNaive('2026-12-21T17:26:51'), true);
  assert.equal(backfill.isNaive('2026-12-21T17:26:51+08:00'), false);
  assert.equal(backfill.isNaive('2026-12-21T17:26:51Z'), false);
  assert.equal(backfill.isNaive(null), false);
  assert.equal(backfill.isNaive(''), false);
});

test('回填可重复执行且结果稳定', () => {
  const first = read('a');
  backfill.normalizeMsgTimes();
  assert.equal(read('a'), first, '不得二次偏移');
});

test('runOnce 幂等：第二次直接跳过并留下记账', () => {
  const r1 = backfill.runOnce();
  assert.equal(typeof r1.changed, 'number');
  const r2 = backfill.runOnce();
  assert.equal(r2.skipped, true);
  const meta = dbm.db().prepare('SELECT value FROM dwq_meta WHERE key = ?').get(backfill.FLAG);
  assert.ok(meta && JSON.parse(meta.value).at, '应记录完成时间与统计');
});

test('已有消息按正文清洗规则回填定位词，并保持幂等', () => {
  dbm.db().prepare(
    `INSERT INTO chat_message (id, open_message_id, open_conversation_id, snapshot_text, jump_keyword, degraded, fetched_at)
     VALUES ('kw1', 'm-kw1', 'cidB==', '@成员甲(成员甲) 请用 demo-tool 检查，随后更新文档！', 'old-keyword', 'noisy', '2026-12-22T00:00:00.000Z')`
  ).run();
  const r1 = backfill.runKeywordOnce();
  assert.equal(typeof r1.changed, 'number');
  const row = dbm.db().prepare('SELECT jump_keyword, degraded FROM chat_message WHERE id = ?').get('kw1');
  assert.equal(row.jump_keyword, '请用 demo tool 检查 随后更新文档');
  assert.equal(row.degraded, null);
  const r2 = backfill.runKeywordOnce();
  assert.equal(r2.skipped, true);
  assert.equal(backfill.normalizeKeywords().changed, 0);
});

test('一次性把升级前仍在处理中的任务补入当前已开工的工作日', () => {
  const now = new Date();
  const today = localDateStr(now);
  dbm.db().prepare('INSERT INTO workday (id, work_date, open_at) VALUES (?, ?, ?)')
    .run('wd-enroll-backfill', today, now.toISOString());
  const task = stateMachine.createTask({ title: '待转换处理中任务', status: 'doing', at: now });
  const first = backfill.runEnrollOpenTasksOnce();
  assert.ok(first.inserted >= 1);
  assert.equal(dbm.db().prepare('SELECT COUNT(*) AS n FROM work_log WHERE task_id = ? AND work_date = ?')
    .get(task.id, today).n, 1);
  dbm.db().prepare('DELETE FROM work_log WHERE task_id = ? AND work_date = ?').run(task.id, today);
  const second = backfill.runEnrollOpenTasksOnce();
  assert.equal(second.skipped, true);
  assert.equal(dbm.db().prepare('SELECT COUNT(*) AS n FROM work_log WHERE task_id = ? AND work_date = ?')
    .get(task.id, today).n, 0, '一次性转换不得在后续启动时重新加入已移出的任务');
  const meta = dbm.db().prepare('SELECT value FROM dwq_meta WHERE key = ?').get(backfill.ENROLL_OPEN_FLAG);
  assert.ok(meta && JSON.parse(meta.value).at);
});

test('已有快照按内容哈希去重，优先保留正文 mediaId 引用的那条', () => {
  const sha = 'c'.repeat(64);
  const raw = [
    { mediaId: 'media-extra', type: 'image', key: `${sha}.png`, sha256: sha, size: 10 },
    { mediaId: 'media-body', type: 'image', key: `${sha}.png`, sha256: sha, size: 10 },
  ];
  dbm.db().prepare(
    `INSERT INTO chat_message (id, open_message_id, open_conversation_id, snapshot_text, snapshot_media, fetched_at)
     VALUES ('media-dedupe-1', 'm-media-dedupe-1', 'cidB==', '看图 [图片](mediaId=media-body)', ?, '2026-12-22T00:00:00.000Z')`
  ).run(JSON.stringify(raw));
  dbm.db().prepare(
    `INSERT INTO chat_message (id, open_message_id, open_conversation_id, snapshot_text, snapshot_media, fetched_at)
     VALUES ('media-dedupe-bad', 'm-media-dedupe-bad', 'cidB==', '坏数据', '{bad-json', '2026-12-22T00:00:00.000Z')`
  ).run();
  const first = backfill.normalizeSnapshotMedia();
  assert.equal(first.changed, 1);
  assert.equal(first.removed, 1);
  const row = dbm.db().prepare('SELECT snapshot_media FROM chat_message WHERE id = ?').get('media-dedupe-1');
  const parsed = JSON.parse(row.snapshot_media);
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].mediaId, 'media-body');
  const bad = dbm.db().prepare('SELECT snapshot_media FROM chat_message WHERE id = ?').get('media-dedupe-bad');
  assert.equal(bad.snapshot_media, '{bad-json', '损坏的 JSON 不应被改写');
  assert.equal(backfill.normalizeSnapshotMedia().changed, 0);
});

test('runMediaDedupeOnce 一次性回填并记录幂等标记', () => {
  const sha = 'd'.repeat(64);
  const raw = [
    { mediaId: 'id-1', type: 'image', key: `${sha}.png`, sha256: sha, size: 20 },
    { mediaId: 'id-2', type: 'image', key: `${sha}.png`, sha256: sha, size: 20 },
  ];
  dbm.db().prepare(
    `INSERT INTO chat_message (id, open_message_id, open_conversation_id, snapshot_text, snapshot_media, fetched_at)
     VALUES ('media-dedupe-2', 'm-media-dedupe-2', 'cidB==', '无媒体引用', ?, '2026-12-22T00:00:00.000Z')`
  ).run(JSON.stringify(raw));
  const first = backfill.runMediaDedupeOnce();
  assert.equal(first.changed, 1);
  assert.equal(first.removed, 1);
  const row = dbm.db().prepare('SELECT snapshot_media FROM chat_message WHERE id = ?').get('media-dedupe-2');
  assert.equal(JSON.parse(row.snapshot_media).length, 1);
  assert.equal(JSON.parse(row.snapshot_media)[0].mediaId, 'id-1');
  const second = backfill.runMediaDedupeOnce();
  assert.equal(second.skipped, true);
  const meta = dbm.db().prepare('SELECT value FROM dwq_meta WHERE key = ?').get(backfill.MEDIA_DEDUPE_FLAG);
  assert.ok(meta && JSON.parse(meta.value).at);
});

test('teardown', () => { dbm.close(); try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {} });

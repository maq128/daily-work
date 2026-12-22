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

test('teardown', () => { dbm.close(); try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {} });

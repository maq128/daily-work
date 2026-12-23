'use strict';
process.env.USER_TZ = 'Asia/Shanghai';
const os = require('os');
const fs = require('fs');
const path = require('path');
const assert = require('node:assert/strict');
const { test } = require('node:test');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dwq-remediation-'));
process.env.DATA_DIR = tmp;

const dbm = require('../src/db');
const sm = require('../src/state-machine');
const inbox = require('../src/inbox');
dbm.migrate();

test('跨过本地午夜后开工，处理中任务自动排入今天且只保留一个未结束时段', () => {
  const beforeMidnight = new Date('2026-12-21T15:30:00.000Z'); // 上海 2026-12-21 23:30
  const afterMidnight = new Date('2026-12-21T16:30:00.000Z');  // 上海 2026-12-22 00:30
  sm.openWorkday('2026-12-21', beforeMidnight);
  const t = sm.createTask({ title: '午夜任务', at: beforeMidnight });
  sm.enterWorkday(t.id, '2026-12-21', beforeMidnight);
  sm.openWorkday('2026-12-22', afterMidnight);
  const board = sm.board({ today: '2026-12-22' });
  assert.equal(board.items.some((x) => x.id === t.id), true);
  assert.equal(sm.detail(t.id).sessions.filter((x) => x.open).length, 1);
  assert.deepEqual(sm.detail(t.id).workLogs.map((x) => x.workDate).sort(), ['2026-12-21', '2026-12-22']);
});

test('自动清洗定位词在共享消息的任务间保持一致，重复采集结果稳定', () => {
  const at = new Date('2026-12-22T01:00:00.000Z');
  inbox.ingestBundle({
    favorites: [{ openMessageId: 'm-review==', openConversationId: 'c-review==', tagCode: 'assetCateTagUntagged' }],
    messages: [{
      openMessageId: 'm-review==', openConversationId: 'c-review==', senderName: '成员丙',
      msgTime: '2026-12-22T09:00:00+08:00', msgType: 'text', text: '请用 demo-tool 检查列表同步问题',
    }],
    conversations: [{ openConversationId: 'c-review==', title: 'demo-tool', corpId: 'demoOrg' }],
    paging: { complete: true, hasMore: false, failures: [], partial: false }, full: true, bundleId: 'review', at,
  });
  const original = dbm.db().prepare('SELECT jump_keyword FROM chat_message WHERE open_message_id = ?').get('m-review==').jump_keyword;
  assert.equal(original, '请用 demo tool 检查列表同步问题');
  const a = inbox.convert({ openMessageId: 'm-review==', at });
  const b = inbox.convert({ openMessageId: 'm-review==', title: 'task-b', at });
  assert.equal(a.detail.messages[0].keyword, original);
  assert.equal(b.detail.messages[0].keyword, original);
  inbox.ingestBundle({
    favorites: [{ openMessageId: 'm-review==', openConversationId: 'c-review==', tagCode: 'assetCateTagUntagged' }],
    messages: [{
      openMessageId: 'm-review==', openConversationId: 'c-review==', senderName: '成员丙',
      msgTime: '2026-12-22T09:00:00+08:00', msgType: 'text', text: '请用 demo-tool 检查列表同步问题',
    }],
    conversations: [{ openConversationId: 'c-review==', title: 'demo-tool', corpId: 'demoOrg' }],
    paging: { complete: true, hasMore: false, failures: [], partial: false }, full: true, bundleId: 'review-2', at,
  });
  assert.equal(dbm.db().prepare('SELECT jump_keyword FROM chat_message WHERE open_message_id = ?').get('m-review==').jump_keyword, original);
});

test('多字段任务更新在单事务内回滚', () => {
  const t = sm.createTask({ title: '原标题' });
  assert.throws(
    () => sm.updateTask(t.id, { title: '不应保存', note: '不应保存', status: 'bogus' }),
    (e) => e.code === 'BAD_STATE'
  );
  const row = sm.byId(t.id);
  assert.equal(row.title, '原标题');
  assert.equal(row.note, null);
});

test('mget 失效标记不清空既有文本快照', () => {
  const at = new Date('2026-12-23T01:00:00.000Z');
  const base = {
    favorites: [{ openMessageId: 'm-keep==', openConversationId: 'c-keep==', tagCode: 'assetCateTagUntagged' }],
    paging: { complete: true, hasMore: false, failures: [], partial: false }, full: true, at,
  };
  inbox.ingestBundle({ ...base, messages: [{ openMessageId: 'm-keep==', openConversationId: 'c-keep==', text: '保留的原文快照' }], bundleId: 'keep-1' });
  inbox.ingestBundle({ ...base, messages: [], invalidMessageIds: ['m-keep=='], bundleId: 'keep-2' });
  const row = dbm.db().prepare('SELECT source_valid, snapshot_text FROM chat_message WHERE open_message_id = ?').get('m-keep==');
  assert.equal(row.source_valid, 0);
  assert.equal(row.snapshot_text, '保留的原文快照');
});

test('任务列表与工作日列表可供 M2 读取', () => {
  const at = new Date('2026-12-24T02:00:00.000Z');
  sm.openWorkday('2026-12-24', at);
  const t = sm.createTask({ title: '列表任务', note: '检索备注', at });
  sm.enterWorkday(t.id, '2026-12-24', at);
  assert.equal(sm.listTasks({ status: 'doing', q: '列表' }).some((x) => x.id === t.id), true);
  const day = sm.listWorkdays().find((d) => d.workDate === '2026-12-24');
  assert.ok(day);
  assert.equal(day.items.some((x) => x.id === t.id), true);
});

test('teardown', () => { dbm.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

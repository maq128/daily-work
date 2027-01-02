'use strict';
process.env.USER_TZ = process.env.USER_TZ || 'UTC';
const os = require('os');
const fs = require('fs');
const path = require('path');
const assert = require('node:assert/strict');
const { test } = require('node:test');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dwq-inbox-'));
process.env.DATA_DIR = tmp;

const dbm = require('../src/db');
const inbox = require('../src/inbox');
const sm = require('../src/state-machine');
dbm.migrate();

const PROVIDER = 'test';
const P = { complete: true, hasMore: false, stopReason: 'source_complete', failures: [] };
const ITEM = (externalId, containerId, text, extra = {}) => ({
  externalId,
  containerId,
  containerName: extra.containerName || 'demo-tool',
  senderName: '成员丙',
  itemTime: extra.itemTime || '2026-12-15T17:21:10.000Z',
  itemType: 'text',
  text,
  media: extra.media || [],
  locator: extra.locator || null,
  degraded: extra.degraded || null,
  sourceValid: true,
});

test('摄入 → 队列（读取链路与快照）', () => {
  const res = inbox.ingestBundle({
    providerId: PROVIDER,
    items: [ITEM('msgAAA==', 'cidAAA==', '@成员甲 下周用demo-tool同步tasks列表', {
      locator: '下周用demo tool同步tasks列表',
    })],
    containers: [{ externalId: 'cidAAA==', title: 'demo-tool', metadata: { corpId: 'demoOrg' } }],
    paging: P,
    full: true,
    bundleId: 'b1',
  });
  assert.equal(res.read, 1);
  assert.equal(res.incomplete, false);
  const q = inbox.queue();
  assert.equal(q.length, 1);
  assert.equal(q[0].providerId, PROVIDER);
  assert.equal(q[0].externalId, 'msgAAA==');
  assert.equal(q[0].containerName, 'demo-tool');
  assert.equal(q[0].senderName, '成员丙');
  assert.equal(q[0].locator, '下周用demo tool同步tasks列表');
  assert.ok(q[0].suggestion);
  assert.equal(dbm.db().prepare('SELECT COUNT(*) n FROM external_container').get().n, 1);
});

test('转任务默认需要确认来源条目，确认后退出队列', () => {
  const out = inbox.convert({ providerId: PROVIDER, externalId: 'msgAAA==', enterToday: false });
  assert.equal(out.task.status, 'todo');
  assert.equal(out.task.source_kind, 'external');
  assert.equal(out.task.source_provider_id, PROVIDER);
  assert.equal(out.needsAcknowledge, true);
  assert.ok(out.task.title.length > 0);
  assert.equal(out.detail.messages.length, 1);
  const queued = inbox.queue().find((item) => item.externalId === 'msgAAA==');
  assert.equal(queued?.existingTask?.id, out.task.id);
  inbox.markAcknowledged(PROVIDER, 'msgAAA==', new Date());
  assert.equal(inbox.queue().length, 0);
});

test('保留来源条目不触发确认，仍显示并指向已有任务', () => {
  inbox.ingestBundle({
    providerId: PROVIDER,
    items: [ITEM('msgBBB==', 'cidAAA==', '另一个待办事项 需要跟进')],
    paging: P,
    full: true,
    bundleId: 'b2',
  });
  const out = inbox.convert({ providerId: PROVIDER, externalId: 'msgBBB==', keepExternal: true });
  assert.equal(out.needsAcknowledge, false);
  const retained = inbox.queue().find((item) => item.externalId === 'msgBBB==');
  assert.equal(retained?.existingTask?.id, out.task.id);
});

test('同一条外部记录可关联多个任务', () => {
  const before = inbox.queue().length;
  const task = sm.createTask({ title: '由同一来源再建的任务', sourceKind: 'manual' });
  const item = dbm.db().prepare(
    'SELECT id FROM external_item WHERE provider_id = ? AND external_id = ?'
  ).get(PROVIDER, 'msgAAA==');
  dbm.db().prepare(
    'INSERT INTO task_external_item (task_id, item_id, role, added_at) VALUES (?, ?, ?, ?)'
  ).run(task.id, item.id, 'source', new Date().toISOString());
  assert.equal(sm.detail(task.id).messages[0].externalId, 'msgAAA==');
  assert.equal(inbox.queue().length, before);
});

test('任务卡片保留源条目或手动任务首条关联，详情按条目时间正序', () => {
  inbox.ingestBundle({
    providerId: PROVIDER,
    items: [
      ITEM('msgOrderLate==', 'cidOrder==', '较晚的消息', { itemTime: '2026-12-20T12:00:00.000Z' }),
      ITEM('msgOrderEarly==', 'cidOrder==', '较早的消息', { itemTime: '2026-12-20T08:00:00.000Z' }),
      ITEM('msgOrderSource==', 'cidOrder==', '创建任务时的源消息', { itemTime: '2026-12-20T10:00:00.000Z' }),
    ],
    paging: P,
    full: true,
    bundleId: 'order-test',
  });

  const manual = sm.createTask({ title: '手动排序任务', sourceKind: 'manual' });
  inbox.addTaskItem(manual.id, { providerId: PROVIDER, externalId: 'msgOrderLate==' });
  inbox.addTaskItem(manual.id, { providerId: PROVIDER, externalId: 'msgOrderEarly==' });
  assert.equal(sm.cardMessage(manual.id).external_id, 'msgOrderLate==');
  assert.deepEqual(
    sm.detail(manual.id).messages.map((item) => item.externalId),
    ['msgOrderEarly==', 'msgOrderLate=='],
  );

  const converted = inbox.convert({ providerId: PROVIDER, externalId: 'msgOrderSource==' });
  inbox.addTaskItem(converted.task.id, { providerId: PROVIDER, externalId: 'msgOrderEarly==' });
  assert.equal(sm.cardMessage(converted.task.id).external_id, 'msgOrderSource==');
});

test('忽略条目', () => {
  inbox.ingestBundle({
    providerId: PROVIDER,
    items: [ITEM('msgCCC==', 'cidCCC==', '这条不需要记')],
    paging: P,
    full: true,
    bundleId: 'b3',
  });
  assert.equal(inbox.queue().some((item) => item.externalId === 'msgCCC=='), true);
  inbox.ignore(PROVIDER, 'msgCCC==');
  assert.equal(inbox.queue().some((item) => item.externalId === 'msgCCC=='), false);
});

test('默认标题按清洗结果最多截取 40 个字符', () => {
  const exact = '标'.repeat(40);
  assert.equal(inbox.suggestTitle(exact), exact);
  assert.equal(inbox.suggestTitle('标'.repeat(41)), `${exact}…`);
});

test('分页不完整时不得推断消失', () => {
  const dropQ = (externalId) => dbm.db().prepare(
    'SELECT dropped_at FROM external_item_state WHERE provider_id = ? AND external_id = ?'
  ).get(PROVIDER, externalId).dropped_at;
  inbox.ingestBundle({
    providerId: PROVIDER,
    items: [ITEM('msgEEE==', 'cidEEE==', '先出现的一条')],
    paging: { complete: true, hasMore: false, failures: [], partial: false },
    full: true,
    bundleId: 'e1',
  });
  assert.equal(dropQ('msgEEE=='), null);
  inbox.ingestBundle({
    providerId: PROVIDER,
    items: [ITEM('msgFFF==', 'cidEEE==', '另一条')],
    paging: { complete: false, hasMore: true, stopReason: 'page_limit', failures: [] },
    full: true,
    bundleId: 'e2',
  });
  assert.equal(dropQ('msgEEE=='), null);
  const res = inbox.ingestBundle({
    providerId: PROVIDER,
    items: [ITEM('msgFFF==', 'cidEEE==', '另一条')],
    paging: { complete: true, hasMore: false, failures: [], partial: false },
    full: true,
    bundleId: 'e3',
  });
  assert.ok(res.dropped >= 1);
  assert.notEqual(dropQ('msgEEE=='), null);
});

test('重复摄入同一 bundle 无副作用', () => {
  const item = ITEM('msgDDD==', 'cidDDD==', '新出现的一条');
  inbox.ingestBundle({ providerId: PROVIDER, items: [item], paging: P, full: true, bundleId: 'd1' });
  const before = dbm.db().prepare('SELECT COUNT(*) n FROM external_item').get().n;
  inbox.ingestBundle({ providerId: PROVIDER, items: [item], paging: P, full: true, bundleId: 'b5' });
  assert.equal(dbm.db().prepare('SELECT COUNT(*) n FROM external_item').get().n, before);
});

test('完整同步清除已消失的忽略记录，重新出现后再次进入队列', () => {
  const item = ITEM('msgIgnoredReturn==', 'cidIgnoredReturn==', '忽略后重新出现的条目');
  const seen = () => dbm.db().prepare(
    'SELECT ignored, dropped_at FROM external_item_state WHERE provider_id = ? AND external_id = ?'
  ).get(PROVIDER, item.externalId);
  inbox.ingestBundle({ providerId: PROVIDER, items: [item], paging: P, full: true, bundleId: 'ignored-1' });
  inbox.ignore(PROVIDER, item.externalId);
  assert.equal(inbox.queue().some((entry) => entry.externalId === item.externalId), false);
  inbox.ingestBundle({ providerId: PROVIDER, items: [item], paging: P, full: true, bundleId: 'ignored-2' });
  assert.equal(seen().ignored, 1);
  inbox.ingestBundle({
    providerId: PROVIDER,
    items: [],
    paging: { complete: false, hasMore: true, failures: [] },
    full: true,
    bundleId: 'ignored-3',
  });
  assert.equal(seen().ignored, 1);
  const cleared = inbox.ingestBundle({
    providerId: PROVIDER,
    items: [],
    paging: { complete: true, hasMore: false, failures: [], partial: false },
    full: true,
    bundleId: 'ignored-4',
  });
  assert.ok(cleared.ignoredCleared >= 1);
  assert.equal(seen().ignored, 0);
  assert.notEqual(seen().dropped_at, null);
  inbox.ingestBundle({ providerId: PROVIDER, items: [item], paging: P, full: true, bundleId: 'ignored-5' });
  assert.equal(inbox.queue().some((entry) => entry.externalId === item.externalId), true);
});

test('已关联任务的条目再次出现后进入队列并指向已有任务', () => {
  const item = ITEM('msgRefavorite==', 'cidRefavorite==', '重新出现的已处理条目');
  inbox.ingestBundle({ providerId: PROVIDER, items: [item], paging: P, full: true, bundleId: 'refav-1' });
  const out = inbox.convert({ providerId: PROVIDER, externalId: item.externalId });
  inbox.markAcknowledged(PROVIDER, item.externalId, new Date());
  assert.equal(inbox.queue().some((entry) => entry.externalId === item.externalId), false);
  inbox.ingestBundle({ providerId: PROVIDER, items: [item], paging: P, full: true, bundleId: 'refav-2' });
  const queued = inbox.queue().find((entry) => entry.externalId === item.externalId);
  assert.ok(queued);
  assert.deepEqual(queued.existingTask, { id: out.task.id, title: out.task.title, status: 'todo' });
  inbox.ingestBundle({
    providerId: PROVIDER,
    items: [],
    paging: { complete: false, hasMore: true, failures: [] },
    full: true,
    bundleId: 'refav-3',
  });
  assert.equal(inbox.queue().some((entry) => entry.externalId === item.externalId), true);
  inbox.ingestBundle({ providerId: PROVIDER, items: [], paging: P, full: true, bundleId: 'refav-4' });
  assert.equal(inbox.queue().some((entry) => entry.externalId === item.externalId), false);
});

test('teardown', () => { dbm.close(); try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {} });

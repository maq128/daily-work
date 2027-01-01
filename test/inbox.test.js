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

const FAV = (mid, cid, text) => ({ openMessageId: mid, openConversationId: cid, tagCode: 'assetCateTagUntagged', createTime: '2026-12-15 17:21:10' });
const MSG = (mid, cid, text, extra = {}) => ({
  openMessageId: mid, openConversationId: cid, senderName: '成员丙', msgTime: extra.msgTime || '2026-12-15T17:21:10.000Z',
  msgType: 'text', text, media: extra.media || [], groupTitle: extra.groupTitle || 'demo-tool',
});
const P = { complete: true, hasMore: false, stopReason: 'source_complete', failures: [] };

test('摄入 → 队列（读取链路与快照）', () => {
  const mid = 'msgAAA==';
  const cid = 'cidAAA==';
  const res = inbox.ingestBundle({
    favorites: [FAV(mid, cid)], messages: [MSG(mid, cid, '@成员甲(成员甲) 下周用demo-tool同步tasks列表@成员乙(成员乙)')],
    conversations: [{ openConversationId: cid, title: 'demo-tool', corpId: 'demoOrg' }],
    paging: P, full: true, bundleId: 'b1',
  });
  assert.equal(res.read, 1);
  assert.equal(res.incomplete, false);
  const q = inbox.queue();
  assert.equal(q.length, 1);
  assert.equal(q[0].openMessageId, mid);
  assert.equal(q[0].groupTitle, 'demo-tool', '群名从 conversations 补齐');
  assert.equal(q[0].senderName, '成员丙');
  assert.equal(q[0].keyword, '下周用demo tool同步tasks列表', '入库即按正文清洗生成定位词');
  assert.ok(q[0].suggestion, '预填标题建议');
  assert.equal(dbm.db().prepare('SELECT COUNT(*) n FROM conversation_map').get().n, 1);
});

test('转任务 · 默认需要取消收藏（FR-D11）', () => {
  const out = inbox.convert({ openMessageId: 'msgAAA==', enterToday: false });
  assert.equal(out.task.status, 'todo');
  assert.equal(out.needsFavoriteCancel, true);
  assert.ok(out.task.title.length > 0);
  const d = out.detail;
  assert.equal(d.messages.length, 1);
  // 取消收藏确认前仍显示，并指向已创建的任务
  const queued = inbox.queue().find((item) => item.openMessageId === 'msgAAA==');
  assert.equal(queued?.existingTask?.id, out.task.id);
  inbox.markFavoriteCleared('msgAAA==', true, new Date(), out.task.id);
  assert.equal(inbox.queue().length, 0, '取消收藏成功后退出队列');
});

test('反选保留收藏时不触发取消（FR-D15）', () => {
  inbox.ingestBundle({
    favorites: [FAV('msgBBB==', 'cidAAA==')], messages: [MSG('msgBBB==', 'cidAAA==', '另一个待办事项 需要跟进')],
    paging: P, full: true, bundleId: 'b2',
  });
  const out = inbox.convert({ openMessageId: 'msgBBB==', keepFavorite: true });
  assert.equal(out.needsFavoriteCancel, false);
  assert.equal(sm.detail(out.task.id).favorLater, true);
  const retained = inbox.queue().find((item) => item.openMessageId === 'msgBBB==');
  assert.equal(retained?.existingTask?.id, out.task.id, '保留收藏的条目仍显示并指向已有任务');
});

test('同一条消息可派生第二个任务（§3.2 多任务共用）', () => {
  const before = inbox.queue().length;
  const t2 = sm.createTask({ title: '由同一收藏再建的任务', source: 'manual' });
  const cid = dbm.db().prepare('SELECT id FROM chat_message WHERE open_message_id = ?').get('msgAAA==').id;
  dbm.db().prepare('INSERT INTO task_message (task_id, message_id, role, added_at) VALUES (?, ?, ?, ?)')
    .run(t2.id, cid, 'source', new Date().toISOString());
  assert.equal(sm.detail(t2.id).messages[0].openMessageId, 'msgAAA==', '共用同一条快照，不复制内容');
  assert.equal(inbox.queue().length, before);
});

test('取消收藏标记（markFavoriteCleared 写 favorite_cleared）', () => {
  const task = sm.createTask({ title: '将被清理收藏', source: 'favorite' });
  const cm = dbm.db().prepare('SELECT id FROM chat_message WHERE open_message_id = ?').get('msgAAA==').id;
  dbm.db().prepare('INSERT INTO task_message (task_id, message_id, role, added_at) VALUES (?, ?, ?, ?)')
    .run(task.id, cm, 'context', new Date().toISOString());
  const r = inbox.markFavoriteCleared('msgAAA==', true, new Date(), task.id);
  assert.equal(r.ok, true);
  assert.equal(r.updated, 1, '只更新指定任务，不误伤共用同一条消息的其它任务');
  assert.equal(sm.detail(task.id).favoriteCleared, true);

});

test('任务卡片保留源消息或手动任务首条关联，详情快照按消息时间正序', () => {
  inbox.ingestBundle({
    favorites: [
      FAV('msgOrderLate==', 'cidOrder=='),
      FAV('msgOrderEarly==', 'cidOrder=='),
      FAV('msgOrderSource==', 'cidOrder=='),
    ],
    messages: [
      MSG('msgOrderLate==', 'cidOrder==', '较晚的消息', { msgTime: '2026-12-20T12:00:00.000Z' }),
      MSG('msgOrderEarly==', 'cidOrder==', '较早的消息', { msgTime: '2026-12-20T08:00:00.000Z' }),
      MSG('msgOrderSource==', 'cidOrder==', '创建任务时的源消息', { msgTime: '2026-12-20T10:00:00.000Z' }),
    ],
    paging: P, full: true, bundleId: 'order-test',
  });

  const manual = sm.createTask({ title: '手动排序任务', source: 'manual' });
  inbox.addTaskMessage(manual.id, { messageId: 'msgOrderLate==' });
  inbox.addTaskMessage(manual.id, { messageId: 'msgOrderEarly==' });
  assert.equal(sm.cardMessage(manual.id).open_message_id, 'msgOrderLate==', '手动任务取第一条关联消息');
  assert.deepEqual(
    sm.detail(manual.id).messages.map((message) => message.openMessageId),
    ['msgOrderEarly==', 'msgOrderLate=='],
    '快照按消息时间正序',
  );

  const converted = inbox.convert({ openMessageId: 'msgOrderSource==' });
  inbox.addTaskMessage(converted.task.id, { messageId: 'msgOrderEarly==' });
  assert.equal(sm.cardMessage(converted.task.id).open_message_id, 'msgOrderSource==', '收藏任务卡片固定使用源消息');
});

test('忽略条目（FR-D4）', () => {
  inbox.ingestBundle({
    favorites: [FAV('msgCCC==', 'cidCCC==')], messages: [MSG('msgCCC==', 'cidCCC==', '这条不需要记')],
    paging: P, full: true, bundleId: 'b3',
  });
  assert.equal(inbox.queue().some((x) => x.openMessageId === 'msgCCC=='), true);
  inbox.ignore('msgCCC==');
  assert.equal(inbox.queue().some((x) => x.openMessageId === 'msgCCC=='), false);
});

test('默认标题按清洗结果最多截取 40 个字符', () => {
  const exact = '标'.repeat(40);
  assert.equal(inbox.suggestTitle(exact), exact);
  assert.equal(inbox.suggestTitle('标'.repeat(41)), `${exact}…`);
});

test('§10.4.2 · 分页不完整时不得推断"消失"', () => {
  const mk = (mid, text) => ({
    favorites: [{ openMessageId: mid, openConversationId: 'cidEEE==', tagCode: 'assetCateTagUntagged' }],
    messages: [{ openMessageId: mid, openConversationId: 'cidEEE==', text, senderName: '成员乙', msgTime: '2026-12-21T09:00:00.000Z' }],
  });
  const dropQ = (mid) => dbm.db().prepare('SELECT dropped_at FROM favorite_seen WHERE open_message_id = ?').get(mid).dropped_at;

  inbox.ingestBundle({ ...mk('msgEEE==', '先出现的一条'), paging: { complete: true, hasMore: false, failures: [], partial: false }, full: true, bundleId: 'e1' });
  assert.equal(dropQ('msgEEE=='), null, '本批内出现，不该被标 dropped');

  // 后续批次少了它，但 complete=false（分页截断）→ 必须跳过推断
  inbox.ingestBundle({ ...mk('msgFFF==', '另一条'), paging: { complete: false, hasMore: true, stopReason: 'page_limit', failures: [] }, full: true, bundleId: 'e2' });
  assert.equal(dropQ('msgEEE=='), null, 'complete=false ⇒ 跳过 dropped 推断');

  // 全量且完整 → 才允许推断消失
  const res = inbox.ingestBundle({ ...mk('msgFFF==', '另一条'), paging: { complete: true, hasMore: false, failures: [], partial: false }, full: true, bundleId: 'e3' });
  assert.ok(res.dropped >= 1, `应推断出消失条目，got ${res.dropped}`);
  assert.notEqual(dropQ('msgEEE=='), null);
});

test('重复摄入同一 bundle 无副作用（幂等）', () => {
  const warm = {
    favorites: [{ openMessageId: 'msgDDD==', openConversationId: 'cidDDD==', tagCode: 'assetCateTagUntagged' }],
    messages: [{ openMessageId: 'msgDDD==', openConversationId: 'cidDDD==', text: '新出现的一条', senderName: '成员乙', msgTime: '2026-12-21T09:00:00.000Z' }],
  };
  inbox.ingestBundle({ ...warm, paging: P, full: true, bundleId: 'd1' });
  const before = dbm.db().prepare('SELECT COUNT(*) n FROM chat_message').get().n;
  inbox.ingestBundle({
    favorites: [{ openMessageId: 'msgDDD==', openConversationId: 'cidDDD==', tagCode: 'assetCateTagUntagged' }],
    messages: [{ openMessageId: 'msgDDD==', openConversationId: 'cidDDD==', text: '新出现的一条', senderName: '成员乙', msgTime: '2026-12-21T09:00:00.000Z' }],
    paging: P, full: true, bundleId: 'b5',
  });
  assert.equal(dbm.db().prepare('SELECT COUNT(*) n FROM chat_message').get().n, before);
});

test('完整同步清除已消失的忽略记录，重新出现后再次进入队列', () => {
  const mid = 'msgIgnoredReturn==';
  const cid = 'cidIgnoredReturn==';
  const favorite = FAV(mid, cid);
  const message = MSG(mid, cid, '忽略后重新出现的收藏');
  const seen = () => dbm.db().prepare(
    'SELECT ignored, dropped_at FROM favorite_seen WHERE open_message_id = ?'
  ).get(mid);

  inbox.ingestBundle({ favorites: [favorite], messages: [message], paging: P, full: true, bundleId: 'ignored-1' });
  inbox.ignore(mid);
  assert.equal(inbox.queue().some((item) => item.openMessageId === mid), false);

  inbox.ingestBundle({ favorites: [favorite], messages: [message], paging: P, full: true, bundleId: 'ignored-2' });
  assert.equal(seen().ignored, 1, '仍存在于收藏中的记录继续保留忽略状态');
  assert.equal(inbox.queue().some((item) => item.openMessageId === mid), false);

  inbox.ingestBundle({
    favorites: [], messages: [],
    paging: { complete: false, hasMore: true, failures: [] }, full: true, bundleId: 'ignored-3',
  });
  assert.equal(seen().ignored, 1, '同步不完整时不得清除忽略状态');

  const cleared = inbox.ingestBundle({
    favorites: [], messages: [],
    paging: { complete: true, hasMore: false, failures: [], partial: false }, full: true, bundleId: 'ignored-4',
  });
  assert.ok(cleared.ignoredCleared >= 1);
  assert.equal(seen().ignored, 0);
  assert.notEqual(seen().dropped_at, null);
  assert.equal(inbox.queue().some((item) => item.openMessageId === mid), false);

  inbox.ingestBundle({ favorites: [favorite], messages: [message], paging: P, full: true, bundleId: 'ignored-5' });
  assert.equal(inbox.queue().some((item) => item.openMessageId === mid), true, '重新出现后应再次进入待归类队列');
});

test('已关联任务的消息在钉钉重新收藏后再次进入队列并指向已有任务', () => {
  const mid = 'msgRefavorite==';
  const cid = 'cidRefavorite==';
  const favorite = FAV(mid, cid);
  const message = MSG(mid, cid, '重新收藏的已处理消息');
  inbox.ingestBundle({ favorites: [favorite], messages: [message], paging: P, full: true, bundleId: 'refav-1' });
  const out = inbox.convert({ openMessageId: mid });
  inbox.markFavoriteCleared(mid, true, new Date(), out.task.id);
  assert.equal(inbox.queue().some((item) => item.openMessageId === mid), false);

  inbox.ingestBundle({ favorites: [favorite], messages: [message], paging: P, full: true, bundleId: 'refav-2' });
  const item = inbox.queue().find((entry) => entry.openMessageId === mid);
  assert.ok(item);
  assert.deepEqual(item.existingTask, { id: out.task.id, title: out.task.title, status: 'todo' });

  inbox.ingestBundle({
    favorites: [], messages: [],
    paging: { complete: false, hasMore: true, failures: [] }, full: true, bundleId: 'refav-3',
  });
  assert.equal(inbox.queue().some((entry) => entry.openMessageId === mid), true, '不完整同步不得推断收藏消失');

  inbox.ingestBundle({ favorites: [], messages: [], paging: P, full: true, bundleId: 'refav-4' });
  assert.equal(inbox.queue().some((entry) => entry.openMessageId === mid), false, '再次取消收藏后退出队列');
});

test('teardown', () => { dbm.close(); try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {} });

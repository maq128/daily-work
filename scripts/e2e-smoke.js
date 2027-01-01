'use strict';
// npm run smoke · 端到端最小链路自检（使用跨平台 dws 桩，不触碰真实钉钉数据）
process.env.DATA_DIR = process.env.DATA_DIR || 'tmp-e2e';
process.env.PORT = '0';
process.env.USER_TZ = process.env.USER_TZ || 'UTC';

const fs = require('fs');
const path = require('path');
const assert = require('node:assert/strict');
const { makeStub, cleanup, favoritesPayload } = require('../testtools/stub');
const rm = (p) => { try { fs.rmSync(p, { recursive: true, force: true }); } catch {} };
rm(path.resolve(__dirname, '..', process.env.DATA_DIR));
const stub = makeStub();
process.env.DWQ_DWS_BIN = stub.bin;
process.env.STUB_FAVORITES = favoritesPayload();

const dbm = require('../src/db');
const inbox = require('../src/inbox');
const { app, start } = require('../src/server');
const driver = require('../src/driver');
const { cfg } = require('../src/config');

const guard = setTimeout(() => { console.error('SMOKE TIMEOUT'); process.exit(2); }, 20000);
guard.unref();

const passed = [];
const ok = (name) => { passed.push(name); console.log('PASS', name); };

(async () => {
  const srv = start();
  await new Promise((r) => (srv.listening ? r() : srv.once('listening', r)));
  const B = `http://127.0.0.1:${srv.address().port}`;
  const get = (p) => fetch(B + p).then((r) => r.json());
  const send = (p, body, method = 'POST') => fetch(B + p, {
    method, headers: { 'content-type': 'application/json', 'x-dwq-request': '1' }, body: JSON.stringify(body),
  }).then(async (r) => ({ status: r.status, json: await r.json().catch(() => null) }));

  const h = await get('/healthz');
  assert.equal(h.ok, true);
  assert.equal(h.collector, 'dws-cli');
  ok('healthz');

  // 驱动自检：better-sqlite3 优先，node:sqlite 兼容回退
  const info = driver.describe();
  assert.ok(info.nodeSqlite || info.betterSqlite3, '无可用 SQLite 驱动：需 Node ≥ 22.5 或安装 better-sqlite3');
  assert.ok(h.runtime && h.runtime.driver, 'healthz 应报告当前驱动');
  ok(`driver node=${info.node} node:sqlite=${info.nodeSqlite} → ${h.runtime.driver}`);

  const ing = await send('/api/queue/refresh', {});
  assert.equal(ing.status, 200, JSON.stringify(ing.json));
  assert.equal(ing.json.ingest.read, 1);
  assert.equal(ing.json.ingest.incomplete, false);
  ok('refresh → dws 采集 → 快照入库');

  const q = (await get('/api/board')).queue;
  assert.equal(q.length, 1);
  assert.equal(q[0].keyword, 'stub demo stub marker 待办内容', '定位词应直接来自正文清洗');
  ok('定位词简单清洗');
  assert.equal(q[0].degraded.level, 'ok');
  assert.ok(Array.isArray(q[0].alternatives));
  assert.equal(q[0].groupTitle, 'demo-tool');
  ok('queue + 群名 + degraded');

  const c1 = await send('/api/tasks', { openMessageId: 'msgStub==', enterToday: false });
  assert.equal(c1.json.needsFavoriteCancel, true, JSON.stringify(c1.json));
  const c1State = JSON.stringify({ cancel: c1.json.favoriteCancel, cleared: c1.json.detail.favoriteCleared });
  assert.equal(c1.json.favoriteCancel.attempted, true, c1State);
  assert.equal(c1.json.favoriteCancel.ok, true, c1State);
  assert.equal(c1.json.detail.favoriteCleared, true, c1State);
  ok('convert → 任务 + 消息快照 + 取消收藏');

  assert.equal((await get('/api/board')).queue.length, 0, '已转换条目退出队列');
  ok('队列差集');

  const noWd = await send('/api/tasks/' + c1.json.task.id + '/enter', {});
  assert.equal(noWd.json.error, 'NO_WORKDAY');
  ok('未开工拒绝排入（FR-B5）');

  await send('/api/workday/open', {});
  const ent = await send('/api/tasks/' + c1.json.task.id + '/enter', {});
  assert.equal(ent.json.status, 'doing');
  const dup = await send('/api/tasks/' + c1.json.task.id + '/enter', {});
  const det = await get('/api/tasks/' + c1.json.task.id);
  assert.equal(det.sessions.filter((x) => !x.endAt).length, 1, 'I2 同日重复排入只保留一个未配对段');
  assert.equal(det.workLogs.length, 1, 'I3 同日归一');
  ok('enter 幂等 + 归一');

  const done = await send('/api/tasks/' + c1.json.task.id, { status: 'done' }, 'PATCH');
  assert.equal(done.json.status, 'done');
  assert.ok(done.json.sessions[0].endAt);
  ok('PATCH status → 配对时段');

  const manual = await send('/api/tasks', { title: '纯文本任务', note: '无消息引用' });
  assert.equal(manual.json.task.source, 'manual');
  assert.equal((await get('/api/tasks/' + manual.json.task.id)).messages.length, 0);
  ok('手动纯文本任务（0..N 下界为 0）');

  const deleteMediaKey = 'c'.repeat(64) + '.bin';
  inbox.ingestBundle({
    favorites: [{ openMessageId: 'msgAttach==', openConversationId: 'cidAttach==', tagCode: 'assetCateTagUntagged' }],
    messages: [{
      openMessageId: 'msgAttach==', openConversationId: 'cidAttach==', senderName: '成员丙',
      msgTime: '2026-12-20T09:00:00.000Z', msgType: 'text', text: 'stub attach target',
      media: [{ mediaId: 'media-delete', type: 'file', key: deleteMediaKey, sha256: 'c'.repeat(64), size: 3 }],
    }],
    conversations: [{ openConversationId: 'cidAttach==', title: 'demo-tool', corpId: 'demoOrg' }],
    paging: { complete: true, hasMore: false, stopReason: 'source_complete', failures: [] },
    full: true, bundleId: 'attach-smoke',
  });
  const mediaFile = path.join(cfg.mediaDir, deleteMediaKey);
  fs.writeFileSync(mediaFile, 'bin');
  const attached = await send('/api/tasks/' + manual.json.task.id + '/messages', {
    messageId: 'msgAttach==', role: 'context', cancelFavorite: true,
  });
  assert.equal(attached.status, 200, JSON.stringify(attached.json));
  assert.equal(attached.json.favoriteCancel.attempted, true);
  assert.equal(attached.json.favoriteCancel.ok, true);
  assert.equal(attached.json.detail.messages.length, 1);
  assert.equal(attached.json.detail.favoriteCleared, true);
  assert.equal((await get('/api/board')).queue.some((item) => item.openMessageId === 'msgAttach=='), false);
  ok('attach → 追加关联 + 取消收藏');

  const wrongDelete = await send('/api/tasks/' + manual.json.task.id, { confirmTitle: '错误标题' }, 'DELETE');
  assert.equal(wrongDelete.status, 400);
  assert.equal(wrongDelete.json.error, 'CONFIRM_MISMATCH');
  const deleted = await send('/api/tasks/' + manual.json.task.id, { confirmTitle: '纯文本任务' }, 'DELETE');
  assert.equal(deleted.status, 200, JSON.stringify(deleted.json));
  assert.ok(deleted.json.deletedMessageIds.includes('msgAttach=='));
  assert.ok(deleted.json.deletedMediaKeys.includes(deleteMediaKey));
  assert.deepEqual(deleted.json.mediaCleanupFailures, []);
  assert.equal(fs.existsSync(mediaFile), false, '无引用媒体文件应被彻底删除');
  assert.equal((await get('/api/tasks/' + manual.json.task.id)).error, 'TASK_NOT_FOUND');
  ok('delete → 标题二次确认 + 任务记录清理');

  const pref = await send('/api/prefs', { splitter: { v: 0.42, h: 0.66 }, a_tab: 'todo' }, 'PUT');
  assert.equal(pref.json.ok, true);
  assert.deepEqual((await get('/api/prefs')).splitter, { v: 0.42, h: 0.66 });
  ok('prefs 持久化');

  const doc = await get('/api/doctor');
  assert.equal(doc.db.ok, true);
  assert.equal(doc.config.loopback, true);
  ok('doctor 端点（integrity ok / loopback）');

  srv.close();
  dbm.close();
  rm(path.resolve(__dirname, '..', process.env.DATA_DIR));
  cleanup(stub);
  console.log(`\nSMOKEPASS ${passed.length}`);
  clearTimeout(guard);
  process.exit(0);
})().catch((e) => { cleanup(stub); console.error('SMOKE FAIL:', e); process.exit(1); });

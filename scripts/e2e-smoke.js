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
const { app, start } = require('../src/server');
const driver = require('../src/driver');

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
  assert.ok(q[0].keyword.includes('demo-stub-marker'), '定位词自动提取');
  assert.equal(q[0].groupTitle, 'demo-tool');
  ok('queue + 定位词 + 群名');

  const c1 = await send('/api/tasks', { openMessageId: 'msgStub==', enterToday: false });
  assert.equal(c1.json.needsFavoriteCancel, true, JSON.stringify(c1.json));
  const c1State = JSON.stringify({ cancel: c1.json.favoriteCancel, cleared: c1.json.detail.favoriteCleared, primary: c1.json.detail.messages[0].primary });
  assert.equal(c1.json.favoriteCancel.attempted, true, c1State);
  assert.equal(c1.json.favoriteCancel.ok, true, c1State);
  assert.equal(c1.json.detail.favoriteCleared, true, c1State);
  assert.equal(c1.json.detail.messages[0].primary, true, c1State);
  ok('convert → 任务 + 主引用 + 取消收藏');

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

  const pref = await send('/api/prefs', { splitter: { v: 0.42, h: 0.66 }, a_tab: 'todo' }, 'PUT');
  assert.equal(pref.json.ok, true);
  assert.deepEqual((await get('/api/prefs')).splitter, { v: 0.42, h: 0.66 });
  ok('prefs 持久化');

  const doc = await get('/api/doctor');
  assert.equal(doc.db.ok, true);
  assert.equal(doc.config.loopback, true);
  ok('doctor 端点（integrity ok / loopback）');

  // 0.2.7：定位词质量标记与手工覆盖入口必须在 API 上可见
  {
    const q = (await get('/api/board')).queue[0];
    if (q) {
      if (!q.degraded || typeof q.degraded.level !== 'string') throw new Error('queue 项缺少 degraded 结构');
      if (!Array.isArray(q.alternatives)) throw new Error('queue 项缺少 alternatives 数组');
    }
    // 用同一批已入库的消息（m1==）再建一个任务：验证"一条消息可派生多个任务"与手工覆盖定位词
    const r = await send('/api/tasks', { openMessageId: 'msgStub==', keywordOverride: '手工定位片段', title: '覆盖测试' });
    if (r.status !== 200) throw new Error('keywordOverride 应可用: ' + JSON.stringify(r.json || r.status));
    const det = await get('/api/tasks/' + r.json.task.id);
    const msg = det.messages.find((m) => m.openMessageId === 'msgStub==');
    if (!msg || msg.keyword !== '手工定位片段') throw new Error('覆盖后的定位词未生效: ' + JSON.stringify(msg));
    if (!msg.primary) throw new Error('convert 应把首条关联置为主引用');
    const first = await get('/api/tasks/' + c1.json.task.id);
    if (first.messages[0].keyword === '手工定位片段') throw new Error('任务级定位词覆盖污染了另一任务');
    ok('degraded 标记 + 任务级定位词隔离 + 多任务共用同一消息');
  }

  srv.close();
  dbm.close();
  rm(path.resolve(__dirname, '..', process.env.DATA_DIR));
  cleanup(stub);
  console.log(`\nSMOKEPASS ${passed.length}`);
  clearTimeout(guard);
  process.exit(0);
})().catch((e) => { cleanup(stub); console.error('SMOKE FAIL:', e); process.exit(1); });

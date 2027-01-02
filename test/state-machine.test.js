'use strict';
process.env.USER_TZ = process.env.USER_TZ || 'UTC';
const os = require('os');
const fs = require('fs');
const path = require('path');
const assert = require('node:assert/strict');
const { test } = require('node:test');

// 每个测试文件独立数据库文件，避免并行互踩
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dwq-test-'));
process.env.DATA_DIR = tmp;

const dbm = require('../src/db');
const sm = require('../src/state-machine');

dbm.migrate();

const D = (s) => new Date(s);
const mk = (title = 't') => sm.createTask({ title, sourceKind: 'manual' });
const sessions = (id) => dbm.db().prepare('SELECT * FROM session WHERE task_id = ? ORDER BY start_at').all(id);
const openOf = (id) => sm.openSession(id);

test('I1/I2 · 排入今天开一条未配对段，重复排入不再开段（§3.4）', () => {
  const t = mk('重复排入');
  assert.equal(t.status, 'todo');
  assert.equal(openOf(t.id), undefined);

  sm.openWorkday('2026-12-21', D('2026-12-21T00:10:00Z'));
  sm.enterWorkday(t.id, '2026-12-21', D('2026-12-21T01:00:00Z'));
  assert.equal(sm.byId(t.id).status, 'doing');
  assert.equal(sessions(t.id).length, 1);
  assert.equal(openOf(t.id).start_at, '2026-12-21T01:00:00.000Z');

  sm.enterWorkday(t.id, '2026-12-21', D('2026-12-21T03:00:00Z'));
  assert.equal(sessions(t.id).length, 1, 'I2：同日重复排入不得开第二个段');
  assert.equal(dbm.db().prepare('SELECT COUNT(*) n FROM work_log WHERE task_id = ?').get(t.id).n, 1, 'I3：同日归一');
});

test('R1 · 标记完成配对未配对段；从待处理直接完成补零长段', () => {
  const a = mk('正常完成');
  sm.openWorkday('2026-12-21', D('2026-12-21T00:10:00Z'));
  sm.enterWorkday(a.id, '2026-12-21', D('2026-12-21T01:00:00Z'));
  const r = sm.complete(a.id, D('2026-12-21T02:00:00Z'));
  assert.equal(r.status, 'done');
  assert.equal(r.openedZeroLength, false);
  assert.equal(sessions(a.id)[0].end_at, '2026-12-21T02:00:00.000Z');
  assert.equal(sm.openSession(a.id), undefined);

  const b = mk('跳过处理直接完成');
  const r2 = sm.complete(b.id, D('2026-12-21T05:00:00Z'));
  assert.equal(r2.openedZeroLength, true, 'R1：无未配对段时补 start=end 的空段');
  const s = sessions(b.id);
  assert.equal(s.length, 1);
  assert.equal(s[0].start_at, s[0].end_at);
  assert.equal(s[0].zero_length, 1);
  assert.equal(s[0].work_date, '2026-12-21');
  assert.equal(s[0].close_reason, null);
  assert.equal(dbm.db().prepare('SELECT COUNT(*) n FROM work_log WHERE task_id = ? AND work_date = ?')
    .get(b.id, '2026-12-21').n, 1, '当天已开工时补上今天的工作日引用');
});

test('重开 · 已处理再次排入今天 → 记新开始时间，历史时段保留（§3.3）', () => {
  const t = mk('重开任务');
  sm.enterWorkday(t.id, '2026-12-21', D('2026-12-21T01:00:00Z'));
  sm.complete(t.id, D('2026-12-21T02:00:00Z'));
  sm.openWorkday('2026-12-22', D('2026-12-22T00:10:00Z'));
  const out = sm.enterWorkday(t.id, '2026-12-22', D('2026-12-22T01:00:00Z'));
  assert.equal(out.reopened, true);
  assert.equal(out.status, 'doing');
  const all = sessions(t.id);
  assert.equal(all.length, 2, '时段不唯一（§3.3）');
  assert.equal(all[0].end_at, '2026-12-21T02:00:00.000Z', '历史配对段不动');
  assert.equal(all[1].end_at, null);
  assert.equal(sm.detail(t.id).finishedAt, '2026-12-21T02:00:00.000Z', 'done_at 取最新已配对段');
});

test('搁置 · 删除最后一个未配对段，历史配对段保留（§9.3-3）', () => {
  const t = mk('搁置任务');
  sm.openWorkday('2026-12-20', D('2026-12-20T00:10:00Z'));
  sm.enterWorkday(t.id, '2026-12-20', D('2026-12-20T01:00:00Z'));
  sm.complete(t.id, D('2026-12-20T04:00:00Z'));   // 配上一段
  sm.enterWorkday(t.id, '2026-12-21', D('2026-12-21T01:00:00Z')); // 再开一段
  assert.equal(sessions(t.id).length, 2);
  const out = sm.hold(t.id, D('2026-12-21T02:00:00Z'));
  assert.equal(out.status, 'hold');
  assert.equal(out.sessionDeleted, true);
  const left = sessions(t.id);
  assert.equal(left.length, 1, '只删未配对段');
  assert.equal(left[0].end_at, '2026-12-20T04:00:00.000Z');
});

test('解除引用（FR-B4/§9.3-4）· 当天唯一引用才连带删段', () => {
  // I3 生效期间"当天多条引用"不可构造：唯一索引直接拦下（此断言同时证明 §9.3-4 的另一分支当前不可达）
  const t = mk('删引用');
  sm.openWorkday('2026-12-21', D('2026-12-21T00:10:00Z'));
  sm.enterWorkday(t.id, '2026-12-21', D('2026-12-21T01:00:00Z'));
  assert.throws(
    () => dbm.db().prepare('INSERT INTO work_log (id, task_id, work_date, created_at) VALUES (?, ?, ?, ?)')
      .run('dup-row', t.id, '2026-12-21', '2026-12-21T02:00:00.000Z'),
    /UNIQUE constraint failed: work_log.task_id, work_log.work_date/,
    'I3 同日归一由唯一索引兜住'
  );

  const log = dbm.db().prepare('SELECT id FROM work_log WHERE task_id = ? AND work_date = ?').get(t.id, '2026-12-21');
  const res = sm.deleteWorkLog(log.id);
  assert.equal(res.sessionDeleted, true, '当天唯一引用 + 段是当天开的 → 连带删段');
  assert.equal(sm.byId(t.id).status, 'todo', 'I1 守护：无未配对段不得停在 doing');
  assert.equal(sm.openSession(t.id), undefined);
});

test('解除引用（跨天场景）· 删除当天活跃段并回到待处理', () => {
  const t = mk('跨天删引用');
  sm.openWorkday('2026-12-26', D('2026-12-26T00:10:00Z'));
  sm.enterWorkday(t.id, '2026-12-26', D('2026-12-26T01:00:00Z'));
  sm.openWorkday('2026-12-27', D('2026-12-27T00:10:00Z'));
  sm.enterWorkday(t.id, '2026-12-27', D('2026-12-27T01:00:00Z'));

  const log27 = dbm.db().prepare('SELECT id FROM work_log WHERE task_id = ? AND work_date = ?').get(t.id, '2026-12-27');
  const res = sm.deleteWorkLog(log27.id);
  assert.equal(res.sessionDeleted, true);
  assert.equal(sm.byId(t.id).status, 'todo');
  assert.equal(sm.openSession(t.id), undefined);
  const all = sessions(t.id);
  assert.equal(all.length, 1);
  assert.equal(all[0].work_date, '2026-12-26');
  assert.equal(all[0].end_at, null);
  assert.equal(all[0].close_reason, 'day_rollover');
});

test('跨天自动排入今天 · 上一工作日跨日结算，新工作日单独开段', () => {
  const t = mk('跨天自动排入');
  sm.openWorkday('2027-01-20', D('2027-01-20T00:30:00Z'));
  sm.enterWorkday(t.id, '2027-01-20', D('2027-01-20T01:00:00Z'));
  sm.openWorkday('2027-01-21', D('2027-01-21T00:20:00Z'));

  const b = sm.board({ today: '2027-01-21' });
  assert.equal(b.hasWorkday, true);
  assert.equal(b.items.some((x) => x.id === t.id), true, '新一天开工后自动进入今天的任务列表');
  assert.equal(dbm.db().prepare('SELECT COUNT(*) n FROM work_log WHERE task_id = ? AND work_date = ?')
    .get(t.id, '2027-01-21').n, 1, '自动排入只创建一条今天的工作日志');
  const all = sessions(t.id);
  assert.equal(all.length, 2);
  assert.equal(all[0].work_date, '2027-01-20');
  assert.equal(all[0].end_at, null);
  assert.equal(all[0].close_reason, 'day_rollover');
  assert.equal(all[1].work_date, '2027-01-21');
  assert.equal(all[1].start_at, '2027-01-21T00:20:00.000Z');
  assert.equal(all[1].end_at, null);
  assert.equal(all[1].close_reason, null);
  assert.equal(sm.openSession(t.id).start_at, '2027-01-21T00:20:00.000Z');
});

test('今天未开工时不会自动排入任务', () => {
  const t = mk('未开工');
  sm.openWorkday('2027-02-20', D('2027-02-20T00:30:00Z'));
  sm.enterWorkday(t.id, '2027-02-20', D('2027-02-20T01:00:00Z'));
  const b = sm.board({ today: '2027-02-23' });
  assert.equal(b.hasWorkday, false);
  assert.equal(b.items.some((x) => x.id === t.id), false);
  assert.equal(dbm.db().prepare('SELECT COUNT(*) n FROM work_log WHERE task_id = ? AND work_date = ?')
    .get(t.id, '2027-02-23').n, 0);
});

test('同一天重复开工不会把已移出的任务再次排入', () => {
  const t = mk('移出后不重排');
  sm.openWorkday('2027-03-29', D('2027-03-29T00:20:00Z'));
  sm.enterWorkday(t.id, '2027-03-29', D('2027-03-29T01:00:00Z'));
  sm.openWorkday('2027-03-30', D('2027-03-30T00:20:00Z'));
  const log = dbm.db().prepare('SELECT id FROM work_log WHERE task_id = ? AND work_date = ?').get(t.id, '2027-03-30');
  const removed = sm.deleteWorkLog(log.id, D('2027-03-30T02:00:00Z'));
  assert.equal(removed.sessionDeleted, true);
  assert.equal(sm.byId(t.id).status, 'todo');
  sm.openWorkday('2027-03-30', D('2027-03-30T03:00:00Z'));
  assert.equal(dbm.db().prepare('SELECT COUNT(*) n FROM work_log WHERE task_id = ? AND work_date = ?')
    .get(t.id, '2027-03-30').n, 0, '重复开工只返回既有工作日，不再自动补入');
});

test('setStatus 派生一致性 · doing 只能由排入今天产生（I1）', () => {
  const t = mk('状态派生');
  assert.throws(() => sm.setStatus(t.id, 'doing', D('2026-12-28T01:00:00Z')),
    (e) => e.code === 'NO_WORKDAY', '未开工不得通过改状态绕过');
  assert.equal(dbm.db().prepare('SELECT COUNT(*) n FROM work_log WHERE task_id = ?').get(t.id).n, 0);
  sm.openWorkday('2026-12-28', D('2026-12-28T00:10:00Z'));
  const r = sm.setStatus(t.id, 'doing', D('2026-12-28T01:00:00Z'));
  assert.equal(r.status, 'doing');
  assert.ok(sm.openSession(t.id), 'doing 必有未配对段');
  sm.setStatus(t.id, 'hold');
  assert.equal(sm.openSession(t.id), undefined, 'hold 不得留下未配对段');
  assert.equal(dbm.db().prepare('SELECT COUNT(*) n FROM status_history WHERE task_id = ?').get(t.id).n >= 2, true, 'I5 历史');
});

test('待处理和搁置删除活跃时段；当天无其它时段时移出工作日', () => {
  sm.openWorkday('2026-12-29', D('2026-12-29T00:10:00Z'));
  const todo = mk('转待处理');
  sm.enterWorkday(todo.id, '2026-12-29', D('2026-12-29T01:00:00Z'));
  sm.setStatus(todo.id, 'todo', D('2026-12-29T01:20:00Z'));
  assert.equal(sessions(todo.id).length, 0);
  assert.equal(dbm.db().prepare('SELECT COUNT(*) n FROM work_log WHERE task_id = ?').get(todo.id).n, 0);

  const held = mk('转搁置');
  sm.enterWorkday(held.id, '2026-12-29', D('2026-12-29T02:00:00Z'));
  sm.hold(held.id, D('2026-12-29T02:20:00Z'));
  assert.equal(sessions(held.id).length, 0);
  assert.equal(dbm.db().prepare('SELECT COUNT(*) n FROM work_log WHERE task_id = ?').get(held.id).n, 0);
});

test('同一天可有多条时段；有待处理历史时段时保留工作日引用', () => {
  const day = '2026-12-30';
  sm.openWorkday(day, D('2026-12-30T00:10:00Z'));
  const t = mk('同日多段');
  sm.enterWorkday(t.id, day, D('2026-12-30T01:00:00Z'));
  sm.complete(t.id, D('2026-12-30T02:00:00Z'));
  sm.enterWorkday(t.id, day, D('2026-12-30T03:00:00Z'));
  sm.setStatus(t.id, 'todo', D('2026-12-30T03:30:00Z'));
  assert.equal(sessions(t.id).length, 1);
  assert.equal(dbm.db().prepare('SELECT COUNT(*) n FROM work_log WHERE task_id = ? AND work_date = ?').get(t.id, day).n, 1);
  sm.enterWorkday(t.id, day, D('2026-12-30T04:00:00Z'));
  sm.complete(t.id, D('2026-12-30T05:00:00Z'));
  const all = sessions(t.id);
  assert.equal(all.length, 2);
  assert.deepEqual(all.map((s) => s.work_date), [day, day]);
  assert.equal(all.every((s) => s.end_at !== null), true);
});

test('新工作日延续上一工作日的待处理任务，并清理更早的无时段引用', () => {
  sm.openWorkday('2027-01-04', D('2027-01-04T00:10:00Z'));
  const historical = mk('有待处理历史');
  sm.enterWorkday(historical.id, '2027-01-04', D('2027-01-04T01:00:00Z'));
  sm.complete(historical.id, D('2027-01-04T02:00:00Z'));
  sm.setStatus(historical.id, 'todo', D('2027-01-04T02:10:00Z'));

  const pendingOnly = mk('仅待处理引用');
  dbm.db().prepare('INSERT INTO work_log (id, task_id, work_date, created_at) VALUES (?, ?, ?, ?)')
    .run('pending-only-log', pendingOnly.id, '2027-01-04', '2027-01-04T03:00:00.000Z');

  sm.openWorkday('2027-01-05', D('2027-01-05T00:10:00Z'));
  assert.equal(dbm.db().prepare('SELECT COUNT(*) n FROM work_log WHERE task_id = ? AND work_date = ?')
    .get(historical.id, '2027-01-04').n, 1, '有时段的历史引用保留');
  assert.equal(dbm.db().prepare('SELECT COUNT(*) n FROM work_log WHERE task_id = ? AND work_date = ?')
    .get(historical.id, '2027-01-05').n, 1, '待处理任务延续到新工作日');
  assert.equal(dbm.db().prepare('SELECT COUNT(*) n FROM session WHERE task_id = ? AND work_date = ?')
    .get(historical.id, '2027-01-05').n, 0, '待处理延续不创建时段');
  assert.equal(dbm.db().prepare('SELECT COUNT(*) n FROM work_log WHERE task_id = ? AND work_date = ?')
    .get(pendingOnly.id, '2027-01-04').n, 0, '旧日无时段引用移除');
  assert.equal(dbm.db().prepare('SELECT COUNT(*) n FROM work_log WHERE task_id = ? AND work_date = ?')
    .get(pendingOnly.id, '2027-01-05').n, 1);
});

test('开工幂等（FR-B5）', () => {
  const a = sm.openWorkday('2026-12-24', D('2026-12-24T00:10:00Z'));
  const b = sm.openWorkday('2026-12-24', D('2026-12-24T00:11:00Z'));
  assert.equal(a.work_date, b.work_date);
  assert.equal(b.open_at, a.open_at, '重复开工不覆盖首次时间');
});

test('外键级联依赖 PRAGMA foreign_keys=ON（§9.4）', () => {
  const t = mk('级联');
  sm.openWorkday('2026-12-21', D('2026-12-21T00:10:00Z'));
  sm.enterWorkday(t.id, '2026-12-21', D('2026-12-21T01:00:00Z'));
  sm.complete(t.id, D('2026-12-21T02:00:00Z'));
  dbm.db().prepare('DELETE FROM task WHERE id = ?').run(t.id);
  assert.equal(sessions(t.id).length, 0, 'session 随 task 级联删除');
  assert.equal(dbm.db().prepare('SELECT COUNT(*) n FROM work_log WHERE task_id = ?').get(t.id).n, 0);
  assert.equal(dbm.db().prepare('SELECT COUNT(*) n FROM status_history WHERE task_id = ?').get(t.id).n, 0);
});

test('迁移可重复执行（M1 出口判据）', () => {
  const first = dbm.migrate();
  const second = dbm.migrate();
  assert.deepEqual(first.applied, []);
  assert.deepEqual(second.applied, []);
  const columns = dbm.db().prepare('PRAGMA table_info(task)').all().map((column) => column.name);
  assert.equal(columns.includes('source_kind'), true);
  assert.equal(columns.includes('favorite_cleared'), false, '旧钉钉字段已由一次性迁移移除');
  assert.equal(dbm.integrityCheck().ok, true);
});

test('teardown', () => { dbm.close(); try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {} });

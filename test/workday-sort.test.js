'use strict';
process.env.USER_TZ = 'UTC';
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('node:assert/strict');
const { test } = require('node:test');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dwq-workday-sort-'));
process.env.DATA_DIR = tmp;
const dbm = require('../src/db');
const sm = require('../src/state-machine');
dbm.migrate();

const D = (time) => new Date(`2026-12-22T${time}Z`);
const day = '2026-12-22';

test('工作日任务：处理中优先，其余按完成时间倒序，未完成项随后按更新时间倒序', () => {
  sm.openWorkday(day, D('00:10:00'));
  const make = (title) => sm.createTask({ title, sourceKind: 'manual', at: D('00:20:00') });

  const early = make('早完成');
  sm.enterWorkday(early.id, day, D('01:00:00'));
  sm.complete(early.id, D('02:00:00'));

  const late = make('晚完成');
  sm.enterWorkday(late.id, day, D('03:00:00'));
  sm.complete(late.id, D('05:00:00'));

  const doing = make('处理中');
  sm.enterWorkday(doing.id, day, D('06:00:00'));

  const hold = make('搁置');
  sm.enterWorkday(hold.id, day, D('07:00:00'));
  sm.complete(hold.id, D('07:30:00'));
  sm.enterWorkday(hold.id, day, D('07:40:00'));
  sm.hold(hold.id, D('08:00:00'));

  const todo = make('待处理');
  sm.enterWorkday(todo.id, day, D('08:30:00'));
  sm.complete(todo.id, D('08:40:00'));
  sm.enterWorkday(todo.id, day, D('08:50:00'));
  sm.setStatus(todo.id, 'todo', D('09:00:00'));

  const expected = ['处理中', '晚完成', '早完成', '待处理', '搁置'];
  const workday = sm.listWorkdays().find((item) => item.workDate === day);
  assert.deepEqual(workday.items.map((item) => item.title), expected);
  assert.deepEqual(sm.board({ today: day }).items.map((item) => item.title), expected);
});

test('teardown', () => {
  dbm.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

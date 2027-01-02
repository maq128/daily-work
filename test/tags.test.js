'use strict';
process.env.USER_TZ = process.env.USER_TZ || 'UTC';
const os = require('os');
const fs = require('fs');
const path = require('path');
const assert = require('node:assert/strict');
const { test } = require('node:test');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dwq-tags-'));
process.env.DATA_DIR = tmp;

const dbm = require('../src/db');
const sm = require('../src/state-machine');
const tags = require('../src/tags');
dbm.migrate();

test('标签按全局顺序展示，保存时原子更新选择、新增、重排与删除', () => {
  const task = sm.createTask({ title: '带标签任务', sourceKind: 'manual' });
  tags.saveForTask(task.id, [
    { id: null, name: '后端', selected: true },
    { id: null, name: '紧急', selected: false },
    { id: null, name: '评审', selected: true },
  ]);
  let detail = sm.detail(task.id);
  assert.deepEqual(detail.allTags.map((tag) => tag.name), ['后端', '紧急', '评审']);
  assert.deepEqual(detail.tags.map((tag) => tag.name), ['后端', '评审']);

  const [backend, urgent, review] = detail.allTags;
  const other = sm.createTask({ title: '另一个任务', sourceKind: 'manual' });
  tags.saveForTask(other.id, [
    { id: backend.id, name: backend.name, selected: false },
    { id: urgent.id, name: urgent.name, selected: true },
    { id: review.id, name: review.name, selected: true },
  ]);
  assert.deepEqual(sm.detail(other.id).tags.map((tag) => tag.name), ['紧急', '评审']);

  tags.saveForTask(task.id, [
    { id: review.id, name: review.name, selected: true },
    { id: null, name: '前端', selected: true },
    { id: urgent.id, name: urgent.name, selected: true },
    { id: backend.id, name: backend.name, selected: false },
  ]);
  detail = sm.detail(task.id);
  assert.deepEqual(detail.allTags.map((tag) => tag.name), ['评审', '前端', '紧急', '后端']);
  assert.deepEqual(detail.tags.map((tag) => tag.name), ['评审', '前端', '紧急']);
  assert.deepEqual(sm.detail(other.id).tags.map((tag) => tag.name), ['评审', '紧急'], '全局重排同步影响其他任务的展示顺序');

  const kept = detail.allTags.filter((tag) => tag.name !== '紧急');
  tags.saveForTask(task.id, kept.map((tag) => ({
    id: tag.id, name: tag.name, selected: tag.name !== '后端',
  })));
  assert.equal(db().prepare('SELECT COUNT(*) AS n FROM tag WHERE name = ?').get('紧急').n, 0);
  assert.deepEqual(sm.detail(other.id).tags.map((tag) => tag.name), ['评审'], '删除标签会解除所有任务的关联');

  sm.deleteTask(task.id, task.title);
  assert.deepEqual(tags.listTags().map((tag) => tag.name), ['评审', '前端', '后端'], '删除任务不删除标签目录');
});

test('A 区关键词与标签过滤跨全部状态，并返回过滤后的页签数量', () => {
  const before = sm.listTasksView({}).totalCounts;
  const todoTask = sm.createTask({ title: '整理周报', sourceKind: 'manual' });
  const doingTask = sm.createTask({ title: '整理代码', sourceKind: 'manual' });
  const holdTask = sm.createTask({ title: '回复客户', note: '等待周报确认', sourceKind: 'manual' });
  const doneTask = sm.createTask({ title: '发布版本', sourceKind: 'manual' });

  tags.saveForTask(todoTask.id, [
    { id: null, name: '紧急', selected: true },
    { id: null, name: '后端', selected: false },
    { id: null, name: '周报', selected: true },
  ]);
  const [urgent, backend, weekly] = tags.listTags();
  tags.saveForTask(doingTask.id, [
    { id: urgent.id, name: urgent.name, selected: false },
    { id: backend.id, name: backend.name, selected: true },
    { id: weekly.id, name: weekly.name, selected: false },
  ]);
  tags.saveForTask(holdTask.id, [
    { id: urgent.id, name: urgent.name, selected: true },
    { id: backend.id, name: backend.name, selected: false },
    { id: weekly.id, name: weekly.name, selected: false },
  ]);
  tags.saveForTask(doneTask.id, [
    { id: urgent.id, name: urgent.name, selected: false },
    { id: backend.id, name: backend.name, selected: true },
    { id: weekly.id, name: weekly.name, selected: false },
  ]);

  sm.openWorkday('2026-12-21');
  sm.enterWorkday(doingTask.id, '2026-12-21');
  sm.hold(holdTask.id);
  sm.complete(doneTask.id);

  assert.deepEqual(tags.listTags().map((tag) => tag.name), ['紧急', '后端', '周报']);
  const byText = sm.listTasksView({ status: 'todo', q: '周报' });
  assert.deepEqual(byText.items.map((task) => task.id), [todoTask.id]);
  assert.deepEqual(byText.counts, { todo: 1, doing: 0, done: 0, hold: 1 });
  assert.deepEqual(byText.totalCounts, {
    todo: before.todo + 1,
    doing: before.doing + 1,
    done: before.done + 1,
    hold: before.hold + 1,
  });

  const byTag = sm.listTasksView({ status: 'todo', tagIds: [urgent.id] });
  assert.deepEqual(byTag.items.map((task) => task.id), [todoTask.id]);
  assert.deepEqual(byTag.counts, { todo: 1, doing: 0, done: 0, hold: 1 });

  const combined = sm.listTasksView({ status: 'hold', q: '周报', tagIds: [urgent.id] });
  assert.deepEqual(combined.items.map((task) => task.id), [holdTask.id]);
  assert.deepEqual(combined.counts, { todo: 1, doing: 0, done: 0, hold: 1 });

  const filteredAll = sm.listTasksView({ status: 'doing', tagIds: [backend.id] });
  assert.deepEqual(filteredAll.items.map((task) => task.id), [doingTask.id]);
  assert.deepEqual(filteredAll.counts, { todo: 0, doing: 1, done: 1, hold: 0 });

  const anyTag = sm.listTasksView({ status: 'doing', tagIds: [urgent.id, backend.id] });
  assert.deepEqual(anyTag.items.map((task) => task.id), [doingTask.id]);
  assert.deepEqual(anyTag.counts, { todo: 1, doing: 1, done: 1, hold: 1 });
});

test('标签名称与保存草稿校验失败时不落库', () => {
  const task = sm.createTask({ title: '校验标签', sourceKind: 'manual' });
  tags.saveForTask(task.id, [{ id: null, name: '已有', selected: true }]);
  const before = tags.listTags();

  const cases = [
    [[{ id: null, name: '带 空格', selected: true }], 'TAG_NAME_HAS_SPACE'],
    [[{ id: null, name: '　', selected: true }], 'TAG_NAME_REQUIRED'],
    [[{ id: null, name: '重复', selected: true }, { id: null, name: '重复', selected: false }], 'TAG_DUPLICATE'],
    [[{ id: 'missing', name: '不存在', selected: true }], 'TAG_NOT_FOUND'],
    [[{ id: before[0].id, name: before[0].name, selected: 'yes' }], 'BAD_REQUEST'],
  ];
  for (const [draft, code] of cases) {
    assert.throws(() => tags.saveForTask(task.id, draft), (error) => error.code === code);
  }
  assert.deepEqual(tags.listTags(), before);
  assert.deepEqual(sm.detail(task.id).tags, before);
});

test('teardown', () => { dbm.close(); try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {} });

function db() {
  return dbm.db();
}

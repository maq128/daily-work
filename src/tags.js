'use strict';
// 任务标签：标签目录全局排序，任务只保存选中的关联。
const crypto = require('crypto');
const { db, tx } = require('./db');

const iso = (v) => (v instanceof Date ? v : new Date(v || Date.now())).toISOString();
const fail = (code, message) => {
  throw Object.assign(new Error(message || code), { code, http: 400 });
};
const shape = (row) => ({ id: row.id, name: row.name });

function listTags() {
  return db().prepare('SELECT id, name FROM tag ORDER BY position ASC, id ASC').all().map(shape);
}

function tagsForTask(taskId) {
  return db().prepare(
    `SELECT tg.id, tg.name
       FROM task_tag tt JOIN tag tg ON tg.id = tt.tag_id
      WHERE tt.task_id = ?
      ORDER BY tg.position ASC, tg.id ASC`
  ).all(taskId).map(shape);
}

function tagsByTaskIds(taskIds) {
  const ids = Array.from(new Set(taskIds.filter(Boolean)));
  const result = new Map(ids.map((id) => [id, []]));
  if (ids.length === 0) return result;
  const placeholders = ids.map(() => '?').join(', ');
  const rows = db().prepare(
    `SELECT tt.task_id, tg.id, tg.name
       FROM task_tag tt JOIN tag tg ON tg.id = tt.tag_id
      WHERE tt.task_id IN (${placeholders})
      ORDER BY tg.position ASC, tg.id ASC`
  ).all(...ids);
  for (const row of rows) result.get(row.task_id).push({ id: row.id, name: row.name });
  return result;
}

function normalizeName(value) {
  if (typeof value !== 'string') fail('TAG_NAME_INVALID', '标签名称必须是字符串');
  const name = value.trim();
  if (!name) fail('TAG_NAME_REQUIRED', '标签名称不能为空');
  if (/\s/u.test(name)) fail('TAG_NAME_HAS_SPACE', '标签不能包含空格');
  return name;
}

function saveForTask(taskId, draft, at = new Date()) {
  if (!Array.isArray(draft)) fail('BAD_REQUEST', 'tags 必须是数组');
  const ts = iso(at);
  return tx(() => {
    if (!db().prepare('SELECT 1 AS x FROM task WHERE id = ?').get(taskId)) fail('TASK_NOT_FOUND', '任务不存在');
    const existingRows = db().prepare('SELECT id, name FROM tag ORDER BY position ASC, id ASC').all();
    const existing = new Map(existingRows.map((row) => [row.id, row]));
    const keptIds = new Set();
    const usedNames = new Set();
    const normalized = draft.map((item) => {
      if (!item || typeof item !== 'object') fail('BAD_REQUEST', '标签项格式错误');
      if (typeof item.selected !== 'boolean') fail('BAD_REQUEST', 'selected 必须是布尔值');
      const id = item.id == null || item.id === '' ? null : String(item.id);
      let name;
      if (id) {
        const row = existing.get(id);
        if (!row) fail('TAG_NOT_FOUND', '标签不存在');
        if (keptIds.has(id)) fail('TAG_DUPLICATE', '标签重复');
        name = row.name;
      } else {
        name = normalizeName(item.name);
      }
      if (usedNames.has(name)) fail('TAG_DUPLICATE', '标签名称重复');
      usedNames.add(name);
      if (id) keptIds.add(id);
      return { id, name, selected: item.selected };
    });

    const deleteTag = db().prepare('DELETE FROM tag WHERE id = ?');
    for (const row of existingRows) {
      if (!keptIds.has(row.id)) deleteTag.run(row.id);
    }

    const insertTag = db().prepare(
      'INSERT INTO tag (id, name, position, created_at) VALUES (?, ?, ?, ?)'
    );
    const updatePosition = db().prepare('UPDATE tag SET position = ? WHERE id = ?');
    const saved = normalized.map((item, position) => {
      if (item.id) {
        updatePosition.run(position, item.id);
        return item;
      }
      const id = crypto.randomUUID();
      insertTag.run(id, item.name, position, ts);
      return { ...item, id };
    });

    db().prepare('DELETE FROM task_tag WHERE task_id = ?').run(taskId);
    const link = db().prepare('INSERT INTO task_tag (task_id, tag_id) VALUES (?, ?)');
    for (const item of saved) {
      if (item.selected) link.run(taskId, item.id);
    }
  });
}

module.exports = { listTags, tagsForTask, tagsByTaskIds, saveForTask };

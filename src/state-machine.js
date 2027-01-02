'use strict';
// 状态机与不变式实现（§3.3 / §3.4 / §9.3）
// I1 处理中 ⟺ 存在未配对时段   I2 开段幂等   I3 同日归一
// I4 删除只解除引用   I5 历史不可覆盖
const crypto = require('crypto');
const { db, tx } = require('./db');
const { localDateStr } = require('./config');
const tags = require('./tags');

const STATES = ['todo', 'doing', 'done', 'hold'];
const uuid = () => crypto.randomUUID();
const iso = (v) => (v instanceof Date ? v : new Date(v || Date.now())).toISOString();
const fail = (code, message) => { throw Object.assign(new Error(message || code), { code, http: 400 }); };
const DAY_ROLLOVER = 'day_rollover';

const byId = (id) => db().prepare('SELECT * FROM task WHERE id = ?').get(id);
const openSession = (taskId) => db().prepare(
  'SELECT * FROM session WHERE task_id = ? AND end_at IS NULL AND close_reason IS NULL'
).get(taskId);
const lastClosed = (taskId) => db().prepare(
  'SELECT end_at FROM session WHERE task_id = ? AND end_at IS NOT NULL ORDER BY end_at DESC LIMIT 1'
).get(taskId);
const insertActiveSession = (taskId, workDate, at) => {
  const ts = iso(at);
  db().prepare(
    `INSERT INTO session (id, task_id, work_date, start_at, end_at, zero_length, close_reason, created_at)
     VALUES (?, ?, ?, ?, NULL, 0, NULL, ?)`
  ).run(uuid(), taskId, workDate, ts, ts);
};
const rolloverSession = (sessionId) => {
  db().prepare(
    `UPDATE session SET close_reason = ?
      WHERE id = ? AND end_at IS NULL AND close_reason IS NULL`
  ).run(DAY_ROLLOVER, sessionId);
};
const deleteWorkLogIfEmpty = (taskId, workDate) => {
  if (!workDate) return;
  const remaining = db().prepare('SELECT COUNT(*) AS n FROM session WHERE task_id = ? AND work_date = ?')
    .get(taskId, workDate).n;
  if (remaining === 0) db().prepare('DELETE FROM work_log WHERE task_id = ? AND work_date = ?').run(taskId, workDate);
};
const cardMessage = (taskId) => db().prepare(
  `SELECT ei.*, tei.role
     FROM task_external_item tei JOIN external_item ei ON ei.id = tei.item_id
    WHERE tei.task_id = ?
    ORDER BY CASE tei.role WHEN 'source' THEN 0 ELSE 1 END,
             tei.added_at ASC, tei.rowid ASC
    LIMIT 1`
).get(taskId);

function history(taskId, from, to, reason, at) {
  db().prepare('INSERT INTO status_history (id, task_id, from_status, to_status, reason, at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(uuid(), taskId, from, to, reason, at);
}
function touch(taskId, status, at) {
  db().prepare('UPDATE task SET status = ?, updated_at = ? WHERE id = ?').run(status, at, taskId);
}
function setTaskSql() {
  return db().prepare(
    `INSERT INTO task (id, title, note, source_kind, source_provider_id, status, created_at, updated_at)
     VALUES (@id, @title, @note, @sourceKind, @sourceProviderId, @status, @ts, @ts)`
  );
}

function createTask({
  title,
  note = null,
  sourceKind = 'manual',
  sourceProviderId = null,
  status = 'todo',
  at = new Date(),
} = {}) {
  if (!title || !String(title).trim()) fail('TITLE_REQUIRED', '任务标题不能为空');
  if (!STATES.includes(status)) fail('BAD_STATE', `未知状态: ${status}`);
  const id = uuid();
  const ts = iso(at);
  return tx(() => {
    setTaskSql().run({
      id,
      title: String(title).trim(),
      note,
      sourceKind,
      sourceProviderId,
      status,
      ts,
    });
    // I1：doing 必须伴随未配对段
    if (status === 'doing') {
      insertActiveSession(id, localDateStr(new Date(ts)), new Date(ts));
    }
    history(id, null, status, 'edit', ts);
    return byId(id);
  });
}

function setTitle(taskId, title, at = new Date()) {
  if (!title || !String(title).trim()) fail('TITLE_REQUIRED');
  const ts = iso(at);
  return tx(() => {
    if (!byId(taskId)) fail('TASK_NOT_FOUND');
    db().prepare('UPDATE task SET title = ?, updated_at = ? WHERE id = ?').run(String(title).trim(), ts, taskId);
    return byId(taskId);
  });
}

// 排入某工作日（FR-B8、I2/I3）
function enterWorkday(taskId, workDate = localDateStr(new Date()), at = new Date()) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(workDate || ''))) fail('BAD_WORK_DATE', 'workDate 必须是 YYYY-MM-DD');
  const ts = iso(at);
  return tx(() => {
    const task = byId(taskId);
    if (!task) fail('TASK_NOT_FOUND');
    if (!db().prepare('SELECT 1 AS x FROM workday WHERE work_date = ?').get(workDate)) {
      fail('NO_WORKDAY', '当天尚未开工，请先点「开工」');
    }
    const active = openSession(taskId);
    const hadOpen = Boolean(active);
    if (!active || active.work_date !== workDate) {
      if (active) rolloverSession(active.id);
      insertActiveSession(taskId, workDate, new Date(ts));
    }
    // I3：同任务同日归一
    db().prepare(
      `INSERT INTO work_log (id, task_id, work_date, created_at) VALUES (?, ?, ?, ?)
       ON CONFLICT (task_id, work_date) DO UPDATE SET created_at = excluded.created_at`
    ).run(uuid(), taskId, workDate, ts);

    const reopened = task.status === 'done';
    if (task.status !== 'doing') {
      touch(taskId, 'doing', ts);
      history(taskId, task.status, 'doing', reopened ? 'reopen' : 'enter_workday', ts);
    }
    return { ...byId(taskId), reopened, hadOpen, workDate };
  });
}

// 标记完成（§3.3 + R1）
function complete(taskId, at = new Date()) {
  const ts = iso(at);
  return tx(() => {
    const task = byId(taskId);
    if (!task) fail('TASK_NOT_FOUND');
    if (task.status === 'done') return { ...task, noop: true };
    const active = openSession(taskId);
    const workDate = localDateStr(ts);
    let openedZeroLength = false;
    if (active && active.work_date === workDate) {
      db().prepare('UPDATE session SET end_at = ? WHERE id = ?').run(ts, active.id);
    } else if (active) {
      rolloverSession(active.id);
      openedZeroLength = true;
    } else {
      openedZeroLength = true;
    }
    if (openedZeroLength) {
      db().prepare(
        `INSERT INTO session (id, task_id, work_date, start_at, end_at, zero_length, close_reason, created_at)
         VALUES (?, ?, ?, ?, ?, 1, NULL, ?)`
      ).run(uuid(), taskId, workDate, ts, ts, ts);
      if (db().prepare('SELECT 1 AS x FROM workday WHERE work_date = ?').get(workDate)) {
        db().prepare(
          `INSERT INTO work_log (id, task_id, work_date, created_at)
           VALUES (?, ?, ?, ?)
           ON CONFLICT (task_id, work_date) DO NOTHING`
        ).run(uuid(), taskId, workDate, ts);
      }
    }
    touch(taskId, 'done', ts);
    history(taskId, task.status, 'done', 'complete', ts);
    return { ...byId(taskId), openedZeroLength };
  });
}

// 标记搁置（§9.3-3）：删除最后一个未配对段，历史配对段一律保留
function hold(taskId, at = new Date()) {
  const ts = iso(at);
  return tx(() => {
    const task = byId(taskId);
    if (!task) fail('TASK_NOT_FOUND');
    const active = openSession(taskId);
    if (active) {
      db().prepare('DELETE FROM session WHERE id = ?').run(active.id);
      deleteWorkLogIfEmpty(taskId, active.work_date);
    }
    if (task.status !== 'hold') {
      touch(taskId, 'hold', ts);
      history(taskId, task.status, 'hold', 'hold', ts);
    }
    return { ...byId(taskId), sessionDeleted: Boolean(active) };
  });
}

// C 面板改状态（FR-C6）；doing 不可手动选，只能由排入今天产生（I1）
function setStatus(taskId, status, at = new Date()) {
  if (!STATES.includes(status)) fail('BAD_STATE', `未知状态: ${status}`);
  if (status === 'doing') return enterWorkday(taskId, localDateStr(at), at);
  if (status === 'done') return complete(taskId, at);
  if (status === 'hold') return hold(taskId, at);
  const ts = iso(at);
  return tx(() => {
    const task = byId(taskId);
    if (!task) fail('TASK_NOT_FOUND');
    const active = openSession(taskId);
    if (task.status === 'todo' && !active) return { ...task, noop: true };
    if (active) {
      db().prepare('DELETE FROM session WHERE id = ?').run(active.id);
      deleteWorkLogIfEmpty(taskId, active.work_date);
    }
    touch(taskId, 'todo', ts);
    history(taskId, task.status, 'todo', 'edit', ts);
    return { ...byId(taskId), closedOpen: Boolean(active) };
  });
}

function enrollOpenTasksInWorkday(workDate, at = new Date()) {
  const ts = iso(at);
  const workday = db().prepare('SELECT 1 AS x FROM workday WHERE work_date = ?').get(workDate);
  if (!workday) return { workDate, scanned: 0, inserted: 0, skipped: true };
  const before = db().prepare('SELECT COUNT(*) AS n FROM work_log WHERE work_date = ?').get(workDate).n;
  const openRows = db().prepare(
    `SELECT s.id AS session_id, s.task_id, s.work_date
       FROM session s JOIN task t ON t.id = s.task_id
      WHERE s.end_at IS NULL AND s.close_reason IS NULL AND t.status = 'doing'
      ORDER BY s.start_at ASC`
  ).all();
  const insert = db().prepare(
    `INSERT INTO work_log (id, task_id, work_date, created_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT (task_id, work_date) DO NOTHING`
  );
  for (const row of openRows) {
    insert.run(uuid(), row.task_id, workDate, ts);
    if (row.work_date !== workDate) {
      rolloverSession(row.session_id);
      insertActiveSession(row.task_id, workDate, new Date(ts));
    }
  }
  const after = db().prepare('SELECT COUNT(*) AS n FROM work_log WHERE work_date = ?').get(workDate).n;
  return { workDate, scanned: openRows.length, inserted: after - before };
}

function carryPendingTasksInWorkday(workDate, at = new Date()) {
  const ts = iso(at);
  const previous = db().prepare(
    'SELECT work_date FROM workday WHERE work_date < ? ORDER BY work_date DESC LIMIT 1'
  ).get(workDate);
  const before = db().prepare('SELECT COUNT(*) AS n FROM work_log WHERE work_date = ?').get(workDate).n;
  if (previous) {
    const pending = db().prepare(
      `SELECT wl.task_id
         FROM work_log wl JOIN task t ON t.id = wl.task_id
        WHERE wl.work_date = ? AND t.status = 'todo'`
    ).all(previous.work_date);
    const insert = db().prepare(
      `INSERT INTO work_log (id, task_id, work_date, created_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT (task_id, work_date) DO NOTHING`
    );
    for (const row of pending) insert.run(uuid(), row.task_id, workDate, ts);
  }
  db().prepare(
    `DELETE FROM work_log
      WHERE work_date < ?
        AND task_id IN (SELECT id FROM task WHERE status = 'todo')
        AND NOT EXISTS (
          SELECT 1 FROM session s
           WHERE s.task_id = work_log.task_id AND s.work_date = work_log.work_date
        )`
  ).run(workDate);
  const after = db().prepare('SELECT COUNT(*) AS n FROM work_log WHERE work_date = ?').get(workDate).n;
  return after - before;
}

function enrollOpenTasks(workDate = localDateStr(new Date()), at = new Date()) {
  return tx(() => enrollOpenTasksInWorkday(workDate, at));
}

// 开工（FR-B5），幂等；当天首次开工时自动纳入所有仍在处理中的任务。
function openWorkday(workDate = localDateStr(new Date()), at = new Date()) {
  const ts = iso(at);
  return tx(() => {
    const existing = db().prepare('SELECT * FROM workday WHERE work_date = ?').get(workDate);
    if (existing) return existing;
    db().prepare('INSERT INTO workday (id, work_date, open_at) VALUES (?, ?, ?) ON CONFLICT (work_date) DO NOTHING')
      .run(uuid(), workDate, ts);
    enrollOpenTasksInWorkday(workDate, at);
    carryPendingTasksInWorkday(workDate, at);
    return db().prepare('SELECT * FROM workday WHERE work_date = ?').get(workDate);
  });
}

// C 面板一次提交标题、备注、状态时保持单事务，避免后一步校验失败留下部分更新。
function updateTask(taskId, { title, note, status } = {}, at = new Date()) {
  if (title === undefined && note === undefined && status === undefined) fail('BAD_REQUEST', '无可更新字段');
  if (title !== undefined && typeof title !== 'string') fail('BAD_REQUEST', 'title 必须是字符串');
  if (note !== undefined && note !== null && typeof note !== 'string') fail('BAD_REQUEST', 'note 必须是字符串或 null');
  return tx(() => {
    if (!byId(taskId)) fail('TASK_NOT_FOUND');
    if (title !== undefined) setTitle(taskId, title, at);
    if (note !== undefined) {
      db().prepare('UPDATE task SET note = ?, updated_at = ? WHERE id = ?').run(note, iso(at), taskId);
    }
    if (status !== undefined) setStatus(taskId, status, at);
    return byId(taskId);
  });
}

// 解除当日引用（§9.3-4 / FR-B4）
function deleteWorkLog(workLogId, at = new Date()) {
  const ts = iso(at);
  return tx(() => {
    const log = db().prepare('SELECT * FROM work_log WHERE id = ?').get(workLogId);
    if (!log) fail('WORKLOG_NOT_FOUND');
    db().prepare('DELETE FROM work_log WHERE id = ?').run(workLogId);

    // §9.3-4：仅当天已无其它引用时，才连带删除当天开启的未配对段
    const remaining = db().prepare('SELECT COUNT(*) AS n FROM work_log WHERE task_id = ? AND work_date = ?')
      .get(log.task_id, log.work_date).n;
    let sessionDeleted = false;
    const active = openSession(log.task_id);
    if (remaining === 0 && active && active.work_date === log.work_date) {
      db().prepare('DELETE FROM session WHERE id = ?').run(active.id);
      sessionDeleted = true;
    }
    // I1 守护：doing 不能在没有未配对段的状态下存在
    const task = byId(log.task_id);
    if (task && task.status === 'doing' && !openSession(task.id)) {
      touch(task.id, 'todo', ts);
      history(task.id, 'doing', 'todo', 'edit', ts);
    }
    return { workLogId, sessionDeleted, task: byId(log.task_id) };
  });
}

function shapeTask(row, extra = {}, taskTags = []) {
  const open = row.id ? openSession(row.id) : null;
  const done = row.id ? lastClosed(row.id) : null;
  const msg = row.id ? cardMessage(row.id) : null;
  return {
    id: row.id,
    title: row.title,
    status: row.status,
    note: row.note,
    sourceKind: row.source_kind,
    sourceProviderId: row.source_provider_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    startedAt: open ? open.start_at : (done ? done.end_at : null),
    finishedAt: done ? done.end_at : null,
    openSession: open ? { id: open.id, startAt: open.start_at, workDate: open.work_date } : null,
    tags: taskTags,
    workLogId: row.work_log_id || null,
    workDate: row.work_date || null,
    cardMessage: msg ? {
      id: msg.id,
      providerId: msg.provider_id,
      externalId: msg.external_id,
      containerId: msg.container_id,
      containerName: msg.container_name,
      senderName: msg.sender_name,
      itemTime: msg.item_time,
      itemType: msg.item_type,
      text: msg.text,
      locator: msg.locator || null,
      sourceValid: Boolean(msg.source_valid),
    } : null,
    ...extra,
  };
}

function shapeTasks(rows) {
  const tagMap = tags.tagsByTaskIds(rows.map((row) => row.id));
  return rows.map((row) => shapeTask(row, {}, tagMap.get(row.id) || []));
}

function sortWorkdayItems(items) {
  const time = (value) => {
    const parsed = Date.parse(value || '');
    return Number.isFinite(parsed) ? parsed : null;
  };
  return [...items].sort((a, b) => {
    const aDoing = a.status === 'doing';
    const bDoing = b.status === 'doing';
    if (aDoing !== bDoing) return aDoing ? -1 : 1;
    if (aDoing) {
      return (time(b.updatedAt) ?? 0) - (time(a.updatedAt) ?? 0) || a.id.localeCompare(b.id);
    }
    const aFinished = a.status === 'done' ? time(a.finishedAt) : null;
    const bFinished = b.status === 'done' ? time(b.finishedAt) : null;
    if (aFinished !== null && bFinished !== null) {
      return bFinished - aFinished || a.id.localeCompare(b.id);
    }
    if (aFinished !== null) return -1;
    if (bFinished !== null) return 1;
    return (time(b.updatedAt) ?? 0) - (time(a.updatedAt) ?? 0) || a.id.localeCompare(b.id);
  });
}

// 今日视图：跨天未结束任务已在开工时自动排入当天，这里只返回当天工作日志。
function board({ today = localDateStr(new Date()) } = {}) {
  return tx(() => {
    const items = db().prepare(
      `SELECT wl.id AS work_log_id, wl.work_date, t.*
         FROM work_log wl JOIN task t ON t.id = wl.task_id
        WHERE wl.work_date = ?
        ORDER BY t.updated_at DESC`
    ).all(today);
    const wd = db().prepare('SELECT * FROM workday WHERE work_date = ?').get(today) || null;
    const counts = db().prepare('SELECT status, COUNT(*) AS n FROM task GROUP BY status').all();
    return {
      today,
      hasWorkday: Boolean(wd),
      items: sortWorkdayItems(shapeTasks(items)),
      counts: Object.fromEntries(counts.map((c) => [c.status, c.n])),
    };
  });
}

// A 面板：按状态、关键词、标签和排序读取任务列表，并返回过滤后与全量状态数量。
function listTasksView({ status = null, q = '', sort = 'updated', tagIds = [] } = {}) {
  if (status !== null && status !== '' && !STATES.includes(status)) fail('BAD_STATE', `未知状态: ${status}`);
  const order = sort === 'created' ? 't.created_at DESC, t.id DESC' : 't.updated_at DESC, t.id DESC';
  const rows = db().prepare(`SELECT t.* FROM task t ORDER BY ${order}`).all();
  const needle = String(q || '').trim().toLowerCase();
  const wantedTagIds = new Set((Array.isArray(tagIds) ? tagIds : [tagIds])
    .map((tagId) => String(tagId || '').trim())
    .filter(Boolean));
  const allItems = shapeTasks(rows);
  const countByStatus = (items) => {
    const counts = Object.fromEntries(STATES.map((state) => [state, 0]));
    for (const task of items) counts[task.status] += 1;
    return counts;
  };
  const filtered = allItems.filter((task) => {
    if (wantedTagIds.size && !task.tags.some((tag) => wantedTagIds.has(tag.id))) return false;
    if (!needle) return true;
    return [task.title, task.note, task.cardMessage && task.cardMessage.text]
      .some((value) => String(value || '').toLowerCase().includes(needle));
  });
  return {
    items: status ? filtered.filter((task) => task.status === status) : filtered,
    counts: countByStatus(filtered),
    totalCounts: countByStatus(allItems),
  };
}

function listTasks(options = {}) {
  return listTasksView(options).items;
}

// B 面板：按日期倒序返回已开工日及其任务引用。
function listWorkdays() {
  const days = db().prepare('SELECT * FROM workday ORDER BY work_date DESC').all();
  const byDate = db().prepare(
    `SELECT wl.id AS work_log_id, wl.work_date, t.*
       FROM work_log wl JOIN task t ON t.id = wl.task_id
      WHERE wl.work_date = ?
      ORDER BY t.updated_at DESC, t.id DESC`
  );
  return days.map((d) => ({
    workDate: d.work_date,
    openAt: d.open_at,
    closeAt: d.close_at,
    items: sortWorkdayItems(shapeTasks(byDate.all(d.work_date))),
  }));
}

const safeJson = (v) => { try { return v ? JSON.parse(v) : []; } catch { return []; } };

function deleteTask(taskId, confirmTitle) {
  return tx(() => {
    const task = byId(taskId);
    if (!task) fail('TASK_NOT_FOUND', '任务不存在');
    if (String(confirmTitle ?? '') !== task.title) fail('CONFIRM_MISMATCH', '确认标题与任务标题不一致');
    const items = db().prepare(
      `SELECT ei.id, ei.provider_id, ei.external_id, ei.media
         FROM task_external_item tei JOIN external_item ei ON ei.id = tei.item_id
        WHERE tei.task_id = ?`
    ).all(taskId);
    db().prepare('DELETE FROM task WHERE id = ?').run(taskId);

    const deletedItems = [];
    const candidateMediaKeys = new Set();
    for (const item of items) {
      if (db().prepare('SELECT 1 AS x FROM task_external_item WHERE item_id = ?').get(item.id)) continue;
      for (const media of safeJson(item.media)) {
        if (media && typeof media.key === 'string' && media.key) candidateMediaKeys.add(media.key);
      }
      db().prepare('DELETE FROM external_item WHERE id = ?').run(item.id);
      deletedItems.push({ providerId: item.provider_id, externalId: item.external_id });
    }

    const referencedMediaKeys = new Set();
    for (const row of db().prepare('SELECT media FROM external_item').all()) {
      for (const media of safeJson(row.media)) {
        if (media && typeof media.key === 'string' && media.key) referencedMediaKeys.add(media.key);
      }
    }
    return {
      taskId,
      title: task.title,
      deletedItems,
      mediaKeys: Array.from(candidateMediaKeys).filter((key) => !referencedMediaKeys.has(key)),
    };
  });
}

function detail(taskId) {
  const task = byId(taskId);
  if (!task) fail('TASK_NOT_FOUND');
  return tx(() => {
    const sessions = db().prepare(
      'SELECT * FROM session WHERE task_id = ? ORDER BY work_date DESC, start_at DESC'
    ).all(taskId);
    const externalItems = db().prepare(
      `SELECT tei.role, ei.*
         FROM task_external_item tei JOIN external_item ei ON ei.id = tei.item_id
        WHERE tei.task_id = ?
        ORDER BY (julianday(ei.item_time) IS NULL) ASC,
                 julianday(ei.item_time) ASC,
                 tei.added_at ASC, tei.rowid ASC, ei.id ASC`
    ).all(taskId);
    const hist = db().prepare('SELECT * FROM status_history WHERE task_id = ? ORDER BY at DESC').all(taskId);
    const logs = db().prepare('SELECT * FROM work_log WHERE task_id = ? ORDER BY work_date DESC').all(taskId);
    return {
      ...shapeTask(task, {}, tags.tagsForTask(taskId)),
      allTags: tags.listTags(),
      sessions: sessions.map((s) => ({
        id: s.id, workDate: s.work_date, startAt: s.start_at, endAt: s.end_at,
        open: s.end_at === null && s.close_reason === null,
        closeReason: s.close_reason || null,
        zeroLength: Boolean(s.zero_length),
      })),
      messages: externalItems.map((item) => ({
        id: item.id,
        providerId: item.provider_id,
        externalId: item.external_id,
        containerId: item.container_id,
        containerName: item.container_name,
        senderName: item.sender_name,
        itemTime: item.item_time,
        itemType: item.item_type,
        text: item.text,
        media: safeJson(item.media),
        locator: item.locator || null,
        sourceValid: Boolean(item.source_valid),
        role: item.role,
      })),
      history: hist.map((h) => ({ from: h.from_status, to: h.to_status, reason: h.reason, at: h.at })),
      workLogs: logs.map((l) => ({ id: l.id, workDate: l.work_date, createdAt: l.created_at })),
    };
  });
}

module.exports = {
  STATES, createTask, setTitle, setStatus, updateTask, enterWorkday, complete, hold,
  deleteWorkLog, deleteTask, openWorkday, enrollOpenTasks, board, listTasks, listTasksView, listWorkdays, detail, openSession, byId, cardMessage,
};

#!/usr/bin/env node
'use strict';
const crypto = require('crypto');
const dbm = require('../src/db');
const { localDateStr } = require('../src/config');

const FLAG = 'backfill:daily_sessions@1';
const DAY_ROLLOVER = 'day_rollover';
const uuid = () => crypto.randomUUID();

function migrateDailySessions() {
  dbm.migrate();
  const handle = dbm.db();
  handle.exec('CREATE TABLE IF NOT EXISTS dwq_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
  if (handle.prepare('SELECT 1 AS x FROM dwq_meta WHERE key = ?').get(FLAG)) {
    return { skipped: true, transformed: 0, inserted: 0, workLogsRemoved: 0 };
  }

  const workdays = new Map(
    handle.prepare('SELECT work_date, open_at FROM workday ORDER BY work_date').all()
      .map((row) => [row.work_date, row.open_at])
  );
  const workLogsByTask = new Map();
  for (const row of handle.prepare('SELECT task_id, work_date FROM work_log ORDER BY work_date').all()) {
    if (!workLogsByTask.has(row.task_id)) workLogsByTask.set(row.task_id, []);
    workLogsByTask.get(row.task_id).push(row.work_date);
  }

  const sessions = handle.prepare('SELECT * FROM session WHERE work_date IS NULL ORDER BY start_at, id').all();
  const updateOriginal = handle.prepare(
    `UPDATE session
        SET work_date = ?, start_at = ?, end_at = ?, zero_length = ?, close_reason = ?
      WHERE id = ?`
  );
  const insertSplit = handle.prepare(
    `INSERT INTO session (id, task_id, work_date, start_at, end_at, zero_length, close_reason, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  );
  let inserted = 0;
  let transformed = 0;
  let workLogsRemoved = 0;

  handle.transaction(() => {
    for (const session of sessions) {
      const startDate = localDateStr(session.start_at);
      const taskLogs = workLogsByTask.get(session.task_id) || [];

      if (session.zero_length) {
        updateOriginal.run(startDate, session.start_at, session.end_at, 1, null, session.id);
        transformed += 1;
        continue;
      }

      const endDate = session.end_at ? localDateStr(session.end_at) : null;
      let dates;
      if (!endDate) {
        dates = taskLogs.filter((date) => date >= startDate);
      } else if (startDate === endDate) {
        dates = [startDate];
      } else {
        dates = taskLogs.filter((date) => date >= startDate && date <= endDate);
        if (!dates.includes(startDate)) dates.unshift(startDate);
        if (workdays.has(endDate) && !dates.includes(endDate)) dates.push(endDate);
      }
      if (dates.length === 0) dates = [startDate];
      dates = Array.from(new Set(dates)).sort();

      dates.forEach((date, index) => {
        const first = index === 0;
        const last = index === dates.length - 1;
        const startAt = first ? session.start_at : (workdays.get(date) || session.start_at);
        const endAt = endDate && last ? session.end_at : null;
        const closeReason = last ? null : DAY_ROLLOVER;
        if (first) {
          updateOriginal.run(date, startAt, endAt, 0, closeReason, session.id);
          transformed += 1;
        } else {
          insertSplit.run(
            uuid(), session.task_id, date, startAt, endAt, 0, closeReason, startAt
          );
          inserted += 1;
        }
      });
    }

    const cleanup = handle.prepare(
      `DELETE FROM work_log
        WHERE task_id IN (SELECT id FROM task WHERE status = 'todo')
          AND NOT EXISTS (
            SELECT 1 FROM session s
             WHERE s.task_id = work_log.task_id AND s.work_date = work_log.work_date
          )`
    ).run();
    workLogsRemoved = Number(cleanup.changes || 0);
    handle.prepare('INSERT INTO dwq_meta (key, value) VALUES (?, ?)')
      .run(FLAG, JSON.stringify({
        transformed, inserted, workLogsRemoved, at: new Date().toISOString(),
      }));
  })();

  return { skipped: false, transformed, inserted, workLogsRemoved };
}

if (require.main === module) {
  try {
    const result = migrateDailySessions();
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  } finally {
    dbm.close();
  }
}

module.exports = { migrateDailySessions, FLAG };

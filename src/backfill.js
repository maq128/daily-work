'use strict';
// 0.2.7 之前入库的行，msg_time 是无时区标记的裸墙面时间（按用户当时环境采集）。
// 这些值不能靠重新采集覆盖：收藏被取消或打了标签后就再也拉不到，行会永久留在裸串状态。
// 因此做一次启动期回填，按 USER_TZ 补成带偏移的 ISO，并记录幂等标记。
const dbm = require('./db');
const { db } = dbm;
const { cfg, wallToIso, localDateStr } = require('./config');
const keyword = require('./keyword');
const stateMachine = require('./state-machine');
const { dedupeMediaList } = require('./media');

const NAIVE = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2})?$/; // 无 Z、无 ±HH:MM
const FLAG = 'backfill:msg_time_offset@1';
const KEYWORD_FLAG = 'backfill:keyword_cleaned@1';
const ENROLL_OPEN_FLAG = 'backfill:enroll_open_tasks_today@1';
const MEDIA_DEDUPE_FLAG = 'backfill:snapshot_media_dedupe@1';

function isNaive(v) {
  if (v === null || v === undefined) return false;
  return NAIVE.test(String(v).trim());
}

function normalizeMsgTimes() {
  const handle = db();
  const rows = handle.prepare('SELECT id, msg_time FROM chat_message WHERE msg_time IS NOT NULL').all();
  const upd = handle.prepare('UPDATE chat_message SET msg_time = ? WHERE id = ?');
  let changed = 0;
  const undecidable = [];
  handle.transaction(() => {
    for (const r of rows) {
      if (!isNaive(r.msg_time)) continue;
      const fixed = wallToIso(r.msg_time, cfg.userTz);
      if (!fixed) { undecidable.push(r.id); continue; }
      upd.run(fixed, r.id);
      changed += 1;
    }
  })();
  return { scanned: rows.length, changed, undecidable: undecidable.length, tz: cfg.userTz };
}

// 幂等：只在未完成时扫描；回填失败不阻止启动，但会在日志与状态里暴露
function runOnce() {
  const handle = db();
  handle.exec('CREATE TABLE IF NOT EXISTS dwq_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
  if (handle.prepare('SELECT 1 AS x FROM dwq_meta WHERE key = ?').get(FLAG)) return { skipped: true };
  const result = normalizeMsgTimes();
  handle.prepare('INSERT INTO dwq_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run(FLAG, JSON.stringify({ ...result, at: new Date().toISOString() }));
  return result;
}

function normalizeKeywords() {
  const handle = db();
  const rows = handle.prepare('SELECT id, snapshot_text, jump_keyword, degraded FROM chat_message').all();
  const upd = handle.prepare('UPDATE chat_message SET jump_keyword = ?, degraded = ? WHERE id = ?');
  let changed = 0;
  handle.transaction(() => {
    for (const row of rows) {
      const result = keyword.extract(row.snapshot_text || '');
      if (row.jump_keyword === result.keyword && row.degraded === result.degraded) continue;
      upd.run(result.keyword, result.degraded, row.id);
      changed += 1;
    }
  })();
  return { scanned: rows.length, changed };
}

function runKeywordOnce() {
  const handle = db();
  handle.exec('CREATE TABLE IF NOT EXISTS dwq_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
  if (handle.prepare('SELECT 1 AS x FROM dwq_meta WHERE key = ?').get(KEYWORD_FLAG)) return { skipped: true };
  const result = normalizeKeywords();
  handle.prepare('INSERT INTO dwq_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run(KEYWORD_FLAG, JSON.stringify({ ...result, at: new Date().toISOString() }));
  return result;
}

function normalizeSnapshotMedia() {
  const handle = db();
  const rows = handle.prepare('SELECT id, snapshot_text, snapshot_media FROM chat_message').all();
  const upd = handle.prepare('UPDATE chat_message SET snapshot_media = ? WHERE id = ?');
  let changed = 0;
  let removed = 0;
  handle.transaction(() => {
    for (const row of rows) {
      let items;
      try { items = JSON.parse(row.snapshot_media || '[]'); } catch { continue; }
      if (!Array.isArray(items) || items.length === 0) continue;
      const deduped = dedupeMediaList(items, row.snapshot_text || '');
      if (deduped.length === items.length) continue;
      upd.run(JSON.stringify(deduped), row.id);
      changed += 1;
      removed += items.length - deduped.length;
    }
  })();
  return { scanned: rows.length, changed, removed };
}

function runMediaDedupeOnce() {
  const handle = db();
  handle.exec('CREATE TABLE IF NOT EXISTS dwq_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
  if (handle.prepare('SELECT 1 AS x FROM dwq_meta WHERE key = ?').get(MEDIA_DEDUPE_FLAG)) return { skipped: true };
  const result = normalizeSnapshotMedia();
  handle.prepare('INSERT INTO dwq_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run(MEDIA_DEDUPE_FLAG, JSON.stringify({ ...result, at: new Date().toISOString() }));
  return result;
}

// 一次性转换：升级前已有当天工作日时，把仍在处理中的任务补入当天工作日志。
// 后续日期由 openWorkday 自动纳入；这里只执行一次，避免重启后重新加入用户已手工移出的任务。
function runEnrollOpenTasksOnce() {
  const handle = db();
  handle.exec('CREATE TABLE IF NOT EXISTS dwq_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
  if (handle.prepare('SELECT 1 AS x FROM dwq_meta WHERE key = ?').get(ENROLL_OPEN_FLAG)) return { skipped: true };
  const now = new Date();
  const result = stateMachine.enrollOpenTasks(localDateStr(now), now);
  handle.prepare('INSERT INTO dwq_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run(ENROLL_OPEN_FLAG, JSON.stringify({ ...result, at: now.toISOString() }));
  return result;
}

module.exports = {
  normalizeMsgTimes, runOnce, normalizeKeywords, runKeywordOnce, runEnrollOpenTasksOnce,
  normalizeSnapshotMedia, runMediaDedupeOnce,
  isNaive, FLAG, KEYWORD_FLAG, ENROLL_OPEN_FLAG, MEDIA_DEDUPE_FLAG,
};

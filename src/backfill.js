'use strict';
// 0.2.7 之前入库的行，msg_time 是无时区标记的裸墙面时间（按用户当时环境采集）。
// 这些值不能靠重新采集覆盖：收藏被取消或打了标签后就再也拉不到，行会永久留在裸串状态。
// 因此做一次启动期回填，按 USER_TZ 补成带偏移的 ISO，并记录幂等标记。
const dbm = require('./db');
const { db } = dbm;
const { cfg, wallToIso } = require('./config');

const NAIVE = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2})?$/; // 无 Z、无 ±HH:MM
const FLAG = 'backfill:msg_time_offset@1';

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

module.exports = { normalizeMsgTimes, runOnce, isNaive, FLAG };

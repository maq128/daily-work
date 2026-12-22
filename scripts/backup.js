#!/usr/bin/env node
'use strict';
// npm run backup · VACUUM INTO 在线一致性快照（§12.4.3），产物按日期命名，滚动保留 N 份
const fs = require('fs');
const path = require('path');
const { cfg } = require('../src/config');
const dbm = require('../src/db');

const KEEP = Number(process.env.DWQ_BACKUP_KEEP || 7);
const dir = path.resolve(cfg.root, process.env.DWQ_BACKUP_DIR || path.join(cfg.dataDir, '..', 'backups'));
fs.mkdirSync(dir, { recursive: true });

const stamp = new Date().toISOString().replace(/[-:]/g, '').slice(0, 13); // YYYYMMDDTHH
const target = path.join(dir, `worklog-${stamp}.db`);

const handle = dbm.db();
if (handle.prepare('SELECT COUNT(*) n FROM dwq_meta').get().n === 0) {
  console.error('数据库尚未迁移，请先 npm run migrate');
  process.exit(1);
}
// VACUUM INTO 要求目标不存在
if (fs.existsSync(target)) fs.rmSync(target);
handle.exec(`VACUUM INTO '${target.replace(/'/g, "''")}'`);

const check = dbm.integrityCheck();
const files = fs.readdirSync(dir).filter((f) => f.startsWith('worklog-') && f.endsWith('.db')).sort();
while (files.length > KEEP) {
  const old = files.shift();
  fs.rmSync(path.join(dir, old));
  console.log(`pruned ${old}`);
}

const size = fs.statSync(target).size;
console.log(`backup ok  → ${target}  (${(size / 1024).toFixed(1)} KB)`);
console.log(`kept       → ${files.length} 份 (保留上限 ${KEEP})`);
console.log(`integrity  → ${check.ok ? 'ok' : 'FAILED'}  fk_violations=${check.fkViolations}`);
console.log('提醒：备份文件包含全部聊天原文与图片引用，按私密处理，不要提交到仓库或放入共享目录（§11.5）');
dbm.close();
process.exit(check.ok ? 0 : 1);

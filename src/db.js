'use strict';
// 连接层：SQLite 单文件（WAL）+ §9.4 三条硬纪律
//  1) PRAGMA foreign_keys=ON 必须在每个连接建立时执行，并做启动自检（§9.4）
//  2) 写路径统一走事务（tx）
//  3) 时间存 UTC 文本，日期归属由 config.localDateStr 按 USER_TZ 计算
const fs = require('fs');
const path = require('path');
const driver = require('./driver');
const { cfg } = require('./config');

let db;

// 迁移指令展开：条件执行列相关语句，并做标识符与表存在性检查。
// @check-column：列已存在则跳过；@require-column：列不存在则跳过（用于一次性删列）。
// 注释里出现指令名不会生效——预处理按整行匹配，`--` 与 `/* */` 行直接跳过（真机踩过注释误触发）
function expandDirectives(handle, sql) {
  const lines = String(sql).split('\n');
  const out = [];
  let skip = 0;                      // >0 表示处于"已满足条件、需跳过"的指令块内
  let inBlockComment = false;
  for (const line of lines) {
    const t = line.trim();

    // 注释行原样保留（指令名出现在注释里不会生效 —— 真机踩过注释误触发）
    if (!inBlockComment && /^--/.test(t)) { out.push(line); continue; }
    if (/^\/\*/.test(t) || t.includes('/*')) {
      inBlockComment = !t.includes('*/');
      out.push(line);
      continue;
    }
    if (inBlockComment) { out.push(line); continue; }

    // 结束标记：永远被吸收，绝不交给 SQLite
    if (/^@end-(check|require)\b/.test(t)) { if (skip > 0) skip -= 1; continue; }

    if (skip > 0) {
      if (/^@(check|require)-column\b/.test(t)) skip += 1; // 嵌套
      continue;                                       // 条件已满足 → 丢弃语句
    }

    const required = t.match(/^@require-column\s+([A-Za-z_][A-Za-z0-9_]*)\s+([A-Za-z_][A-Za-z0-9_]*)$/);
    const checked = required ? null : t.match(/^@check-column\s+([A-Za-z_][A-Za-z0-9_]*)\s+([A-Za-z_][A-Za-z0-9_]*)$/);
    const m = required || checked;
    if (!m) { out.push(line); continue; }
    const [, table, column] = m;
    const tableExists = handle.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(table);
    if (!tableExists) {
      skip += 1;
      out.push(`-- @${required ? 'require' : 'check'}-column ${table}.${column}: 表不存在，跳过该段`);
      continue;
    }
    const cols = handle.prepare(`PRAGMA table_info("${table}")`).all().map((c) => c.name);
    const exists = cols.includes(column);
    const shouldSkip = required ? !exists : exists;
    if (shouldSkip) {
      skip += 1;
      out.push(`-- @${required ? 'require' : 'check'}-column ${table}.${column}: 条件不满足，跳过该段`);
      continue;
    }
    out.push(`-- @${required ? 'require' : 'check'}-column ${table}.${column}: 执行下方语句`);
  }
  return out.join('\n');
}

function open() {
  if (db) return db;
  fs.mkdirSync(cfg.dataDir, { recursive: true });
  fs.mkdirSync(cfg.mediaDir, { recursive: true });

  // 默认 better-sqlite3；原生模块不可用时回退 node:sqlite
  db = driver.open(cfg.dbFile, process.env.DWQ_DRIVER || 'auto');
  db.pragma('journal_mode = WAL');
  db.pragma('busy_timeout = 5000');
  db.pragma('synchronous = NORMAL');
  db.pragma('foreign_keys = ON');

  // 启动自检：级联不生效就直接失败，不允许静默运行
  const fk = Number(db.pragma('foreign_keys', { simple: true }));
  if (fk !== 1) {
    throw Object.assign(new Error('DB_MISCONFIG: PRAGMA foreign_keys 未生效'), { code: 'DB_MISCONFIG' });
  }
  return db;
}

// 迁移：按文件名顺序执行，已应用的跳过；整个文件一个事务
function migrate(options = {}) {
  const handle = open();
  handle.exec('CREATE TABLE IF NOT EXISTS dwq_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
  // 每条迁移单独记账（旧实现只存"最后一条"，导致第二次运行会把已应用的迁移当成新的重放）
  const applied = new Set(
    handle.prepare("SELECT value FROM dwq_meta WHERE key LIKE 'migration:%'").all().map((r) => r.value)
  );
  const files = fs.readdirSync(cfg.migrationsDir).filter((f) => f.endsWith('.sql')).sort();
  const run = [];
  for (const file of files) {
    const name = file.replace(/\.sql$/, '');
    if (applied.has(name) && !options.force) continue;
    let sql = fs.readFileSync(path.join(cfg.migrationsDir, file), 'utf8');
    sql = expandDirectives(handle, sql);
    handle.transaction(() => {
      handle.exec(sql);
      handle.prepare('INSERT INTO dwq_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO NOTHING')
        .run('migration:' + name, name);
    })();
    run.push(name);
  }
  const rows = handle.prepare("SELECT value FROM dwq_meta WHERE key LIKE 'migration:%' ORDER BY value").all();
  return { applied: run, schema: rows.length ? rows[rows.length - 1].value : null, appliedAll: rows.map((r) => r.value), files: files.length };
}

function tx(fn) {
  return open().transaction(fn)();
}

function integrityCheck() {
  const handle = open();
  const ok = handle.pragma('integrity_check', { simple: true });
  const fkViolations = handle.pragma('foreign_key_check');
  return { ok: ok === 'ok', fkViolations: Array.isArray(fkViolations) ? fkViolations.length : 0 };
}

function close() {
  if (db) { db.close(); db = undefined; }
}

module.exports = { open, db: open, migrate, tx, integrityCheck, close };

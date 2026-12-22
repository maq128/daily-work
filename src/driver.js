'use strict';
// 数据库驱动适配层
// 默认使用 Node 内置 node:sqlite（零原生编译，Windows 不需要 Visual Studio）
// 找不到时回退 better-sqlite3（保持与开发环境一致）
// 对外暴露与 better-sqlite3 兼容的子集：prepare/exec/pragma/transaction/close + .driver
// 依据需求设计文档 §9.4（SQLite 落地映射）与 §12.4.3
const path = require('path');

function tryNodeSqlite() {
  try {
    const mod = require('node:sqlite');
    if (mod && mod.DatabaseSync) return mod;
  } catch { /* Node < 22.5 或被裁剪 */ }
  return null;
}

function tryBetterSqlite() {
  try { return require('better-sqlite3'); } catch { return null; }
}

// ---- node:sqlite 适配 ----
function wrapNodeSqlite(mod, file) {
  const handle = new mod.DatabaseSync(file);
  const depth = { n: 0 };

  const wrapStmt = (stmt) => {
    try { if (stmt.setAllowBareNamedParameters) stmt.setAllowBareNamedParameters(true); } catch {}
    const fix = (r) => r;
    return {
      run: (...a) => fix(stmt.run(...normalizeArgs(a))),
      get: (...a) => { const r = stmt.get(...normalizeArgs(a)); return r === undefined ? undefined : Object.assign({}, r); },
      all: (...a) => stmt.all(...normalizeArgs(a)).map((r) => Object.assign({}, r)),
      iterate: (...a) => stmt.iterate ? stmt.iterate(...normalizeArgs(a)) : stmt.all(...normalizeArgs(a))[Symbol.iterator](),
    };
  };

  // better-sqlite3 允许 @name 传不带前缀的键；node:sqlite 需要映射为 @name
  function normalizeArgs(args) {
    if (args.length === 1 && args[0] && typeof args[0] === 'object' && !Array.isArray(args[0])) {
      const src = args[0];
      // node:sqlite 的 bare named parameters 已开启时直接透传
      return [src];
    }
    return args;
  }

  return {
    driver: 'node:sqlite',
    _raw: handle,
    prepare: (sql) => wrapStmt(handle.prepare(sql)),
    exec: (sql) => { handle.exec(sql); return undefined; },
    pragma(str, opts) {
      if (typeof str === 'string' && /=/.test(str)) { handle.exec(`PRAGMA ${str}`); return undefined; }
      const row = handle.prepare(`PRAGMA ${str}`).get();
      if (opts && opts.simple) return row ? Object.values(row)[0] : undefined;
      return row ? Object.assign({}, row) : undefined;
    },
    // 嵌套事务用 SAVEPOINT，行为对齐 better-sqlite3 的 .transaction()
    transaction(fn) {
      const self = this;
      return function runTx(...args) {
        const top = depth.n === 0;
        if (top) handle.exec('BEGIN IMMEDIATE');
        else handle.exec(`SAVEPOINT sp_${depth.n}`);
        depth.n += 1;
        try {
          const out = fn(...args);
          depth.n -= 1;
          if (top) handle.exec('COMMIT'); else handle.exec(`RELEASE sp_${depth.n}`);
          return out;
        } catch (e) {
          depth.n -= 1;
          try {
            if (top) handle.exec('ROLLBACK');
            else { handle.exec(`ROLLBACK TO sp_${depth.n}`); handle.exec(`RELEASE sp_${depth.n}`); }
          } catch { /* 保持原始异常 */ }
          throw e;
        }
      };
    },
    close: () => handle.close(),
  };
}

// ---- better-sqlite3 适配（原生即目标接口，直接透传） ----
function wrapBetter(Module, file) {
  const handle = new Module(file);
  handle.pragma('journal_mode = WAL');
  handle.pragma('busy_timeout = 5000');
  handle.pragma('foreign_keys = ON');
  return Object.assign(handle, { driver: 'better-sqlite3', _raw: handle });
}

function open(file, preferred = 'auto') {
  const nodeMod = preferred === 'better-sqlite3' ? null : tryNodeSqlite();
  if (nodeMod) {
    try { return wrapNodeSqlite(nodeMod, file); } catch (e) {
      if (preferred === 'node') throw e;
    }
  }
  const Better = tryBetterSqlite();
  if (Better) return wrapBetter(Better, file);
  if (nodeMod) return wrapNodeSqlite(nodeMod, file);
  throw Object.assign(new Error('无可用 SQLite 驱动：需要 Node ≥ 22.5（内置 node:sqlite）或 better-sqlite3'), { code: 'NO_SQLITE_DRIVER' });
}

function describe() {
  return { nodeSqlite: Boolean(tryNodeSqlite()), betterSqlite3: Boolean(tryBetterSqlite()), node: process.versions.node };
}

module.exports = { open, describe };

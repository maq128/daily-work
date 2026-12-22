#!/usr/bin/env node
'use strict';
// npm run doctor：起服务前的自检（README Step 6 承诺项）
const fs = require('fs');
const path = require('path');
const { cfg, LOOPBACK, todayLocal } = require('./config');
const dbm = require('./db');
const collector = require('./collector');

const lines = [];
const push = (name, ok, detail) => lines.push(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`);

try {
  dbm.migrate();
  const check = dbm.integrityCheck();
  push('SQLite 文件与迁移', check.ok, `${cfg.dbFile} / integrity=${check.ok ? 'ok' : 'fail'} fk=${check.fkViolations}`);
  const fk = Number(dbm.db().pragma('foreign_keys', { simple: true }));
  push('PRAGMA foreign_keys=ON（§9.4 纪律）', fk === 1, String(fk));
  const wal = String(dbm.db().pragma('journal_mode', { simple: true }));
  push('WAL 模式', /wal/i.test(wal), wal);
} catch (e) {
  push('SQLite 初始化', false, e.code || e.message);
}

push('USER_TZ 可用', Boolean(cfg.userTz), `${cfg.userTz} → today=${todayLocal()}`);
push('监听地址符合 §11.5', LOOPBACK || cfg.authMode === 'session', `host=${cfg.host} authMode=${cfg.authMode}`);
push('DWQ_PROFILE 配置', Boolean(cfg.profile), cfg.profile || '(空：dws 将使用默认账号，多账号时不可接受)');

const probe = collector.probe();
const si = collector.spawnInfo();
push('dws 调用方式', true, `bin=${si.bin} mode=${si.mode || 'unresolved'} win32=${si.win32}`);
push('dws 可执行', probe.dwsFound, probe.dwsFound ? `v${String(probe.version || '').replace(/^v/, '')}（经 ${probe.via || 'direct'} 调用）`
  : `取版本失败 code=${probe.versionRaw}；请确认 DWQ_DWS_BIN（可指向底层 .exe 以绕开 shell）`);
push('dws doctor 通过', probe.doctorOk, probe.doctorCounts
  ? `${probe.doctorCounts.pass} pass / ${probe.doctorCounts.warn} warn / ${probe.doctorCounts.fail} fail`
  : `退出码 ${probe.doctorExit}`);
push('dws 已登录', probe.authenticated, probe.tokenValid ? 'token 有效' : 'token 需刷新');
if (probe.profiles.length) {
  push('DWQ_PROFILE 与本机 profile 匹配', !cfg.profile || probe.profiles.some((p) => p.profile === cfg.profile),
    probe.profiles.map((p) => `${p.corpName || p.profile}${p.isOrgCurrent ? '*' : ''}`).join(', '));
} else {
  push('本机 profile 列表', false, 'profiles 为空，请先 dws auth login');
}

const read = collector.run(['chat', '+flag-list', '--page-size', '1']);
push('未标签收藏读取（采集链路）', read.ok, read.ok ? 'ok' : `code=${read.code}`);

// 真实写入探针：往媒体目录写一个临时文件再删除（旧实现在这里 readFileSync(目录) 触发 EISDIR）
const mediaProbe = path.join(cfg.mediaDir, `.dwq-write-probe-${process.pid}.tmp`);
let mediaWritable = false;
let mediaError = null;
try {
  fs.mkdirSync(cfg.mediaDir, { recursive: true });
  fs.writeFileSync(mediaProbe, 'ok');
  mediaWritable = fs.readFileSync(mediaProbe, 'utf8') === 'ok';
  fs.rmSync(mediaProbe, { force: true });
} catch (e) {
  mediaError = e.code || e.message;
  try { fs.rmSync(mediaProbe, { force: true }); } catch {}
}
push('媒体目录可写', mediaWritable, mediaError ? `code=${mediaError}` : cfg.mediaDir);

const fails = lines.filter((l) => l.startsWith('FAIL'));
process.stdout.write(lines.join('\n') + '\n');
process.stdout.write(`\n${lines.length - fails.length} pass / ${fails.length} fail\n`);
if (fails.length) {
  process.stdout.write('提示：读采集失败可切推送式（DWQ_COLLECTOR=push，见 README §推送模式）。\n');
}
dbm.close();
process.exit(fails.length ? 1 : 0);

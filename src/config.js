'use strict';
// 配置：全部来自环境变量 / .env，禁止出现绝对路径与 127.0.0.1 字面量（§12.4.4-1）
const fs = require('fs');
const path = require('path');

function loadDotEnv(file) {
  if (!fs.existsSync(file)) return;
  for (const rawLine of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq < 1) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (process.env[key] === undefined) process.env[key] = val;
  }
}

if (process.env.DWQ_CONFIG_FILE) loadDotEnv(path.resolve(process.env.DWQ_CONFIG_FILE));
loadDotEnv(path.join(__dirname, '..', '.env'));

const HOST = (process.env.HOST || '127.0.0.1').trim().toLowerCase().replace(/^\[(.*)\]$/, '$1');
const LOOPBACK = HOST === '127.0.0.1' || HOST === 'localhost' || HOST === '::1';

// 当前版本没有真正的登录会话与 HTTPS，只允许回环监听，避免一个环境变量误开公网暴露。
if (!LOOPBACK) {
  throw new Error('SECURITY_REFUSAL: 当前版本仅允许监听回环地址 127.0.0.1 / localhost / ::1');
}

const ROOT = path.resolve(__dirname, '..');
const DATA_DIR = path.resolve(ROOT, process.env.DATA_DIR || 'data');
const MEDIA_DIR = path.resolve(DATA_DIR, process.env.MEDIA_DIR || 'media');
const MIGRATIONS_DIR = path.resolve(ROOT, 'migrations');
const timeoutSec = Number(process.env.DWQ_TIMEOUT || 45);

const cfg = {
  host: HOST,
  port: Number(process.env.PORT || 8787),
  root: ROOT,
  dataDir: DATA_DIR,
  mediaDir: MEDIA_DIR,
  dbFile: path.join(DATA_DIR, 'worklog.db'),
  migrationsDir: MIGRATIONS_DIR,
  userTz: process.env.USER_TZ || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
  profile: process.env.DWQ_PROFILE || '',           // corpId:userId，不硬编码（§12.4.1）
  collector: 'dws-cli',
  dwsBin: process.env.DWQ_DWS_BIN || 'dws',
  dwsTimeoutMs: Number.isFinite(timeoutSec) && timeoutSec > 0 ? timeoutSec * 1000 : 45000,
};

// §12.4.4-3：偏移量只由 Intl 派生，绝不用 getTimezoneOffset()（它随**进程**时区变化，迁到 TZ=UTC 的机器就错一天）
// 约定：utcOffsetMinutes() 返回**标准 UTC 偏移分钟数**，上海 = +480，纽约冬 = -300，纽约夏 = -240
// 双技术互校：A) longOffset 字符串（V8 直接给出，含 DST）；B) 该时区墙上时间部件 - 真实瞬间
// 两者不一致（>2 分钟）时抛错，绝不静默返回可疑值
function partsIn(tz, at, mode) {
  const dtf = new Intl.DateTimeFormat('en-US', mode === 'offset'
    ? { timeZone: tz, timeZoneName: 'longOffset' }
    : { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', second: '2-digit' });
  return dtf.formatToParts(at instanceof Date ? at : new Date(at));
}

function offsetFromLongOffset(tz, at) {
  const p = partsIn(tz, at, 'offset').find((x) => x.type === 'timeZoneName');
  const raw = p ? String(p.value) : '';
  if (/^UTC$/i.test(raw.trim())) return 0;
  const m = raw.match(/^(?:UTC)?([+-])(\d{2})(?::?(\d{2}))?$/);
  if (!m) return null;
  return (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3] || 0));
}

// 单次成型：读该瞬间在 tz 的墙上时间部件，Date.UTC(部件) 与真实瞬间之差即 UTC 偏移。
// 不需要迭代/归一化 —— Intl 已经告诉我们"这个时刻在该时区是几点"，跨月跨年由部件本身表达。
function offsetFromParts(tz, at) {
  const t = at instanceof Date ? at : new Date(at);
  const p = partsIn(tz, t, 'local');
  const g = (type) => Number((p.find((x) => x.type === type) || {}).value);
  const hour = g('hour') === 24 ? 0 : g('hour');            // hourCycle 边界表示
  const wallAsUtc = Date.UTC(g('year'), g('month') - 1, g('day'), hour, g('minute'), g('second'));
  return Math.round((wallAsUtc - Math.round(t.getTime() / 1000) * 1000) / 60000);
}

function utcOffsetMinutes(at, tz = cfg.userTz) {
  const d = at instanceof Date ? at : new Date(at);
  if (!Number.isFinite(d.getTime())) throw new RangeError('utcOffsetMinutes: 无效时间 ' + String(at));
  const a = offsetFromParts(tz, d);
  if (Math.abs(a) > 900) throw new RangeError(`TZ 偏移越界 ${a} 分钟（tz=${tz}）`);
  const b = offsetFromLongOffset(tz, d);
  if (b !== null && b !== undefined) {
    const diff = Math.abs(a - b);
    if (Math.min(diff, 1440 - diff) > 2) {
      throw new Error(`TZ 偏移不可信：双技术差 ${diff} 分钟（tz=${tz}，A=${a} B=${b}）→ 拒绝写库`);
    }
  }
  return a;
}

// dws 给的是无标记的墙上时间（'2026-12-21 17:26:51'）→ 补成带偏移的 ISO，消除"裸串 + 进程时区"漂移
// 注意：DST 跳表时刻（本地时间不存在或有二义）取较早解释，属已知且罕见的边界
function wallToIso(value, tz = cfg.userTz) {
  const m = String(value || '').trim().match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/);
  if (!m) return null;
  const wall = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0));
  let off = utcOffsetMinutes(new Date(wall), tz);
  let inst = wall - off * 60000;
  const off2 = utcOffsetMinutes(new Date(inst), tz);        // 复核：偏移可能因 DST 与本guess不同
  if (off2 !== off) { off = off2; inst = wall - off * 60000; }
  const sign = off >= 0 ? '+' : '-';
  const abs = Math.abs(off);
  // 带偏移的 ISO：左侧必须是**墙上时间**（原样），右侧是该时区偏移。
  // 若拿 toISOString()（UTC）再贴本地偏移标签，等于把偏移减两遍
  const pad = (n, w = 2) => String(n).padStart(w, '0');
  const wallPart = `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6] || '00'}`;
  return `${wallPart}${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
}

// §12.4.4-3：日期归属一律由服务端按 USER_TZ 计算，禁止依赖库的 localtime
function localDateStr(date) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: cfg.userTz, year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(date instanceof Date ? date : new Date(date));
  const get = (t) => (parts.find((p) => p.type === t) || {}).value;
  return `${get('year')}-${get('month')}-${get('day')}`;
}

function nowDate() { return new Date(); }
function nowIso() { return new Date().toISOString(); }
function todayLocal() { return localDateStr(new Date()); }

module.exports = { cfg, localDateStr, todayLocal, nowIso, nowDate, LOOPBACK, utcOffsetMinutes, wallToIso };

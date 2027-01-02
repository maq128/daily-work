'use strict';
// 采集执行体（§12.4.1 路径 1）：只 exec dws，应用自身零凭据（§11.5）
// 错误只回传类别码，不回显原始 stderr —— 避免出现带 token 的内容
const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { cfg, localDateStr, wallToIso } = require('../../config');
const { persistMediaList, dedupeMediaList } = require('../../media');

const PAGE_SIZE_MAX = 30;   // §10.2
const MGET_MAX = 50;        // §10.2

// 命令解析与 spawn 计划见 ./binres（0.2.6：不再靠 stderr 文案猜"命令不存在"，
// 中文 Windows 的 OEM 码页输出会让 utf8 解码变成乱码，正则形同虚设）
const { resolveBin, resolveSpawnPlan, buildShellCommand, argsShellSafe } = require('../../binres');

// shell 结果仍带文本线索时的次级分类（主判定已靠 resolveBin 前置完成）
const NOT_FOUND_HINT = /不是内部或外部命令|not recognized as an internal or external command|command not found|系统找不到指定的文件|cannot find the (file|path)/i;
function classifyShellFailure(status, text) {
  if (status === 9009 || status === 127) return 'DWS_NOT_FOUND';
  if (NOT_FOUND_HINT.test(String(text || ''))) return 'DWS_NOT_FOUND';
  if (!String(text || '').trim()) return 'DWS_EMPTY_OUTPUT';
  return 'DWS_BAD_OUTPUT';
}

let lastResolved = null;
let spawnMode = null;   // 记住成功的调用方式；resetSpawnMode() 可清（0.2.6 曾被整段替换误删）

function winHint(code) {
  if (process.platform !== 'win32') return null;
  const where = `当前 DWQ_DWS_BIN=${cfg.dwsBin}`;
  if (code === 'DWS_NOT_FOUND') {
    return `${where} 在 PATH 中未解析到可执行文件。请执行 \`where dws\` 确认，或把 DWQ_DWS_BIN 设为绝对路径`
      + (lastResolved && lastResolved.path ? `（已试 ${lastResolved.path}）` : '');
  }
  if (code === 'DWS_SHELL_FAILED') {
    return `${where} 解析为批处理，但 shell 调用失败。建议用 \`type "${cfg.dwsBin}"\` 找到它调用的 .exe，并把 DWQ_DWS_BIN 指向该 .exe（可绕开 shell）`;
  }
  return null;
}

function spawnPlanned(argv, plan, opts) {
  let res = null; let last = null;
  for (const way of plan) {
    if (way === 'shell') res = spawnSync(buildShellCommand(lastResolved.path || cfg.dwsBin, argv), { ...opts, shell: true });
    else res = spawnSync(lastResolved.path || cfg.dwsBin, argv, opts);
    last = way;
    if (!res.error) { spawnMode = way; break; }
    if (!['ENOENT', 'EINVAL', 'EPERM'].includes(res.error.code)) break;
  }
  return { res, last };
}

function spawnPlannedAsync(argv, plan, { timeoutMs = 45000, maxBuffer = 32 * 1024 * 1024, cwd = undefined } = {}) {
  return new Promise((resolve) => {
    let index = 0;
    const next = () => {
      const way = plan[index++];
      let child;
      try {
        const opts = { windowsHide: true, ...(cwd ? { cwd } : {}) };
        child = way === 'shell'
          ? spawn(buildShellCommand(lastResolved.path || cfg.dwsBin, argv), { ...opts, shell: true })
          : spawn(lastResolved.path || cfg.dwsBin, argv, opts);
      } catch (error) {
        if (['ENOENT', 'EINVAL', 'EPERM'].includes(error.code) && index < plan.length) return next();
        return resolve({ res: { error, status: null, stdout: '', stderr: '' }, last: way });
      }
      let stdout = '';
      let stderr = '';
      let settled = false;
      let timedOut = false;
      const finish = (res) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({ res, last: way });
      };
      const timer = setTimeout(() => {
        timedOut = true;
        try { child.kill(); } catch { /* 进程可能已退出 */ }
      }, timeoutMs);
      child.stdout.setEncoding('utf8');
      child.stderr.setEncoding('utf8');
      child.stdout.on('data', (chunk) => {
        stdout += chunk;
        if (Buffer.byteLength(stdout) > maxBuffer) {
          try { child.kill(); } catch { /* 保持原始错误 */ }
          finish({ error: Object.assign(new Error('output too large'), { code: 'EOVERFLOW' }), status: null, stdout: '', stderr: '' });
        }
      });
      child.stderr.on('data', (chunk) => {
        stderr += chunk;
        if (Buffer.byteLength(stderr) > maxBuffer) stderr = stderr.slice(-maxBuffer);
      });
      child.on('error', (error) => {
        if (['ENOENT', 'EINVAL', 'EPERM'].includes(error.code) && index < plan.length) {
          settled = true;
          clearTimeout(timer);
          return next();
        }
        finish({ error, status: null, stdout, stderr });
      });
      child.on('close', (status) => {
        if (timedOut) {
          return finish({ error: Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }), status, stdout, stderr });
        }
        finish({ status, stdout, stderr });
      });
    };
    next();
  });
}

// 先解析命令，再决定计划：解析不到就绝不 spawn，避免把"不存在"误报成"输出异常"
function planFor(argv) {
  lastResolved = resolveBin({ bin: cfg.dwsBin });
  if (!lastResolved.found) return { plan: null, code: 'DWS_NOT_FOUND' };
  const plan = resolveSpawnPlan({ resolved: lastResolved, argv, mode: spawnMode });
  if (plan.length === 1 && plan[0].startsWith('guard:')) return { plan: null, code: 'DWS_ARG_UNSAFE' };
  if (!plan.length) return { plan: null, code: 'DWS_NOT_FOUND' };
  return { plan, kind: lastResolved.kind };
}

function baseArgs() {
  const args = [];
  if (cfg.profile) args.push('--profile', cfg.profile); // 不硬编码，来自 .env（§12.4.1）
  return args;
}

function interpretRun(res, last) {
  if (res && res.error) {
    const code = res.error.code === 'ETIMEDOUT' ? 'DWS_TIMEOUT'
      : last === 'shell' ? 'DWS_SHELL_FAILED' : 'DWS_NOT_FOUND';
    return { ok: false, code, hint: winHint(code) };
  }
  const stdout = (res.stdout || '').trim();
  let payload = null;
  if (stdout) {
    const start = stdout.indexOf('{');
    if (start >= 0) {
      try { payload = JSON.parse(stdout.slice(start)); } catch { payload = null; }
    }
  }
  if (!payload) {
    const code = last === 'shell' || res.status !== 0
      ? classifyShellFailure(res.status, `${res.stdout || ''}\n${res.stderr || ''}`)
      : 'DWS_EMPTY_OUTPUT';
    return { ok: false, code, hint: code === 'DWS_NOT_FOUND' ? winHint(code) : null };
  }
  if (payload.success === false || payload.ok === false) {
    return { ok: false, code: String(payload.errorCode || payload.code || 'DWS_CALL_FAILED'), retryable: Boolean(payload.retryable) };
  }
  return { ok: true, data: payload, via: last };
}

function run(subArgs, { timeoutMs = cfg.dwsTimeoutMs || 45000 } = {}) {
  const argv = [...subArgs, ...baseArgs(), '--format', 'json'];
  const opts = { encoding: 'utf8', timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024, windowsHide: true };
  const staged = planFor(argv);
  if (!staged.plan) {
    return { ok: false, code: staged.code, hint: winHint(staged.code), binKind: staged.kind || (lastResolved && lastResolved.kind) || null };
  }
  const { res, last } = spawnPlanned(argv, staged.plan, opts);
  return interpretRun(res, last);
}

async function runAsync(subArgs, { timeoutMs = cfg.dwsTimeoutMs || 45000, cwd = undefined } = {}) {
  const argv = [...subArgs, ...baseArgs(), '--format', 'json'];
  const staged = planFor(argv);
  if (!staged.plan) {
    return { ok: false, code: staged.code, hint: winHint(staged.code), binKind: staged.kind || (lastResolved && lastResolved.kind) || null };
  }
  const { res, last } = await spawnPlannedAsync(argv, staged.plan, { timeoutMs, maxBuffer: 32 * 1024 * 1024, cwd });
  return interpretRun(res, last);
}

// 文本型子命令：--version 与 doctor 输出的是给人看的文本，用 JSON 解析器会把成功判成失败（0.2.4 修）
function runText(subArgs, { timeoutMs = 30000 } = {}) {
  const argv = [...subArgs, ...baseArgs()];
  const opts = { encoding: 'utf8', timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024, windowsHide: true };
  const staged = planFor(argv);
  if (!staged.plan) {
    return { ok: false, code: staged.code, text: '', hint: winHint(staged.code), binKind: staged.kind || null };
  }
  const { res, last } = spawnPlanned(argv, staged.plan, opts);
  if (res && res.error) {
    return { ok: false, code: res.error.code === 'ETIMEDOUT' ? 'DWS_TIMEOUT' : 'DWS_NOT_FOUND', text: '', hint: winHint('DWS_NOT_FOUND') };
  }
  const out = `${res.stdout || ''}\n${res.stderr || ''}`;
  if (res.status !== 0 && !out.trim()) {
    return { ok: false, code: 'DWS_NOT_FOUND', status: res.status, text: '', via: last, hint: winHint('DWS_NOT_FOUND') };
  }
  return { ok: res.status === 0, status: res.status, text: out.trim(), via: last };
}

// 从 `dws version` 文本里取版本号；从 doctor 文本里取 pass/warn/fail
function parseVersion(text) {
  const m = String(text || '').match(/dws version\s+(v[0-9][0-9A-Za-z.\-]*)/);
  return m ? m[1] : null;
}
function parseDoctorCounts(text) {
  const m = String(text || '').match(/(\d+)\s+pass[^\d]*?(\d+)\s+warn[^\d]*?(\d+)\s+fail/i);
  return m ? { pass: +m[1], warn: +m[2], fail: +m[3] } : null;
}

function unwrap(p) {
  if (!p) return {};
  const inner = p.result !== undefined ? p.result : (p.data !== undefined ? p.data : p);
  return inner || {};
}

// dws 返回的是无时区标记的墙上时间（真机实测 '2026-12-21 17:26:51' / '2026-12-21T17:26:51'）。
// 原样入库会让读取方按各自进程时区解释 → 归属日期可漂移一天。故统一补成带偏移的 ISO。
function toTime(v) {
  if (!v) return null;
  if (typeof v === 'number') return new Date(v).toISOString();
  const raw = String(v).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw + 'T00:00:00';
  if (/(Z|[+-]\d{2}:?\d{2})$/.test(raw)) return raw.replace(' ', 'T');      // 已带标记，原样保留
  if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2})?$/.test(raw)) return wallToIso(raw) || raw.replace(' ', 'T');
  return raw;
}

function mapMessage(raw, downloads = new Map()) {
  const m = raw.message || raw;
  const messageId = raw.openMessageId || m.messageId || null;
  const media = (m.resourceRefs || []).map((r) => {
    const mediaId = (r.resourceId || r.resourceRef) || null;
    const downloaded = mediaId ? (downloads.get(`${messageId}:${mediaId}`) || downloads.get(mediaId)) : null;
    return {
      mediaId,
      type: r.type || (r.resourceIdType || 'mediaId'),
      ...(downloaded ? { localPath: downloaded.localPath } : {}),
    };
  }).filter((x) => x.mediaId);
  return {
    openMessageId: raw.openMessageId || m.messageId || null,
    openConversationId: raw.openConversationId || m.conversationId || null,
    senderName: m.sender || m.senderName || null,
    senderId: m.senderId ? String(m.senderId) : null,
    msgTime: toTime(m.createTime || m.createAt || raw.msgTime),
    msgType: m.msgtype || raw.msgtype || 'text',
    text: m.text || m.content || null,
    media,
    groupTitle: raw.groupTitle || m.conversationTitle || m.title || null,
  };
}

function parseFavorites(payload) {
  const r = unwrap(payload);
  const items = Array.isArray(r.items) ? r.items : [];
  return {
    entries: items.map((it) => ({
      ...mapMessage(it),
      tagCode: it.tagCode || null,
    })),
    paging: {
      count: r.count, complete: r.complete, hasMore: r.hasMore,
      stopReason: r.stopReason || null, partial: Boolean(r.partial),
      failures: Array.isArray(r.failures) ? r.failures : [],
    },
  };
}

function parseDownloadLedger(payload) {
  const r = unwrap(payload);
  const ledger = r.resourceDownloads || payload.resourceDownloads || {};
  const map = new Map();
  for (const d of Array.isArray(ledger.downloads) ? ledger.downloads : []) {
    const failed = d.ok === false || d.success === false || d.status === 'failed' || d.status === 'error';
    const id = d.resourceId || d.mediaId || d.fileId || d.target || d.id || null;
    const localPath = d.localPath || d.path || d.outputPath || null;
    if (failed || !id || !localPath) continue;
    const item = { localPath };
    if (d.messageId || d.openMessageId) map.set(`${d.messageId || d.openMessageId}:${id}`, item);
    map.set(id, item);
  }
  return {
    downloads: map,
    ok: ledger.ok !== false && Number(ledger.failedCount || 0) === 0 && !ledger.partial,
    failedCount: Number(ledger.failedCount || 0),
  };
}

function parseMgetEnvelope(payload) {
  const r = unwrap(payload);
  const items = Array.isArray(r.messages) ? r.messages : (Array.isArray(r.items) ? r.items : []);
  const ledger = parseDownloadLedger(payload);
  const invalidIds = new Set(Array.isArray(r.notFoundMessageIds) ? r.notFoundMessageIds : []);
  for (const failure of Array.isArray(r.failures) ? r.failures : []) {
    if (failure && failure.messageId && ['not_returned', 'not_found', 'withdrawn'].includes(failure.reason)) {
      invalidIds.add(failure.messageId);
    }
  }
  return {
    messages: items.map((m) => mapMessage(m, ledger.downloads)),
    invalidIds: Array.from(invalidIds),
    downloadLedger: ledger,
  };
}

function parseMget(payload) {
  return parseMgetEnvelope(payload).messages;
}

function chunk(list, size) {
  const out = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let cursor = 0;
  const worker = async () => {
    while (cursor < items.length) {
      const index = cursor++;
      out[index] = await fn(items[index], index);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

async function fetchInbox({ at = new Date() } = {}) {
  const lists = [];
  const res = await runAsync(['chat', '+flag-list', '--page-size', String(PAGE_SIZE_MAX), '--page-all', '--page-limit', '20']);
  if (!res.ok) return { ok: false, code: res.code };
  const { entries, paging } = parseFavorites(res.data);
  lists.push(...entries.filter((e) => e && (e.tagCode === null || e.tagCode === 'assetCateTagUntagged' || !e.tagCode)));

  const ids = lists.map((e) => e.openMessageId).filter(Boolean);
  const messages = [];
  const invalidMessageIds = [];
  const enrichFailures = [];
  const groups = chunk(ids, MGET_MAX);
  const batchId = `${Date.now()}-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
  const outputRel = path.join('.dws-downloads', batchId);
  const stagedRoot = path.resolve(cfg.dataDir, outputRel);
  fs.mkdirSync(stagedRoot, { recursive: true });
  try {
    const enriched = await mapLimit(groups, 4, (group) => runAsync([
      'chat', '+messages-mget', '--msg-ids', group.join(','),
      '--download-resources', '--output-dir', outputRel.replace(/\\/g, '/'),
      '--no-reactions', '--no-threads',
    ], { cwd: cfg.dataDir }));
    for (let i = 0; i < groups.length; i += 1) {
      const r = enriched[i];
      if (!r.ok) { enrichFailures.push({ stage: 'messages-mget', code: r.code, count: groups[i].length }); continue; }
      const meta = parseMgetEnvelope(r.data);
      messages.push(...meta.messages);
      invalidMessageIds.push(...meta.invalidIds);
      if (!meta.downloadLedger.ok) {
        enrichFailures.push({ stage: 'media-download', code: 'DWS_MEDIA_PARTIAL', count: meta.downloadLedger.failedCount || groups[i].length });
      }
    }
    for (const m of messages) {
      const persisted = persistMediaList(m.media || [], { dataDir: cfg.dataDir, mediaDir: cfg.mediaDir, stagedRoot });
      m.media = dedupeMediaList(persisted.items, m.text || '');
      enrichFailures.push(...persisted.failures);
    }
  } finally {
    try { fs.rmSync(stagedRoot, { recursive: true, force: true }); } catch { /* 临时下载目录清理失败不影响已落盘快照 */ }
    try { fs.rmdirSync(path.dirname(stagedRoot)); } catch { /* 目录非空或已删除 */ }
  }
  const byId = new Map(messages.map((m) => [m.openMessageId, m]));
  const favorites = lists.map((e) => ({
    openMessageId: e.openMessageId,
    openConversationId: e.openConversationId,
    senderName: (byId.get(e.openMessageId) || {}).senderName || e.senderName,
    groupTitle: (byId.get(e.openMessageId) || {}).groupTitle || e.groupTitle,
    createTime: (byId.get(e.openMessageId) || {}).msgTime || e.msgTime,
    text: (byId.get(e.openMessageId) || {}).text || e.text,
    msgType: (byId.get(e.openMessageId) || {}).msgType || e.msgType,
    tagCode: e.tagCode,
  }));

  const conversations = [];
  const seenConv = new Set();
  const conversationEntries = [];
  for (const e of lists) {
    if (!e.openConversationId || seenConv.has(e.openConversationId)) continue;
    seenConv.add(e.openConversationId);
    conversationEntries.push(e);
  }
  const infos = await mapLimit(conversationEntries, 4, (e) => runAsync(['chat', '+conversation-info', '--group', e.openConversationId]));
  for (let i = 0; i < conversationEntries.length; i += 1) {
    const e = conversationEntries[i];
    const r = infos[i];
    if (!r.ok) { enrichFailures.push({ stage: 'conversation-info', code: r.code, count: 1 }); continue; }
    const info = unwrap(r.data).conversationInfo || {};
    conversations.push({
      openConversationId: e.openConversationId,
      title: info.title || null,
      corpId: info.corpId || null,
    });
  }

  return {
    ok: true,
    full: true,
    favorites,
    messages,
    invalidMessageIds: Array.from(new Set(invalidMessageIds)),
    conversations,
    paging: {
      ...paging,
      enrichFailures,
    },
    collectedAt: at.toISOString(),
    source: 'dws-cli',
    localDate: localDateStr(at),
  };
}

// 写探针 / FR-D11：批量写返回 im.batch-write.v1 台账，按 succeeded[].target 记账
async function cancelFavorite({ openMessageId, openConversationId } = {}) {
  if (!openMessageId) return { ok: false, code: 'MESSAGE_REQUIRED' };
  const args = ['chat', '+flag-cancel', '--message-id', openMessageId];
  if (openConversationId) args.push('--conversation-id', openConversationId);
  args.push('--yes');
  const res = await runAsync(args);
  if (!res.ok) return { ok: false, code: res.code };
  const d = res.data || {};
  const targets = (d.succeeded || []).map((s) => s.target);
  const failures = d.failures || [];
  const done = d.ok === true && Number(d.failedCount || 0) === 0 && targets.includes(openMessageId);
  if (done) return { ok: true, ledgerVersion: d.contractVersion || null, succeededCount: d.succeededCount };
  const first = failures[0] || {};
  return {
    ok: false,
    code: String(unwrap(first.result).errorCode || first.errorCode || unwrap(first.result).errorMsg || 'DWS_WRITE_NOT_CONFIRMED').slice(0, 60),
    retryable: Boolean(unwrap(first.result).retryable),
  };
}

// 供 doctor / 诊断使用：当前 spawn 方式与白名单判定
function spawnInfo() {
  const r = lastResolved || resolveBin({ bin: cfg.dwsBin });
  return {
    bin: cfg.dwsBin, resolved: r.path, binKind: r.kind, found: Boolean(r.found), mode: spawnMode, via: spawnMode,
    win32: process.platform === 'win32',
    shellAllowed: argsShellSafe(['+flag-list', '--page-size', '1']),
  };
}

// 供测试与运行时切换 DWQ_DWS_BIN 后重置已记住的调用方式（0.2.4 曾被误删）
function resetSpawnMode() { spawnMode = null; }

function probe() {
  const ver = runText(['--version']);
  const doc = runText(['doctor']);
  const s = run(['auth', 'status']);
  const p = run(['profile', 'list']);
  const st = s.ok ? unwrap(s.data) : {};
  const profiles = p.ok ? (unwrap(p.data).profiles || []) : [];
  const doctorCounts = parseDoctorCounts(doc.text);
  return {
    dwsFound: ver.ok && Boolean(parseVersion(ver.text)),
    version: parseVersion(ver.text),
    versionRaw: ver.ok ? null : (ver.code || 'DWS_NO_OUTPUT'),
    doctorOk: doc.ok && Boolean(doctorCounts) && doctorCounts.fail === 0,
    doctorCounts,
    doctorExit: typeof doc.status === 'number' ? doc.status : null,
    authenticated: Boolean(st.authenticated),
    tokenValid: Boolean(st.token_valid),
    profiles: profiles.map((x) => ({ profile: x.profile, corpName: x.corpName, userName: x.userName, isOrgCurrent: x.isOrgCurrent })),
    profileConfigured: Boolean(cfg.profile),
    via: ver.via || doc.via || spawnMode || null,
  };
}

module.exports = { fetchInbox, cancelFavorite, probe, run, runAsync, runText, parseVersion, parseDoctorCounts, classifyShellFailure, spawnInfo,
  resolveBin: (bin) => resolveBin({ bin }), resolveSpawnPlan, argsShellSafe, resetSpawnMode, mapMessage, parseFavorites, parseMget,
  parseMgetEnvelope, parseDownloadLedger, toTime, chunk };

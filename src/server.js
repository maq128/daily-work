'use strict';
// HTTP 服务：业务 API + 采集调度 + /go 进群链接端点（§10.1、§11.2）
const express = require('express');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { cfg, LOOPBACK, todayLocal } = require('./config');
const dbm = require('./db');
const { db } = dbm;
const sm = require('./state-machine');
const inbox = require('./inbox');
const collector = require('./collector');
const tags = require('./tags');
const sync = require('./sync');
const { resolveMedia } = require('./media');

const ERROR_HINTS = {
  DWS_NOT_FOUND: '本机未找到 dws（不在 PATH）。请按 README 安装，或设置 DWQ_DWS_BIN 指向可执行文件。',
  DWS_BAD_OUTPUT: 'dws 输出无法解析，请执行 dws doctor 检查。',
  DWS_TIMEOUT: 'dws 调用超时，可重试。',
  NO_WORKDAY: '今天还没开工，先点「开工」再排入任务（FR-B5）。',
  REFRESH_IN_PROGRESS: '已有一次刷新正在进行，请稍后重试。',
};

const err = (res, e) => {
  const parseError = e && (e.status === 400 || e.statusCode === 400) && e.type === 'entity.parse.failed';
  const internal = !parseError && !e.http && (!e.code || /^(?:SQLITE|ERR_)/.test(e.code));
  const status = e.http || e.status || e.statusCode || (internal ? 500 : 400);
  const code = internal ? 'INTERNAL' : (e.code || 'BAD_REQUEST');
  const hint = internal ? '服务内部错误，请查看本机日志。' : (parseError ? '请求体不是合法 JSON' : (ERROR_HINTS[e.code] || e.message || null));
  if (internal) process.stderr.write(`daily-work internal error: ${e.code || e.name || 'ERROR'}\n`);
  return res.status(status).json({ error: code, hint });
};
const badRequest = (code, message) => Object.assign(new Error(message || code), { code, http: 400 });
const wrap = (fn) => (req, res) => { try { return fn(req, res); } catch (e) { return err(res, e); } };
const wrapAsync = (fn) => (req, res) => Promise.resolve(fn(req, res)).catch((e) => err(res, e));
const nowIso = () => new Date().toISOString();
const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const app = express();
app.disable('x-powered-by');
const WEB_DIST = path.resolve(__dirname, '..', 'web', 'dist');

function loopbackHost(hostHeader) {
  let host = String(hostHeader || '').trim().toLowerCase();
  if (host.startsWith('[')) {
    const end = host.indexOf(']');
    host = end > 0 ? host.slice(1, end) : '';
  } else {
    host = host.split(':')[0];
  }
  return host === '127.0.0.1' || host === 'localhost' || host === '::1';
}

// 仅本机使用：Host 必须指向回环地址；跨站写请求和 drive-by /go 直接拒绝。
app.use((req, res, next) => {
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('Referrer-Policy', 'no-referrer');
  if (!loopbackHost(req.headers.host)) return res.status(403).json({ error: 'HOST_NOT_ALLOWED' });
  const site = req.get('sec-fetch-site');
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
    if (req.get('x-dwq-request') !== '1') return res.status(403).json({ error: 'CSRF_REQUIRED' });
    const origin = req.get('origin');
    if (origin) {
      let parsed;
      try { parsed = new URL(origin); } catch { return res.status(403).json({ error: 'ORIGIN_NOT_ALLOWED' }); }
      if (!['http:', 'https:'].includes(parsed.protocol) || !loopbackHost(parsed.host)) {
        return res.status(403).json({ error: 'ORIGIN_NOT_ALLOWED' });
      }
    }
    if (site === 'cross-site') return res.status(403).json({ error: 'CROSS_SITE_REQUEST' });
  }
  if (req.path.startsWith('/go/') && site && !['same-origin', 'none'].includes(site)) {
    return res.status(403).json({ error: 'CROSS_SITE_REQUEST' });
  }
  return next();
});
app.use(express.json({ limit: '8mb' }));

app.get('/healthz', (req, res) => res.json({
  ok: true, tz: cfg.userTz, collector: cfg.collector,
  profile: cfg.profile ? 'configured' : 'unset', loopback: LOOPBACK,
  runtime: { node: process.versions.node, driver: dbm.db().driver },
}));

// ---------- 面板 ----------
app.get('/api/board', wrap((req, res) => {
  const b = sm.board({ today: todayLocal() });
  const queue = inbox.queue({ limit: 50 });
  res.json({ ...b, queue, queueCount: inbox.queueCount() });
}));

app.get('/api/tasks', wrap((req, res) => {
  const rawTagIds = req.query.tagId;
  res.json(sm.listTasksView({
    status: req.query.status ? String(req.query.status) : null,
    q: req.query.q ? String(req.query.q) : '',
    sort: req.query.sort === 'created' ? 'created' : 'updated',
    tagIds: Array.isArray(rawTagIds) ? rawTagIds.map(String) : (rawTagIds ? [String(rawTagIds)] : []),
  }));
}));

app.get('/api/tags', wrap((req, res) => res.json({ items: tags.listTags() })));

app.get('/api/tasks/:id', wrap((req, res) => res.json(sm.detail(req.params.id))));

app.get('/api/sync/export', wrap((req, res) => {
  const out = sync.exportPackage({ at: new Date() });
  const stamp = out.manifest.exportedAt.replace(/[-:]/g, '').slice(0, 13);
  res.set({
    'Content-Type': 'application/zip',
    'Content-Disposition': `attachment; filename="daily-work-${stamp}.dw"`,
    'Content-Length': String(out.buffer.length),
    'Cache-Control': 'no-store',
  });
  return res.send(out.buffer);
}));

const dwBody = express.raw({ type: 'application/octet-stream', limit: '256mb' });
const requireDwBody = (req) => {
  if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
    throw Object.assign(new Error('请上传 .dw 文件'), { code: 'DW_REQUIRED', http: 400 });
  }
  return req.body;
};

app.post('/api/sync/import/inspect', dwBody, wrap((req, res) => (
  res.json(sync.inspectPackage(requireDwBody(req)))
)));

app.post('/api/sync/import/apply', dwBody, wrap((req, res) => (
  res.json(sync.applyImportPackage(requireDwBody(req), {
    allowOverwrite: req.query.overwrite === '1',
  }))
)));

app.get('/api/workdays', wrap((req, res) => res.json({ items: sm.listWorkdays() })));

app.get('/api/media/:key', wrap((req, res) => {
  const file = resolveMedia(cfg.mediaDir, req.params.key);
  if (!file) throw Object.assign(new Error('媒体文件不存在'), { code: 'MEDIA_NOT_FOUND', http: 404 });
  res.set('Cache-Control', 'private, max-age=3600');
  return res.sendFile(file);
}));

app.get('/api/queue', wrap((req, res) => {
  const parsedLimit = Number.parseInt(req.query.limit, 10);
  const parsedOffset = Number.parseInt(req.query.offset, 10);
  const limit = Number.isFinite(parsedLimit) ? Math.min(Math.max(parsedLimit, 1), 200) : 50;
  const offset = Number.isFinite(parsedOffset) ? Math.max(parsedOffset, 0) : 0;
  res.json({ items: inbox.queue({ limit, offset }), total: inbox.queueCount(), limit, offset });
}));

// ---------- 任务写操作 ----------
app.post('/api/tasks', wrapAsync(async (req, res) => {
  const { openMessageId, title, note, enterToday = false, keepFavorite = false } = req.body || {};
  if (!openMessageId && !(title && String(title).trim())) {
    throw badRequest('BAD_REQUEST', '需要 openMessageId 或 title 之一');
  }
  if (!openMessageId) {
    const out = dbm.tx(() => {
      const task = sm.createTask({ title, note, source: 'manual' });
      if (enterToday) sm.enterWorkday(task.id, todayLocal());
      return { task: sm.byId(task.id), needsFavoriteCancel: false, detail: sm.detail(task.id) };
    });
    return res.json(out);
  }

  const out = inbox.convert({
    openMessageId, title, enterToday,
    keepFavorite: Boolean(keepFavorite),
  });
  const msg = out.detail.messages[0] || {};
  let favoriteCancel = { attempted: false };
  // FR-D11：未反选保留时立即取消收藏（确认点已前移到用户的归类动作，§11.3）
  if (out.needsFavoriteCancel) {
    const r = await collector.cancelFavorite({ openMessageId: msg.openMessageId, openConversationId: msg.openConversationId });
    if (r.ok) inbox.markFavoriteCleared(msg.openMessageId, true, new Date(), out.task.id);
    favoriteCancel = { attempted: true, ok: r.ok, code: r.code || null }; // FR-D18 失败不阻塞建任务
  }
  return res.json({ ...out, favoriteCancel, detail: sm.detail(out.task.id) });
}));

app.patch('/api/tasks/:id', wrap((req, res) => {
  const { title, status, note } = req.body || {};
  sm.updateTask(req.params.id, { title, status, note });
  return res.json(sm.detail(req.params.id));
}));

app.put('/api/tasks/:id/tags', wrap((req, res) => {
  tags.saveForTask(req.params.id, req.body && req.body.tags);
  return res.json(sm.detail(req.params.id));
}));

app.delete('/api/tasks/:id', wrap((req, res) => {
  const out = sm.deleteTask(req.params.id, req.body && req.body.confirmTitle);
  const deletedMediaKeys = [];
  const mediaCleanupFailures = [];
  for (const key of out.mediaKeys) {
    const file = resolveMedia(cfg.mediaDir, key);
    if (!file) continue;
    try {
      fs.unlinkSync(file);
      deletedMediaKeys.push(key);
    } catch (error) {
      mediaCleanupFailures.push({ key, code: error.code || 'MEDIA_DELETE_FAILED' });
    }
  }
  return res.json({
    taskId: out.taskId,
    deletedMessageIds: out.deletedMessageIds,
    deletedMediaKeys,
    mediaCleanupFailures,
  });
}));

app.post('/api/tasks/:id/enter', wrap((req, res) => {
  const workDate = req.body && req.body.workDate ? String(req.body.workDate) : todayLocal();
  if (!db().prepare('SELECT 1 AS x FROM workday WHERE work_date = ?').get(workDate)) {
    throw badRequest('NO_WORKDAY');
  }
  return res.json(sm.enterWorkday(req.params.id, workDate));
}));

app.post('/api/workday/open', wrap((req, res) => res.json(sm.openWorkday(todayLocal()))));
app.delete('/api/work-logs/:id', wrap((req, res) => res.json(sm.deleteWorkLog(req.params.id))));

// ---------- 收件箱 ----------
app.post('/api/queue/ignore', wrap((req, res) => res.json(inbox.ignore(String((req.body || {}).openMessageId || '')))));

let refreshInFlight = null;
app.post('/api/queue/refresh', wrapAsync(async (req, res) => {
  if (refreshInFlight) throw Object.assign(new Error('已有刷新正在进行'), { code: 'REFRESH_IN_PROGRESS', http: 409 });
  const job = (async () => {
    const fetched = await collector.fetchInbox();
    if (!fetched.ok) throw badRequest(fetched.code || 'COLLECT_FAILED');
    const ingest = inbox.ingestBundle({
      favorites: fetched.favorites, messages: fetched.messages, conversations: fetched.conversations,
      invalidMessageIds: fetched.invalidMessageIds || [],
      paging: fetched.paging, full: fetched.full, bundleId: `pull-${Date.now()}`,
    });
    return { ingest, queue: inbox.queue({ limit: 50 }), queueCount: inbox.queueCount(), hint: fetched.hint || null };
  })();
  refreshInFlight = job;
  try { return res.json(await job); } finally { if (refreshInFlight === job) refreshInFlight = null; }
}));

// ---------- 回跳 ----------
app.post('/api/tasks/:taskId/messages', wrapAsync(async (req, res) => {
  const body = req.body || {};
  const detail = inbox.addTaskMessage(req.params.taskId, body);
  let favoriteCancel = { attempted: false };
  if (body.cancelFavorite === true && body.messageId) {
    const attached = detail.messages.find((message) => (
      message.id === body.messageId || message.openMessageId === body.messageId
    ));
    const result = attached
      ? await collector.cancelFavorite({
        openMessageId: attached.openMessageId,
        openConversationId: attached.openConversationId,
      })
      : { ok: false, code: 'MESSAGE_NOT_FOUND' };
    if (result.ok && attached) {
      inbox.markFavoriteCleared(attached.openMessageId, true, new Date(), req.params.taskId);
    }
    favoriteCancel = { attempted: true, ok: result.ok, code: result.code || null };
  }
  return res.json({ detail: sm.detail(req.params.taskId), favoriteCancel });
}));

// 短时效入群链接，服务端换取、只在需要时生成（§11.2）
app.get('/go/:messageId', wrapAsync(async (req, res) => {
  const cm = db().prepare('SELECT * FROM chat_message WHERE open_message_id = ? OR id = ?')
    .get(req.params.messageId, req.params.messageId);
  if (!cm) throw badRequest('MESSAGE_NOT_FOUND');
  const audit = (outcome) => db().prepare(
    'INSERT INTO go_audit (id, at, message_id, actor, outcome) VALUES (?, ?, ?, ?, ?)'
  ).run(crypto.randomUUID(), nowIso(), cm.id, 'local', String(outcome).slice(0, 60));
  const r = await collector.runAsync(['chat', '+chat-invite-url', '--group', cm.open_conversation_id, '--expires-seconds', '120']);
  if (!r.ok) {
    audit(r.code || 'DWS_FAILED');
    return res.status(502).type('html').send(
      `<p>无法生成进群链接（${escapeHtml(r.code)}）。请改用：钉钉收藏面板点开，或复制定位词 <b>${escapeHtml(cm.jump_keyword || '')}</b> 后在群内搜索。</p>`
    );
  }
  const url = (r.data.result && r.data.result.inviteUrl) || (r.data.data && r.data.data.inviteUrl) || '';
  if (!/^https:\/\/qr\.dingtalk\.com\/action\/joingroup\?/.test(url)) {
    audit('DWS_BAD_OUTPUT');
    throw badRequest('DWS_BAD_OUTPUT');
  }
  audit('redirect');
  res.set('Referrer-Policy', 'no-referrer');
  res.set('Cache-Control', 'no-store');
  return res.redirect(302, url);
}));

// ---------- 偏好 ----------
app.get('/api/prefs', wrap((req, res) => {
  const rows = db().prepare('SELECT key, value FROM ui_preference').all();
  return res.json(Object.fromEntries(rows.map((r) => { try { return [r.key, JSON.parse(r.value)]; } catch { return [r.key, r.value]; } })));
}));

app.put('/api/prefs', wrap((req, res) => {
  const body = req.body || {};
  const stmt = db().prepare(
    `INSERT INTO ui_preference (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
  );
  for (const [k, v] of Object.entries(body)) stmt.run(String(k).slice(0, 40), JSON.stringify(v), nowIso());
  return res.json({ ok: true });
}));

app.get('/api/doctor', wrap((req, res) => {
  const runtime = collector.spawnInfo();
  return res.json({
  runtime: { found: runtime.found, binKind: runtime.binKind, mode: runtime.mode || null, win32: runtime.win32 },
  db: dbm.integrityCheck(), config: {
    collector: cfg.collector, tz: cfg.userTz, port: cfg.port, host: cfg.host, loopback: LOOPBACK,
  },
  });
}));

if (fs.existsSync(path.join(WEB_DIST, 'index.html'))) {
  app.use(express.static(WEB_DIST, { index: false }));
  app.use((req, res, next) => {
    if (req.method !== 'GET' || req.path.startsWith('/api/') || req.path.startsWith('/go/') || req.path === '/healthz') {
      return next();
    }
    res.set('Cache-Control', 'no-cache');
    return res.sendFile(path.join(WEB_DIST, 'index.html'));
  });
}

// 无凭据读取类端点统一 JSON 错误，不泄漏堆栈（§11.5）
app.use((e, req, res, next) => (e ? err(res, e) : next()));

function start({ port = cfg.port, installSignalHandlers = true } = {}) {
  dbm.migrate();
  const backfill = require('./backfill').runOnce();   // 裸串时间一次性回填（§12.4.4-3）
  const keywordBackfill = require('./backfill').runKeywordOnce();
  const enrollBackfill = require('./backfill').runEnrollOpenTasksOnce();
  const mediaBackfill = require('./backfill').runMediaDedupeOnce();
  const server = app.listen(port, cfg.host, () => {
    const actualPort = server.address() && typeof server.address() === 'object' ? server.address().port : port;
    const bf = backfill.skipped ? '' : `  msg_time 回填 ${backfill.changed}/${backfill.scanned} 行`;
    const kf = keywordBackfill.skipped ? '' : `  keyword 回填 ${keywordBackfill.changed}/${keywordBackfill.scanned} 行`;
    const ef = enrollBackfill.skipped ? '' : `  处理中任务补入今天 ${enrollBackfill.inserted}/${enrollBackfill.scanned} 行`;
    const mf = mediaBackfill.skipped ? '' : `  snapshot_media 去重 ${mediaBackfill.changed}/${mediaBackfill.scanned} 行`;
    process.stdout.write(`daily-work listening on http://${cfg.host}:${actualPort}  tz=${cfg.userTz}  collector=${cfg.collector}${bf}${kf}${ef}${mf}\n`);
  });
  const shutdown = () => server.close(() => { dbm.close(); process.exit(0); });
  if (installSignalHandlers) {
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
  }
  return server;
}

function close(server) {
  return new Promise((resolve) => {
    if (!server || !server.listening) {
      dbm.close();
      resolve();
      return;
    }
    server.close(() => {
      dbm.close();
      resolve();
    });
  });
}

if (require.main === module) start();

module.exports = { app, start, close };

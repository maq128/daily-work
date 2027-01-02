'use strict';
// HTTP 服务：业务 API + 采集调度 + /go 进群链接端点（§10.1、§11.2）
const express = require('express');
const fs = require('fs');
const path = require('path');
const { cfg, LOOPBACK, todayLocal } = require('./config');
const dbm = require('./db');
const { db } = dbm;
const sm = require('./state-machine');
const inbox = require('./inbox');
const providers = require('./providers/registry');
const tags = require('./tags');
const sync = require('./sync');
const { resolveMedia } = require('./media');

const ERROR_HINTS = {
  PROVIDER_NOT_CONFIGURED: '外部来源尚未配置，请检查 Provider 配置。',
  PROVIDER_UNAVAILABLE: '外部来源当前不可用，请检查运行环境。',
  PROVIDER_BAD_RESPONSE: '外部来源返回了无法解析的数据。',
  PROVIDER_TIMEOUT: '外部来源调用超时，可重试。',
  PROVIDER_NOT_FOUND: '未知外部来源。',
  ACKNOWLEDGE_FAILED: '标记来源条目已处理失败，任务本身已保留。',
  HANDOFF_UNAVAILABLE: '暂时无法返回来源上下文。',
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
  if (req.path.startsWith('/handoff/') && site && !['same-origin', 'none'].includes(site)) {
    return res.status(403).json({ error: 'CROSS_SITE_REQUEST' });
  }
  return next();
});
app.use(express.json({ limit: '8mb' }));

app.get('/healthz', (req, res) => res.json({
  ok: true, tz: cfg.userTz, loopback: LOOPBACK,
  providers: providers.list().map((provider) => ({ id: provider.id, enabled: provider.enabled, status: provider.status })),
  runtime: { node: process.versions.node, driver: dbm.db().driver },
}));

app.get('/api/providers', wrap((req, res) => res.json({ items: providers.list() })));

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
  const providerId = req.query.providerId ? String(req.query.providerId) : null;
  res.json({
    items: inbox.queue({ providerId, limit, offset }),
    total: inbox.queueCount({ providerId }),
    limit,
    offset,
  });
}));

// ---------- 任务写操作 ----------
app.post('/api/tasks', wrapAsync(async (req, res) => {
  const {
    providerId,
    externalId,
    title,
    note,
    enterToday = false,
    keepExternal = false,
  } = req.body || {};
  if (!externalId && !(title && String(title).trim())) {
    throw badRequest('BAD_REQUEST', '需要外部条目或任务标题');
  }
  if (!externalId) {
    const out = dbm.tx(() => {
      const task = sm.createTask({ title, note, sourceKind: 'manual' });
      if (enterToday) sm.enterWorkday(task.id, todayLocal());
      return { task: sm.byId(task.id), needsAcknowledge: false, detail: sm.detail(task.id) };
    });
    return res.json({ ...out, acknowledge: { attempted: false } });
  }

  if (!providerId) throw badRequest('PROVIDER_REQUIRED', '外部条目缺少 providerId');
  const provider = providers.get(providerId);
  const out = inbox.convert({
    providerId,
    externalId,
    title,
    enterToday,
    keepExternal: Boolean(keepExternal),
  });
  let acknowledge = { attempted: false };
  if (out.needsAcknowledge) {
    const item = inbox.resolveItem(providerId, externalId);
    const result = item
      ? await provider.acknowledge({ providerId, externalId: item.external_id, containerId: item.container_id })
      : { ok: false, code: 'EXTERNAL_ITEM_NOT_FOUND' };
    if (result.ok) inbox.markAcknowledged(providerId, externalId, new Date());
    acknowledge = {
      attempted: true,
      ok: result.ok,
      code: result.code || null,
      providerCode: result.providerCode || null,
    };
  }
  return res.json({ ...out, acknowledge, detail: sm.detail(out.task.id) });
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
    deletedItems: out.deletedItems,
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
app.post('/api/queue/ignore', wrap((req, res) => {
  const body = req.body || {};
  return res.json(inbox.ignore(String(body.providerId || ''), String(body.externalId || '')));
}));

const refreshInFlight = new Map();

async function syncProvider(provider) {
  if (refreshInFlight.has(provider.id)) {
    return { providerId: provider.id, ok: false, code: 'REFRESH_IN_PROGRESS' };
  }
  const job = (async () => {
    try {
      const fetched = await provider.syncInbox();
      if (!fetched.ok) {
        db().prepare(
          `INSERT INTO provider_sync_state (provider_id, last_error)
           VALUES (?, ?) ON CONFLICT(provider_id) DO UPDATE SET last_error = excluded.last_error`
        ).run(provider.id, fetched.code || 'PROVIDER_UNAVAILABLE');
        return {
          providerId: provider.id,
          ok: false,
          code: fetched.code || 'PROVIDER_UNAVAILABLE',
          hint: fetched.hint || null,
        };
      }
      const at = new Date();
      const ingest = inbox.ingestBundle({
        providerId: provider.id,
        ...fetched.bundle,
        bundleId: `${provider.id}-${at.getTime()}`,
        at,
      });
      db().prepare(
        `INSERT INTO provider_sync_state (provider_id, last_sync_at, last_error, full_sync_at)
         VALUES (?, ?, NULL, ?)
         ON CONFLICT(provider_id) DO UPDATE SET
           last_sync_at = excluded.last_sync_at,
           last_error = NULL,
           full_sync_at = CASE WHEN excluded.full_sync_at IS NOT NULL THEN excluded.full_sync_at ELSE provider_sync_state.full_sync_at END`
      ).run(provider.id, at.toISOString(), fetched.bundle.full ? at.toISOString() : null);
      return { providerId: provider.id, ok: true, ingest, hint: fetched.hint || null };
    } catch (error) {
      const code = error && error.code ? String(error.code) : 'PROVIDER_UNAVAILABLE';
      db().prepare(
        `INSERT INTO provider_sync_state (provider_id, last_error)
         VALUES (?, ?) ON CONFLICT(provider_id) DO UPDATE SET last_error = excluded.last_error`
      ).run(provider.id, code);
      return { providerId: provider.id, ok: false, code, hint: error && error.message ? error.message : null };
    }
  })();
  refreshInFlight.set(provider.id, job);
  try {
    return await job;
  } finally {
    if (refreshInFlight.get(provider.id) === job) refreshInFlight.delete(provider.id);
  }
}

app.post('/api/queue/refresh', wrapAsync(async (req, res) => {
  const providerId = req.body && req.body.providerId ? String(req.body.providerId) : null;
  const selected = providerId ? [providers.get(providerId)] : providers.enabled();
  const results = await Promise.all(selected.map((provider) => syncProvider(provider)));
  if (providerId && results.length === 1 && !results[0].ok && results[0].code === 'REFRESH_IN_PROGRESS') {
    return res.status(409).json({ error: 'REFRESH_IN_PROGRESS', hint: '已有一次刷新正在进行，请稍后重试。' });
  }
  return res.json({
    providers: results,
    queue: inbox.queue({ limit: 50 }),
    queueCount: inbox.queueCount(),
  });
}));

// ---------- 回跳 ----------
app.post('/api/tasks/:taskId/items', wrapAsync(async (req, res) => {
  const body = req.body || {};
  const detail = inbox.addTaskItem(req.params.taskId, {
    providerId: body.providerId || null,
    externalId: body.externalId || null,
    itemId: body.itemId || null,
    role: body.role || 'context',
  });
  let acknowledge = { attempted: false };
  if (body.acknowledge === true && body.providerId && body.externalId) {
    const provider = providers.get(body.providerId);
    const item = inbox.resolveItem(body.providerId, body.externalId);
    const result = item
      ? await provider.acknowledge({ providerId: provider.id, externalId: item.external_id, containerId: item.container_id })
      : { ok: false, code: 'EXTERNAL_ITEM_NOT_FOUND' };
    if (result.ok) {
      inbox.markAcknowledged(body.providerId, body.externalId, new Date());
    }
    acknowledge = {
      attempted: true,
      ok: result.ok,
      code: result.code || null,
      providerCode: result.providerCode || null,
    };
  }
  return res.json({ detail: sm.detail(req.params.taskId), acknowledge });
}));

app.get('/handoff/:providerId/:externalId', wrapAsync(async (req, res) => {
  const provider = providers.get(req.params.providerId);
  const item = inbox.resolveItem(provider.id, req.params.externalId);
  if (!item) throw badRequest('EXTERNAL_ITEM_NOT_FOUND', '外部条目不存在');
  const result = await provider.handoff({
    providerId: provider.id,
    externalId: item.external_id,
    containerId: item.container_id,
    locator: item.locator,
  });
  if (!result.ok) {
    return res.status(502).type('html').send(
      `<p>${escapeHtml(result.message || '暂时无法返回来源上下文')} 定位信息：<b>${escapeHtml(item.locator || '')}</b></p>`
    );
  }
  res.set('Referrer-Policy', 'no-referrer');
  res.set('Cache-Control', 'no-store');
  return res.redirect(302, result.url);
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
  return res.json({
  db: dbm.integrityCheck(), config: {
    tz: cfg.userTz, port: cfg.port, host: cfg.host, loopback: LOOPBACK,
  },
  providers: providers.list(),
  });
}));

if (fs.existsSync(path.join(WEB_DIST, 'index.html'))) {
  app.use(express.static(WEB_DIST, { index: false }));
  app.use((req, res, next) => {
    if (req.method !== 'GET' || req.path.startsWith('/api/') || req.path.startsWith('/handoff/') || req.path === '/healthz') {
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
    process.stdout.write(`daily-work listening on http://${cfg.host}:${actualPort}  tz=${cfg.userTz}${bf}${kf}${ef}${mf}\n`);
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

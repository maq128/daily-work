'use strict';
// HTTP 服务：业务 API + 采集调度 + /go 进群链接端点（§10.1、§11.2）
const express = require('express');
const { cfg, LOOPBACK, todayLocal } = require('./config');
const dbm = require('./db');
const { db } = dbm;
const sm = require('./state-machine');
const inbox = require('./inbox');
const collector = require('./collector');

const ERROR_HINTS = {
  DWS_NOT_FOUND: '本机未找到 dws（不在 PATH）。安装见 README；或设 DWQ_COLLECTOR=push 改用推送式（§10.4）。',
  DWS_BAD_OUTPUT: 'dws 输出无法解析，请执行 dws doctor 检查。',
  DWS_TIMEOUT: 'dws 调用超时，可重试。',
  NO_WORKDAY: '今天还没开工，先点「开工」再排入任务（FR-B5）。',
  PUSH_MODE: '当前为推送式采集（§10.4），请由 Runner 调用 POST /api/ingest。',
};

const err = (res, e) => res.status(e.http || 400).json({ error: e.code || 'INTERNAL', hint: ERROR_HINTS[e.code] || e.message || null });
const badRequest = (code, message) => Object.assign(new Error(message || code), { code });
const wrap = (fn) => (req, res) => { try { return fn(req, res); } catch (e) { return err(res, e); } };
const nowIso = () => new Date().toISOString();
const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '8mb' }));

const collectInApp = () => cfg.collector === 'dws-cli';

app.get('/healthz', (req, res) => res.json({
  ok: true, tz: cfg.userTz, collector: cfg.collector,
  profile: cfg.profile ? 'configured' : 'unset', loopback: LOOPBACK,
  runtime: { node: process.versions.node, driver: dbm.db().driver },
}));

// ---------- 面板 ----------
app.get('/api/board', wrap((req, res) => {
  const b = sm.board({ today: todayLocal() });
  const queue = inbox.queue({ limit: 50 });
  res.json({ ...b, queue, queueCount: queue.length });
}));

app.get('/api/tasks/:id', wrap((req, res) => res.json(sm.detail(req.params.id))));

// ---------- 任务写操作 ----------
app.post('/api/tasks', wrap((req, res) => {
  const { openMessageId, title, note, enterToday = false, keepFavorite = false } = req.body || {};
  if (!openMessageId && !(title && String(title).trim())) {
    throw badRequest('BAD_REQUEST', '需要 openMessageId 或 title 之一');
  }
  if (!openMessageId) return res.json({ task: sm.createTask({ title, note, source: 'manual' }), needsFavoriteCancel: false });

  const out = inbox.convert({
    openMessageId, title, enterToday,
    keepFavorite: Boolean(keepFavorite),
    keywordOverride: (req.body || {}).keywordOverride || null,
  });
  const msg = out.detail.messages[0] || {};
  let favoriteCancel = { attempted: false };
  // FR-D11：未反选保留时立即取消收藏（确认点已前移到用户的归类动作，§11.3）
  if (out.needsFavoriteCancel && collectInApp()) {
    const r = collector.cancelFavorite({ openMessageId: msg.openMessageId, openConversationId: msg.openConversationId });
    if (r.ok) inbox.markFavoriteCleared(msg.openMessageId, true, new Date(), out.task.id);
    favoriteCancel = { attempted: true, ok: r.ok, code: r.code || null }; // FR-D18 失败不阻塞建任务
  } else if (out.needsFavoriteCancel && !collectInApp()) {
    favoriteCancel = { attempted: false, deferred: true }; // 路径 2：入队由 Runner 执行
  }
  return res.json({ ...out, favoriteCancel, detail: sm.detail(out.task.id) });
}));

app.patch('/api/tasks/:id', wrap((req, res) => {
  const { title, status, note } = req.body || {};
  if (!title && !status && note === undefined) throw badRequest('BAD_REQUEST', '无可更新字段');
  if (title) sm.setTitle(req.params.id, title);
  if (note !== undefined) {
    db().prepare('UPDATE task SET note = ?, updated_at = ? WHERE id = ?').run(note, nowIso(), req.params.id);
  }
  if (status) sm.setStatus(req.params.id, status);
  return res.json(sm.detail(req.params.id));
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

app.post('/api/ingest', wrap((req, res) => {
  const b = req.body || {};
  if (!Array.isArray(b.favorites)) throw badRequest('BAD_REQUEST', 'favorites 必须是数组');
  const result = inbox.ingestBundle({
    favorites: b.favorites, messages: b.messages || [], conversations: b.conversations || [],
    paging: b.paging || {}, full: b.full !== false, bundleId: b.bundleId || `push-${Date.now()}`,
  });
  return res.json({ ok: true, ...result });
}));

// fetchInbox 是 async：必须 await，否则拿到的是 Promise，fetched.ok 恒为 undefined（0.2.2 修复）
app.post('/api/queue/refresh', async (req, res, next) => {
  try {
    if (!collectInApp()) throw badRequest('PUSH_MODE');
    const fetched = await collector.fetchInbox();
    if (!fetched.ok) throw badRequest(fetched.code || 'COLLECT_FAILED');
    const ingest = inbox.ingestBundle({
      favorites: fetched.favorites, messages: fetched.messages, conversations: fetched.conversations,
      paging: fetched.paging, full: fetched.full, bundleId: `pull-${Date.now()}`,
    });
    return res.json({ ingest, queue: inbox.queue({ limit: 50 }), hint: fetched.hint || null });
  } catch (e) { return err(res, e); }
});

// ---------- 回跳 ----------
app.post('/api/messages/:id/keyword', wrap((req, res) => {
  const kw = String((req.body || {}).keyword || '').slice(0, 60);
  const r = db().prepare('UPDATE chat_message SET jump_keyword = ? WHERE id = ? OR open_message_id = ?').run(kw, req.params.id, req.params.id);
  return res.json({ changed: r.changes });
}));

// 短时效入群链接，服务端换取、只在需要时生成（§11.2）
app.get('/go/:messageId', wrap((req, res) => {
  if (!LOOPBACK && cfg.authMode !== 'session') throw badRequest('AUTH_REQUIRED');
  const cm = db().prepare('SELECT * FROM chat_message WHERE open_message_id = ? OR id = ?')
    .get(req.params.messageId, req.params.messageId);
  if (!cm) throw badRequest('MESSAGE_NOT_FOUND');
  if (!collectInApp()) throw badRequest('PUSH_MODE');
  const r = collector.run(['chat', '+chat-invite-url', '--group', cm.open_conversation_id, '--expires-seconds', '120']);
  if (!r.ok) {
    return res.status(502).type('html').send(
      `<p>无法生成进群链接（${escapeHtml(r.code)}）。请改用：钉钉收藏面板点开，或复制定位词 <b>${escapeHtml(cm.jump_keyword || '')}</b> 后在群内搜索。</p>`
    );
  }
  const url = (r.data.result && r.data.result.inviteUrl) || (r.data.data && r.data.data.inviteUrl) || '';
  if (!/^https:\/\/qr\.dingtalk\.com\/action\/joingroup\?/.test(url)) throw badRequest('DWS_BAD_OUTPUT');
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

app.get('/api/doctor', wrap((req, res) => res.json({
  runtime: collector.probe(), db: dbm.integrityCheck(), config: {
    collector: cfg.collector, tz: cfg.userTz, port: cfg.port, host: cfg.host, loopback: LOOPBACK, ingestKey: Boolean(cfg.ingestKey),
  },
})));

// 无凭据读取类端点统一 JSON 错误，不泄漏堆栈（§11.5）
app.use((e, req, res, next) => (e ? err(res, e) : next()));

function start() {
  dbm.migrate();
  const backfill = require('./backfill').runOnce();   // 裸串时间一次性回填（§12.4.4-3）
  const server = app.listen(cfg.port, cfg.host, () => {
    const bf = backfill.skipped ? '' : `  msg_time 回填 ${backfill.changed}/${backfill.scanned} 行`;
    process.stdout.write(`daily-work listening on http://${cfg.host}:${cfg.port}  tz=${cfg.userTz}  collector=${cfg.collector}${bf}\n`);
  });
  const shutdown = () => server.close(() => { dbm.close(); process.exit(0); });
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  return server;
}

if (require.main === module) start();

module.exports = { app, start };

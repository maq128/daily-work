'use strict';
// 收件箱：未标签收藏 → 待归类队列 → 转任务（§4.4、§4.4.1、§10.4）
const crypto = require('crypto');
const { db, tx } = require('./db');
const { localDateStr } = require('./config');
const sm = require('./state-machine');
const keyword = require('./keyword');

const uuid = () => crypto.randomUUID();
const iso = (v) => (v instanceof Date ? v : new Date(v || Date.now())).toISOString();

function upsertChatMessage(m, at) {
  const ts = iso(at);
  const existing = db().prepare('SELECT id FROM chat_message WHERE open_message_id = ?').get(m.openMessageId);
  const id = existing ? existing.id : uuid();
  db().prepare(
    `INSERT INTO chat_message (id, open_message_id, open_conversation_id, group_title, sender_name, sender_id,
        msg_time, msg_type, snapshot_text, snapshot_media, jump_keyword, degraded, source_valid, fetched_at)
     VALUES (@id, @mid, @cid, @title, @sender, @senderId, @msgTime, @msgType, @text, @media, @kw, @deg, 1, @ts)
     ON CONFLICT (open_message_id) DO UPDATE SET
        group_title = COALESCE(excluded.group_title, chat_message.group_title),
        sender_name = COALESCE(excluded.sender_name, chat_message.sender_name),
        sender_id = COALESCE(excluded.sender_id, chat_message.sender_id),
        msg_time = COALESCE(excluded.msg_time, chat_message.msg_time),
        msg_type = COALESCE(excluded.msg_type, chat_message.msg_type),
        snapshot_text = COALESCE(excluded.snapshot_text, chat_message.snapshot_text),
        snapshot_media = CASE WHEN excluded.snapshot_media IS NOT NULL AND excluded.snapshot_media != '[]'
                              THEN excluded.snapshot_media ELSE chat_message.snapshot_media END,
        jump_keyword = COALESCE(excluded.jump_keyword, chat_message.jump_keyword),
        degraded = COALESCE(excluded.degraded, chat_message.degraded),
        source_valid = 1, fetched_at = excluded.fetched_at`
  ).run({
    id,
    mid: m.openMessageId,
    cid: m.openConversationId,
    title: m.groupTitle || null,
    sender: m.senderName || null,
    senderId: m.senderId || null,
    msgTime: m.msgTime || null,
    msgType: m.msgType || 'text',
    text: m.text || null,
    media: JSON.stringify(Array.isArray(m.media) ? m.media : []),
    kw: m.keyword || null,
    deg: m.degraded || null,
    ts,
  });
  return id;
}

// §8.3 步骤 3：独特性要对着"同群近期消息"算，否则 'www'、'这个功能' 这类词会赢过真正独特的片段。
// corpus 参数一直存在但从未被喂过数据 —— 那次是唯一性打分形同虚设的根因
function corpusFor(cid, excludeMessageId, limit = 200) {
  if (!cid) return [];
  return db().prepare(
    `SELECT snapshot_text FROM chat_message
      WHERE open_conversation_id = ? AND snapshot_text IS NOT NULL AND open_message_id != ?
      ORDER BY fetched_at DESC LIMIT ?`
  ).all(cid, excludeMessageId, limit).map((r) => r.snapshot_text);
}

// 摄入一份由本机 collector 组装的 bundle
// 返回契约按 §10.4：incomplete 为 true 时不得做 dropped 推断
function ingestBundle({ favorites = [], messages = [], conversations = [], invalidMessageIds = [], paging = {}, full = true, bundleId = null, at = new Date() } = {}) {
  const ts = iso(at);
  const byMsgId = new Map(messages.map((m) => [m.openMessageId, m]));
  const convTitle = new Map(conversations.map((c) => [c.openConversationId, c.title]));
  const seen = [];

  const result = tx(() => {
    for (const c of conversations) {
      db().prepare(
        `INSERT INTO conversation_map (open_conversation_id, chat_id, corp_id, title, updated_at)
         VALUES (@cid, NULL, @corp, @title, @ts)
         ON CONFLICT (open_conversation_id) DO UPDATE SET
           title = COALESCE(excluded.title, conversation_map.title),
           corp_id = COALESCE(excluded.corp_id, conversation_map.corp_id),
           updated_at = excluded.updated_at`
      ).run({ cid: c.openConversationId, corp: c.corpId || null, title: c.title || null, ts });
    }

    for (const f of favorites) {
      if (!f || !f.openMessageId) continue;
      const rich = byMsgId.get(f.openMessageId) || {};
      const text = rich.text || f.text || null;
      const cid = f.openConversationId;
      const title = convTitle.get(cid) || rich.groupTitle || f.groupTitle || null;
      const kwInfo = text ? keyword.extract(text, { corpus: corpusFor(cid, f.openMessageId) }) : null;
      const mid = upsertChatMessage({
        openMessageId: f.openMessageId,
        openConversationId: cid,
        groupTitle: title,
        senderName: rich.senderName || f.senderName || null,
        senderId: rich.senderId || null,
        msgTime: rich.msgTime || f.createTime || null,
        msgType: rich.msgType || f.msgtype || 'text',
        text,
        media: rich.media || f.media,
        // 采集器显式传入的 keyword 优先，否则使用带语料的打分结果
        keyword: rich.keyword || (kwInfo && kwInfo.keyword) || null,
        degraded: kwInfo ? kwInfo.degraded || null : 'no-text',
      }, ts);

      db().prepare(
        `INSERT INTO favorite_seen (open_message_id, open_conversation_id, first_seen_at, last_seen_at, chat_message_id)
         VALUES (@mid, @cid, @ts, @ts, @cmid)
         ON CONFLICT (open_message_id) DO UPDATE SET
           last_seen_at = excluded.last_seen_at,
           chat_message_id = COALESCE(favorite_seen.chat_message_id, excluded.chat_message_id),
           dropped_at = NULL`
      ).run({ mid: f.openMessageId, cid: f.openConversationId, ts, cmid: mid });

      seen.push(f.openMessageId);
    }

    // mget 明确返回不存在/已撤回时只标记来源失效，保留既有文本与媒体快照。
    for (const openMessageId of invalidMessageIds) {
      db().prepare('UPDATE chat_message SET source_valid = 0 WHERE open_message_id = ?').run(openMessageId);
    }

    // §10.4.2 "消失"推断必须加闸
    let dropped = 0;
    const enrichFailures = Array.isArray(paging.enrichFailures) ? paging.enrichFailures : [];
    const mayInfer = full === true && paging.complete === true && !paging.partial && !(paging.failures || []).length;
    if (mayInfer && seen.length >= 0) {
      const all = db().prepare(
        `SELECT fs.open_message_id FROM favorite_seen fs
             JOIN chat_message cm ON cm.id = fs.chat_message_id
         WHERE fs.dropped_at IS NULL AND fs.ignored = 0
           AND NOT EXISTS (SELECT 1 FROM task_message tm WHERE tm.message_id = cm.id)`
      ).all();
      const keep = new Set(seen);
      const mark = db().prepare('UPDATE favorite_seen SET dropped_at = ?, last_bundle_id = ? WHERE open_message_id = ?');
      for (const row of all) {
        if (!keep.has(row.open_message_id)) { mark.run(ts, bundleId, row.open_message_id); dropped += 1; }
      }
    }
    return {
      read: favorites.length, enriched: messages.length,
      incomplete: !mayInfer || enrichFailures.length > 0,
      dropped,
      paging: {
        complete: Boolean(paging.complete), hasMore: Boolean(paging.hasMore), stopReason: paging.stopReason || null,
        failures: Array.isArray(paging.failures) ? paging.failures : [], enrichFailures,
      },
    };
  });
  return { ...result, at: ts };
}

function queue({ limit = 50, offset = 0, includeDropped = false } = {}) {
  return tx(() => {
    const rows = db().prepare(
      `SELECT fs.open_message_id, fs.first_seen_at, fs.dropped_at, cm.*
         FROM favorite_seen fs JOIN chat_message cm ON cm.id = fs.chat_message_id
        WHERE fs.ignored = 0 ${includeDropped ? '' : 'AND fs.dropped_at IS NULL'}
          AND NOT EXISTS (SELECT 1 FROM task_message tm WHERE tm.message_id = cm.id)
        ORDER BY cm.msg_time DESC, cm.id DESC LIMIT ? OFFSET ?`
    ).all(limit, offset);
    return rows.map((r) => ({
      openMessageId: r.open_message_id,
      openConversationId: r.open_conversation_id,
      groupTitle: r.group_title,
      senderName: r.sender_name,
      msgTime: r.msg_time,
      msgType: r.msg_type,
      text: r.snapshot_text,
      media: (() => { try { return JSON.parse(r.snapshot_media || '[]'); } catch { return []; } })(),
      keyword: r.jump_keyword,
      firstSeenAt: r.first_seen_at,
      degraded: rowDegraded(r),
      alternatives: alternativesFor(r.snapshot_text, r.jump_keyword),
      suggestion: suggestTitle(r.snapshot_text),
    }));
  });
}

function queueCount({ includeDropped = false } = {}) {
  return db().prepare(
    `SELECT COUNT(*) AS n
       FROM favorite_seen fs JOIN chat_message cm ON cm.id = fs.chat_message_id
      WHERE fs.ignored = 0 ${includeDropped ? '' : 'AND fs.dropped_at IS NULL'}
        AND NOT EXISTS (SELECT 1 FROM task_message tm WHERE tm.message_id = cm.id)`
  ).get().n;
}

// 定位词质量标记：直接用入库时算好的值（queue 读取若重算一遍，会与打分时的语料语境不一致）
const DEGRADED_HINT = {
  'no-text': '该条无可搜索文本（图片/文件消息）：进群后按发送人 + 日期翻找',
  short: '定位词过短，群内可能命中多条：建议改用更独特的片段',
  noisy: '定位词含较多低信息词：建议手工覆盖，或用发送人 + 日期翻找',
  'low-uniqueness': '原文过短或低信息：可手工覆盖定位词',
  overridden: null,
  ok: null,
};

function rowDegraded(row) {
  const level = row.jump_keyword ? (row.degraded || 'ok') : 'no-text';
  return { level, hint: DEGRADED_HINT[level] || null };
}

// UI 可一键改选其他候选（§8.3 手工覆盖优先）
function alternativesFor(text, chosen) {
  if (!text) return [];
  return keyword.candidates(text)
    .map((c) => c.text)
    .filter((t) => t && t !== chosen)
    .slice(0, 4);
}

function suggestTitle(text) {
  const clean = keyword.normalize(text);
  if (!clean) return null;
  return clean.length > 26 ? clean.slice(0, 26) + '…' : clean;
}

// 转为任务（FR-D3/D11/D15）；返回 needsFavoriteCancel 交给调用方执行取消收藏
function convert({ openMessageId, title, enterToday = false, keepFavorite = false, keywordOverride = null, at = new Date() } = {}) {
  if (!openMessageId) throw Object.assign(new Error('MESSAGE_REQUIRED'), { code: 'MESSAGE_REQUIRED' });
  const ts = iso(at);
  const out = tx(() => {
    const cm = db().prepare('SELECT * FROM chat_message WHERE open_message_id = ?').get(openMessageId);
    if (!cm) throw Object.assign(new Error('MESSAGE_NOT_FOUND'), { code: 'MESSAGE_NOT_FOUND' });

    // §8.3：用户手工指定的定位词属于当前任务，不污染共用同一消息的其他任务。
    const kw = String(keywordOverride || '').trim().slice(0, 60);

    const finalTitle = (title && title.trim()) || suggestTitle(cm.snapshot_text) || '（未命名任务）';
    const task = sm.createTask({ title: finalTitle, source: 'favorite', at: new Date(ts) });

    db().prepare(
      `INSERT INTO task_message (task_id, message_id, role, is_primary, added_at)
       VALUES (?, ?, 'source', 1, ?) ON CONFLICT (task_id, message_id) DO NOTHING`
    ).run(task.id, cm.id, ts);
    if (kw) {
      db().prepare('UPDATE task_message SET keyword_override = ? WHERE task_id = ? AND message_id = ?')
        .run(kw, task.id, cm.id);
    }

    if (enterToday) sm.enterWorkday(task.id, localDateStr(new Date(ts)), new Date(ts));

    db().prepare('UPDATE task SET favor_later = ?, updated_at = ? WHERE id = ?')
      .run(keepFavorite ? 1 : 0, ts, task.id);
    db().prepare('UPDATE favorite_seen SET last_seen_at = ? WHERE open_message_id = ?').run(ts, openMessageId);

    return {
      task: sm.byId(task.id),
      needsFavoriteCancel: !keepFavorite,
      detail: sm.detail(task.id),
    };
  });
  return out;
}

function resolveMessage(ref) {
  return db().prepare('SELECT * FROM chat_message WHERE id = ? OR open_message_id = ?').get(ref, ref);
}

// 给已有任务追加一条已入库消息（FR-C5b）；首条关联自动成为主引用。
function addTaskMessage(taskId, { messageId, role = 'context', primary = false } = {}) {
  if (!messageId) throw Object.assign(new Error('MESSAGE_REQUIRED'), { code: 'MESSAGE_REQUIRED', http: 400 });
  const ts = iso(new Date());
  return tx(() => {
    const task = sm.byId(taskId);
    if (!task) throw Object.assign(new Error('TASK_NOT_FOUND'), { code: 'TASK_NOT_FOUND', http: 404 });
    const msg = resolveMessage(messageId);
    if (!msg) throw Object.assign(new Error('MESSAGE_NOT_FOUND'), { code: 'MESSAGE_NOT_FOUND', http: 404 });
    const hasPrimary = Boolean(db().prepare('SELECT 1 AS x FROM task_message WHERE task_id = ? AND is_primary = 1').get(taskId));
    const makePrimary = Boolean(primary) || !hasPrimary;
    if (makePrimary) db().prepare('UPDATE task_message SET is_primary = 0 WHERE task_id = ?').run(taskId);
    db().prepare(
      `INSERT INTO task_message (task_id, message_id, role, is_primary, added_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (task_id, message_id) DO UPDATE SET
         role = excluded.role,
         is_primary = CASE WHEN excluded.is_primary = 1 THEN 1 ELSE task_message.is_primary END`
    ).run(taskId, msg.id, role, makePrimary ? 1 : 0, ts);
    db().prepare('UPDATE task SET updated_at = ? WHERE id = ?').run(ts, taskId);
    return sm.detail(taskId);
  });
}

// 按任务修改定位词覆盖和主引用（§9.3-6）；不修改消息级默认值。
function updateTaskMessage(taskId, messageRef, { keywordOverride, primary } = {}) {
  if (keywordOverride === undefined && primary === undefined) {
    throw Object.assign(new Error('无可更新字段'), { code: 'BAD_REQUEST', http: 400 });
  }
  if (primary !== undefined && typeof primary !== 'boolean') {
    throw Object.assign(new Error('primary 必须是布尔值'), { code: 'BAD_REQUEST', http: 400 });
  }
  const ts = iso(new Date());
  return tx(() => {
    if (!sm.byId(taskId)) throw Object.assign(new Error('TASK_NOT_FOUND'), { code: 'TASK_NOT_FOUND', http: 404 });
    const msg = resolveMessage(messageRef);
    if (!msg) throw Object.assign(new Error('MESSAGE_NOT_FOUND'), { code: 'MESSAGE_NOT_FOUND', http: 404 });
    const link = db().prepare('SELECT * FROM task_message WHERE task_id = ? AND message_id = ?').get(taskId, msg.id);
    if (!link) throw Object.assign(new Error('MESSAGE_NOT_LINKED'), { code: 'MESSAGE_NOT_LINKED', http: 404 });
    if (keywordOverride !== undefined) {
      if (keywordOverride !== null && typeof keywordOverride !== 'string') {
        throw Object.assign(new Error('keywordOverride 必须是字符串或 null'), { code: 'BAD_REQUEST', http: 400 });
      }
      const value = keywordOverride === null ? null : keywordOverride.trim().slice(0, 60) || null;
      db().prepare('UPDATE task_message SET keyword_override = ? WHERE task_id = ? AND message_id = ?')
        .run(value, taskId, msg.id);
    }
    if (primary === true) {
      db().prepare('UPDATE task_message SET is_primary = 0 WHERE task_id = ?').run(taskId);
      db().prepare('UPDATE task_message SET is_primary = 1 WHERE task_id = ? AND message_id = ?').run(taskId, msg.id);
    } else if (primary === false && link.is_primary) {
      throw Object.assign(new Error('不能直接取消唯一主引用，请先把其他消息设为主引用'), { code: 'PRIMARY_REQUIRED', http: 400 });
    }
    db().prepare('UPDATE task SET updated_at = ? WHERE id = ?').run(ts, taskId);
    return sm.detail(taskId);
  });
}

function markFavoriteCleared(openMessageId, cleared = true, at = new Date(), taskId = null) {
  const ts = iso(at);
  return tx(() => {
    const cm = db().prepare('SELECT id FROM chat_message WHERE open_message_id = ?').get(openMessageId);
    if (!cm) return { ok: false, code: 'MESSAGE_NOT_FOUND' };
    // 一条消息可被多个任务共用（§3.2），必须由调用方指明是哪个任务，不靠 LIMIT 1 猜
    const targets = taskId
      ? db().prepare('SELECT task_id FROM task_message WHERE message_id = ? AND task_id = ?').all(cm.id, taskId)
      : db().prepare('SELECT task_id FROM task_message WHERE message_id = ?').all(cm.id);
    const upd = db().prepare('UPDATE task SET favorite_cleared = ?, updated_at = ? WHERE id = ?');
    for (const t of targets) upd.run(cleared ? 1 : 0, ts, t.task_id);
    if (cleared) db().prepare('UPDATE favorite_seen SET dropped_at = COALESCE(dropped_at, ?), last_bundle_id = ? WHERE open_message_id = ?')
      .run(ts, 'local-cancel', openMessageId);
    return { ok: targets.length > 0, updated: targets.length, taskIds: targets.map((t) => t.task_id) };
  });
}

function ignore(openMessageId, at = new Date()) {
  if (!openMessageId || typeof openMessageId !== 'string') {
    throw Object.assign(new Error('MESSAGE_REQUIRED'), { code: 'MESSAGE_REQUIRED', http: 400 });
  }
  const ts = iso(at);
  return tx(() => {
    db().prepare(
      `INSERT INTO favorite_seen (open_message_id, open_conversation_id, first_seen_at, last_seen_at, ignored)
       VALUES (?, '', ?, ?, 1) ON CONFLICT (open_message_id) DO UPDATE SET ignored = 1, last_seen_at = excluded.last_seen_at`
    ).run(openMessageId, ts, ts);
    return { ok: true };
  });
}

module.exports = {
  ingestBundle, queue, queueCount, convert, addTaskMessage, updateTaskMessage, suggestTitle,
  markFavoriteCleared, ignore, upsertChatMessage,
  corpusFor, rowDegraded, alternativesFor,
};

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
        group_title = excluded.group_title, sender_name = excluded.sender_name,
        sender_id = excluded.sender_id, msg_time = excluded.msg_time, msg_type = excluded.msg_type,
        snapshot_text = excluded.snapshot_text,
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

// 摄入一份 bundle（路径 1 的 exec 结果与路径 2 的推送走同一个函数）
// 返回契约按 §10.4：incomplete 为 true 时不得做 dropped 推断
function ingestBundle({ favorites = [], messages = [], conversations = [], paging = {}, full = true, bundleId = null, at = new Date() } = {}) {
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
      const title = convTitle.get(cid) || rich.groupTitle || null;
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
        // 显式传入的 keyword（如推送式由 Runner 生成）优先，否则用带语料的打分结果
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

    // §10.4.2 "消失"推断必须加闸
    let dropped = 0;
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
      incomplete: !mayInfer,
      dropped,
      paging: { complete: Boolean(paging.complete), hasMore: Boolean(paging.hasMore), stopReason: paging.stopReason || null },
    };
  });
  return { ...result, at: ts };
}

function queue({ limit = 50, includeDropped = false } = {}) {
  return tx(() => {
    const rows = db().prepare(
      `SELECT fs.open_message_id, fs.first_seen_at, fs.dropped_at, cm.*
         FROM favorite_seen fs JOIN chat_message cm ON cm.id = fs.chat_message_id
        WHERE fs.ignored = 0 ${includeDropped ? '' : 'AND fs.dropped_at IS NULL'}
          AND NOT EXISTS (SELECT 1 FROM task_message tm WHERE tm.message_id = cm.id)
        ORDER BY cm.msg_time DESC LIMIT ?`
    ).all(limit);
    return rows.map((r) => ({
      openMessageId: r.open_message_id,
      openConversationId: r.open_conversation_id,
      groupTitle: r.group_title,
      senderName: r.sender_name,
      msgTime: r.msg_time,
      msgType: r.msg_type,
      text: r.snapshot_text,
      media: JSON.parse(r.snapshot_media || '[]'),
      keyword: r.jump_keyword,
      firstSeenAt: r.first_seen_at,
      degraded: rowDegraded(r),
      alternatives: alternativesFor(r.snapshot_text, r.jump_keyword),
      suggestion: suggestTitle(r.snapshot_text),
    }));
  });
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

    // §8.3：用户手工指定的定位词优先级最高，并标记为 overridden，UI 不再提示"独特性偏低"
    const kw = (keywordOverride || '').trim();
    if (kw) {
      db().prepare('UPDATE chat_message SET jump_keyword = ?, degraded = ? WHERE id = ?')
        .run(kw.slice(0, 60), 'overridden', cm.id);
      cm.jump_keyword = kw;
      cm.degraded = 'overridden';
    }

    const finalTitle = (title && title.trim()) || suggestTitle(cm.snapshot_text) || '（未命名任务）';
    const task = sm.createTask({ title: finalTitle, source: 'favorite', at: new Date(ts) });

    db().prepare(
      `INSERT INTO task_message (task_id, message_id, role, is_primary, added_at)
       VALUES (?, ?, 'source', 1, ?) ON CONFLICT (task_id, message_id) DO NOTHING`
    ).run(task.id, cm.id, ts);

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
  ingestBundle, queue, convert, suggestTitle, markFavoriteCleared, ignore, upsertChatMessage,
  corpusFor, rowDegraded, alternativesFor,
};

'use strict';
// 通用外部收件箱：Provider 条目 → 待归类队列 → 任务关联。
const crypto = require('crypto');
const { db, tx } = require('./db');
const { localDateStr } = require('./config');
const sm = require('./state-machine');
const keyword = require('./keyword');

const uuid = () => crypto.randomUUID();
const iso = (value) => (value instanceof Date ? value : new Date(value || Date.now())).toISOString();
const fail = (code, message, http = 400) => {
  throw Object.assign(new Error(message || code), { code, http });
};

function safeMedia(value) {
  if (Array.isArray(value)) return value;
  if (!value) return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function upsertExternalItem(providerId, item, at) {
  const ts = iso(at);
  const existing = db().prepare(
    'SELECT id FROM external_item WHERE provider_id = ? AND external_id = ?'
  ).get(providerId, item.externalId);
  const id = existing ? existing.id : uuid();
  db().prepare(
    `INSERT INTO external_item (
       id, provider_id, external_id, container_id, container_name, sender_name, sender_id,
       item_time, item_type, text, media, locator, degraded, source_valid, fetched_at
     ) VALUES (
       @id, @providerId, @externalId, @containerId, @containerName, @senderName, @senderId,
       @itemTime, @itemType, @text, @media, @locator, @degraded, @sourceValid, @ts
     )
     ON CONFLICT(provider_id, external_id) DO UPDATE SET
       container_id = COALESCE(excluded.container_id, external_item.container_id),
       container_name = COALESCE(excluded.container_name, external_item.container_name),
       sender_name = COALESCE(excluded.sender_name, external_item.sender_name),
       sender_id = COALESCE(excluded.sender_id, external_item.sender_id),
       item_time = COALESCE(excluded.item_time, external_item.item_time),
       item_type = COALESCE(excluded.item_type, external_item.item_type),
       text = COALESCE(excluded.text, external_item.text),
       media = CASE WHEN excluded.media IS NOT NULL AND excluded.media != '[]'
                    THEN excluded.media ELSE external_item.media END,
       locator = COALESCE(excluded.locator, external_item.locator),
       degraded = COALESCE(excluded.degraded, external_item.degraded),
       source_valid = excluded.source_valid,
       fetched_at = excluded.fetched_at`
  ).run({
    id,
    providerId,
    externalId: item.externalId,
    containerId: item.containerId || null,
    containerName: item.containerName || null,
    senderName: item.senderName || null,
    senderId: item.senderId || null,
    itemTime: item.itemTime || null,
    itemType: item.itemType || 'text',
    text: item.text || null,
    media: JSON.stringify(safeMedia(item.media)),
    locator: item.locator || null,
    degraded: item.degraded || null,
    sourceValid: item.sourceValid === false ? 0 : 1,
    ts,
  });
  return id;
}

function upsertContainer(providerId, container, at) {
  const ts = iso(at);
  db().prepare(
    `INSERT INTO external_container (provider_id, container_id, title, metadata, updated_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(provider_id, container_id) DO UPDATE SET
       title = COALESCE(excluded.title, external_container.title),
       metadata = COALESCE(excluded.metadata, external_container.metadata),
       updated_at = excluded.updated_at`
  ).run(
    providerId,
    container.externalId,
    container.title || null,
    container.metadata ? JSON.stringify(container.metadata) : null,
    ts,
  );
}

function corpusFor(providerId, containerId, excludeExternalId, limit = 200) {
  if (!containerId) return [];
  return db().prepare(
    `SELECT text FROM external_item
      WHERE provider_id = ? AND container_id = ? AND text IS NOT NULL AND external_id != ?
      ORDER BY fetched_at DESC LIMIT ?`
  ).all(providerId, containerId, excludeExternalId, limit).map((row) => row.text);
}

function ingestBundle({
  providerId,
  items = [],
  containers = [],
  invalidExternalIds = [],
  paging = {},
  full = true,
  bundleId = null,
  at = new Date(),
} = {}) {
  if (!providerId) fail('PROVIDER_REQUIRED');
  const ts = iso(at);
  const seen = [];
  const result = tx(() => {
    for (const container of containers) {
      if (container && container.externalId) upsertContainer(providerId, container, ts);
    }
    for (const item of items) {
      if (!item || !item.externalId) continue;
      const itemId = upsertExternalItem(providerId, item, ts);
      db().prepare(
        `INSERT INTO external_item_state (
           provider_id, external_id, container_id, first_seen_at, last_seen_at, item_id
         ) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(provider_id, external_id) DO UPDATE SET
           container_id = COALESCE(excluded.container_id, external_item_state.container_id),
           last_seen_at = excluded.last_seen_at,
           item_id = COALESCE(excluded.item_id, external_item_state.item_id),
           dropped_at = NULL`
      ).run(providerId, item.externalId, item.containerId || null, ts, ts, itemId);
      seen.push(item.externalId);
    }
    for (const externalId of invalidExternalIds) {
      db().prepare(
        'UPDATE external_item SET source_valid = 0 WHERE provider_id = ? AND external_id = ?'
      ).run(providerId, externalId);
    }

    let dropped = 0;
    let ignoredCleared = 0;
    const enrichFailures = Array.isArray(paging.enrichFailures) ? paging.enrichFailures : [];
    const mayInfer = full === true && paging.complete === true && !paging.partial
      && !(paging.failures || []).length;
    if (mayInfer) {
      const keep = new Set(seen);
      const active = db().prepare(
        `SELECT external_id FROM external_item_state
          WHERE provider_id = ? AND dropped_at IS NULL AND ignored = 0`
      ).all(providerId);
      const mark = db().prepare(
        `UPDATE external_item_state SET dropped_at = ?, last_bundle_id = ?
          WHERE provider_id = ? AND external_id = ?`
      );
      for (const row of active) {
        if (!keep.has(row.external_id)) {
          mark.run(ts, bundleId, providerId, row.external_id);
          dropped += 1;
        }
      }
      const ignored = db().prepare(
        `SELECT external_id FROM external_item_state WHERE provider_id = ? AND ignored = 1`
      ).all(providerId);
      const clearIgnored = db().prepare(
        `UPDATE external_item_state
            SET ignored = 0, dropped_at = COALESCE(dropped_at, ?), last_bundle_id = ?
          WHERE provider_id = ? AND external_id = ? AND ignored = 1`
      );
      for (const row of ignored) {
        if (!keep.has(row.external_id)) {
          clearIgnored.run(ts, bundleId, providerId, row.external_id);
          ignoredCleared += 1;
        }
      }
    }
    return {
      read: items.length,
      enriched: items.length,
      incomplete: !mayInfer || enrichFailures.length > 0,
      dropped,
      ignoredCleared,
      paging: {
        complete: Boolean(paging.complete),
        hasMore: Boolean(paging.hasMore),
        stopReason: paging.stopReason || null,
        failures: Array.isArray(paging.failures) ? paging.failures : [],
        enrichFailures,
      },
    };
  });
  return { ...result, at: ts };
}

function queue({ providerId = null, limit = 50, offset = 0, includeDropped = false } = {}) {
  return tx(() => {
    const where = ['eis.ignored = 0', includeDropped ? '1 = 1' : 'eis.dropped_at IS NULL'];
    const params = [];
    if (providerId) {
      where.push('eis.provider_id = ?');
      params.push(providerId);
    }
    const rows = db().prepare(
      `SELECT eis.provider_id, eis.external_id, eis.first_seen_at, eis.dropped_at, ei.*,
              et.id AS existing_task_id, et.title AS existing_task_title, et.status AS existing_task_status
         FROM external_item_state eis
         JOIN external_item ei ON ei.id = eis.item_id
         LEFT JOIN task et ON et.id = (
           SELECT tei.task_id
             FROM task_external_item tei
            WHERE tei.item_id = ei.id
            ORDER BY CASE WHEN tei.role = 'source' THEN 0 ELSE 1 END, tei.added_at ASC, tei.rowid ASC
            LIMIT 1
         )
        WHERE ${where.join(' AND ')}
        ORDER BY ei.item_time DESC, ei.id DESC LIMIT ? OFFSET ?`
    ).all(...params, limit, offset);
    return rows.map((row) => ({
      itemId: row.id,
      providerId: row.provider_id,
      externalId: row.external_id,
      containerId: row.container_id,
      containerName: row.container_name,
      senderName: row.sender_name,
      itemTime: row.item_time,
      itemType: row.item_type,
      text: row.text,
      media: safeMedia(row.media),
      locator: row.locator,
      firstSeenAt: row.first_seen_at,
      degraded: rowDegraded(row),
      alternatives: alternativesFor(row.text, row.locator),
      suggestion: suggestTitle(row.text),
      existingTask: row.existing_task_id
        ? { id: row.existing_task_id, title: row.existing_task_title, status: row.existing_task_status }
        : null,
    }));
  });
}

function queueCount({ providerId = null, includeDropped = false } = {}) {
  const where = ['ignored = 0', includeDropped ? '1 = 1' : 'dropped_at IS NULL'];
  const params = [];
  if (providerId) {
    where.push('provider_id = ?');
    params.push(providerId);
  }
  return db().prepare(
    `SELECT COUNT(*) AS n FROM external_item_state WHERE ${where.join(' AND ')}`
  ).get(...params).n;
}

const DEGRADED_HINT = {
  'no-text': '该条没有可搜索文本，请按发送人和日期查找',
  short: '定位信息较短，可能命中多条，可结合发送人和日期查找',
  ok: null,
};

function rowDegraded(row) {
  const level = row.locator ? (row.degraded || 'ok') : 'no-text';
  return { level, hint: DEGRADED_HINT[level] || null };
}

function alternativesFor(text, chosen) {
  if (!text) return [];
  return keyword.candidates(text)
    .map((candidate) => candidate.text)
    .filter((value) => value && value !== chosen)
    .slice(0, 4);
}

function suggestTitle(text) {
  const clean = keyword.normalize(text);
  if (!clean) return null;
  return clean.length > 40 ? `${clean.slice(0, 40)}…` : clean;
}

function resolveItem(providerId, ref) {
  if (providerId) {
    return db().prepare(
      'SELECT * FROM external_item WHERE provider_id = ? AND (id = ? OR external_id = ?)'
    ).get(providerId, ref, ref);
  }
  return db().prepare('SELECT * FROM external_item WHERE id = ?').get(ref);
}

function convert({ providerId, externalId, title, enterToday = false, keepExternal = false, at = new Date() } = {}) {
  if (!providerId || !externalId) fail('EXTERNAL_ITEM_REQUIRED');
  const ts = iso(at);
  return tx(() => {
    const item = resolveItem(providerId, externalId);
    if (!item) fail('EXTERNAL_ITEM_NOT_FOUND', null, 404);
    const finalTitle = (title && title.trim()) || suggestTitle(item.text) || '（未命名任务）';
    const task = sm.createTask({
      title: finalTitle,
      sourceKind: 'external',
      sourceProviderId: providerId,
      at: new Date(ts),
    });
    db().prepare(
      `INSERT INTO task_external_item (task_id, item_id, role, added_at)
       VALUES (?, ?, 'source', ?) ON CONFLICT (task_id, item_id) DO NOTHING`
    ).run(task.id, item.id, ts);
    if (enterToday) sm.enterWorkday(task.id, localDateStr(new Date(ts)), new Date(ts));
    db().prepare(
      `UPDATE external_item_state SET last_seen_at = ?
        WHERE provider_id = ? AND external_id = ?`
    ).run(ts, providerId, externalId);
    return {
      task: sm.byId(task.id),
      needsAcknowledge: !keepExternal,
      detail: sm.detail(task.id),
    };
  });
}

function addTaskItem(taskId, { providerId = null, externalId = null, itemId = null, role = 'context' } = {}) {
  if (!itemId && (!providerId || !externalId)) fail('EXTERNAL_ITEM_REQUIRED');
  const ts = iso(new Date());
  return tx(() => {
    if (!sm.byId(taskId)) fail('TASK_NOT_FOUND', null, 404);
    const item = resolveItem(providerId, itemId || externalId);
    if (!item) fail('EXTERNAL_ITEM_NOT_FOUND', null, 404);
    db().prepare(
      `INSERT INTO task_external_item (task_id, item_id, role, added_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(task_id, item_id) DO UPDATE SET role = excluded.role`
    ).run(taskId, item.id, role, ts);
    db().prepare('UPDATE task SET updated_at = ? WHERE id = ?').run(ts, taskId);
    return sm.detail(taskId);
  });
}

function markAcknowledged(providerId, externalId, at = new Date()) {
  const ts = iso(at);
  return tx(() => {
    const item = resolveItem(providerId, externalId);
    if (!item) return { ok: false, code: 'EXTERNAL_ITEM_NOT_FOUND' };
    db().prepare(
      `UPDATE external_item_state
          SET acknowledged_at = ?, dropped_at = COALESCE(dropped_at, ?), last_bundle_id = ?
        WHERE provider_id = ? AND external_id = ?`
    ).run(ts, ts, 'local-ack', providerId, externalId);
    return { ok: true, itemId: item.id };
  });
}

function ignore(providerId, externalId, at = new Date()) {
  if (!providerId || !externalId) fail('EXTERNAL_ITEM_REQUIRED');
  const ts = iso(at);
  return tx(() => {
    const item = resolveItem(providerId, externalId);
    if (!item) fail('EXTERNAL_ITEM_NOT_FOUND', null, 404);
    db().prepare(
      `INSERT INTO external_item_state (
         provider_id, external_id, container_id, first_seen_at, last_seen_at, ignored, item_id
       ) VALUES (?, ?, ?, ?, ?, 1, ?)
       ON CONFLICT(provider_id, external_id) DO UPDATE SET
         ignored = 1, last_seen_at = excluded.last_seen_at, item_id = excluded.item_id`
    ).run(providerId, externalId, item.container_id || null, ts, ts, item.id);
    return { ok: true };
  });
}

module.exports = {
  ingestBundle,
  queue,
  queueCount,
  convert,
  addTaskItem,
  suggestTitle,
  markAcknowledged,
  ignore,
  upsertExternalItem,
  resolveItem,
  corpusFor,
  rowDegraded,
  alternativesFor,
};

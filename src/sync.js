'use strict';
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { cfg } = require('./config');
const dbm = require('./db');
const { resolveMedia, sha256File } = require('./media');
const { createDw, readDw } = require('./dw-archive');
const providers = require('./providers/registry');

const FORMAT = 'daily-work-dw';
const FORMAT_VERSION = 2;

const TABLES = {
  workday: ['id', 'work_date', 'open_at', 'close_at'],
  task: ['id', 'title', 'status', 'note', 'source_kind', 'source_provider_id', 'created_at', 'updated_at'],
  tag: ['id', 'name', 'position', 'created_at'],
  task_tag: ['task_id', 'tag_id'],
  external_item: ['id', 'provider_id', 'external_id', 'container_id', 'container_name', 'sender_name', 'sender_id',
    'item_time', 'item_type', 'text', 'media', 'locator', 'degraded', 'source_valid', 'fetched_at'],
  task_external_item: ['task_id', 'item_id', 'role', 'added_at'],
  work_log: ['id', 'task_id', 'work_date', 'created_at'],
  session: ['id', 'task_id', 'start_at', 'end_at', 'zero_length', 'created_at', 'work_date', 'close_reason'],
  status_history: ['id', 'task_id', 'from_status', 'to_status', 'reason', 'at'],
};

const DELETE_ORDER = ['task_external_item', 'status_history', 'session', 'work_log', 'task_tag', 'task', 'tag', 'workday'];
const INSERT_ORDER = ['workday', 'tag', 'task', 'external_item', 'task_external_item', 'task_tag', 'work_log', 'session', 'status_history'];

function fail(code, message, http = 400) {
  throw Object.assign(new Error(message || code), { code, http });
}

function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(',')}}`;
}

function sha256Text(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function currentSchemaVersion() {
  const row = dbm.db().prepare(
    "SELECT value FROM dwq_meta WHERE key LIKE 'migration:%' ORDER BY value DESC LIMIT 1"
  ).get();
  return row ? row.value : null;
}

function providerIdentities() {
  const identities = {};
  for (const provider of providers.enabled()) {
    if (typeof provider.identityFingerprint === 'function') {
      identities[provider.id] = provider.identityFingerprint();
    }
  }
  return identities;
}

function safeMediaJson(value) {
  if (!value) return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function rowMediaKeys(row) {
  return safeMediaJson(row.media)
    .map((item) => item && typeof item.key === 'string' ? item.key : null)
    .filter(Boolean);
}

function readLocalTables() {
  const handle = dbm.db();
  const tables = {};
  for (const [table, columns] of Object.entries(TABLES)) {
    if (table === 'external_item') {
      tables[table] = handle.prepare(
        `SELECT ${columns.map((column) => `ei.${column}`).join(', ')}
           FROM external_item ei
          WHERE EXISTS (SELECT 1 FROM task_external_item tei WHERE tei.item_id = ei.id)
          ORDER BY ei.id`
      ).all();
    } else {
      const order = table === 'workday' ? 'work_date, id' : columns.join(', ');
      tables[table] = handle.prepare(
        `SELECT ${columns.join(', ')} FROM ${table} ORDER BY ${order}`
      ).all();
    }
  }
  return tables;
}

function mediaMetadata(tables) {
  const byKey = new Map();
  for (const row of tables.external_item) {
    for (const key of rowMediaKeys(row)) {
      if (!/^[a-f0-9]{64}(?:\.[a-z0-9]{1,8})?$/.test(key)) fail('MEDIA_KEY_INVALID', `媒体键不合法：${key}`);
      const file = resolveMedia(cfg.mediaDir, key);
      if (!file) fail('MEDIA_NOT_FOUND', `同步数据引用的媒体不存在：${key}`, 409);
      if (!byKey.has(key)) {
        byKey.set(key, { key, sha256: sha256File(file), size: fs.statSync(file).size });
      }
    }
  }
  return Array.from(byKey.values()).sort((a, b) => a.key.localeCompare(b.key));
}

function computeRevision(tables, media) {
  return sha256Text(stableStringify({
    tables,
    media: media.map((item) => ({ key: item.key, sha256: item.sha256, size: item.size }))
      .sort((a, b) => a.key.localeCompare(b.key)),
  }));
}

function localSnapshot() {
  const tables = readLocalTables();
  const media = mediaMetadata(tables);
  return { tables, media, revision: computeRevision(tables, media) };
}

function syncState() {
  return dbm.db().prepare('SELECT * FROM sync_state WHERE id = 1').get() || null;
}

function tablesEmpty(tables) {
  return Object.values(tables).every((rows) => rows.length === 0);
}

function exportPackage({ at = new Date() } = {}) {
  const snapshot = localSnapshot();
  const oldState = syncState();
  const datasetId = oldState ? oldState.dataset_id : crypto.randomUUID();
  const deviceId = oldState ? oldState.device_id : crypto.randomUUID();
  const manifest = {
    format: FORMAT,
    formatVersion: FORMAT_VERSION,
    schemaVersion: currentSchemaVersion(),
    datasetId,
    baseRevision: oldState ? oldState.current_revision : null,
    revision: snapshot.revision,
    providerIdentities: providerIdentities(),
    exportedByDeviceId: deviceId,
    exportedAt: at.toISOString(),
    tables: Object.fromEntries(Object.entries(snapshot.tables).map(([name, rows]) => [name, rows.length])),
    media: snapshot.media,
  };
  const entries = [
    { name: 'manifest.json', data: Buffer.from(JSON.stringify(manifest), 'utf8') },
    { name: 'data.json', data: Buffer.from(JSON.stringify({ tables: snapshot.tables }), 'utf8') },
  ];
  for (const item of snapshot.media) {
    const file = resolveMedia(cfg.mediaDir, item.key);
    if (!file) fail('MEDIA_NOT_FOUND', `同步数据引用的媒体不存在：${item.key}`, 409);
    const data = fs.readFileSync(file);
    if (sha256File(file) !== item.sha256) fail('MEDIA_HASH_MISMATCH', `媒体内容与文件名校验不一致：${item.key}`, 409);
    entries.push({ name: `media/${item.key}`, data, store: true });
  }
  const buffer = createDw(entries);
  dbm.db().prepare(
    `INSERT INTO sync_state (id, dataset_id, device_id, current_revision, last_export_at)
     VALUES (1, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       dataset_id = excluded.dataset_id,
       device_id = excluded.device_id,
       current_revision = excluded.current_revision,
       last_export_at = excluded.last_export_at`
  ).run(datasetId, deviceId, snapshot.revision, at.toISOString());
  return { buffer, manifest };
}

function plainObject(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail('DW_INVALID', `${label} 格式错误`);
}

function validateTables(tables) {
  plainObject(tables, 'tables');
  const names = Object.keys(tables).sort();
  const expected = Object.keys(TABLES).sort();
  if (stableStringify(names) !== stableStringify(expected)) fail('DW_INVALID', '同步表集合与当前格式不一致');
  for (const [table, columns] of Object.entries(TABLES)) {
    if (!Array.isArray(tables[table])) fail('DW_INVALID', `${table} 必须是数组`);
    for (const row of tables[table]) {
      plainObject(row, `${table} 记录`);
      if (stableStringify(Object.keys(row).sort()) !== stableStringify([...columns].sort())) {
        fail('DW_INVALID', `${table} 记录字段不一致`);
      }
      for (const column of columns) {
        const value = row[column];
        if (value !== null && typeof value !== 'string' && typeof value !== 'number') {
          fail('DW_INVALID', `${table}.${column} 值类型不合法`);
        }
      }
    }
  }
}

function parseManifest(files) {
  let manifest;
  let data;
  try {
    manifest = JSON.parse(files.get('manifest.json').toString('utf8'));
    data = JSON.parse(files.get('data.json').toString('utf8'));
  } catch {
    fail('DW_INVALID', '.dw 内的 manifest 或 data 不是合法 JSON');
  }
  plainObject(manifest, 'manifest');
  plainObject(data, 'data');
  if (manifest.format !== FORMAT || manifest.formatVersion !== FORMAT_VERSION) {
    fail('DW_VERSION_UNSUPPORTED', '.dw 格式版本不受支持');
  }
  if (manifest.schemaVersion !== currentSchemaVersion()) {
    fail('DW_SCHEMA_UNSUPPORTED', `.dw 数据库版本 ${manifest.schemaVersion} 与本机 ${currentSchemaVersion()} 不一致`);
  }
  if (typeof manifest.datasetId !== 'string' || !manifest.datasetId.trim()
    || (manifest.baseRevision !== null && !/^[a-f0-9]{64}$/.test(String(manifest.baseRevision || '')))
    || !/^[a-f0-9]{64}$/.test(String(manifest.revision || ''))
    || !manifest.providerIdentities || typeof manifest.providerIdentities !== 'object'
    || Array.isArray(manifest.providerIdentities)
    || typeof manifest.exportedAt !== 'string') {
    fail('DW_INVALID', '.dw manifest 字段不合法');
  }
  for (const [providerId, fingerprint] of Object.entries(manifest.providerIdentities)) {
    if (!/^[a-f0-9]{64}$/.test(String(fingerprint || ''))) {
      fail('DW_INVALID', '.dw Provider 身份指纹不合法');
    }
    const provider = providers.get(providerId);
    if (typeof provider.identityFingerprint !== 'function') {
      fail('PROVIDER_NOT_SUPPORTED', `.dw 包含当前版本不支持的来源：${providerId}`, 409);
    }
    if (provider.identityFingerprint() !== fingerprint) {
      fail('PROVIDER_IDENTITY_MISMATCH', `.dw 来自其它 ${provider.displayName || providerId} 身份，拒绝导入`, 403);
    }
  }
  if (!Array.isArray(manifest.media)) fail('DW_INVALID', '.dw media 清单不合法');
  const media = [];
  const mediaKeys = new Set();
  for (const item of manifest.media) {
    if (!item || !/^[a-f0-9]{64}(?:\.[a-z0-9]{1,8})?$/.test(String(item.key || ''))
      || !/^[a-f0-9]{64}$/.test(String(item.sha256 || ''))
      || item.sha256 !== String(item.key).slice(0, 64)
      || !Number.isSafeInteger(item.size) || item.size < 0 || mediaKeys.has(item.key)) {
      fail('DW_INVALID', '.dw media 条目不合规');
    }
    const archiveName = `media/${item.key}`;
    const blob = files.get(archiveName);
    if (!blob || blob.length !== item.size || sha256Text(blob) !== item.sha256) {
      fail('DW_MEDIA_MISMATCH', `媒体文件校验失败：${item.key}`);
    }
    mediaKeys.add(item.key);
    media.push({ key: item.key, sha256: item.sha256, size: item.size });
  }
  const mediaEntries = Array.from(files.keys()).filter((name) => name.startsWith('media/'));
  if (mediaEntries.length !== mediaKeys.size || mediaEntries.some((name) => !mediaKeys.has(name.slice(6)))) {
    fail('DW_INVALID', '.dw 含未声明的媒体文件');
  }
  validateTables(data.tables);
  for (const row of data.tables.external_item) {
    for (const key of rowMediaKeys(row)) {
      if (!mediaKeys.has(key)) fail('DW_INVALID', `消息引用的媒体未随包导出：${key}`);
    }
  }
  const revision = computeRevision(data.tables, media);
  if (revision !== manifest.revision) fail('DW_REVISION_MISMATCH', '.dw 内容与 manifest 版本不一致');
  return { manifest, tables: data.tables, media, files };
}

function readPackage(buffer) {
  const files = readDw(buffer);
  if (!files.has('manifest.json') || !files.has('data.json')) fail('DW_INVALID', '.dw 缺少必需文件');
  return parseManifest(files);
}

function planForPackage(parsed) {
  const local = localSnapshot();
  const state = syncState();
  const localEmpty = tablesEmpty(local.tables);
  const sameDataset = Boolean(state && state.dataset_id === parsed.manifest.datasetId);
  const localClean = Boolean(state && local.revision === state.current_revision);
  let mode;
  if (state && sameDataset && local.revision === parsed.manifest.revision) {
    mode = 'already-current';
  } else if (localEmpty) {
    mode = 'seed';
  } else if (state && sameDataset && localClean && parsed.manifest.baseRevision === state.current_revision) {
    mode = 'fast-forward';
  } else {
    mode = 'overwrite-required';
  }
  return {
    mode,
    localRevision: local.revision,
    localClean,
    sameDataset,
    package: {
      datasetId: parsed.manifest.datasetId,
      baseRevision: parsed.manifest.baseRevision,
      revision: parsed.manifest.revision,
      schemaVersion: parsed.manifest.schemaVersion,
      exportedAt: parsed.manifest.exportedAt,
      counts: parsed.manifest.tables,
      mediaCount: parsed.media.length,
    },
  };
}

function inspectPackage(buffer) {
  return planForPackage(readPackage(buffer));
}

function timestampForPath(at) {
  return at.toISOString().replace(/[-:.]/g, '').replace('Z', '');
}

function backupBeforeOverwrite(at) {
  const backupsDir = process.env.DWQ_BACKUP_DIR
    ? path.resolve(process.env.DWQ_BACKUP_DIR)
    : path.resolve(cfg.dataDir, '..', 'backups');
  const target = path.join(backupsDir, `pre-import-${timestampForPath(at)}`);
  fs.mkdirSync(target, { recursive: true });
  const dbTarget = path.join(target, 'worklog.db');
  dbm.db().exec(`VACUUM INTO '${dbTarget.replace(/'/g, "''")}'`);
  if (fs.existsSync(cfg.mediaDir)) fs.cpSync(cfg.mediaDir, path.join(target, 'media'), { recursive: true });
  fs.writeFileSync(path.join(target, 'manifest.json'), JSON.stringify({
    format: 'daily-work-pre-import-backup/1', createdAt: at.toISOString(), database: 'worklog.db', media: 'media',
  }, null, 2) + '\n', 'utf8');
  return target;
}

function stageMedia(media, files) {
  const added = [];
  fs.mkdirSync(cfg.mediaDir, { recursive: true });
  for (const item of media) {
    const destination = resolveMedia(cfg.mediaDir, item.key)
      || path.join(cfg.mediaDir, item.key);
    if (fs.existsSync(destination)) {
      if (sha256File(destination) !== item.sha256) fail('MEDIA_HASH_MISMATCH', `本机媒体文件与导入哈希冲突：${item.key}`);
      continue;
    }
    const temp = path.join(cfg.mediaDir, `.${item.key}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`);
    fs.writeFileSync(temp, files.get(`media/${item.key}`));
    fs.renameSync(temp, destination);
    added.push(destination);
  }
  return added;
}

function upsertExternalItem(handle, row, actualId) {
  const columns = TABLES.external_item;
  handle.prepare(
    `INSERT INTO external_item (${columns.join(', ')})
     VALUES (${columns.map((column) => `@${column}`).join(', ')})
     ON CONFLICT(id) DO UPDATE SET
       ${columns.filter((column) => column !== 'id').map((column) => `${column} = excluded.${column}`).join(', ')}`
  ).run({ ...row, id: actualId });
}

function updateExternalItem(handle, row, actualId) {
  const columns = TABLES.external_item.filter((column) => column !== 'id');
  handle.prepare(
    `UPDATE external_item SET ${columns.map((column) => `${column} = @${column}`).join(', ')} WHERE id = @id`
  ).run({ ...row, id: actualId });
}

function remainingMediaKeys(handle) {
  const keys = new Set();
  for (const row of handle.prepare('SELECT media FROM external_item').all()) {
    for (const key of rowMediaKeys(row)) keys.add(key);
  }
  return keys;
}

function applyImportPackage(buffer, { allowOverwrite = false, at = new Date() } = {}) {
  const parsed = readPackage(buffer);
  const plan = planForPackage(parsed);
  if (plan.mode === 'already-current') {
    return { mode: plan.mode, imported: false, package: plan.package, backup: null, mediaRemoved: [] };
  }
  if (plan.mode === 'overwrite-required' && !allowOverwrite) {
    fail('SYNC_OVERWRITE_REQUIRED', '检测到两台电脑并行修改，需要确认覆盖本机同步数据', 409);
  }
  const backup = plan.mode === 'overwrite-required' ? backupBeforeOverwrite(at) : null;
  const addedMedia = stageMedia(parsed.media, parsed.files);
  let mediaRemoved = [];
  try {
    mediaRemoved = dbm.tx(() => {
      const handle = dbm.db();
      const oldTaskMedia = new Set();
      for (const row of handle.prepare(
        `SELECT ei.media FROM external_item ei
          WHERE EXISTS (SELECT 1 FROM task_external_item tei WHERE tei.item_id = ei.id)`
      ).all()) {
        for (const key of rowMediaKeys(row)) oldTaskMedia.add(key);
      }
      for (const table of DELETE_ORDER) handle.prepare(`DELETE FROM ${table}`).run();

      const itemIdMap = new Map();
      for (const row of parsed.tables.external_item) {
        const byExternalId = handle.prepare(
          'SELECT id FROM external_item WHERE provider_id = ? AND external_id = ?'
        ).get(row.provider_id, row.external_id);
        let actualId;
        if (byExternalId) {
          actualId = byExternalId.id;
          updateExternalItem(handle, row, actualId);
        } else {
          const byId = handle.prepare('SELECT provider_id, external_id FROM external_item WHERE id = ?').get(row.id);
          actualId = byId ? crypto.randomUUID() : row.id;
          upsertExternalItem(handle, row, actualId);
        }
        itemIdMap.set(row.id, actualId);
      }

      for (const table of INSERT_ORDER) {
        if (table === 'external_item') continue;
        const columns = TABLES[table];
        const statement = handle.prepare(
          `INSERT INTO ${table} (${columns.join(', ')})
           VALUES (${columns.map((column) => `@${column}`).join(', ')})`
        );
        for (const row of parsed.tables[table]) {
          statement.run(table === 'task_external_item'
            ? { ...row, item_id: itemIdMap.get(row.item_id) || row.item_id }
            : row);
        }
      }
      handle.prepare(
        `DELETE FROM external_item
          WHERE NOT EXISTS (SELECT 1 FROM task_external_item tei WHERE tei.item_id = external_item.id)
            AND NOT EXISTS (SELECT 1 FROM external_item_state eis WHERE eis.item_id = external_item.id)`
      ).run();
      const existingState = handle.prepare('SELECT * FROM sync_state WHERE id = 1').get() || null;
      handle.prepare(
        `INSERT INTO sync_state
           (id, dataset_id, device_id, current_revision, last_import_at, last_import_mode)
         VALUES (1, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           dataset_id = excluded.dataset_id,
           current_revision = excluded.current_revision,
           last_import_at = excluded.last_import_at,
           last_import_mode = excluded.last_import_mode`
      ).run(
        parsed.manifest.datasetId,
        existingState ? existingState.device_id : crypto.randomUUID(),
        parsed.manifest.revision,
        at.toISOString(),
        plan.mode
      );
      const remaining = remainingMediaKeys(handle);
      const removed = Array.from(oldTaskMedia).filter((key) => !remaining.has(key));
      return removed;
    });
  } catch (error) {
    for (const file of addedMedia) {
      try { fs.unlinkSync(file); } catch { /* ignore */ }
    }
    throw error;
  }
  const mediaCleanupFailures = [];
  for (const key of mediaRemoved) {
    const file = resolveMedia(cfg.mediaDir, key);
    if (!file) continue;
    try { fs.unlinkSync(file); } catch (error) { mediaCleanupFailures.push({ key, code: error.code || 'MEDIA_DELETE_FAILED' }); }
  }
  return {
    mode: plan.mode,
    imported: true,
    package: plan.package,
    backup,
    mediaRemoved,
    mediaCleanupFailures,
  };
}

module.exports = {
  FORMAT, FORMAT_VERSION, TABLES, stableStringify, providerIdentities,
  exportPackage, inspectPackage, applyImportPackage, readLocalTables, localSnapshot,
};

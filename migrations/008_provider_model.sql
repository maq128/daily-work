-- 0.5.0：外部来源模型。现有钉钉数据一次性迁入通用表，不保留旧表或运行时兼容层。
CREATE TABLE IF NOT EXISTS external_item (
  id             TEXT PRIMARY KEY,
  provider_id    TEXT NOT NULL,
  external_id    TEXT NOT NULL,
  container_id   TEXT,
  container_name TEXT,
  sender_name    TEXT,
  sender_id      TEXT,
  item_time      TEXT,
  item_type      TEXT,
  text           TEXT,
  media          TEXT,
  locator        TEXT,
  degraded       TEXT,
  source_valid   INTEGER NOT NULL DEFAULT 1,
  fetched_at     TEXT NOT NULL,
  UNIQUE (provider_id, external_id)
);
CREATE INDEX IF NOT EXISTS ix_external_item_container
  ON external_item (provider_id, container_id);

CREATE TABLE IF NOT EXISTS external_item_state (
  provider_id    TEXT NOT NULL,
  external_id    TEXT NOT NULL,
  container_id   TEXT,
  first_seen_at  TEXT NOT NULL,
  last_seen_at   TEXT NOT NULL,
  ignored        INTEGER NOT NULL DEFAULT 0,
  dropped_at     TEXT,
  acknowledged_at TEXT,
  last_bundle_id TEXT,
  item_id        TEXT REFERENCES external_item(id) ON DELETE SET NULL,
  PRIMARY KEY (provider_id, external_id)
);
CREATE INDEX IF NOT EXISTS ix_external_state_drop
  ON external_item_state (provider_id, dropped_at, ignored);

CREATE TABLE IF NOT EXISTS external_container (
  provider_id    TEXT NOT NULL,
  container_id   TEXT NOT NULL,
  title          TEXT,
  metadata       TEXT,
  updated_at     TEXT NOT NULL,
  PRIMARY KEY (provider_id, container_id)
);

CREATE TABLE IF NOT EXISTS task_external_item (
  task_id  TEXT NOT NULL REFERENCES task(id) ON DELETE CASCADE,
  item_id  TEXT NOT NULL REFERENCES external_item(id) ON DELETE CASCADE,
  role     TEXT NOT NULL DEFAULT 'source',
  added_at TEXT NOT NULL,
  PRIMARY KEY (task_id, item_id)
);
CREATE INDEX IF NOT EXISTS ix_task_external_item_item
  ON task_external_item (item_id);

CREATE TABLE IF NOT EXISTS provider_sync_state (
  provider_id  TEXT PRIMARY KEY,
  cursor       TEXT,
  last_sync_at TEXT,
  last_error   TEXT,
  full_sync_at TEXT
);

CREATE TABLE IF NOT EXISTS provider_audit (
  id          TEXT PRIMARY KEY,
  at          TEXT NOT NULL,
  provider_id TEXT NOT NULL,
  external_id TEXT,
  actor       TEXT NOT NULL,
  outcome     TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_provider_audit_at ON provider_audit (at DESC);

-- 现有钉钉数据一次性迁入通用结构。
INSERT OR IGNORE INTO external_item (
  id, provider_id, external_id, container_id, container_name, sender_name, sender_id,
  item_time, item_type, text, media, locator, degraded, source_valid, fetched_at
)
SELECT
  id, 'dingtalk', open_message_id, open_conversation_id, group_title, sender_name, sender_id,
  msg_time, msg_type, snapshot_text, snapshot_media, jump_keyword, degraded, source_valid, fetched_at
FROM chat_message;

INSERT OR IGNORE INTO external_container (provider_id, container_id, title, metadata, updated_at)
SELECT
  'dingtalk', open_conversation_id, title,
  json_object('chatId', chat_id, 'corpId', corp_id), updated_at
FROM conversation_map;

INSERT OR IGNORE INTO external_item_state (
  provider_id, external_id, container_id, first_seen_at, last_seen_at,
  ignored, dropped_at, acknowledged_at, last_bundle_id, item_id
)
SELECT
  'dingtalk', open_message_id, open_conversation_id, first_seen_at, last_seen_at,
  ignored, dropped_at, NULL, last_bundle_id, chat_message_id
FROM favorite_seen;

INSERT OR IGNORE INTO task_external_item (task_id, item_id, role, added_at)
SELECT task_id, message_id, role, added_at FROM task_message;

INSERT OR IGNORE INTO provider_audit (id, at, provider_id, external_id, actor, outcome)
SELECT
  ga.id, ga.at, 'dingtalk', COALESCE(cm.open_message_id, ga.message_id), ga.actor, ga.outcome
FROM go_audit ga
LEFT JOIN chat_message cm ON cm.id = ga.message_id;

ALTER TABLE task ADD COLUMN source_kind TEXT NOT NULL DEFAULT 'manual';
ALTER TABLE task ADD COLUMN source_provider_id TEXT;
UPDATE task
SET source_kind = CASE WHEN source = 'manual' THEN 'manual' ELSE 'external' END,
    source_provider_id = CASE WHEN source = 'manual' THEN NULL ELSE 'dingtalk' END;

ALTER TABLE task DROP COLUMN favorite_cleared;
ALTER TABLE task DROP COLUMN favor_later;
ALTER TABLE task DROP COLUMN source;

DROP TABLE task_message;
DROP TABLE favorite_seen;
DROP TABLE chat_message;
DROP TABLE conversation_map;
DROP TABLE go_audit;

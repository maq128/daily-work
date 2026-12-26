-- 本机导出/导入同步状态。
CREATE TABLE IF NOT EXISTS sync_state (
  id               INTEGER PRIMARY KEY CHECK (id = 1),
  dataset_id       TEXT NOT NULL,
  device_id        TEXT NOT NULL,
  current_revision TEXT NOT NULL,
  last_export_at   TEXT,
  last_import_at   TEXT,
  last_import_mode TEXT
);

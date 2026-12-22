-- 0.3.0：移除 Runner 推送模式，只保留本机 dws 采集。
DROP TABLE IF EXISTS pending_action;

-- /go 凭证链接访问审计：只记消息内部 ID、调用者和结果类别，不记录 token/URL。
CREATE TABLE IF NOT EXISTS go_audit (
  id         TEXT PRIMARY KEY,
  at         TEXT NOT NULL,
  message_id TEXT,
  actor      TEXT NOT NULL,
  outcome    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_go_audit_at ON go_audit (at DESC);

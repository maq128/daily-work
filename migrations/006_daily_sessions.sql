-- 每日投入时段：工作日归属与跨日结算原因。
@check-column session work_date
ALTER TABLE session ADD COLUMN work_date TEXT;
@end-check
@check-column session close_reason
ALTER TABLE session ADD COLUMN close_reason TEXT;
@end-check

DROP INDEX IF EXISTS uq_session_open;
CREATE UNIQUE INDEX IF NOT EXISTS uq_session_open
  ON session (task_id)
  WHERE end_at IS NULL AND close_reason IS NULL;
CREATE INDEX IF NOT EXISTS ix_session_work_date ON session (task_id, work_date, start_at);

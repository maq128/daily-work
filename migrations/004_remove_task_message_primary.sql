-- 取消主引用概念：移除旧唯一索引和字段。
@require-column task_message is_primary
DROP INDEX IF EXISTS uq_task_message_primary;
ALTER TABLE task_message DROP COLUMN is_primary;
@end-require

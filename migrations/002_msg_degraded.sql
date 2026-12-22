-- 0.2.7：存储定位词质量标记（摄入时算一次，队列读取不再重算）
-- 该列需要"存在则跳过"，因为 SQLite 没有 ADD COLUMN IF NOT EXISTS。
-- 本文件使用迁移器的列存在性指令（指令名见 src/db.js 的 expandDirective），
-- 指令行不得出现在注释里——真机踩过：注释中的示例被当成真指令执行。
@check-column chat_message degraded
ALTER TABLE chat_message ADD COLUMN degraded TEXT;
@end-check
CREATE INDEX IF NOT EXISTS ix_chat_msg_degraded ON chat_message (degraded);

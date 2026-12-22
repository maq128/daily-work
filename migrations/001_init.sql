-- 001_init.sql · 日常工作记录 M1
-- 引擎：SQLite 3（better-sqlite3）。按需求设计文档 §9.1 + §9.4 方言映射改写，语义不变。
-- 幂等：全部 IF NOT EXISTS，可重复执行。
-- 前置：连接层已执行 PRAGMA foreign_keys=ON（见 src/db.js），否则下面的级联静默失效。

-- 任务本体
CREATE TABLE IF NOT EXISTS task (
  id                TEXT PRIMARY KEY,               -- 服务端 crypto.randomUUID()
  title             TEXT NOT NULL,
  status            TEXT NOT NULL CHECK (status IN ('todo','doing','done','hold')),
  note              TEXT,
  source            TEXT NOT NULL DEFAULT 'favorite', -- favorite | manual
  favorite_cleared  INTEGER NOT NULL DEFAULT 0,     -- FR-D11 归类后已取消收藏
  favor_later       INTEGER NOT NULL DEFAULT 0,     -- FR-D15 用户反选：保留该条收藏
  created_at        TEXT NOT NULL,                  -- UTC ISO-8601
  updated_at        TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_task_status   ON task (status, updated_at DESC);
CREATE INDEX IF NOT EXISTS ix_task_updated  ON task (updated_at DESC);

-- 投入时段：开始/完成时间不唯一（§3.3、I1）
CREATE TABLE IF NOT EXISTS session (
  id          TEXT PRIMARY KEY,
  task_id     TEXT NOT NULL REFERENCES task(id) ON DELETE CASCADE,
  start_at    TEXT NOT NULL,
  end_at      TEXT,                                 -- NULL = 未配对 = doing
  zero_length INTEGER NOT NULL DEFAULT 0,           -- R1：直接标完成补的空段
  created_at  TEXT NOT NULL
);
-- 不变式 I2：一个任务至多一条未配对时段
CREATE UNIQUE INDEX IF NOT EXISTS uq_session_open ON session (task_id) WHERE end_at IS NULL;
CREATE INDEX IF NOT EXISTS ix_session_task ON session (task_id, start_at DESC);

-- 每日引用（B 面板项），不变式 I3 同日归一
CREATE TABLE IF NOT EXISTS work_log (
  id         TEXT PRIMARY KEY,
  task_id    TEXT NOT NULL REFERENCES task(id) ON DELETE CASCADE,
  work_date  TEXT NOT NULL,                         -- 'YYYY-MM-DD'，服务端按 USER_TZ 计算
  created_at TEXT NOT NULL,
  UNIQUE (task_id, work_date)
);
CREATE INDEX IF NOT EXISTS ix_work_log_date ON work_log (work_date DESC);

-- 工作日（「开工」动作，FR-B5）
CREATE TABLE IF NOT EXISTS workday (
  id        TEXT PRIMARY KEY,
  work_date TEXT NOT NULL UNIQUE,
  open_at   TEXT NOT NULL,
  close_at  TEXT
);

-- 聊天消息：独立实体，可被多个任务引用（§3.2）；快照必存（原消息可能被撤回）
CREATE TABLE IF NOT EXISTS chat_message (
  id                   TEXT PRIMARY KEY,
  open_message_id      TEXT NOT NULL UNIQUE,
  open_conversation_id TEXT NOT NULL,
  group_title          TEXT,
  sender_name          TEXT,
  sender_id            TEXT,
  msg_time             TEXT,                        -- UTC ISO-8601
  msg_type             TEXT,                        -- text|image|richtext|video|file
  snapshot_text        TEXT,
  snapshot_media       TEXT,                        -- JSON 数组文本（禁存字节，见 §12.4.3）
  jump_keyword         TEXT,                        -- §8.3 默认定位词
  source_valid         INTEGER NOT NULL DEFAULT 1,  -- FR-C8 撤回/失效
  fetched_at           TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_chat_msg_conv ON chat_message (open_conversation_id);

-- 任务 ↔ 消息（0..N / 0..M）
CREATE TABLE IF NOT EXISTS task_message (
  task_id          TEXT NOT NULL REFERENCES task(id) ON DELETE CASCADE,
  message_id       TEXT NOT NULL REFERENCES chat_message(id) ON DELETE CASCADE,
  role             TEXT NOT NULL DEFAULT 'source',  -- source | context
  is_primary       INTEGER NOT NULL DEFAULT 0,      -- §9.3-6 回跳作用对象
  keyword_override TEXT,                            -- 用户为该任务覆盖的定位词
  added_at         TEXT NOT NULL,
  PRIMARY KEY (task_id, message_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_task_message_primary ON task_message (task_id) WHERE is_primary = 1;
CREATE INDEX IF NOT EXISTS ix_task_message_msg ON task_message (message_id);

-- 状态迁移历史（不变式 I5）
CREATE TABLE IF NOT EXISTS status_history (
  id          TEXT PRIMARY KEY,
  task_id     TEXT NOT NULL REFERENCES task(id) ON DELETE CASCADE,
  from_status TEXT,
  to_status   TEXT NOT NULL,
  reason      TEXT,                                 -- enter_workday|complete|hold|reopen|edit
  at          TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_history_task ON status_history (task_id, at DESC);

-- 收藏同步水位（只记"是否已呈现/已处理"，不记归属任务；§3.2、§10.4.2）
CREATE TABLE IF NOT EXISTS favorite_seen (
  open_message_id      TEXT PRIMARY KEY,
  open_conversation_id TEXT NOT NULL,
  first_seen_at        TEXT NOT NULL,
  last_seen_at         TEXT NOT NULL,
  ignored              INTEGER NOT NULL DEFAULT 0,  -- FR-D4
  dropped_at           TEXT,                        -- §10.4.2 仅 full&&complete 时推断
  last_bundle_id       TEXT,
  chat_message_id      TEXT REFERENCES chat_message(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS ix_seen_drop ON favorite_seen (dropped_at, ignored);

-- 出站动作队列（推送式备用；路径 1 下不使用，表结构保留 §10.4.3）
CREATE TABLE IF NOT EXISTS pending_action (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  kind       TEXT NOT NULL,                          -- 'favorite_cancel'
  payload    TEXT NOT NULL,
  task_id    TEXT,
  status     TEXT NOT NULL DEFAULT 'queued',         -- queued|running|done|failed|abandoned
  attempts   INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,                                   -- 只存错误类别码（§11.5）
  created_at TEXT, claimed_at TEXT, done_at TEXT
);

-- 群标识映射（§7 结论6）
CREATE TABLE IF NOT EXISTS conversation_map (
  open_conversation_id TEXT PRIMARY KEY,
  chat_id              TEXT,
  corp_id              TEXT,
  title                TEXT,
  updated_at           TEXT NOT NULL
);

-- 界面偏好（FR-F4、§6.5）
CREATE TABLE IF NOT EXISTS ui_preference (
  key        TEXT PRIMARY KEY,   -- splitter | a_tab | b_open_date | follow_focus
  value      TEXT NOT NULL,      -- JSON 文本
  updated_at TEXT NOT NULL
);

-- 迁移元数据
CREATE TABLE IF NOT EXISTS dwq_meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

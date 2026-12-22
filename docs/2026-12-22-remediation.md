# 2026-12-22 daily-work 0.3.0 整改记录

## 任务目标

根据当前设计与实现评估，对 `daily-work` 做一次进入 M2 前的整改：移除 Runner 推送模式和 `DWQ_INGEST_KEY`，优先使用 `better-sqlite3`，修复已确认的数据语义与安全问题，补齐媒体快照、备份恢复和 M2 所需读取接口。

## 实施方案

1. **数据库驱动**：安装 `better-sqlite3@13.2.0` 并设为默认驱动，保留 `node:sqlite` 兼容回退。
2. **采集边界**：删除推送模式配置、`/api/ingest`、`pending_action` 表和延迟取消收藏分支；采集只通过本机 `dws` 完成。
3. **本机安全边界**：禁止非回环 `HOST`；增加 Host、Origin、CSRF 请求头校验；`/api/doctor` 脱敏；`/go` 增加跨站拒绝与不含 token 的审计记录。
4. **数据正确性**：定位词覆盖改为任务级 `task_message.keyword_override`；延续项统一按 `USER_TZ` 本地日期判断；`doing` 统一经过开工校验；多字段任务更新改为单事务。
5. **采集与媒体**：采集器改为异步子进程，增加刷新互斥、并发富化、失败汇总；接入 `--download-resources --output-dir`，按 SHA-256 落盘媒体并标记失效来源，新增安全读取端点。
6. **备份恢复**：备份产物改为数据库、媒体和 manifest 的成套目录；恢复前校验哈希与数据库完整性；新增 `npm run restore`。
7. **M2 读取契约**：新增任务列表、工作日列表、队列分页与总数、任务级消息追加/定位词覆盖/主引用切换接口。
8. **文档收敛**：更新 README、`.env.example` 与本地设计文档，明确已取消的推送协议和当前实现口径。

## 执行结果

- 默认驱动已切换为 `better-sqlite3@13.2.0`，在 Windows/Node 24.13 上验证 WAL、外键、SQLite 3.54.1 和完整性检查；强制 `DWQ_DRIVER=node` 的回退路径也通过测试。
- Runner 推送模式、`DWQ_INGEST_KEY`、`/api/ingest`、`pending_action` 及相关配置已从运行代码中移除；旧数据库由 `003_remove_push_mode.sql` 删除队列表并新增 `go_audit`。
- 已修复评估中复现的午夜延续项重复、定位词跨任务污染、`doing` 绕过开工三个问题，并额外修复取消收藏参数错位和快照被空值覆盖的风险。
- 媒体下载、哈希落盘、临时目录清理、`source_valid=0` 标记和 `/api/media/:key` 已实现；自动化测试使用符合 `dws` 公开契约的桩验证。
- 数据库与媒体成套备份、哈希校验恢复已通过临时目录演练；非法保留份数会被拒绝。
- 非回环监听、无 CSRF 头的写请求、跨站 Origin、跨站 `/go` 导航和已移除的 `/api/ingest` 均有自动化测试。

## 验证结果

- `npm test`：86 项通过，0 失败。
- `npm run smoke`：13 项通过。
- `DWQ_DRIVER=node` 回退路径验证通过。
- 所有修改过的 JavaScript 文件通过 `node --check`，`git diff --check` 通过。

## 后续事项

- 使用一条真实收藏在目标机器验证 `dws --download-resources` 的实际 ledger 字段与媒体文件，确认桩契约与真实客户端一致。
- 开始 M2 前端实现：React + TypeScript + Vite 三面板、分隔条、焦点联动和写操作接入。
- M3 再接入 `/go` 前端、剪贴板一键和失败降级。
- 公网部署前需实现真正的登录会话与 HTTPS；当前版本继续强制只监听回环地址。

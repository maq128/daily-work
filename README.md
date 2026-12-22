# 日常工作记录（daily-work）· 0.3.0 + M2/M3 核心界面

本机单人工作记录服务，当前包含数据层、状态机、收件箱、本机 `dws` 采集、媒体快照、备份恢复，以及 React + TypeScript + Vite 的 A/B/C 三面板界面。M2 的展示、写操作、偏好持久化、可拖拽分隔条，以及 M3 的定位词复制与原群回跳动作已接通。

0.3.0 整改：默认使用 `better-sqlite3`；移除 Runner 推送模式和 `DWQ_INGEST_KEY`；服务只允许回环监听；补齐任务级定位词、时区延续、开工校验、媒体落盘与成套备份恢复。

## 0. 前置要求

| 项 | 要求 | 说明 |
|---|---|---|
| **Node.js** | **≥ 22.5**（当前验证 24.13） | 默认驱动 `better-sqlite3`；原生模块不可用时回退内置 `node:sqlite` |
| 磁盘 | ≥ 50 MB | 数据与媒体另计 |
| dws CLI | 已安装并登录 | 本机采集与取消收藏均通过 `dws` 执行 |
| 组织授权 | 企业已开启「CLI 访问管理」 | 请向组织管理员确认 |
| 钉钉客户端 | 运行中 | 仅回跳时需要（唤起客户端） |

## 1. 目录结构

```
daily-work/
├─ .env.example              配置模板（复制为 .env）
├─ .gitignore                排除 data/ *.db* backups/ .env
├─ migrations/               001 建表、002 定位词质量、003 移除推送队列并增加 /go 审计
├─ src/
│  ├─ driver.js                SQLite 驱动适配（better-sqlite3 优先，回退 node:sqlite）
│  ├─ config.js              环境变量、USER_TZ 日期计算
│  ├─ db.js                  连接层（WAL + foreign_keys 自检 + 迁移执行）
│  ├─ state-machine.js       状态机与不变式 I1–I5、§9.3 事务规则
│  ├─ inbox.js               收藏摄入、队列差集、转任务、§10.4.2 消失推断
│  ├─ keyword.js             §8.3 定位词提取
│  ├─ collector.js           异步调用 dws、分页/富化/媒体下载 ledger
│  ├─ media.js               媒体内容寻址落盘与安全读取
│  ├─ server.js              HTTP API + /go 进群链接端点
│  ├─ doctor.js / migrate.js 自检与迁移 CLI
├─ scripts/e2e-smoke.js      端到端冒烟（使用 dws 桩，不接触真实数据）
├─ scripts/backup.js         数据库 + 媒体目录成套备份
├─ scripts/restore.js        哈希校验后恢复到指定目录
├─ scripts/collect-probe.js  路径 1 子进程探针（供 test/collect-child）
├─ web/                      M2 前端（React + TypeScript + Vite）
│  ├─ src/                   A 任务列表、B 工作日、C 任务详情与 API 客户端
│  └─ dist/                  生产构建产物（不提交 Git）
└─ test/                     node:test 单测
```

## 2. 安装与启动（Windows PowerShell）

```powershell
Set-Location .\daily-work

# 0) 先确认 Node 版本 ≥ 22.5
node -v

# 1) 安装后端与前端依赖（express + better-sqlite3 + React/Vite）
npm install
npm --prefix web install

# 2) dws（已装可跳过；组织需已开启「CLI 访问管理」）
npm install -g dingtalk-workspace-cli --registry=https://registry.npmmirror.com
dws auth login
dws profile list         # 复制 profile 列，形如 corpId:userId

# 3) 配置并自检
copy .env.example .env   # 编辑 .env，填入 DWQ_PROFILE
npm run doctor           # 期望全 PASS（本机首次跑必做）
npm run migrate          # 期望 schema=003_remove_push_mode / integrity ok
npm test                 # 当前 86 项全部通过
npm run smoke            # 期望 SMOKEPASS 13

# 4) 启动
npm run web:build        # 构建前端到 web/dist
npm start                # 打开 http://127.0.0.1:8787/
```

前端开发时可分别启动后端与 Vite：终端一执行 `npm start`，终端二执行 `npm run web:dev`，访问 `http://127.0.0.1:5173/`；Vite 会把 `/api`、`/go`、`/healthz` 代理到 `127.0.0.1:8787`。`npm run web:typecheck` 做类型检查，`npm run web:test` 运行交互测试，`npm run web:e2e` 使用本机 Chrome/Edge 做无头端到端走查。

`npm run doctor` 会逐项打印 `PASS/FAIL`：SQLite 建库与 `integrity_check`、`PRAGMA foreign_keys=ON` 是否真生效、WAL、`USER_TZ`、监听地址合规、`DWQ_PROFILE` 是否配置且与本机 profile 匹配、`dws` 是否存在、`doctor` 是否通过、是否已登录、未标签收藏能否读取。任一 FAIL 都带原因提示。

### 2.1 驱动说明与排错

- 默认驱动为 `better-sqlite3@13.2.0`；若当前平台原生模块加载失败，会自动回退 `node:sqlite`。可用 `DWQ_DRIVER=better-sqlite3` 或 `DWQ_DRIVER=node` 显式指定。
- 回退到 `node:sqlite` 时出现 `ExperimentalWarning` 属于运行时提示。
- 若 `npm run doctor` 报 `NO_SQLITE_DRIVER`，请检查 `npm install` 是否完成以及 Node 版本。

## 3. 采集通道

采集只保留本机 `dws` 通道，不提供外部 Runner 推送入口。流程为 `chat +flag-list --page-all` → `chat +messages-mget --download-resources`（每批 ≤50）→ `chat +conversation-info` 补群名；转任务成功后执行 `chat +flag-cancel`。

关键纪律（已实现）：

- 所有 dws 调用**显式带 `--profile $DWQ_PROFILE`**，凭据由 CLI 自管，代码里不存在读 token 的路径
- 命令失败只回传**错误类别码**（`DWS_NOT_FOUND` / `DWS_TIMEOUT` / …），stderr 原文不落日志、不进响应
- 采集通过异步子进程执行，不阻塞 HTTP 事件循环；同一时间只允许一次刷新，并发请求返回 `REFRESH_IN_PROGRESS`
- `+flag-list` 的 `complete / hasMore / partial / failures` 与富化、媒体下载失败统一进入 `paging`；任何富化失败都会让 `incomplete=true`
- 下载到 `DATA_DIR/.dws-downloads/` 的临时文件按 SHA-256 移入 `MEDIA_DIR`，数据库只存相对 key、哈希和大小
- `mget` 明确返回不存在/已撤回的消息会写 `source_valid=0`，原文本与媒体快照保留

## 4. API（M1 已实现）

| 方法 | 路径 | 用途 |
|---|---|---|
| GET | `/healthz` | 探活（tz / collector / loopback） |
| GET | `/api/board` | A+B 一次拉取：今日项、延续项、四状态计数、待归类队列 |
| GET | `/api/tasks?status=&q=&sort=` | A 面板任务列表，支持状态、关键词和排序 |
| GET | `/api/workdays` | B 面板历史工作日及其任务引用 |
| GET | `/api/tasks/:id` | C 详情（时段、消息快照、历史、引用） |
| POST | `/api/tasks` | 建任务：`{openMessageId}` 从收藏转，或 `{title,note}` 纯文本 |
| PATCH | `/api/tasks/:id` | 改标题 / 状态 / 备注 |
| POST | `/api/tasks/:id/enter` | 排入某工作日（未开工返回 `NO_WORKDAY`） |
| POST | `/api/workday/open` | 开工（幂等） |
| DELETE | `/api/work-logs/:id` | 解除当日引用（§9.3-4 连带规则） |
| POST | `/api/queue/ignore` | 忽略一条收藏（FR-D4） |
| GET | `/api/queue?limit=&offset=` | 待归类队列分页与准确总数 |
| POST | `/api/queue/refresh` | 触发一次采集 + 摄入 |
| POST | `/api/tasks/:taskId/messages` | 给任务追加已入库消息 |
| PATCH | `/api/tasks/:taskId/messages/:messageId` | 按任务覆盖定位词或切换主引用 |
| GET | `/api/media/:key` | 读取已落盘媒体快照 |
| GET | `/go/:messageId` | 实时换取**短时效**入群链接并 302（§11.2） |
| GET/PUT | `/api/prefs` | 读写界面偏好 |

所有写请求必须带 `X-DWQ-Request: 1`，用于阻止跨站简单请求；浏览器跨站 Origin 会被拒绝。

## 5. 状态机与数据库

- 四态 `todo / doing / done / hold`，`doing` 由「排入工作日」产生，不可手选
- `doing ⟺ 存在未配对时段`（`uq_session_open` 部分唯一索引 + 事务内派生）
- `setStatus('doing')` 与 `/enter` 共用状态机内的开工校验，未开工返回 `NO_WORKDAY`
- 时段可多条（开始/完成时间不唯一），重开不清历史
- `work_log(task_id, work_date)` 唯一；`session(task_id) WHERE end_at IS NULL` 唯一
- 所有时间为 UTC ISO-8601 文本；日期归属（`work_date`、今天、延续）由服务端按 `USER_TZ` 算，**不使用 SQLite 的 `localtime`**
- 今日延续项也按 `localDateStr` 比较，本地午夜前后不会重复归类
- 定位词默认值在 `chat_message.jump_keyword`，任务级覆盖只写 `task_message.keyword_override`
- 标题、备注、状态一次 PATCH 在同一事务内提交，失败整体回滚
- **`PRAGMA foreign_keys=ON` 在每个连接建立时执行并断言**：未生效则 `db.js` 启动即抛 `DB_MISCONFIG`

## 6. 备份与恢复

- `npm run backup` → 在 `backups/worklog-YYYYMMDDTHH/` 生成 `worklog.db`、`media/`、`manifest.json`；数据库用 `VACUUM INTO`，媒体与数据库哈希写入 manifest，目标数据库需通过只读 `integrity_check`
- `DWQ_BACKUP_KEEP` 必须是正整数（默认 7）；只保留最近 N 份成套备份
- 恢复：`npm run restore -- --from backups/worklog-YYYYMMDDTHH --to D:\path\to\new-data-dir`；先校验数据库和全部媒体哈希，再复制到目标目录
- 恢复到非空目录必须显式加 `--force`，脚本只替换目标下的 `worklog.db*` 与 `media/`
- ⚠️ 备份目录含全部聊天原文与图片，按私密处理，不提交仓库、不放公开共享目录

## 7. 安全边界

- 当前版本只允许 `127.0.0.1 / localhost / ::1`，任何非回环 `HOST` 在配置阶段直接失败
- 请求 `Host` 必须是回环地址；写请求必须带 `X-DWQ-Request: 1`；带非回环 `Origin` 或 `Sec-Fetch-Site: cross-site` 的写请求被拒绝
- `/go` 拒绝跨站导航并写入 `go_audit`（只记消息内部 ID、调用者和结果类别，不记 token/URL）
- `/api/doctor` 不返回本机 profile 列表、用户名或解析到的绝对路径
- `/go` 的链接每次实时换取、`--expires-seconds 120`、`Cache-Control: no-store`、`Referrer-Policy: no-referrer`
- 页面不得自行拼接 `dingtalk://` 目标，跳转地址只来自服务端

## 8. 实现口径

1. `MEDIA_DIR` 未做成独立环境变量：代码固定为 `DATA_DIR/media`，避免两个配置指向不一致（`.env.example` 已移除该项）
2. §9.3-4「当天仍有其它 WorkLog 引用则保留时段」这一分支在 I3 生效期间**数据库层不可达**（唯一索引拦下同日两条）。代码保留该判断并加了回归用例，将来若放开同日多条引用即可复用
3. 采集只实现本机 `dws-cli`；Runner 推送协议、`DWQ_INGEST_KEY` 与 `pending_action` 已移除
4. 数据库默认 `better-sqlite3`，`node:sqlite` 仅作兼容回退

## 9. 尚未实现（后续阶段）

- M2 已实现：A/B/C 三面板、状态页签、工作日抽屉、焦点联动、任务详情、消息快照与媒体预览
- M2 已实现写操作：开工、排入今天、移出工作日、收藏转任务/忽略、同步收藏、修改标题/状态/备注
- M2 已实现可拖拽倒 T 分隔条、双击复位和 `ui_preference` 比例持久化
- M2 已实现手动新建纯文本任务、A 页签与 B 展开日期持久化
- M2 已实现任务级定位词修改、主引用切换和把待归类收藏追加关联到已有任务
- M3 已实现复制定位词、独立交接窗口打开原群并保留应用页面、交接窗口约 6 秒后自动关闭、单独打开原群、剪贴板失败手动复制降级与 `/go` 审计
- 后续仍需真实钉钉客户端与真实 `dws` 媒体下载的目标机器验收
- 真实 `dws --download-resources` 下载字段仍需在目标机器用一条真实收藏验证；当前自动化使用符合公开契约的桩
- 公网部署、真正登录会话与 HTTPS 尚未实现，当前版本主动禁止非回环监听

---

## 变更记录（0.3.0）

- 默认数据库驱动切换为 `better-sqlite3@13.2.0`，保留 `node:sqlite` 回退；Windows/Node 24 已验证 WAL、外键与完整性检查
- 删除 Runner 推送模式、`DWQ_INGEST_KEY`、`/api/ingest`、`pending_action` 及相关配置
- 服务强制只允许回环监听；新增 Host/Origin/CSRF 请求边界；`/api/doctor` 脱敏
- 修复任务级定位词串扰、UTC 截断导致午夜延续项重复、`doing` 绕过开工、取消收藏参数错位
- 采集改为异步子进程并加刷新互斥；新增媒体内容寻址落盘、来源失效标记、分页队列、任务/工作日读取接口
- 备份改为数据库与媒体成套备份，新增 `npm run restore` 哈希校验恢复

## 历史变更记录（0.2.8 及以前）
- **遗留数据回填**：0.2.7 只修正"新采集"的时间格式，升级前已入库的行仍是裸串；而这些收藏可能已被你取消或打标签（§7 结论17 让它们对接口不可见），**无法靠重新采集覆盖**。新增 `src/backfill.js`：启动期一次性把裸串按 `USER_TZ` 补成带偏移 ISO，跳过带标记/日期-only 的值，可重复执行，`dwq_meta` 记幂等标记，`npm start` 日志会打印 `msg_time 回填 N/M 行`
- 教训入档：凡是"采集时才转换"的字段，必须同时给出**已落库旧数据的迁移路径**，否则修复只覆盖增量
- 回归：**74 tests / 74 pass / 0 skip**（新增 6 条回填用例）

## 变更记录（0.2.7）

### 0.2.7（2026-12-22）· 修正时区与定位词提取问题
| 缺陷 | 后果 | 修复 |
|---|---|---|
| **时区**：`msg_time` 原样存 dws 给的**裸墙面时间**（`2026-12-21 17:26:51`）。我上一轮还声称"已按 USER_TZ 归一"，实际代码没落盘 | 服务换到 `TZ=UTC` 的机器时，读取方按本地时区解释 → 跨零点消息**归属日期错一天**，且静默无报错 | `config.utcOffsetMinutes()`：偏移只由 Intl 派生（双技术互校 + 越界/分歧守卫），绝不用 `getTimezoneOffset()`；`localDateStr` 走 `Intl.DateTimeFormat`；`collector.toTime` 用 `wallToIso` 把裸串补成 `2026-12-21T17:26:51+08:00`。测试覆盖上海+480 / 纽约冬-300 夏-240 / 加德满都+345，并用**子进程在三种 TZ 下比对同一瞬间** |
| **定位词**：中文长消息的定位词被选为 `www`（`degraded:short` 已经标出来了，但选的就是它） | L1 群内搜索命中一堆无关记录，等于回跳失败 | ① 候选必须是原文连续子串；② 中文连续 8~14 字窗口进入打分；③ `mixed` 必须双语种（原来允许纯拉丁）；④ 短拉丁词降到 36 分；⑤ **`corpus` 过去从未被喂数据**，现在 ingest 时按"同群近期消息"注入做独特性降权；⑥ 质量标记落库（迁移 002 增 `degraded` 列），队列返回 `degraded{level,hint}` 与 `alternatives[]`，`convert` 支持 `keywordOverride`（手工值优先） |
- 另修 3 个基础问题：`migrations/002` 里我写的 `ADD COLUMN IF NOT EXISTS` **SQLite 不支持** → 改为迁移指令 `@check-column`（并处理"注释里出现指令名被误解析"、"`@end-check` 漏给 SQL" 两个衍生 bug）；迁移记账原来只存"最后一条"导致重复重放 → 改为每条独立 key；`config` 里 `offsetAt` 等我以为加了其实没加的代码全部补齐
- 防线新增 `test/exports.test.js`：断言各模块导出符号齐备 + 扫描"被调用但未定义"的辅助函数（本次会话我第四次因整段替换截掉 `module.exports` / `let` 声明）
- 回归：**单测 68/68，冒烟 13/13，0 skip**；迁移两次执行幂等（第二次 `applied: none`）
- 已知遗留：`migrate` 对旧版本 `dwq_meta` 单 key 记录不做搬迁（首次见到会当未迁移，但 001 幂等所以无副作用）
- 新增 §14-Q24：请在你机器上确认 ①`msg_time` 变成带偏移的 ISO ②`www` 类碎片不再被选中（若仍误选，把 `degraded.level` 和 `alternatives` 贴回来）

## 变更记录（历史）

### 0.2.6（2026-12-22）· 停止猜错误文案，改为 spawn 之前先解析命令
- 你 `npm test` 仍有 2 项失败（Windows）：不存在的 bin 被报成 `DWS_BAD_OUTPUT` 而不是 `DWS_NOT_FOUND`
- **上一轮的修法方向就是错的**：0.2.5 用 `classifyShellFailure(status, stderr)` 从 `cmd.exe` 的报错文案反推"命令不存在"。但中文 Windows 下 cmd 输出走 OEM 码页（936），`spawnSync` 以 utf8 解码得到乱码，正则永远匹配不上。**从本地化文案推断错误类型本身就是不可靠设计**
- 新做法 `src/binres.js`：不 spawn、先解析
  1. 自行做 PATH + PATHEXT 查找（支持绝对路径与裸命令名），拿到真实文件路径与类型
  2. 解析不到 → 立即 `DWS_NOT_FOUND`（附 `where dws` 提示），根本不执行
  3. 解析到批处理 → 只走 shell（Node 禁无 shell spawn `.cmd`），不再白试一次 direct
  4. 解析到 `.exe`/原生 → 只走 direct，不引入 shell 面
  5. 走 shell 时命令行自行加引号拼单串（顺带消 DEP0190 告警），参数仍受白名单约束
- `classifyShellFailure` 保留为**次级**兜底，不再是主判据
- 可测性修正：`resolveBin({ platform, bin, env, exists })` 全部可注入，于是 Windows 的 PATHEXT/批处理分支在 Linux 上也能被真实断言 —— **不再依赖 skip 或真机**。此前两轮我在沙箱里"全绿通过"，正因为我测的是自己脑补的规则而不是 Windows 的解析规则
- 用例新增：绝对路径无扩展名但同名 `.cmd` 存在（你的真实故障）、PATH 上只有 `dws.cmd`、显式 `.exe` 缺失不猜、批处理不再 direct→shell 双试、含空格可执行文件加引号、当前平台真实 spawn 一次
- 又自毁一次并被抓：整段替换时误删 `let spawnMode` 声明（0.2.4 删过 `resetSpawnMode`）——两次都是"整段替换不复核"，测试当场 `ReferenceError` 暴露
- 结果：**47 tests / 47 pass / 0 skip**；冒烟 12/12
- 历史说明：Windows 下若 `dws.cmd` 内部再调用 `node`，PATH 需含 node 目录

### 0.2.5（2026-12-22）· 你 `npm test` 的两个失败各有其意
| 用例 | 判定 | 处置 |
|---|---|---|
| `路径 1 未就绪 → DWS_NOT_FOUND` 实得 `DWS_BAD_OUTPUT` | **真 bug**：`shell:true` 时 `cmd.exe` 自身启动成功，"命令不存在"不再是 `res.error`，而是退出码 9009 + stderr 文案 → 我把它误判成"输出不是 JSON"。等于 shell 兜底吞掉了 ENOENT | 新增 `classifyShellFailure(status, text)`：退出码 9009/127 或匹配 `不是内部或外部命令 / not recognized / command not found` → `DWS_NOT_FOUND`；空输出→`DWS_EMPTY_OUTPUT`；其余才是 `DWS_BAD_OUTPUT` |
| `纯文本 version + doctor → 判定可用` 失败 | **测试 bug**：桩脚本用 `#!/bin/sh`，Windows 执行不了。我当时给 `collect-child` 加了 win32 skip，却漏了这个文件——于是"Windows 也能跑"这件事被一个假 skip 掩盖了 | **桩改为跨平台**（`testtools/stub.js`：POSIX 用 sh 包装，win32 用 `.cmd` + `node stub.js`，顺便真实覆盖 shell 调用路径）。`collect-child` 的 stub 用例也取消 skip，Windows 上从此**真实执行**而不是跳过 |
- 顺带修掉生成桩自身的一个错：`'use strict;\n' + DISPATCH` 的引号被当作 JS 字符串定界符，写出来的 `stub.js` 首行丢了引号 → 语法错误。桩跑不起来时 `dwsFound=false` 看起来"合理"，这类**测试自身坏掉但结论看似正确**的情形最难发现，故桩改为可独立执行验证
- 回归：**44 项 = 43 pass + 1 skip**（唯一的 skip 是 win32 专用 `.cmd` 实测，它在你机器上执行且已通过）；冒烟 12/12
- 结构说明：`testtools/`（测试工具，不被 `node --test` 当成用例收集）与 `test/`（用例）分离，避免辅助文件被误当测试执行

### 0.2.4（见上一版说明）

### 0.2.4（2026-12-22）· `doctor` 两处误报
- 你的输出 `11 pass / 2 fail`：`FAIL dws 可执行`、`FAIL dws doctor 通过`，但**同一台机器手跑 `dws.cmd doctor` 五项全绿**，且采集读取 PASS —— 说明这两项是我的探测方式错了
- 根因：`probe()` 用 JSON 解析器去跑 `dws --version` 与 `dws doctor`，而这两条命令输出的是给人看的文本（`dws version v1.0.73 …`、`检查登录状态… 5 pass · 0 warn · 0 fail`），解析不到 JSON 就被折算成"不可执行"
- 修复：新增文本通道 `runText()` + `parseVersion()` / `parseDoctorCounts()`；判定改为「进程退出码 0 且解析到版本号」；`doctor` 行现在会显示 `v1.0.73（经 shell 调用）` 与 `5 pass / 0 warn / 0 fail`
- 附带修掉一次**自我破坏**：0.2.4 整段替换 `probe()` 时把上一版新增的 `resetSpawnMode()` 一起删了（它就位于替换区间内），`test/probe-text.test.js` 立即以 `ReferenceError` 抓到 —— 说明"整段替换"这种改法必须靠测试覆盖，不能靠眼看
- 新增 4 项探针回归（真实 dws 文本形状、非零退出降级、无版本号不误判）
- 回归总数：**42 项（41 pass + 1 skip）**，skip 的是 win32 专用 `.cmd` 实测 —— **会在你机器上真跑**

### 0.2.3（见上一版说明）
- Windows `.cmd` 绝对路径必须走 shell；修正判定与对应测试

### 0.2.3（2026-12-22）· 修掉 0.2.2 那个写反的判断，并补真实 `.cmd` 实测
- Windows 示例中，`DWQ_DWS_BIN` 已设为 `C:\tools\nodejs\dws.cmd`，**仍然** `DWS_NOT_FOUND`
- 根因：0.2.2 的兜底条件是 `!explicitPath && safe → 试 shell`，**恰好把"绝对路径指向 .cmd"这个唯一必须走 shell 的情形排除了**。批处理在 Node 修复 CVE-2024-21538 后无法被直接 spawn，只能经 shell
- 自我批评：当时我还写了断言 `显式给了绝对路径 → 不再尝试 shell`，把 bug 锁进测试，所以 38 项全绿是假信心。测试要断言"用户真实环境的样子"，而不是断言"我脑子里的规则"
- 新判定（按 bin 的扩展名分流）：
  | 形态 | 计划 |
  |---|---|
  | win32 无扩展名（PATH 上的 npm shim） | `direct → shell` |
  | win32 绝对路径 `.cmd/.bat/.com` | **`shell → direct`**（本次修复点） |
  | win32 绝对路径 `.exe` | 仅 `direct`，不引入 shell 攻击面 |
  | 参数含空格/引号/`& \| > ^ %` 且必须走 shell | 直接失败 `DWS_ARG_UNSAFE` + 提示改指 `.exe`，不冒险拼接 |
  | 非 win32 | 仅 `direct` |
- 新增**只在你机器上执行**的实测用例：生成一个真实 `.cmd` 并用绝对路径 spawn，断言 `via === 'shell'`（Linux 上 skip，本次结果：38 pass / 1 skipped）
- `doctor` 的失败提示改为引导查看批处理真正调用的可执行文件：`type "C:\tools\nodejs\dws.cmd"`，把其中 `.exe` 路径填给 `DWQ_DWS_BIN` 可完全绕开 shell
- 结论：§14-Q23 已回 —— 你的 dws 是 `.cmd` 包装，因此 shell 路径是长期必需项，保留白名单约束

### 0.2.2（2026-12-22）· 你机器上第一轮真机反馈引出的四个缺陷
| # | 缺陷 | 影响 | 处置 |
|---|---|---|---|
| 1 | Windows 下 dws 全局命令通常是 `dws.cmd`，`spawnSync('dws')` 既不走 PATHEXT，且 Node 修复 CVE-2024-21538 后非 `shell:true` 不能直接 spawn `.cmd` | 路径 1 整体不可用（`DWS_NOT_FOUND`），但你手跑 `dws doctor` 正常 | `collector.resolveSpawnPlan()`：win32 上 direct 失败后按白名单校验再试 shell；成功方式被记住；`DWQ_DWS_BIN` 可给绝对路径。危险字符（空格/引号/`& \| > ^ %`）一律拒绝走 shell；`doctor` 新增 `dws 调用方式` 行并给 `where dws` 提示 |
| 2 | `fetchInbox()` 是 async，`server.js` 调用未 `await` | **`/api/queue/refresh` 永远拿不到数据**——冒烟跑 push 模式恰好绕过，所以没被发现 | 路由改 async + await + 错误透传；新增 `test/collect-child.test.js`（子进程 + 独立 env）覆盖失败/拒绝/stub 成功三条分支 |
| 3 | `spawn` 计划穷尽后仍带 error 时掉进输出解析分支 | 报 `DWS_BAD_OUTPUT` 而非 `DWS_NOT_FOUND`，误导排错 | 循环后统一映射类别码（含 `DWS_SHELL_FAILED`） |
| 4 | 定位词打分：同类候选同分 → 稳定排序让**先出现的短词赢过有结构的长标识**（实测 `stub` 赢了 `demo-stub-marker`） | 直接削弱 L1 群内搜索命中率 | identifier 按结构度/数字/中英混合/长度加权；纯链接消息退而取 URL 内数字号或末段 slug（例如带有 `?id=` 参数的链接）；表情标记剥离；低信息词按密度扣分并标记 `noisy/short/no-text`，UI 不得伪装可用；新增 `test/keyword.test.js` 8 项 |
- 附带修掉一个自造错误：`kwDegraded(text, keyword)` 参数名遮蔽了 `keyword` 模块 → `TypeError`（说明"给内部函数加参数"也要过测试）
- 回归：0.2.4 起单测 **42 项（41 pass / 1 win32-only skip）**、迁移幂等、`backup` + 换目录恢复演练通过
- 已确认（Q22 结案）：**`node:sqlite` 在 Windows / Node 24 上工作正常** —— 你的 `doctor` 显示 SQLite 迁移、`foreign_keys=1`、WAL、媒体目录四项 PASS
- 新增待回（Q23）：`where dws` 的输出（判断是 `.cmd` 还是 `.exe`），用于决定长期是否只需 direct 路径

### 0.2.1（2026-12-22）· 修复 `npm run doctor` 在 Windows 崩溃
- 现象：`EISDIR: illegal operation on a directory, read`，栈顶在 `src/doctor.js:42`
- 原因：**我写代码时的残留垃圾语句** —— 本意是"验证媒体目录可写"，写成 `fs.writeFileSync(cfg.mediaDir, fs.readFileSync(cfg.mediaDir)...)`，对目录调用 `readFileSync` 抛 `EISDIR`，且这行在 `try` 之外，直接把整个 doctor 崩掉（连已收集的检查项都没打印出来）
- 修复：改为真实探针 —— 在 `媒体根下写 `.dwq-write-<pid>.tmp` → 读回校验 → 删除；异常经 `try/catch` 记为 `FAIL … code=EEXIST` 之类的类别码并继续；补 `require('path')`（原缺失，属同一次修复引入的二级错误）
- 回归：正常环境 `PASS 媒体目录可写`；把媒体目录预置成同名文件 → `FAIL … code=EEXIST` 而非崩溃
- **教训（写进 §16.3 验证口径）**：Linux 沙箱通过 ≠ Windows 通过。目录读取的失败行为随平台与调用路径不同，`doctor` / `smoke` 必须在目标平台本机执行 once

### M1b（2026-12-22）
- **驱动改为 Node 内置 `node:sqlite`**：`src/driver.js` 新增适配层，`db.js` 改用 `driver.open()`，`package.json` 移除 `better-sqlite3` 依赖、`engines` 提到 `>=22.5`
- 动机：你在 Windows/Node 24 上 `npm install` 触发 node-gyp 并要求 Visual Studio C++ 工具链（见 §2.1）。内置驱动**零原生编译**
- 适配层需覆盖的能力差异（已实现并验证）：`pragma(..., {simple})` 语义、`transaction()` 顶层 `BEGIN IMMEDIATE` / 嵌套 `SAVEPOINT`、裸命名参数（`setAllowBareNamedParameters(true)`）
- `/healthz` 与 `scripts/e2e-smoke.js` 暴露并断言驱动可用性；冒烟项 11 → 12
- 回归：单测 **22/22 PASS**（跑在 node:sqlite 上）、冒烟全绿、`npm run backup` 快照与恢复演练通过
- §14 结案：Q21（`+flag-cancel` 写通道验证通过）

### M1（2026-12-21）
- 数据层、状态机、收件箱、采集通道（路径 1 exec dws / 路径 2 推送）、API、备份、自检

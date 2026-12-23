# 日常工作记录（daily-work）

日常工作记录是一个运行在个人电脑上的本机 Web 工具。它通过钉钉原生收藏收集团队消息，在本机整理成可跟踪的任务，并按工作日记录投入情况。

当前实现包括：

- 本机 Node.js 服务与 React 三面板界面（A 任务列表、B 工作日、C 任务详情）。
- 本机 `dws` 收藏同步、消息富化、媒体下载、取消收藏和入群链接换取。
- SQLite 数据存储、媒体内容寻址快照、完整备份与恢复。
- 任务状态机、工作日引用、投入时段、正文清洗定位词、多消息关联。
- 定位词复制、原群回跳、剪贴板失败降级与交接窗口自动关闭。

完整需求与设计说明见 [docs/需求设计文档.md](docs/需求设计文档.md)。

## 架构

```text
浏览器 / Chrome App 窗口
        │ 同源 HTTP（127.0.0.1）
        ▼
Node.js + Express 本机服务
  ├─ API、静态托管 web/dist
  ├─ SQLite（better-sqlite3，回退 node:sqlite）
  ├─ 媒体快照 data/media
  └─ 异步调用本机 dws CLI
```

- 后端：Node.js ≥ 22.5、Express 5。
- 数据库：默认 `better-sqlite3`；原生模块不可用时回退 `node:sqlite`。
- 前端：React 19、TypeScript、Vite。
- 外部平台：本机 `dws` CLI，应用自身不读取或保存钉钉 token。
- 服务只监听回环地址，当前不提供公网或多用户访问。

## 目录

```text
daily-work/
├─ src/                 后端服务、状态机、收件箱、采集、媒体
├─ migrations/          SQLite 迁移
├─ web/                 React + TypeScript + Vite 前端
│  ├─ src/              三面板界面、API 客户端、交互测试
│  └─ e2e/              Playwright Core 浏览器端到端测试
├─ scripts/             冒烟、备份、恢复、采集探针
├─ test/                后端 node:test 测试
├─ docs/                需求设计文档与历史验证记录
├─ data/                本机数据库与媒体（不提交 Git）
├─ backups/             本机备份（不提交 Git）
└─ .env.example         配置模板
```

## 环境要求

- Node.js ≥ 22.5，当前验证版本 24.13。
- `dws` CLI 已安装并登录，组织已开通「CLI 访问管理」。
- 钉钉客户端已安装；仅回跳时需要。
- 建议使用 Chrome 或 Edge 访问本机服务。

## 安装

```powershell
Set-Location .\daily-work

# 后端依赖
npm install

# 前端依赖
npm --prefix web install

# dws（已安装可跳过）
npm install -g dingtalk-workspace-cli --registry=https://registry.npmmirror.com
dws auth login
dws profile list

# 配置
Copy-Item .env.example .env
# 编辑 .env，填写 DWQ_PROFILE 等本机配置
```

## 配置

| 变量 | 说明 |
|---|---|
| `HOST` | 监听地址，只允许 `127.0.0.1`、`localhost`、`::1` |
| `PORT` | 监听端口，默认 `8787` |
| `DATA_DIR` | 数据目录，默认 `data` |
| `USER_TZ` | 业务时区，例如 `Asia/Shanghai` |
| `DWQ_PROFILE` | 本机 `dws` 的 `corpId:userId` |
| `DWQ_DWS_BIN` | `dws` 可执行文件或 `.cmd` 路径 |
| `DWQ_TIMEOUT` | 单次 `dws` 调用超时秒数，默认 `45` |
| `DWQ_DRIVER` | `better-sqlite3`、`node` 或自动选择 |

`.env`、`data/`、`backups/` 不入库。

## 启动

```powershell
# 自检与迁移
npm run doctor
npm run migrate

# 构建前端
npm run web:build

# 启动本机服务
npm start
```

打开 `http://127.0.0.1:8787/`。

### 前端开发

终端一：

```powershell
npm start
```

终端二：

```powershell
npm run web:dev
```

访问 `http://127.0.0.1:5173/`。Vite 会把 `/api`、`/go`、`/healthz` 代理到 `127.0.0.1:8787`。

## 使用说明

### A 面板：任务

- 四个状态页签：待处理、处理中、已处理、搁置，显示实时计数。
- 当前页签、排序方式和筛选条件可切换。
- 任务卡片依次展示标题、状态与更新时间、单行备注和有源消息时的快照框；快照框仅显示发送人、群名、消息时间和单行正文，不包含回跳入口、图片或附件，无关联消息时整个快照区域不显示。收藏任务固定使用创建时的源消息，手动任务使用最早关联的消息，后续追加消息不替换卡片快照。
- 任务可排入今天；未开工时按钮禁用并提示先开工，已排入今天时按钮禁用并显示“已排入今天”。
- 任务卡片提供“删除”操作；必须在危险确认弹窗中完整输入任务标题才能永久删除。删除会清理任务、时段、工作日引用、状态历史、独占消息快照及无引用媒体，其他任务共用的消息保留。
- 支持新建纯文本任务：标题与备注上下排列，标题输入框默认置焦，“创建后立即排入今天”默认勾选，未开工时禁用，按回车可直接提交。
- 顶部操作行提供“新建任务”按钮；展开的输入卡片位于按钮行下方、“日常清单”大标题上方；标题区不显示任务总数。
- 底部待归类卡片直接复用任务卡片中的紧凑消息卡片组件和样式：发送人、群名、时间在上，单行消息正文在下，底部放操作按钮。卡片提供回原群入口，功能与任务快照的定位词复制和原群交接一致。C 区打开任务详情时，卡片可将收藏关联到当前任务，也可转为新任务或忽略；未打开任务时关联按钮禁用，关联成功后立即取消钉钉原生收藏并退出待归类队列，取消失败不回滚关联并提示手动处理。
- 从 A 区选择任务时不切换 B 区日期抽屉，只在当前展开的抽屉里高亮对应任务。

### B 面板：工作日

- 点击「开工」创建今日工作日，幂等。
- 工作日按日期倒序展示，单次展开一个日期。
- 今天的工作日抽屉使用强调样式并显示“今天”标识，折叠时仍保持可辨识。
- 展示当天排入的任务：处理中任务优先显示；已完成任务按完成时间倒序；待处理/搁置等未完成项随后按更新时间倒序。可解除当天引用。
- 每天首次开工时，所有仍处于“处理中”的任务自动排入当天，复用原时段且保留开始时间；当天手工移出后，刷新或重复开工不会重新加入。
- 从 B 区选择任务时，A 区自动切换到该任务的状态页签并高亮显示。

### C 面板：任务详情

- 展示标题、状态、来源、备注、投入时段、工作日引用和状态历史。
- 展示关联消息的发送人、群名、时间、原文、媒体和来源有效性；快照按消息时间正序排列，详情中不单独展示定位词文本。
- 标题、状态、备注均为就地编辑：标题和备注失焦自动保存，状态选择后立即保存；不再提供集中编辑按钮或表单。
- 可排入今天；已排入今天时“排入今天”按钮禁用并显示“已排入今天”。不再区分主引用或提供“设为主引用”操作。
- 点击图片在当前页面浮层预览，支持按钮与滚轮缩放、拖拽平移、双击缩放、重置，以及点击遮罩或关闭按钮退出；其他附件提供打开链接。

定位词直接取消息正文清洗：去掉提及、链接、媒体占位、表情标记和标点，保留文字与数字并用空格分词，最长 48 个字符。纯链接消息保留 URL 数字号或末段 slug 兜底；无可搜索文本时提示按发送人 + 日期查找。已有消息会在服务启动时按该规则自动回填一次，界面不提供手工修改定位词入口。

### 钉钉回跳

1. 每条聊天记录快照在发送人和群名后提供自己的「复制定位词并打开原群」按钮。
2. 点击后应用把该条消息的定位词写入剪贴板，并在独立交接窗口打开对应 `/go/:messageId`。
3. 交接窗口触发钉钉客户端，随后约 6 秒自动关闭。
4. 原应用窗口和任务焦点保持不变。

剪贴板失败时展示手动复制文本框；弹窗被阻止时提示用户重试。首次拉起钉钉可能出现外部协议确认框，勾选“始终允许”后不再出现。

### 偏好

以下状态写入 `ui_preference`：

- 倒 T 分隔条比例。
- A 当前状态页签。
- B 展开日期。

分隔条支持拖拽、最小尺寸约束和双击复位。

## 数据与媒体

- 数据库：`DATA_DIR/worklog.db`。
- 媒体：`DATA_DIR/media/<sha256>.<ext>`。
- 数据库只保存媒体相对 key、SHA-256、大小与类型，不保存绝对路径或图片字节。
- 时间戳按 UTC 保存；日期归属与延续判断按 `USER_TZ` 计算。
- 原消息失效时保留既有文本和媒体快照，并标记来源失效。

## 备份与恢复

```powershell
# 备份数据库与媒体
npm run backup

# 恢复到空目录
npm run restore -- --from backups/worklog-YYYYMMDDTHH --to D:\path\to\new-data

# 覆盖已有目录
npm run restore -- --from backups/worklog-YYYYMMDDTHH --to D:\path\to\data --force
```

备份产物包含：

- `worklog.db`
- `media/`
- `manifest.json`（数据库与媒体哈希）

备份和恢复都会校验数据库完整性及媒体哈希。备份目录含完整聊天内容和图片，应按私密数据保管。

## HTTP 接口

| 方法 | 路径 | 用途 |
|---|---|---|
| GET | `/healthz` | 健康检查 |
| GET | `/api/board` | 今日项、状态计数、待归类队列 |
| GET | `/api/tasks` | 按状态、关键词、排序读取任务 |
| GET | `/api/tasks/:id` | 任务详情 |
| POST | `/api/tasks` | 从收藏转任务或手动创建 |
| PATCH | `/api/tasks/:id` | 修改标题、状态、备注 |
| DELETE | `/api/tasks/:id` | 输入任务标题确认后彻底删除任务 |
| POST | `/api/tasks/:id/enter` | 排入今天或指定已开工日期 |
| POST | `/api/workday/open` | 今日开工 |
| DELETE | `/api/work-logs/:id` | 解除工作日引用 |
| GET | `/api/workdays` | 历史工作日及任务引用 |
| GET | `/api/queue` | 待归类队列分页 |
| POST | `/api/queue/ignore` | 忽略收藏 |
| POST | `/api/queue/refresh` | 同步收藏 |
| POST | `/api/tasks/:taskId/messages` | 追加关联消息，可同时取消钉钉收藏 |
| GET | `/api/media/:key` | 读取媒体 |
| GET / PUT | `/api/prefs` | 读写界面偏好 |
| GET | `/api/doctor` | 脱敏运行状态 |
| GET | `/go/:messageId` | 换取短时效入群链接 |

所有非 GET 请求必须携带 `X-DWQ-Request: 1`。

## 安全边界

- 只允许回环监听，非回环 `HOST` 启动即失败。
- 请求 `Host` 必须指向回环地址。
- 写请求校验 `Origin`、`Sec-Fetch-Site` 与 `X-DWQ-Request`。
- `/go` 每次实时换取短时效链接，响应设置 `no-store` 与 `no-referrer`。
- `/go` 审计只记录内部消息 ID、调用者和结果类别，不记录 token 或 URL。
- 错误响应不回传 SQL 细节、子进程 stderr 或堆栈。
- 当前没有真正的登录会话与 HTTPS，因此不开放非回环监听。

## 测试

```powershell
# 后端
npm test
npm run smoke

# 前端
npm run web:typecheck
npm run web:test
npm run web:build

# 真实浏览器端到端（使用本机 Chrome/Edge 与 dws 桩）
npm run web:e2e
```

当前基线：

- 后端测试：88 项。
- 前端交互与定时器测试：18 项。
- 冒烟测试：15 项。
- 真实 Chrome 端到端流程通过。
- 真实收藏同步、媒体下载、取消收藏、`/go` 与交接窗口自动关闭已在目标机器验证。

## 遗留事项与当前限制

### 无感钉钉回跳 / 桌面壳

- 当前纯 Web 方案通过独立交接窗口拉起钉钉，并在约 6 秒后自动关闭；首次仍可能出现浏览器外部协议确认框。
- 隐藏 iframe 不可行：真实钉钉中转页返回 `X-Frame-Options: ALLOW-FROM https://*.dingtalk.com`，且隐藏子框架通常无法触发外部协议。
- 后续如要求彻底消除交接窗口，可验证桌面壳方案：隐藏顶层窗口加载 `/go/:messageId`，拦截 `dingtalk://` 导航并由系统 `shell.openExternal` 拉起钉钉，然后销毁隐藏窗口。
- Electron 行为较可控，适合先做最小原型；Tauri 需先验证 Windows WebView2 的协议拦截能力。

### 其他限制

- 收藏同步当前由「同步收藏」按钮触发，打开页面和写操作后不会自动拉取钉钉收藏。
- 取消收藏失败会提示当前操作，但没有持久化重试队列。
- 暂无多人协作、公开部署、登录会话、HTTPS 或移动端能力。
- 钉钉客户端回跳需要人工确认首次外部协议提示；勾选“始终允许”后不再提示。

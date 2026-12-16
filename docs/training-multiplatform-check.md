# 实训考核域多端兼容验证报告（T-314）

> 对应[任务清单 T-314 与 T-315](实训考核开发任务清单.md#t-315)。首轮运行时验证已通过，T-315 复验仍待完成。
> 验证环境：Windows 10 x64 / Node.js v25.8.0 / 分支 `feat/training-domain`

---

## 一、Electron 桌面端兼容性验证

### 1.1 自动化运行时脚本验证

在 `desktop/` 目录执行 T-314 指定的两个脚本，结果如下。

| 验证命令 | 实测结果 | 关键验证内容 |
| --- | --- | --- |
| `node scripts/test-main-runtime.mjs` | **PASS（退出码 0）** | 主进程启动防重入（`bootstrapPromise`）、`utilityProcess.fork`、`DESKTOP_USE_NODE_SQLITE=1` 注入、IPC 桥接与预加载脚本静态回归断言全部通过 |
| `node scripts/test-node-sqlite-runtime.mjs` | **PASS（退出码 0）** | 以 `DESKTOP_USE_NODE_SQLITE=1` + `SQLITE_PATH=:memory:` 执行 `server/scripts/test-db.mjs`，`node:sqlite` 适配层 10/10 全部通过 |

### 1.2 进程内 `startServer()` + `node:sqlite` 实训域 DDL 与静态产物联测

使用与 `desktop/main.mjs:227-246`（`backendEnvironment()`）和 `desktop/server-process.mjs:81-83` 相同的环境变量组合直接启动 `server/src/app.mjs`：

- 环境变量：`DESKTOP_USE_NODE_SQLITE=1`、`SQLITE_PATH=:memory:`、`WEB_DIST_DIR=<repo>/web/dist`、`TRAINING_EVENT_LOG_DIR=off`
- 实测结果：
  1. **19 张实训域表完整创建**（`training_banks`、`training_card_evidence`、`training_cards`、`training_cohort_members`、`training_cohorts`、`training_error_types`、`training_events`、`training_material_sources`、`training_pending_items`、`training_recordings`、`training_retrain_tasks`、`training_scenario_types`、`training_schema_meta`、`training_scores`、`training_scoring_profiles`、`training_sessions`、`training_sheets`、`training_transfers`、`training_turns`），当次 `node:sqlite` 建表与启动成功。此项只覆盖所执行的路径，未证明全部运行时行为均兼容。
  2. `GET /api/training/health` 返回 `HTTP 200`（`success: true`）；
  3. `GET /` 正常返回 `web/dist/index.html` 与构建后的静态资源入口（`HTTP 200`）；
  4. 前端采用 `createWebHashHistory()`（`web/src/router/index.ts`）。访问入口为 `http://127.0.0.1:<port>/#/training/lobby`、`#/admin/training/bank/cards`、`#/admin/training/sessions/<id>/monitor`。静态托管与路由核对不算 Electron 窗口实测。

### 1.3 麦克风权限与 1 回合语音作答评估

- **现状核查**：本机 `desktop/node_modules` 尚未安装 Electron 43 二进制，因此在当前无头 CLI 环境中未拉起真实桌面 GUI 窗口执行交互式语音录制作答（遵循“不伪造实测结果”原则如实记录）。
- **源码审计发现（`desktop/main.mjs`）**：
  - `desktop/main.mjs:495-501` 已启用 `contextIsolation: true`、`sandbox: true`、`webSecurity: true`，并加载本地回环源 `http://127.0.0.1:<port>`（属于浏览器安全上下文 `SecureContext`，支持 `MediaRecorder` 64 kbps Opus/WebM 与 `navigator.mediaDevices.getUserMedia`）；
  - `desktop/main.mjs` 当前**未注册** `session.defaultSession.setPermissionRequestHandler`。在 Windows Electron 默认策略下回环源通常可弹出系统麦克风权限，但在 **macOS 打包态** 或受管 Windows 策略下可能被静默拒绝；
  - 本次未改 `desktop/main.mjs`。审查基点 `84a325a` 的 `FirstAnswerPanel.vue` 自有录音逻辑，未接入 `recorder.ts`。权限拒绝和服务失败有文字兜底分支，仍需在接入共用录音器后实测。

### 1.4 2026-12-16 独立复核补记

复测基于 `84a325a` 的生产构建、回环地址、隔离测试账号和内存库。详细复现见[审查报告 §2](phase3-review-report.md)。

| 路径 | 已完成的验证 | 尚未完成 |
| --- | --- | --- |
| Chrome 教员端 + Edge 学员端 | 独立无头浏览器单回合。以点击到教员对应行 DOM 状态变化计，开始接待 33 ms、首答 133 ms、确认稿 34 ms、最终答复 35 ms、二次确认交卷 50 ms | 机评 5 分出现后 47 ms 又显示未评分。需补验机评、终评、待复核数在刷新与重连后仍正确。尚不能推断 50 路并发结果 |
| 同浏览器票据 | 管理员可打开学员大厅，原窗口仍监控 | 演示顶栏仍显示管理员。普通教员的目标学员候选为空，需用普通教员复验 |
| Chrome 合成麦克风 | 离线转写，首答录音上传 201，文字最终答复及交卷封存成功。时间线有一条录音和三段转写 | 首答轮次的 `recordingId` 为空，复核页显示无录音、无转写，回放仍需手工加载。不能替代真实设备验证 |
| 桌面兼容配置 | 运行时脚本、内存库建 19 表和前端静态托管通过 | Electron 43 图形窗口与真实麦克风回合未测 |

### 1.5 T-315 实机复验单

由后续修复对话填写。仅在实机复现 Electron 本身拦截麦克风时，才按 T-314 范围考虑最小调整，记录复现条件、实际涉及位置和复测结果。未实证前不预改桌面权限。

- [ ] 记录日期、修复提交、系统、Electron 版本、前端构建、引擎、麦克风设备和转写模式。
- [ ] 将 `DESKTOP_USER_DATA_DIR` 指向本次独立临时数据目录。`desktop/main.mjs` 会在其下建立 `runtime/data/scenic.sqlite`，外层 `SQLITE_PATH=:memory:` 不能单独保证 Electron 运行库隔离。
- [ ] 在真实窗口进入大厅，听完问句后计时，实际授权并录制首答，核对上传、转写、确认稿、最终答复、交卷、封存、复核回听和结果。另测拒绝授权或服务不可用时改用文字。
- [ ] 用普通教员与学员双浏览器重测上述五个动作和终评同步，逐次记录延迟、刷新后状态与断线重连结果。确认演示学员与教员顶栏各自正确。
- [ ] 填写脱敏证据位置和复核结论，回填[总验收记录 J](phase3-review-handoff.md#acceptance)。没有真实设备证据时保持待验。

---

## 二、移动端（`visitor-app/` uni-app x）评估结论

### 2.1 本期零改动核验

- 严格遵守边界红线：**本期不对 `visitor-app/**` 做任何代码改动**（通过 `git diff visitor-app/` 确认为空）。

### 2.2 技术评估：暂不在移动端原生实现完整演练页的原因

1. **数字人渲染栈不兼容**：教员/学员端数字人基于 Cubism WebGL 2 + `AudioContext` / CRI MotionSync 驱动 Live2D Haru，而 `visitor-app/` 基于 uni-app x（UTS / 原生渲染），无法直接运行 Web 端 Cubism SDK 与 WebGL 画布。
2. **音频采集与 64 kbps Opus 编码差异**：Web 演练页使用标准 `MediaRecorder`（`audio/webm;codecs=opus`、64 kbps、120 s 上限），而移动端 Android/iOS 原生录音格式为 AAC/AMR/PCM，需额外引入原生转码或扩展服务端音频解码链路。
3. **架构定位分离**：实训域面向景区咨询岗桌面培训机房与 Electron 桌面客户端，考核数据、录音文件与事件链均由本地或局域网服务端统一落库与封存，移动端游客导览小程序保持轻量化、低包体与零考核耦合。

### 2.3 后续可选移动端扩展/演示方案

若后续赛题或现场答辩需要移动端轻演示，推荐按成本由低到高选择：

1. **方案 A（推荐 · 局域网 WebView / H5 轻页）**：在移动端浏览器或小程序 `<web-view>` 中打开桌面/局域网服务端提供的精简 H5 演练页（隐藏 Live2D 画布，仅保留 `NarrationSubtitle` 字幕 + 文字/按住录音作答 + 查证与处置区），复用全部既有 `/api/training/sheets/:id/*` 接口与一次性演示票据（`?ticket=`），开发量极小。
2. **方案 B（uni-app x 原生轻接入）**：仅在 `visitor-app/` 新增独立实训分包，对接服务端 `/api/training/my-sessions`、`/first-answer`（文字/原生 `uni.getRecorderManager()` + 服务端转码）与 `/submit`，数字人以静态形象 + 字幕替代 Live2D。

---

## 三、核验结论汇总

- [x] `desktop/scripts/test-main-runtime.mjs`：PASS（退出码 0）
- [x] `desktop/scripts/test-node-sqlite-runtime.mjs`：PASS（退出码 0）
- [x] `DESKTOP_USE_NODE_SQLITE=1` 进程内启动 `server/src/app.mjs`：建出 19 张实训表，`/api/training/health` 返回 200，`web/dist` 静态托管正常
- [x] `visitor-app/` 零改动（`git diff visitor-app/` 为空）
- [ ] Electron 图形窗口真实麦克风一回合、录音关联、回听与文字降级按 §1.5 待验。
- [ ] 双浏览器初次状态延迟达标，修复后的分数稳定性、演示身份与重连仍待复验。

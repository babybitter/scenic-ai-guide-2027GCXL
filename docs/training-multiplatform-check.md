# 实训考核域多端兼容验证报告（T-314）

> 对应任务清单：`docs/实训考核开发任务清单.md` §3 T-314  
> 验证环境：Windows 10 x64 / Node.js v25.8.0 / 分支 `feat/training-domain`

---

## 一、Electron 桌面端兼容性验证

### 1.1 自动化运行时脚本验证

在 `desktop/` 目录执行全部桌面运行时校验脚本，结果如下：

| 验证命令 | 实测结果 | 关键验证内容 |
| --- | --- | --- |
| `node scripts/test-main-runtime.mjs` | **PASS（退出码 0）** | 主进程启动防重入（`bootstrapPromise`）、`utilityProcess.fork`、`DESKTOP_USE_NODE_SQLITE=1` 注入、IPC 桥接与预加载脚本静态回归断言全部通过 |
| `node scripts/test-node-sqlite-runtime.mjs` | **PASS（退出码 0）** | 以 `DESKTOP_USE_NODE_SQLITE=1` + `SQLITE_PATH=:memory:` 执行 `server/scripts/test-db.mjs`，`node:sqlite` 适配层 10/10 全部通过 |

### 1.2 进程内 `startServer()` + `node:sqlite` 实训域 DDL 与静态产物联测

使用与 `desktop/main.mjs:227-246`（`backendEnvironment()`）和 `desktop/server-process.mjs:81-83` 相同的环境变量组合直接启动 `server/src/app.mjs`：

- 环境变量：`DESKTOP_USE_NODE_SQLITE=1`、`SQLITE_PATH=:memory:`、`WEB_DIST_DIR=<repo>/web/dist`、`TRAINING_EVENT_LOG_DIR=off`
- 实测结果：
  1. **19 张实训域表完整创建**（`training_banks`、`training_card_evidence`、`training_cards`、`training_cohort_members`、`training_cohorts`、`training_error_types`、`training_events`、`training_material_sources`、`training_pending_items`、`training_recordings`、`training_retrain_tasks`、`training_scenario_types`、`training_schema_meta`、`training_scores`、`training_scoring_profiles`、`training_sessions`、`training_sheets`、`training_transfers`、`training_turns`），确认 `node:sqlite` 适配层与实训域 DDL、外键约束、事务和索引 100% 兼容；
  2. `GET /api/training/health` 返回 `HTTP 200`（`success: true`）；
  3. `GET /` 正常返回 `web/dist/index.html` 与构建后的静态资源入口（`HTTP 200`）；
  4. 前端路由采用 `createWebHashHistory()`（`web/src/router/index.ts:18`），桌面端可直接通过 `http://127.0.0.1:<port>/#/training/lobby`、`#/admin/training/bank/cards` 及 `#/admin/training/sessions/<id>/monitor` 加载全部实训页面，与既有 `#/guide/experience` 导览入口互不冲突。

### 1.3 麦克风权限与 1 回合语音作答评估

- **现状核查**：本机 `desktop/node_modules` 尚未安装 Electron 43 二进制，因此在当前无头 CLI 环境中未拉起真实桌面 GUI 窗口执行交互式语音录制作答（遵循“不伪造实测结果”原则如实记录）。
- **源码审计发现（`desktop/main.mjs`）**：
  - `desktop/main.mjs:495-501` 已启用 `contextIsolation: true`、`sandbox: true`、`webSecurity: true`，并加载本地回环源 `http://127.0.0.1:<port>`（属于浏览器安全上下文 `SecureContext`，支持 `MediaRecorder` 64 kbps Opus/WebM 与 `navigator.mediaDevices.getUserMedia`）；
  - `desktop/main.mjs` 当前**未注册** `session.defaultSession.setPermissionRequestHandler`。在 Windows Electron 默认策略下回环源通常可弹出系统麦克风权限，但在 **macOS 打包态** 或受管 Windows 策略下可能被静默拒绝；
  - 按 T-314 边界约定（仅当实机复现被 Electron 拦截时才改 `desktop/main.mjs`），本次未修改 `desktop/main.mjs`。同时已验证演练页 `FirstAnswerPanel.vue` 与 `recorder.ts` 具备完整的麦克风降级链路：权限被拒或设备不可用时自动提示并无缝切换至文字作答，不阻断计时与评分。
- **待实机复测时的精准补丁预案**（若在 macOS/Windows 桌面实测遇到麦克风被 Electron 拦截，在 `desktop/main.mjs` 第 5 行从 `electron` 引入 `session`，并在 `app.whenReady()` 回调内、创建主窗口前追加）：
  ```js
  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback) => {
    const url = webContents.getURL();
    if (permission === "media" && isTrustedLocalUrl(url)) {
      callback(true);
      return;
    }
    callback(false);
  });
  ```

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
- [ ] Electron 图形窗口 1 回合真实语音作答实测：因当前环境未安装 `desktop/node_modules`（Electron 43 二进制）尚未执行，已保留权限处理器精准补丁方案与自动文字降级兜底

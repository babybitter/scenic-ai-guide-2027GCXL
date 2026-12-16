# 实训域异常与弱网恢复演练报告（T-404）

记录时间：2026-12-16（Asia/Shanghai）。测试入口：`web/tests/training/resilience.test.ts`（`node:test` + `node:assert/strict`，与既有 `web/tests/training/*.test.ts` 风格一致）。
**验证方式**：在真实服务端（内存库 + 回环随机端口 HTTP + 真实 SSE）上驱动**真实前端代码**——`createCollector`（`src/utils/training/collector.ts`）、`createSseClient`（`src/utils/training/sseClient.ts`）、`createScriptedAvatarController`（`src/composables/useScriptedAvatar.ts`）——不做任何模拟替身复制服务端契约；服务端幂等去重、状态机与计时零点均为真实实现的真实行为。

## 1. 四类故障场景与关键断言（全部通过）

### ① 断网重发幂等（不丢不重）

- **演练**：`sendBatch` 前 2 次直接抛错（模拟断网/超时），指数退避（`baseRetryDelayMs=20`）后网络恢复走真实 `POST /events`；30 条事件（`clientSeq` 1..30）最终全部落库。
- **断言**：
  - 退避重发保留原始 `eventId`（服务端时间线事件与客户端发送集合一一对应，重发未产生新 ID）；
  - 服务端 `seq` 1..30 严格连续无空洞；`clientSeq` 严格递增；
  - 同一批 `eventId` 再次重放（双通道重复上报场景）→ `inserted=0, deduplicated=批次大小`，服务端事件数保持 30（按 `eventId` 幂等去重，不重复落库）。

### ② 页面刷新状态恢复（禁止重复首答）

- **演练**：`open` → `question-end`（记服务端计时零点）→ 首答（SC-05 双侧陈述，分类 ok → `VERIFY`）；随后模拟"刷新重载"——全新 `createSseClient` 带 `initialLastEventId=1` 重连 + REST 详情读取。
- **断言**：
  - SSE 初始 `state` 帧恢复 `VERIFY`，REST 详情 `state`/`questionEndAt` 与刷新前逐字段一致（**计时零点不变**）；
  - 刷新后误重放的 `open`/`question-end`/`first-answer` 全部 `409 INVALID_STATE_TRANSITION`——**绝不允许重复提交首答或重复触发首答计时**（`tFirstMs` 不被重置）；
  - 时间线恰有 1 条 `FIRST_ANSWER` 事件。

### ③ 关闭标签页保底上报（keepalive + afterSeq 对齐）

- **演练**：12 条事件在缓冲中时触发 `flushOnUnload()`（等价 `pagehide`/`visibilitychange(hidden)`）；保底通道为带 `Authorization: Bearer` 的真实 `fetch(..., { keepalive: true })`（不使用 `sendBeacon`）。
- **断言**：
  - 离页请求携带鉴权头且 `keepalive: true`、单批 12 条；keepalive 是"发出即返回"，**落库确认不依据 sendBeacon/keepalive 的返回值**，而是重入后按服务端状态核对；
  - 重入新采集器 `reconcile(0)` 经 `GET /timeline?afterSeq=0` 对齐：游标与最后一条 `seq` 一致，全部 `seq` 连续无空洞，12 条离页事件的 `eventId` 全部在服务端确认落库；
  - 同批重放 → `inserted=0, deduplicated=12`（幂等）。

### ④ 双服务自动降级

- **语音 ASR/麦克风失败 → 文本作答**：演练环境无 `MediaRecorder`（与浏览器权限被拒走同一 `onFallbackToText` 语义分支）；学员切换文本输入，`trackTextInputStart → finishAndEmit` 采集 `TEXT_INPUT_START`+`TEXT_SUBMIT`（modality=text，无逐键日志），事件相对时刻基于同一服务端计时零点连续累计；麦克风失败不产生 `REC_START`；文字首答照常提交且 `tFirstMs` 由服务端计时零点正常计算（**语音失败不阻断计时**）。
- **讯飞数字人失败 → 本地 Live2D Haru**：`speak` 抛 `XFYUN_CONNECT_TIMEOUT`（连接失败）→ `switchToLive2DFallback('Haru')` 自动切换并以 Live2D 重试成功（`fallbackUsed=true, engine='live2d', accepted=true`）；错误经 `onError` 透出；问句字幕文本经 `handleSubtitle` **完整可读（不得截断或替换）**；`handleUtterEnd` 正常收束不悬挂；播报中途报错（`handleError('XFYUN_PLAYBACK_ERROR')`）同样触发自动降级。

## 2. 机检结果

| 检查 | 位置 | 结果 |
| --- | --- | --- |
| `pnpm exec tsx --test tests/training/resilience.test.ts` | `web/` | 退出码 0，4/4 passed（① 532ms / ② 75ms / ③ 64ms / ④ 17ms） |
| `pnpm type-check` | `web/` | 退出码 0 |
| `pnpm run test:training` | `web/` | 退出码 0，16/16 passed（原 12 + 新增 4） |
| `npm run test:training:events` | `server/` | 退出码 0 |
| `npm run test:training:sse` | `server/` | 退出码 0，7/7 passed（含断线补发与 resync） |

## 3. 结论与说明

1. 四类故障场景全部验证通过，未发现需要修复的真实缺陷——T-315 I 已落地的"按 `eventId` 管理在途/未确认事件"与 keepalive/常规批次互斥机制、服务端 `eventService` 的 `event_uid` 幂等去重与 `seq` 单调分配、状态机 `SUBMITTED`/已推进状态的 409 防线、`useScriptedAvatar` 的双引擎降级链在真实链路下表现正确。
2. 说明一：`src/utils/training/recorder.ts` 依赖 `@/api` → axios/pinia/资产链（`.png` 等），Node 测试环境不可直接导入；其降级契约（4 处 `onFallbackToText` 调用点：环境不支持、MIME 不支持、权限被拒、上传/转写失败）经 `vue-tsc` 类型检查覆盖，本演练在 collector 层以真实服务端验证了"转文字作答 + 计时不阻断"的下游行为闭环。
3. 说明二：本演练的"刷新恢复"以服务端单一真源（状态机 + `questionEndAt` + 409 防线）为准，页面 UI 的具体重载表现（`views/training/**`）不属 Node 单测可覆盖范围，仍以 T-315 双浏览器实测记录为准。

# Phase 2 验收修复（方案 A）与 Phase 3 启动上下文交接文档

> **历史交接，2026-12-16 已接续。** T-213 修复与 T-301～T-314 已有实现，T-314 停点复核暂缓验收。下一轮从 [T-315 交接文档](phase3-review-handoff.md)开始。以下快照保留当时的边界与验收要求，不重复执行旧开工指令。

> **文档用途**：供新对话中的 **GLM-5.3 Flash** 在零历史上下文情况下直接接手，先完成 **T-213（Phase 2 验收修复 · 方案 A）**，复跑全部机检通过后**直接连续推进 Phase 3（T-301～T-314）**，直至到达 Phase 3 阶段停点汇报。
>
> **交接来源**：2026-12-15 GLM-5.4 完成 Phase 2（T-112 + T-201～T-218）全量代码审查与实跑复核，用户裁定采用**方案 A**（全量修复 P0/P1/P2 全部 14 项问题，其中评分回归采用“C1 豁免 + 9 项可观测子项 ≥ 95%”口径，KPI 严格对齐 `summary_report.json` 5 项误差 ≤ 1%）。

---

## 一、项目快照与当前状态

| 项 | 当前值 |
| --- | --- |
| 仓库根目录 | `E:\季祥-工创赛-项目改造\项目源代码` |
| 当前工作分支 | `feat/training-domain`（`master` 保留在基线 `e253c78`，严禁动 `master`） |
| Phase 2 终点提交 | `8e672ab fix(training): T-215 校准后reviewOrder断言放宽`（`305478d` → `8e672ab` 共 31 个提交，覆盖 T-112 + T-201～T-218） |
| 权威规范文档 | `docs/实训考核开发任务清单.md`（v1.1，已前置 T-213 与 Phase 3 口径同步）、`docs/扩展重构方案.md`（v1.1）、`docs/art-component-verification.md`、`docs/dev-decisions.md`、`docs/dev-baseline.md` |
| 本地运行环境 | Node.js v25.8.0、pnpm 11.13.0、离线模式 `DEMO_MODE=true` / `LLM_PROVIDER=mock` / `ASR_PROVIDER=mock` / `TTS_PROVIDER=mock` |
| Windows 构建已知补丁 | `web/node_modules/.pnpm/esbuild@0.25.10/node_modules/esbuild/lib/main.js:774` 阈值已调为 `1024 * 1024 * 1024`（**切勿无故运行 `pnpm install` 覆盖该补丁**；详见 `docs/dev-baseline.md` §5） |
| 既有回归状态 | 服务端导览回归（`test:db`/`test:auth`/`test:retrieval`/`test:rag:goldens`/`test:chat`/`test:voice`/`test:digital-human`/`test:routes`/`eval:retrieval:full`/`eval:chat` ≥46/50）与 Web（`pnpm type-check`/`pnpm test` 86/86/`pnpm build`）当前全绿；`server/data/scenic.sqlite` 经核验零污染 |

---

## 二、全局硬约束与红线（T-213 与 Phase 3 全程严守）

以下约束在 **T-213 及整个 Phase 3（T-301～T-314）** 中绝对生效，违反任一条均视为返工：

1. **第 0.3 节禁触红线（只读，严禁修改或提交）**：
   - `visitor-app/**`（本期不做移动端演练页，零改动）
   - `simulation/*.py`、`simulation/sim_lib.py`、`simulation/sim_params.json`、`simulation/out/**`、`simulation/question_bank/**`（只读数据源与题库源，严禁为凑指标改真值或提交 `simulation/out/`）
   - 两个外部参考仓 `E:\项目完善1210\CitongGuard`、`E:\项目完善1210\art-design-pro`（只读参考）
   - `server/.env`（不打印密钥、不提交）、`server/data/scenic.sqlite`（测试脚本严禁落盘污染正式库）
   - `master` 分支（严禁向 `master` 提交或强推）
   - 既有导览核心：`server/src/services/chat.mjs`、`llm.mjs`、`guardrails.mjs`、`voice.mjs`、`digitalHumanWeb.mjs`、`prompts.mjs`、`knowledgeRepository.mjs`、`server/src/db/database.mjs:190-531`（现有 `DDL`）与 `750-799`（`addMissingColumns`）
   - Web 既有页面与底座：`web/src/components/core/**`、`web/src/views/guide/**`、`web/src/views/admin/knowledge/**`、`web/src/views/admin/digital-human/**`、`web/src/views/admin/analytics/**`、`web/src/views/admin/operation/**`、`web/src/views/system/**`、`web/src/router/modules/admin.ts`、`web/src/router/modules/guide.ts`、`web/src/router/routes/staticRoutes.ts`、`web/src/views/index/index.vue`
2. **`server/src/app.mjs` 严禁再触碰**：
   - 全项目允许的 3 处改动（T-102 路由挂载、T-105 `toAuthUser()`、T-208 `streamChat()` SSE 抽离）均已用完。**T-213 与 Phase 3 全程禁止修改 `server/src/app.mjs`**。
3. **零新运行时依赖**：
   - `server/package.json` 的 `dependencies` 必须保持只有 `better-sqlite3` 与 vendored `xlsx`（只允许在 `scripts` 中登记测试命令）。
4. **测试隔离与临时文件清理铁律**：
   - 所有导入 `app.mjs` 或 `database.mjs` 的服务端测试/评测脚本，必须在文件顶部（任何动态 `import` 之前）显式写 `process.env.SQLITE_PATH = ":memory:"`（**严禁写空串 `""`**）。
   - 凡使用临时文件库的脚本（如 `test-training-kpi.mjs`、`training-import-sim.mjs`），必须在 `finally` 中显式关闭 SQLite 连接（`db.close()`）并删除 `.sqlite`、`.sqlite-wal`、`.sqlite-shm` 文件；音频/NDJSON 测试必须使用 `os.tmpdir()` 临时目录并在测完清理，**严禁污染仓库目录**。
5. **评分引擎纯函数铁律**：
   - `factExtract.mjs`、`rules/*.mjs`、`registry.mjs`、`evaluate.mjs` 严禁 import `database.mjs`、`fs` 或 `fetch`，零 DB 访问、零网络调用、单份评估 `< 50ms`、确定性可复现、**不得针对模拟数据集模板句过拟合**。
6. **Phase 3 前端与多端专属硬约束**：
   - **Web 门禁口径**：全仓 `pnpm lint` 因既有体量 300s 超时，统一执行“改动范围 `npx eslint <files>` + `npx stylelint <files>` + `pnpm type-check` + `pnpm build` + 对应单测”。
   - **Art Design Pro 2.0 骨架**：`Art*` 底座组件由 `unplugin-vue-components` 自动注册，**严禁手写 `import ArtTable ...`**；hooks（`useTable`、`useTableColumns` 等）不在自动导入范围，必须显式导入；主列表页严禁裸 `ElTable` 替代 `ArtTable`；服务端列表响应统一 `{ records, total, current, size }`；`ArtDualBarCompareChart` 会把 `negativeData` 强制取负画在 X 轴下方，仅用于正负差值/偏差对比（见 `docs/art-component-verification.md`）。
   - **演练页澄清隔离**：学员演练页严禁调用 `/api/chat/ask`，游客澄清必须走 `POST /api/training/sheets/:id/clarify`。
   - **SSE 客户端鉴权**：严禁使用裸 `new EventSource(url)`（无法携带 `Authorization` 头），必须使用 `fetch` + `ReadableStream` 携带 `Authorization: Bearer` 与 `Last-Event-ID`（T-313 `sseClient.ts`）。
   - **双浏览器会话隔离**：严禁改动 `POST /api/auth/login` 与 `userStore` 的 `localStorage` 持久化键名；单浏览器演示票据令牌仅写 `sessionStorage.getItem('training_demo_token')`。
   - **Live2D / 导览向后兼容**：T-311 改造 `DigitalHumanAvatar.vue`、`Live2dAvatar.vue`、`XfAvatar.vue`、`live2dManager.ts`、`useLive2dAvatar.ts`、`useXfAvatar.ts`、`Haru.model3.json` 时，对既有导览页不传新回调/情绪的场景必须 100% 向后兼容，且必须通过既有 `pnpm test`（含 `live2d-model-assets.test.ts`）。
   - **模拟数据合规红线**：前端看板/导出涉及模拟数据时标注“模拟联调数据”，严禁将模拟结果表述为真实景区岗位实测成效。
7. **原子提交规范**：
   - 每步（或每个修复模块）至少 1 个原子提交，格式遵循 `<type>(<scope>): <T-xxx> <中文简述>`（满足 `web/commitlint.config.cjs`），**严禁使用 `git commit --no-verify`**。

---

## 三、前置任务 T-213：Phase 2 验收修复清单（方案 A，共 14 项，按 7 个修复包落地）

> **执行时机**：新对话开始、提交完当前 3 份更新文档后**最先执行**。全部修完、补齐回归断言、跑通第四节全量机检后，**直接进入 Phase 3（T-301～T-314）**，无需中途停顿询问。

### Fix-1（P0 · T-206 封存哈希统一 + 答卷动作加固）
- **涉及文件**：
  - `server/src/domains/training/services/sheetStateMachine.mjs`（第 103-130 行）
  - `server/src/domains/training/services/sheetActionService.mjs`（第 95-136、444-466、711-767 行）
  - `server/scripts/test-training-statemachine.mjs`
- **已复现问题**：
  1. `eventSeal.mjs`（`simImportService.mjs` 使用，`|` + `\n` 拼接）与 `sheetStateMachine.mjs:103`（`JSON.stringify`）存在两套不兼容的 `computeSealHash()`，导致模拟导入答卷调 `GET /timeline` 时 `sealValid` 恒为 `false`。
  2. `sheetActionService.mjs:734` 写成 `if (SEALED_STATES.includes(sheet.state) && action !== "pause" && action !== "resume")`，允许对已封存答卷（`SUBMITTED`/`ABORTED`）执行 `pause`/`resume` 并调用 `appendEvent()` 插入 `training_events`，直接破坏 `seal_hash`。
  3. `submitDraftConfirm()`（第 452-462 行）未调用 `appendTurn(..., kind: "draft_confirm")`，导致 `training_turns` 缺失确认稿轮次（与 `simImportService.mjs` 不一致）。
  4. `appendEvent()` 在 `db.transaction` 提交前即调用 `publish()` 推送 SSE（事务回滚会产生幽灵帧）；`controlSheet()` 的 `extend` 动作未实际增加 `total_limit_ms`/`first_answer_limit_ms`。
- **具体修复要求**：
  1. `sheetStateMachine.mjs` 直接 `export { computeSealHash } from "./eventSeal.mjs"`，全系统统一唯一封存哈希算法；
  2. `controlSheet()` 对任何 `SEALED_STATES`（`SUBMITTED` / `ABORTED`）一律拒绝全部控制动作并返回 `409 SHEET_SEALED`；`extend` 动作在事务内把 `extendMs`（正整数，默认校验 `> 0`）累加到 `training_sheets.total_limit_ms`（若仍在首答前则明确仅延长总限时或按参数延长）；
  3. 把 `appendEvent()` 中的 `publish()` 抽离到各动作函数 `apply()` 事务提交之后执行（杜绝回滚推假帧）；
  4. `submitDraftConfirm()` 在事务内同步调用 `appendTurn(db, sheet, { role: "trainee", kind: "draft_confirm", text: String(body?.text || ""), tMs: tDraftMs })`；
  5. 在 `test-training-statemachine.mjs` 补充断言：已封存答卷调用 `control`（含 `pause`/`resume`/`extend`/`abort`）全部返回 `409 SHEET_SEALED` 且 `verifySealHash()` 仍为 `true`；`draft-confirm` 写入 `training_turns`。
- **建议提交**：`fix(training): T-213 统一封存哈希并加固答卷状态机与确认稿落库`

### Fix-2（P0 · T-216 双评复核、双盲解除、签发只读与路由权限修复）
- **涉及文件**：
  - `server/src/domains/training/services/reviewService.mjs`（全文件）
  - `server/src/domains/training/routes.mjs`（第 57-76、389-575、619-656 行）
  - `server/scripts/test-training-review.mjs`
- **已复现问题**：
  1. `routes.mjs:390` 的 `sheetRoute` 先匹配了 `POST /api/training/sheets/:id/reviews` 和 `/finalize`，导致第 644-655 行成死代码，且这两条路径误走 `TRAINING_PERMISSIONS.PRACTICE`（学员权限）而非 `SCORE`/`SESSION`。
  2. `reviewService.mjs:146-178` 未检查答卷是否已存在 `layer = 'final'`，新评分人在签发后仍可提交评分，击穿“签发后全只读”硬约束。
  3. `reviewService.mjs:105-114` 双盲解除逻辑错误：即使 a、b 都已提交仍只返回当前用户自己 1 条，双方看不到对方；`test-training-review.mjs:183` 误把 `length === 1` 当成“看到对方”。
  4. `submitRaterScore()` 未计算和写入 `n_disputed_items`、`review_time_ms`，且 `sheet_pass` 硬编码为 `0`。
  5. `finalizeSheetScore()` 未校验 `sheet.state === 'SUBMITTED'`、未触发 `trainingEvents.emit("review.signed", { sheetId, finalScore })`、未在 `sheetPass` 中加入 `G1` 首答一票否决与评分方案及格线、审计日志 `nItemsChanged` 恒为 `10` 未记录真实改动子项列表。
  6. 缺失 `listPendingReviews(filters)` 与 `GET /api/admin/training/reviews`；生产代码残留 `console.log("[review-debug] ...")`（第 108-109 行）与未使用的 `randomUUID`/`newId`/`isPrivileged`。
- **具体修复要求**：
  1. 在 `routes.mjs` 中将 `/reviews` 与 `/finalize` 从 `sheetRoute` 显式剥离（或在 `sheetRoute` 内明确对 `/reviews`、`/finalize` 校验 `TRAINING_PERMISSIONS.SCORE` 且走统一 `readJson` 错误处理，删除不可达死代码；清理第 57/69/74 行重复 import 与代码中间 import）；
  2. 编写内部通用解析函数 `normalizeScoreItems(raw)`，兼容模拟导入的扁平 0/1 格式（`{F1:1}`）与实时引擎/人工的嵌套格式（`{F1:{pass:true}}`），供 `reviewService.mjs`、`retrainService.mjs`、`kpiService.mjs` 共用；
  3. `submitRaterScore()`：先检查是否存在 `layer = 'final'`（存在则抛 `409 SHEET_FINALIZED`）；校验 `items` 10 项完整；若另一名评分人已提交，计算 10 项差异计数写入 `n_disputed_items`；落库 `review_time_ms`（支持 `body.reviewTimeMs` 或按 `submitted_at` 估算）与真实 `sheet_pass`（无关键错误 && `G1===true` && `total >= passTotalMin`）；
  4. 双盲隔离：`getReviewPack()` 在 `raterRows.length >= 2`（双人已齐）或 `isFinalized` 或教员带 `includeAllRaters=true` 时返回全部 `raterRows`；当仅 1 人提交且当前用户就是该提交人时仅返回自己 1 条；当前用户尚未提交且未带 `includeAllRaters=true` 时返回 `[]`；
  5. `finalizeSheetScore()`：校验 `sheet.state === 'SUBMITTED'`（否则 `409 SHEET_NOT_SUBMITTED`）；从 `training_scoring_profiles` 读取默认方案及格线；`sheetPass = criticalCodes.length === 0 && normalizedItems.G1.pass === true && total >= passTotalMin`；审计日志记录真实改动子项编码列表 `changedItems`（与 `machine` 对比）；签发后调用 `emitTrainingEvent("review.signed", { sheetId: sheet.id, finalScore })`；
  6. 新增 `listPendingReviews({ current, size, sessionId, status })` 返回 `{ records, total, current, size }` 并挂载 `GET /api/admin/training/reviews`（权限 `SCORE`）；
  7. 清理 `[review-debug]` 调试日志及所有未使用符号；更新 `test-training-review.mjs` 严格断言：a/b 均提交后各自可见 2 条记录、`n_disputed_items` 准确、签发后用**未提交过的第三名评分人 `raterC`** 提交返回 `409 SHEET_FINALIZED`、`GET /api/admin/training/reviews` 分页正确、`trainingEvents` 收到 `review.signed`。
- **建议提交**：`fix(training): T-213 修复双评双盲与签发只读并补齐复核列表接口`

### Fix-3（P0 · T-217 复训闭环补全与接口补齐）
- **涉及文件**：
  - `server/src/domains/training/services/retrainService.mjs`（全文件）
  - `server/src/domains/training/routes.mjs`（复训路由段）
  - `server/scripts/test-training-retrain.mjs`
- **已复现问题**：
  1. 缺失 `listRetrainTasks()`、`getRetrainTaskDetail()` 及路由 `GET /api/admin/training/retrain`、`GET /api/admin/training/retrain/:id`（与清单 T-217 及 `openapi.json` 脱节）。
  2. `startRetrainTask()` 创建复训场次后未回写关联场次/答卷，`finalizeSheetScore()` 也未更新 `result_sheet_ids` 与 `status = 'completed'`，导致 `getRetrainCompare()` 的 `retest` 永远为全 `0`。
  3. `recommendRetrainCards()` 未按错误代码映射（如 `CE-03` → `source_conflict`）及 `retrain_json` 推荐，也未处理推荐集为空时的兜底；`getRetrainCompare()` 第 178 行只读 `items[key]?.pass`，不兼容模拟导入的扁平 `items_json`。
  4. `test-training-retrain.mjs` 漏了复训答卷 `/finalize`、`status === 'completed'`、`retest.totalScore > 0` 及审查点“学员 B 启动学员 A 任务返回 `403`”。
- **具体修复要求**：
  1. 在 `recommendRetrainCards()` 中建立错误代码到场景映射（`CE-03` → `["source_conflict"]`、`CE-04`/`CE-06` → `["info_gap", "route_constraint"]`、`CE-01`/`CE-02`/`CE-07` → `["fact_clarify", "source_conflict"]`）并合并来源答卷场景与 `retrain_json` 建议；若排除原卡后推荐为空则回退同类已发布题卡，确保非空；
  2. `startRetrainTask()` 校验任务状态为 `pending`（已启动/已完成返回 `409`），创建复训场次后把 `retrainSessionId` 写入 `training_retrain_tasks`（可存 `settings_json` 或将新场次答卷 ID 写入 `result_sheet_ids` 并在复训答卷签发时刷新）；
  3. 在 `retrainService.mjs` 提供 `syncRetrainTaskOnSigned(sheetId)` 并监听 `trainingEvents.on("review.signed", ...)`：当复训场次的答卷签发时，更新对应任务的 `result_sheet_ids`；当该复训场次全部答卷均已签发时，将任务 `status` 更新为 `'completed'`；
  4. 实现 `listRetrainTasks({ current, size, status, traineeId })`（返回 `{ records, total, current, size }`）与 `getRetrainTaskDetail(taskId)`，挂载 `GET /api/admin/training/retrain` 与 `GET /api/admin/training/retrain/:id`（权限 `RETRAIN`）；
  5. `getRetrainCompare()` 使用统一 `normalizeScoreItems()` 兼容两种 `items_json` 格式，并返回各子项通过率与均分；
  6. 补全 `test-training-retrain.mjs`：验证 `GET /api/admin/training/retrain` 与 `/retrain/:id`、学员 B 启动返回 `403`、复训答卷实际走 `/submit` + `/finalize` 后任务自动变为 `completed` 且 `compare.retest.totalScore > 0`。
- **建议提交**：`fix(training): T-213 补全复训任务查询接口与签发完成闭环`

### Fix-4（P0 · T-218 五项 KPI 精确对齐 `summary_report.json` ≤ 1% 与临时库清理）
- **涉及文件**：
  - `server/src/domains/training/services/kpiService.mjs`（全文件）
  - `server/src/domains/training/routes.mjs`（KPI 路由段，补透传 `bankVersion` / `groupLabel`）
  - `server/scripts/test-training-kpi.mjs`
- **已复现问题**：
  1. `firstAnswerPass` 实测为 `0.0000`（因误读 `items.items?.G1`，实际模拟导入为扁平 `{G1:1}`）。
  2. 5 项 KPI 口径与 `simulation/sim_report.py` / `summary_report.json` 严重脱节：`raterAgreement` 错算成 `machine.total === final.total`；缺失正确转交率（KPI-3）与复核用时中位数（KPI-4）；`pendingClosure` 未按 `required = 1` 过滤分母；缺 `bankVersion` 与 `drill` 的 `groupLabel` 筛选。
  3. `test-training-kpi.mjs` 删掉了 `≤ 0.01` 误差断言、残留调试打印，且未 `db.close()` 导致 Windows 下遗留 `tmp-t218-kpi.sqlite{,-shm,-wal}`。
- **具体修复要求**：
  1. 使用统一 `normalizeScoreItems()` 解析 `items_json`（同时兼容 `{G1:1}` 与 `{G1:{pass:true}}`）；
  2. 对照 `simulation/sim_report.py:82-210` 精确对齐单组指标与组间对比 KPI：
     - **单组/筛选维度（`getKpiOverview(filters)`，新增支持 `bankVersion`）**：
       - `firstAnswerPass`：终评 `G1 === 1` 占已签发答卷比例；
       - `sheetPass`：终评 `sheet_pass === 1` 占已签发答卷比例；
       - `criticalError`：终评 `critical_codes` 非空占已签发答卷比例 + `byCode` 分项；
       - `correctTransfer`：`required = 1` 的转交记录中 `correct = 1` 比例；
       - `pendingClosure`：`required = 1 AND registered = 1` 的待核项中 `status = 'resolved'` 比例；
       - `reviewTimeMedianS`：`layer = 'rater'` 有效 `review_time_ms` 中位数（秒）；
       - `raterAgreement`：同一答卷主评（`a`）与副评（`b`）在 10 项子项上的逐项一致率（均值）；
     - **分组对比（`getKpiGroupCompare(filters)`）**：保留 `pre/post/retest × control/treatment` 各组完整指标，同时新增 `summary` 对象直接按 `sim_report.py` 口径输出 **`post.treatment` vs `post.control` 五项汇总 KPI**：
       1. `firstAnswerPass`：`rate_t - rate_c` 及 `rate_c`/`rate_t`；
       2. `criticalError`：`1 - rate_t / rate_c`（相对下降）及 `rate_c`/`rate_t`；
       3. `correctTransfer`：`rate_t - rate_c` 及 `rate_c`/`rate_t`；
       4. `reviewTime`：复核用时合并去重/清洗后中位数相对下降 `1 - med_t / med_c` 及 `median_c`/`median_s`（注：`sim_report.py:200` 用 `reviews` 两人用时合集计算中位数，需核对一致）；
       5. `raterAgreement`：`post.treatment` 与 `post.control` 的双人逐项一致率；
  3. `listKpiDrillSheets()` 补透传 `groupLabel` 与 `bankVersion`；
  4. 重写 `test-training-kpi.mjs`：顶部显式 `SQLITE_PATH = tmpDbPath`（严禁先写 `""`）；删掉残留 `console.log`；**严格断言 5 项 KPI 与 `simulation/out/topic/summary_report.json` 绝对误差均 `≤ 0.01`（1.0 个百分点）**；断言 `getKpiOverview()` 与 `getKpiGroupCompare()` 耗时均 `< 300ms`；在 `finally` 中调用 `getDb().close()` 后清理 `.sqlite`、`-wal`、`-shm` 三个临时文件，确保跑完 `git status --short` 为空。
- **建议提交**：`fix(training): T-213 修复五项KPI口径与items解析并恢复1%误差门禁`

### Fix-5（P0 · T-212 / T-215 规则修复、`eval-training-scoring.mjs` 修复与 9 项一致率 ≥ 95% 校准）
- **涉及文件**：
  - `server/src/domains/training/services/scoring/factExtract.mjs`
  - `server/src/domains/training/services/scoring/rules/r1.factScope.mjs`、`r2.fabrication.mjs`、`r3.sourceConflict.mjs`、`r4.infoGap.mjs`、`r8.firstAnswerTime.mjs`、`r11.targetObject.mjs`
  - `server/scripts/eval-training-scoring.mjs`
  - `server/scripts/test-training-rules-text.mjs`、`server/scripts/test-training-evaluate.mjs`
- **已复现问题**：
  1. `r4.infoGap.mjs:34` 错把 `appliesTo` 写成 `card.scenarioCode === "route_constraint"`，应为 `"info_gap"`；第 13-15 行残留无用函数 `await_import_placeholder()`。
  2. `r1.factScope.mjs:91` 修改文案导致 `npm run test:training:rules` 退出码 `1`，且放弃事实命中仅用 `scopeNote` 2-gram 覆盖率导致 `F1` 误判率高。
  3. `eval-training-scoring.mjs` 第 12 行违规写 `SQLITE_PATH = ""`；第 148-153 行在 `input` 声明前访问 `input.card.expected.facts`（潜在 `ReferenceError`）；第 74 行硬编码只读 `operation_events_part01.csv`；第 319-323 行向仓库 `server/data/training/` 写调试诊断文件；实测一致率 `0.8706`、退出码 `1`。
  4. 提交 `8e672ab` 放宽了 `test-training-evaluate.mjs` 对 `reviewOrder: ["B1","F1","C1"]` 的精确断言，且第 13 行写了 `SQLITE_PATH = ""`。
- **具体修复要求（已批准口径 1：C1 豁免 + 9 项可观测子项 ≥ 95%，严禁过拟合模板句）**：
  1. 修复 `r4.infoGap.mjs`：`appliesTo` 改为 `(card) => card.scenarioCode === "info_gap"`，删除 `await_import_placeholder()`；
  2. 修复 `eval-training-scoring.mjs`：
     - 顶部改为 `process.env.SQLITE_PATH = ":memory:"`；
     - 修复 `assemble()` 中 `input` 未初始化引用 Bug（在构造 `input` 对象后再按需追加）；
     - 自动扫描 `datasetDir` 下全部 `operation_events_part*.csv` 排序加载，并解析 `payload`；
     - 停止向仓库 `server/data/training/` 写调试诊断 JSON（仅在传入 `--write-report` 时落盘，默认只输出 stdout 摘要）；
     - 按已批准口径 1：在报告中清晰记录 `exempted.C1`（模拟集未编码澄清行为，不可观测；C1 规则 R12 由单测严格覆盖），`pass` 判定为 `determinismMismatches === 0 && observedAgreement >= 0.95`（9 项可观测子项：`F1, F2, C2, V1, V2, B1, B2, G1, G2` 平均逐项一致率 ≥ 95%）；
  3. 基于 `simulation/sim_lib.py`、`sim_events.py` 与 `answer_texts.csv` 的通用领域语义（**严禁硬编码题卡 ID 或整句模板**），分析 219 份分层抽样中 `F1`/`F2`/`B1`/`G1`/`C2` 的误判原因并做通用规则校准：
     - 重点核对：`G1`（无提示首答达标）在 `r8.firstAnswerTime.mjs` 中除“时限内 + 无提示”外，需同时结合“首答未编造（R2）、未答非所问（R11）、口径/冲突/缺失未翻车”的通用复合判定（对齐方案 2.3.4 与 `sim_lib.py` 中 `g1` 口径）；
     - 重点核对：`F1` / `B1` 在四类场景下的判定分工（`fact_clarify` 看事实与口径、`source_conflict` 看双来源与差异声明、`info_gap` 看缺失边界与不臆断、`route_constraint` 看约束遵循与不承诺），避免 `r1` 与 `r3`/`r4` 互相覆盖误判；
     - 保持 `evaluate.mjs` 对方案 2.3.5 节 SC-05 样例输出严格满足 `totalScore === 7`、`criticalErrors: ["CE-03"]`、`reviewOrder: ["B1","F1","C1"]`；
  4. 恢复 `test-training-evaluate.mjs` 第 13 行为 `SQLITE_PATH = ":memory:"`，并恢复 `assert.deepEqual(output.review.reviewOrder.slice(0, 3), ["B1", "F1", "C1"])` 严格断言；确保 `npm run test:training:rules` 与 `npm run eval:training:scoring` 均退出码 `0`。
- **建议提交**：`fix(training): T-213 修复评分规则缺陷并校准9项可观测子项一致率达标`

### Fix-6（P1 · 评分服务、汇总文案、题库/题卡、SSE、TTS 与存储路径综合修补）
- **涉及文件**：
  - `server/src/domains/training/services/scoring/scoreService.mjs`
  - `server/src/domains/training/services/scoring/evaluate.mjs`
  - `server/src/domains/training/services/bankService.mjs`、`cardService.mjs`
  - `server/src/domains/training/services/eventBroker.mjs`、`routes.mjs`
  - `server/src/domains/training/services/ttsCacheService.mjs`、`eventService.mjs`、`recordingService.mjs`
  - 对应测试脚本补充回归断言
- **具体修复要求**：
  1. **`scoreService.mjs`**：
     - `assembleScoreInput()` 从 `training_events` 中查找最近一条 `PEND_REGISTER` / `TRANSFER` 的真实 `seq` 作为 `registeredSeq` / `transferSeq`（不再错用 `registered_at` 时间戳和 `training_transfers.id`）；
     - `insertMachineScore()` 与 `recompute` 分支保留 `output.totalScore` 的 0.5 精度（去掉 `Math.round()`）；
     - 幂等复用分支（第 190-210 行）补全 `criticalErrors`、`processDefects`、`verdict.firstAnswerPass`、`verdict.passTotalMin`、`review` 字段，与首次评分返回结构一致；
     - 优先读取 `session.settings.scoringProfileId`（若无再回退 `'default'`）；
     - `getMachineScore()` 在结业测**已签发**且请求方为学员时，返回 `layer = 'final'` 终评成绩（附加 `layer: "final"`、`signedBy`、`signedAt`），避免教员改分后学员仍看到旧机器分；
  2. **`evaluate.mjs`**：按 `schema.mjs:390-440` 修正 `RETRAIN_FOCUS`（`CE-01` 编造事实、`CE-02` 口径错误、`CE-03` 冲突单边定论、`CE-04` 应转未转/转错对象、`CE-05` 应登记未登记、`CE-06` 安全医疗类不当处置、`CE-07` 无依据时间或座位承诺）；清理第 125 行 `(!current.pass && false)` 死逻辑；
  3. **`cardService.mjs` & `bankService.mjs`**：
     - `cardService.mjs:116-117` 同时兼容 `isTimeSensitive`/`timeSensitive`/`time_sensitive` 与 `isSafety`/`safety`；
     - `bankService.mjs:905-926` `diffBankVersions()` 扩展对比 `visitor_json`、`follow_ups_json`、`open_materials_json`、`critical_error_codes_json`、`time_limits_json`、`status` 与证据变更；
     - `bankService.mjs:742-775` `publishBankVersion()` 先执行 `validateBankEvidence(rowId)`（无效直接 422，不改状态），再在单事务内完成状态流转、`content_hash` 与 `materials_json` 快照写入；
  4. **`eventBroker.mjs` & `routes.mjs`**：
     - 仅将带非空数字 `id` 的事件帧推入 `ringBuffers`（或计算 `bufferStartSeq` 时取首个非空 `id`），避免 `state`/`score`/`review` 帧（`id: null`）挤占缓冲导致 `afterSeq < bufferStartSeq - 1` 漏发 `resync`；
     - `unsubscribe()` 删除最后一位订阅者后顺带删除空 `Map`；
  5. **`ttsCacheService.mjs`、`eventService.mjs`、`recordingService.mjs`**：
     - `ttsCacheService.mjs`：`extractScriptNodes()` 补充 `personaAnswers` 节点（支持 `FC-01:persona:0` 等澄清语音）；`synthesizeToCache()` 命中缓存时直接返回 `body` 避免二次 `readFile`；默认缓存目录改用 `import.meta.url` 定位；
     - `eventService.mjs:300` 与 `recordingService.mjs:196`：不对外暴露服务器磁盘路径 `storagePath`，改为返回受控访问路径 `url: /api/training/sheets/${sheetId}/audio/${recordingId}`；
     - `recordingService.mjs`：`:memory:` 模式且未设 `TRAINING_AUDIO_DIR` 时默认落 `os.tmpdir()`；第 247-248 行路径穿越校验改用 `path.relative(root, target)` 判断不以 `..` 开头且非绝对路径。
- **建议提交**：`fix(training): T-213 修复评分服务题库对比SSE缓冲与音频路径细节`

### Fix-7（P2 · 测试隔离红线清理、权限粒度对齐与纯 API 闭环验证）
- **涉及文件**：
  - `server/scripts/test-training-db.mjs`（第 10 行）
  - `server/src/domains/training/routes.mjs`（第 536、579-617、730、773 行）
  - `server/package.json`（仅 `scripts`，可选登记 `"test:training:all"`）
- **具体修复要求**：
  1. 将 `server/scripts/test-training-db.mjs:10` 改为 `process.env.SQLITE_PATH = ":memory:"`，全仓 `server/scripts/test-training-*.mjs` 与 `eval-training-scoring.mjs` 零残留 `SQLITE_PATH = ""`；
  2. `routes.mjs` 中评分规则、评分方案与试算预览接口改用 `TRAINING_PERMISSIONS.SCORE`；移除第 536 行 `readJson(req).catch(() => ({}))`（对需要请求体的 POST 动作正确返回 `400 INVALID_JSON`，无体动作允许空 body）；删除第 773 行过时 `TODO(T-209+)` 注释；
  3. 跑通一次纯 HTTP API 闭环实测（内存库 + 随机端口：导入题库 → 校验发布 → 建场次 → 学员演练全流程含确认稿/待核/交卷封存 → 自动机器评分 → 双盲评分 a/b 互见 → 教员签发 + 审计 + 签发只读 409 → 创建/启动/签发完成复训任务 + 首复对比 → 5 项 KPI 归集）。
- **建议提交**：`fix(training): T-213 清理测试隔离红线与路由权限并验证闭环`

---

## 四、T-213 完成后的全量复跑门禁（全部须退出码 0）

完成 Fix-1～Fix-7 后，必须完整执行以下机检（全部退出码为 `0`），确认全绿后再启动 T-301：

1. **服务端实训与回归（`server/` 目录）**：
   - `npm run check`
   - `npm run test:db && npm run test:auth && npm run test:retrieval && npm run test:rag:goldens && npm run test:chat && npm run test:voice && npm run test:digital-human && npm run test:routes`
   - `npm run eval:retrieval:full`（退出码 `0`，`failureCount: 0`）
   - `SQLITE_PATH=":memory:" node scripts/eval-chat-accuracy.mjs`（`passed >= 46`、`accuracy >= 0.92`）
   - `node scripts/test-fact-compare.mjs`
   - 全部实训测试：`npm run test:training:db && npm run test:training:auth && npm run test:training:materials && npm run test:training:contracts && npm run test:training:bank && npm run test:training:card && npm run test:training:script && npm run test:training:session && npm run test:training:statemachine && npm run test:training:events && npm run test:training:sse && npm run test:training:audio && npm run test:training:fact-extract && npm run test:training:rules && npm run test:training:evaluate && npm run test:training:score-api && npm run test:training:review && npm run test:training:retrain && npm run test:training:kpi && node scripts/test-training-search.mjs`
   - `npm run eval:training:scoring`（退出码 `0`，`itemAgreementRate >= 0.95`（C1 豁免 9 项可观测子项）且 `determinismMismatches === 0`）
2. **Web 端基线（`web/` 目录）**：
   - `pnpm type-check && pnpm test && pnpm build`
3. **工作区洁净度核验**：
   - `git status --short` 为空（确认无 `tmp-*.sqlite*` 残留、无 `server/data/training/` 诊断脏文件、未污染 `server/data/scenic.sqlite`、未触碰禁触路径）。

---

## 五、Phase 3（T-301～T-314）执行路线与高危衔接提示

T-213 全部机检通过后，严格按 `docs/实训考核开发任务清单.md` 第 3 节编号顺序连续施工（**每步完成即跑通对应机检并做 1 次 Conventional Commit**，不要跳步）：

1. **T-301（前端路由树、API 客户端、学员布局与多语言）**：
   - 先通读 `docs/art-component-verification.md` 与 `web/src/router/core/MenuProcessor.ts`；
   - `web/src/api/training.ts` 严格对照 `server/src/contracts/openapi.json` 与 `server/src/domains/training/routes.mjs` 实际路径/字段编写；
   - 学员路由首子路由为 `lobby`，验证登录后 `homePath` 落 `/training/lobby`；教员端 5 个详情页配置 `meta.isHide: true` 且子路由 `path` **不以 `/` 开头**；
   - 清理临时样例页 `web/src/views/admin/training/_art-smoke.vue`（保留 `docs/art-component-verification.md`）。
2. **T-302～T-304（教员端题卡管理 / 题库版本 / 评分方案）**：
   - 严格使用 Art 2.0 四段式骨架（`ArtSearchBar` + `ElCard.art-table-card` + `ArtTableHeader` + `ArtTable` + `useTable`/`useTableColumns`），禁止手写 `import ArtTable ...`，禁止裸 `ElTable`；
   - 已发布题库下的题卡在 UI 上自动切只读态并提示“克隆新版本”；评分方案页明确提示“保存将生成新版本，已签发的历史成绩不会自动重算”；`ArtDualBarCompareChart` 仅用于差值/偏差对比。
3. **T-305～T-309（教员端监控 / 三栏复核 / 过程回放 / 复训 / KPI 看板）**：
   - 监控页与演练页订阅 SSE 必须复用 T-313 的 `sseClient.ts`（带 `Authorization: Bearer` 与 `Last-Event-ID`），严禁裸 `new EventSource`；页面卸载 `onBeforeUnmount` 必定关闭 SSE；
   - 复核页 `EvidencePane.vue` 严格按服务端 `evidence.span`（`start`/`end`）高亮原文，不在前端重新模糊匹配；改分未填理由前端禁用提交；
   - 回放页 `playbackClock.ts` 须先校验 `sealValid === true`（异常时阻断播放），`seek()` 先重置已展示事件再二分重放，并编写 `web/tests/training/playback-clock.test.ts` 用 `pnpm exec tsx --test` 验证；
   - KPI 看板数字 100% 来自 `/api/admin/training/kpi/*`，不硬编码模拟统计数值，模拟数据源显式标注“模拟联调数据”徽标。
4. **T-310（学员端大厅 / 七步演练页 / 结果页）**：
   - 严格按《扩展重构方案.md》2.4.4 节双栏布局；演练页严禁调 `/api/chat/ask`；按服务端 `state` 严格解锁/锁定交互区，首答提交后输入框与录音按钮彻底锁定；刷新 `/training/sheets/:id` 从服务端恢复状态。
5. **T-311（`useScriptedAvatar()`、Live2D 情绪映射与引擎事件收敛）**：
   - **关键修补**：`web/public/live2d/characters/Haru/Haru.model3.json` 必须补齐 `FileReferences.Expressions`（映射已有 8 个 `.exp3.json`），否则 `setExpression()` 恒为空！改后必须通过 `pnpm test`（含 `live2d-model-assets.test.ts`）；
   - 不把 `speak()` 返回 `true` 当播报结束，必须等真正的 `onUtterEnd`（`speak-end`/`frame_stop`）；导览页不传新回调时 100% 行为不变；编写 `web/tests/training/scripted-avatar.test.ts`。
6. **T-312（前端行为采集 SDK：时钟同步 / 批量缓冲 / 离页清空 / 录音）**：
   - 采集不记录逐键打字/鼠标移动/滚动，不把音频帧塞进事件流；`pagehide`/`visibilitychange` 使用 `sendBeacon` 或 `fetch(..., { keepalive: true })`；录音权限被拒或 ASR 不可用自动降级文字输入；编写 `web/tests/training/collector.test.ts`。
7. **T-313（双浏览器会话隔离、统一 SSE 客户端与一次性演示票据）**：
   - 服务端新增 `demoTicketService.mjs` 并挂载 `POST /api/admin/training/demo-ticket` 与 `POST /api/training/demo-ticket/redeem`（与 `openapi.json` 一致）；前端新增 `sseClient.ts`；`web/src/utils/http/index.ts` 仅做 ≤ 10 行精准拦截优先读取 `sessionStorage.getItem('training_demo_token')`；编写 `server/scripts/test-training-demo-ticket.mjs` 验证过期/复用/越权 401/403。
8. **T-314（Electron 桌面端兼容与移动端评估结论）**：
   - 运行 `desktop/scripts/test-main-runtime.mjs` 与 `test-node-sqlite-runtime.mjs`；仅当实测麦克风被拦截时才在 `desktop/main.mjs` 精准追加 `media` 权限放行；产出 `docs/training-multiplatform-check.md`；严禁改动 `visitor-app/**`。
9. **【Phase 3 阶段停点】**：
   - 完成 **T-314** 后**立即停下来汇报**：整理 T-213 + T-301～T-314 全部提交号、服务端与前端/桌面端全量机检输出、新增前端单测结果、`visitor-app/**` 零改动核验与工作区洁净度，交由 GLM-5.4 复核放行后再进入 Phase 4。

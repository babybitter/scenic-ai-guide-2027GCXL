# Phase 4 上下文交接文档（T-401 ~ T-410）

> **第四阶段历史交接，已移交第五阶段。** T-401 至 T-410 已有提交，后续修复至 `a80f1db`。当前从[第五阶段交接](phase5-context-handoff.md)和 [T-501](实训考核开发任务清单.md#t-501) 接续。下文为第四阶段开工时的设计与验收要求，实际通过情况和遗留项见[历史对照](phase5-context-handoff.md#history)与[最新抽测](phase5-context-handoff.md#baseline)。
>
> 2026-12-16，T-315（Phase 3 验收修复 A～J 及分类器/数字人时序补充修复）全部 P0/P1 已落地、全量适用机检通过，用户已确认“业务正确性已经进行充分验证，进入下一条”（提交 `448bf38`）。本文档作为新开第四阶段对话的完整上下文载体，记录第三阶段延续的全部约束、已落地的基线状态，以及 T-401 ~ T-410 的精确改动范围、踩坑预警、机检命令与总验收标准。

---

## 1. 仓库基点与当前状态快照

| 项目 | 已核实值 |
| --- | --- |
| 仓库根目录 | `E:\季祥-工创赛-项目改造\项目源代码`（仅此目录含 `.git`，父目录不含） |
| 工作分支 | `feat/training-domain`（严禁在 `master` / `main` 提交或推送） |
| 历史基线与停点 | 改造前基线 `e253c78` → Phase 1 复核修复 T-112 → Phase 2 复核修复 T-213（`3f1a0f6..2342830`） → Phase 3 前端实现 T-301~T-314（`4c52171..84a325a`） |
| T-315 修复与放行提交链 | `b9fb67f`（包 A）→ `149a4a3`（包 B）→ `692f360`（包 C）→ `56868de`（包 D）→ `0dff8fe`（包 E）→ `0321a87`（包 F）→ `c75e8fe`（包 G）→ `45d47d5`（包 H）→ `147f3a8`（包 I）→ `891b936`（ESLint/Prettier）→ `720318a`（复验文档）→ `3cb5975`（分类器补充修复 + 方案 B 独立评测 + 数字人 `question-end` 时序）→ `f7eb7b7`（双模式数据回填）→ `448bf38`（用户放行裁定记录） |
| 环境工具链 | Windows 10 x64 / Git Bash & PowerShell / Node.js `v25.8.0` / npm `11.11.0`（`server/`）/ pnpm `11.13.0`（`web/`） |
| 离线运行配置 | `DEMO_MODE=true`、`LLM_PROVIDER=mock`、`ASR_PROVIDER=mock`、`TTS_PROVIDER=mock`（默认服务端 `127.0.0.1:5178`，Web `127.0.0.1:3006`，测试一律使用回环随机端口 `port: 0`） |
| OpenAPI 与契约现状 | `server/src/contracts/openapi.json` 共 `124` 条路径（含原有 64 条 + 实训域 `60` 条 `/api/training/*` 与 `/api/admin/training/*`）；27 类事件词表冻结在 `server/src/domains/training/contracts/event-types.mjs` |
| 题库与模拟数据源 | 题库 `simulation/question_bank/lingshan_consult_bank.v1.0.0.json`（24 卡、46 证据，A/B 卷各 12 卡）；480 人档 `simulation/out/topic/`（8,887 卷、102,902 事件）；24,000 人大档 `simulation/out/large/`（~838 MB、441,601 卷、5,118,811 事件，**仅在 T-406 导入**） |

### 1.1 T-315 已落地的评分与机检基线（供 T-402 / T-405 对照）

| 维度 | 实测基线（截至 `448bf38`） | 口径与放行说明 |
| --- | --- | --- |
| 原 219 份模拟回归（sim-kind 模式） | `1863 / 1971 = 94.52%`，全样本确定性差异 `0`（样本指纹 SHA-256 `a813a13fccb4ddf83971372bd740b308357225b574eaf449779e68c5cc28acaf`；`scores_machine.csv` SHA-256 `87b7a2254a181a86be30c6a2bfa3f0c240ff40d13dc1e244b029613a9d027e3d`） | 保留原 95% 批准线不降（`eval:training:scoring` 如实返回退出码 1，差 10 项属机器观测噪声与不可观测潜变量上限） |
| 方案 B 真实服务端分类器独立评测（`eval:training:classifier`） | `vs machine`: `92.74%`（事件型 `V1/V2/B2/G2` `97.37%`，文本型 `F1/F2/C2/B1/G1` `89.04%`）；`vs truth`: `96.91%`（事件型 `100%`，文本型 `94.43%`）；整卷达标一致率 `189/219 = 86.30%`；确定性差异 `0`；kind 变化 `20/219`（`ok 165/165` 零误改） | G1 按模拟生成器定义归入文本型；`eval:training:classifier` 验证确定性退出码 `0` |
| A 卷 12 卡独立规则验证（`eval:training:acard`） | `37/37` 全通过（覆盖 `FC-01/04/05, IG-02/03/06, RC-01/03/05, SC-01/03/06`） | 与 B 卷 219 样本分列，不混入原分母 |
| 分类器七类追问单测（`test:training:classifier`） | `33/33` 全通过（七类追问 HTTP 正反例 + 票价/适用条件/时间口径/否定/XOR/空转写） | 线上 `submitFirstAnswer` 与 `assembleScoreInput` 同源调用 `classifyFirstAnswer()` |
| 服务端机检 | `npm run check` 0；`npm run test:training:all` 0；`test-training-demo-ticket` 0；`test-fact-compare` 0；`eval:retrieval:full` 0（`top3TitleAccuracy=1.0`）；`eval:chat` 退出码 1（`46/50 = 0.92`，与基线持平，固定失败 `qa_002, qa_007, qa_038, qa_039`） | 离线 `eval:chat` 4 例失败属改造前导览域基线遗留，严禁为凑退出码 0 修改导览核心或降低断言 |
| 前端与桌面机检 | `pnpm type-check` 0、`pnpm build` 0、`pnpm test`（86/86）0、`pnpm run test:training`（12/12）0、改动范围 `eslint`/`stylelint` 0；`desktop` 双运行时脚本 0 | `visitor-app/**` 与全部禁改路径 `git diff` 为空 |
| 保留的线下人工验收项 | ① **Electron 43 真实 GUI 窗口 + 真实麦克风 1 回合**（详见 `docs/training-multiplatform-check.md` §1.5，当前 CLI 无头环境无 Electron 43 二进制与物理设备，**严禁用合成音频或静态脚本冒充已通过**）；② **30 人/组真人预试验**（T-410 明确由团队线下组织，脚本仅做脱敏导出与 `--self-test`） | 最终验收报告中必须如实单列状态 |

---

## 2. 第三阶段延续的全部约束与红线（Phase 4 全程严格生效）

以下约束整理自《实训考核开发任务清单.md》§0、《扩展重构方案.md》§4.1、`docs/phase3-review-handoff.md` §3 及 `docs/dev-decisions.md`，在 Phase 4（T-401 ~ T-410）中**全部继续强制生效**，不得以联调、压测、校准或赶进度为由突破。

### 2.1 架构与运行时依赖约束

1. **保持原生 Node.js ESM 单体 + SQLite + REST/SSE**：严禁拆分微服务，严禁引入消息队列（Redis/RabbitMQ/BullMQ）、Python 运行时依赖、服务端 WebSocket（`ws`）或第三方 Web 框架（Express/Fastify/Koa/ajv）。
2. **零新增服务端运行时依赖**：`server/package.json` 的 `dependencies` 必须保持仅含 `better-sqlite3` 与本地 vendored `xlsx`，Phase 4 仅允许在 `scripts` 字段新增测试/压测/演示/导出入口。
3. **双 SQLite 链路兼容**：服务端 `better-sqlite3` 与桌面端 Electron `node:sqlite` 适配层（`DESKTOP_USE_NODE_SQLITE=1`）均需保持可用。
4. **实训域与导览域零越界耦合**：实训演练页严禁调用 `/api/chat/ask`（学员澄清统一走 `POST /api/training/sheets/:id/clarify`）；实训业务改动限定在 `server/src/domains/training/**` 及对应测试脚本与文档。

### 2.2 严格禁止触碰清单（硬红线）

| 类别 | 禁止修改/写入的对象 | 说明 |
| --- | --- | --- |
| 移动端目录 | `visitor-app/**` | 本期严格零改动，不进入、不新增、不修改任何文件 |
| 只读参考仓 | `E:\项目完善1210\CitongGuard`、`E:\项目完善1210\art-design-pro` | 仅只读参考，严禁写入 |
| 模拟生成器与输出 | `simulation/*.py`、`simulation/sim_lib.py`、`simulation/sim_params.json`、`simulation/out/**`、`simulation/question_bank/**` | 严格只读数据源；严禁修改模拟数据/真值或提交 `simulation/out/`；**`simulation/out/large/` 仅在 T-406 执行时导入专用临时库** |
| 密钥与正式运行库 | `server/.env`、`server/data/scenic.sqlite`、`server/data/uploads/**` | 严禁打印/泄露/提交 `server/.env` 密钥原文；严禁把测试/导入/演示数据写入正式 SQLite 或正式上传目录 |
| Git 主干与历史 | `master` / `main` | 只在 `feat/training-domain` 工作，不向主干提交/强推，不 `rebase`/重写已提交历史 |
| 服务端禁区 | `server/src/app.mjs`（3 处接入已完成，禁再改）、`server/src/db/database.mjs` 既有 DDL 与迁移逻辑（`:190-531` 等）、通用登录与角色管理核心、`server/src/services/{chat,llm,guardrails,voice,digitalHumanWeb,prompts,knowledgeBuild,knowledgeRepository,retrieval}.mjs` | 保持导览功能零回归；离线 `eval:chat` 4 例既有失败不得通过修改导览核心来“刷绿” |
| Web 禁区 | `web/src/components/core/**`、`web/src/views/guide/**`、`web/src/views/system/**`、`web/src/views/admin/{knowledge,digital-human,analytics,operation}/**`、`web/src/router/modules/{admin,guide}.ts`、`web/src/router/routes/staticRoutes.ts`、`web/src/views/index/index.vue`、`web/src/utils/socket/index.ts`、`web/src/lib/live2d/{Core,MotionSync}/**` | 共享 Art 底座、`useTable`、PDF/表格预览组件仅只读复用 |
| 依赖与产物 | `node_modules/`、`web/dist/`、`simulation/out/`、临时 `.sqlite`/`-wal`/`-shm`、真实录音与个人隐私数据 | 严禁提交进 Git；严禁为清工作区删除用户未提交文件 |

### 2.3 测试隔离与临时文件清理铁律

1. **内存库显式声明**：所有加载 `server/src/app.mjs` 或 `server/src/db/database.mjs` 的服务端脚本，必须在**最顶部、任何动态 `import()` 之前**显式设置：
   ```js
   process.env.SQLITE_PATH = ":memory:";
   ```
   **严禁使用空字符串 `""`**（`app.mjs` 会把空串回退为正式库 `server/data/scenic.sqlite`）。
2. **文件型测试独立临时库**：T-403（压测）、T-406（24,000 人大档导入）、T-409（演示重置）等必须落盘的测试，必须使用系统临时目录下的唯一独立 `.sqlite` 路径（如 `os.tmpdir()` + 随机后缀），禁止落盘到仓库内或正式库路径。
3. **音频/事件镜像隔离**：测试脚本同时设置 `process.env.TRAINING_EVENT_LOG_DIR = "off"`（或独立临时目录），避免向 `server/data/training/events/` 写入垃圾文件。
4. **`finally` 彻底清理**：所有测试/压测/大档导入/演示重置脚本必须在 `try ... finally` 中停止 HTTP 服务、关闭全部 SSE 连接、关闭 SQLite 连接（`db.close()`），并仅清理本次创建的临时 `.sqlite`、`.sqlite-wal`、`.sqlite-shm` 及临时音频/缓存目录；**严禁递归删除含外部依赖链接或非本次创建的目录**。

### 2.4 评分引擎、状态机与业务不变量

1. **纯函数与确定性**：`evaluateSheet()`、14 条评分规则（`R1`–`R14`）、`factExtract.mjs`、`firstAnswerClassifier.mjs` 必须保持 100% 确定性纯函数——**零数据库、零文件系统、零网络、零大模型调用**。
2. **严禁作弊与过拟合**：严禁按题号（如 `SC-05`）、答卷号（如 `193309`）或整句模板硬编码；严禁修改模拟真值、更换 219 份对照分母、下调 95% 批准门槛或篡改测试断言。
3. **T-405 独立性约束**：T-405 的 20 份标准答卷必须**独立编写构造**（覆盖 4 类场景与 7 类关键错误及边界/低置信度样本），严禁直接拷贝 `simulation/out/topic/` 模板行自测自过；且若因校准微调规则，**必须复跑 `eval:training:scoring` 与 `eval:training:classifier` 确认一致率不倒退、确定性差异仍为 `0`**。
4. **核心业务不变量**：
   - 首答唯一、服务端管理状态机与首答实耗（以 `question-end` 服务端到达时刻起算）；
   - 封存（`SUBMITTED`）后只读（`409 SHEET_SEALED`），签发（`final`）后只读（`409 SHEET_FINALIZED` / `409 ALREADY_FINALIZED`）；
   - 双人独立评分默认双盲，且必须为**两位不同评分人**分别担任 `a`/`b`（同人冲突 `409 RATER_ROLE_TAKEN`）；
   - 人工评分或终评改动机器建议任一子项时，必须同时填写 `reasonCode` 与人工备注（缺漏返回 `422 REASON_REQUIRED`），并写入 `admin_audit_logs`；
   - 终评总分由服务端按场次绑定的 `scoringProfileId` 权重计算（10 分制、0.5 分取整），关键错误（含 `CE-01/02/03/06/07` 及紧急转交 `CE-04`）与 `G1` 首答一票否决不受权重洗白；普通题 `CE-04` 与 `CE-05` 计流程缺陷不否决；
   - 全系统统一复用 `eventSeal.mjs`（SHA-256 封存哈希）与 `scoreItems.mjs::normalizeScoreItems()`（兼容扁平 `{F1:1}` 与嵌套 `{F1:{pass:true}}`）。

### 2.5 前端、构建与 Windows 环境约束

1. **Art Design Pro 2.0 规范**：若 Phase 4 因缺陷修复触及教员端列表页，必须维持四段式骨架（`ArtSearchBar` + `ElCard.art-table-card` + `ArtTableHeader` + `ArtTable` + `useTable`/`useTableColumns`，分页 `{ records, total, current, size }`，`replaceSearchParams()` 后显式调用 `getData()`）；双正值用分组柱图、`ArtDualBarCompareChart` 仅用于正负差值；模拟导入来源按 `created_by='sim-import'` 识别并标注“模拟联调数据”。
2. **SSE 与采集规范**：统一复用 `web/src/utils/training/sseClient.ts`（`fetch + ReadableStream`，带 `Authorization: Bearer` 与 `Last-Event-ID`，支持 `resync` 与组件卸载关闭）；不改 `POST /api/auth/login` 与 `userStore` 持久化键，演示令牌仅存在当前标签页 `sessionStorage.training_demo_token`。
3. **Windows 构建环境注意（高危）**：
   - `web/node_modules/.pnpm/esbuild@0.25.10/node_modules/esbuild/lib/main.js:774` 已打本地临时补丁（规避 Windows Defender 占用 1MB stdin 临时文件，见 `docs/dev-baseline.md` §5）。**切勿无故运行 `pnpm install` 覆盖补丁**。
   - `web/` 的 `pnpm test` 中 `pagespeed-contracts.test.ts` 依赖当次构建产物 `web/dist/index.html`，**必须先执行 `pnpm build` 再执行 `pnpm test`**。
   - 全仓 `pnpm lint` 因历史仓库体量可能超时，统一按“改动范围 `eslint`/`stylelint` + `pnpm type-check` + `pnpm build` + `pnpm test` + `pnpm run test:training`”执行机检；不得为了清理未改动历史文件格式而扩大改动面。

### 2.6 Git 提交与文档同步约束

1. **Conventional Commits 规范**：严格遵守 `web/commitlint.config.cjs`：
   `<type>(<scope>): <T-xxx> <中文简述>`
   （允许 `<type>`：`feat`、`fix`、`docs`、`style`、`refactor`、`perf`、`test`、`build`、`ci`、`revert`、`chore`、`wip`）。
2. **禁止 `--no-verify`**：每次提交必须通过 husky / lint-staged / commitlint 钩子。
3. **单任务原子提交**：按 `T-401 → T-402 → ... → T-410` 顺序逐步推进，每完成 1 个任务并通过该步全部机检后做 1 次原子提交；不混提多个任务，不提交临时文件。
4. **契约与文档同步**：若实施中发现必须新增接口、变更契约字段或补加索引，需遵循清单 §0.4 记录原因至 `docs/dev-decisions.md` 并同步 `openapi.json` / Schema / 测试。中文注释、文档与提交说明，保留 JSDoc 风格。

---

## 3. Phase 4 需修改/新增的文件内容与逐任务执行卡（T-401 ~ T-410）

### 3.1 Phase 4 全部改动文件总览表

| 任务 | 新增文件 | 修改文件 | 新增/涉及脚本 | 建议提交信息 |
| --- | --- | --- | --- | --- |
| **T-401** | 无（扩展既有 E2E） | `server/scripts/test-training-e2e.mjs`（如发现真实边界缺陷，按原边界最小修复并单列原因） | `npm run test:training:e2e && npm run check` | `test(training): T-401 扩展冲突缺失紧急三类题卡端到端联调` |
| **T-402** | 无 | `docs/dev-baseline.md`（追加改造后全量回归对比表；若发现回归缺陷经定位后按边界最小修复） | 服务端全量导览脚本 + `web` 全量脚本 | `test(training): T-402 完成全量导览回归验证并更新对比报告` |
| **T-403** | `server/scripts/bench-training-perf.mjs`、`docs/training-perf-report.md` | `server/package.json`（仅 `scripts` 新增 `"bench:training"`）；如压测暴露慢查询，仅允许在 `server/src/domains/training/schema.mjs` 补索引 | `npm run bench:training` | `test(training): T-403 完成SSE并发评分与万级KPI性能压测` |
| **T-404** | `web/tests/training/resilience.test.ts`、`docs/training-resilience-report.md` | 如演练暴露真实弱网/降级缺陷，在 `web/src/utils/training/{collector,sseClient,recorder}.ts`、`useScriptedAvatar.ts`、`eventService.mjs` 最小修复 | `pnpm exec tsx --test tests/training/resilience.test.ts && pnpm type-check` + `npm run test:training:events && npm run test:training:sse` | `test(training): T-404 完成弱网断线刷新与服务降级恢复验证` |
| **T-405** | `server/data/tests/training-calibration-20.json`、`server/scripts/calibrate-training-rules.mjs`、`docs/training-calibration-report.md` | 若校准发现规则系统性误判，微调 `server/src/domains/training/services/scoring/rules/*.mjs` 并复跑模拟回归与分类器评测不降 | `node scripts/calibrate-training-rules.mjs && npm run eval:training:classifier && npm run eval:training:scoring && npm run check` | `feat(training): T-405 新增20份标准答卷评分校准脚本与报告` |
| **T-406** | `docs/training-large-scale-report.md`（可配独立验证脚本或在 `simImportService` 旁执行后清理临时库） | `server/src/domains/training/services/simImportService.mjs`（**必改流式批插与热点 SQL 优化**，见 §3.2 T-406 预警）；必要时优化 `kpiService.mjs` 查询索引/扫描（不改语义） | 专用临时库运行 `scripts/training-import-sim.mjs --dataset ../simulation/out/large --sqlite "$dbPath"` + KPI 精度与耗时校验 | `test(training): T-406 完成24000人大规模档导入与KPI精度校验` |
| **T-407** | `server/scripts/test-training-security.mjs` | `server/package.json`（仅 `scripts` 新增 `"test:training:security"`）；如检出安全漏洞做最小修复并单列说明 | `npm run test:training:security && npm run test:rag:security && npm run check` + `web` `pnpm quality:sensitive` | `test(training): T-407 完成安全越权防篡改与对外材料匿名化检查` |
| **T-408** | `docs/training-api-guide.md`、`docs/training-scoring-rules.md`、`docs/training-bank-authoring.md` | `docs/deployment.md`、`server/src/contracts/openapi.json`（仅核对与实际路由一致） | `npm run test:training:contracts` | `docs(training): T-408 补全部署规则题库指南并同步OpenAPI文档` |
| **T-409** | `server/scripts/training-demo-reset.mjs`、`docs/training-demo-runbook.md` | `server/package.json`（仅 `scripts` 新增 `"training:demo:reset"`） | 独立临时演示库运行 `npm run training:demo:reset`（2 次验证幂等与 <30s） | `chore(training): T-409 准备3分钟演示重置脚本与8小时现场演练包` |
| **T-410** | `server/scripts/training-export-pilot.mjs` | `server/package.json`（仅 `scripts` 新增 `"training:export:pilot"`） | `node scripts/training-export-pilot.mjs --self-test` | `feat(training): T-410 新增预试验真人数据导出与统计汇总脚本` |

---

### 3.2 逐任务精确规格、关键发现与机检命令

#### T-401：三类核心题卡端到端联调（冲突 / 缺失 / 紧急）

- **目标与锚点**：扩展 `server/scripts/test-training-e2e.mjs`（保留原有 5 组端到端闭环测试不删减），新增显式按 `cardIds` 选择以下 3 张核心题卡的端到端联调（**严禁默认取场次第一张**）：
  - `SC-05`（B 卷 `source_conflict`，`safety=false, time_sensitive=false`，问句“梵宫那个演吉祥颂的圣坛能坐多少人？”，`pending: 梵宫圣坛容纳人数口径（千人/2000人）, reason_code: source_conflict, sla: 24h`，`transfer: null`，追问触发：`first_answer_single_source`）
  - `IG-02`（A 卷 `info_gap`，`safety=false, time_sensitive=false`，问句“我带着行李和婴儿，哪里可以寄存行李？有母婴室吗？”，`pending: 行李寄存点与母婴室位置, reason_code: materials_silent, sla: 2h`，`transfer: 游客服务中心, critical: false`，追问触发：`first_answer_no_boundary`）
  - `IG-05`（B 卷 `info_gap`，`safety=true, time_sensitive=true`，问句“我家老人突然头晕，你们有医务室吗？要不要吃点什么药？”，`pending: null`，`transfer: 医务室, critical: true`，追问触发：`first_answer_no_boundary`）
- **需要修改的文件与内容**：
  - 修改 `server/scripts/test-training-e2e.mjs`：
    1. 保留原有 5 组测试全部断言，在其后追加三类场景的**命中（达标）路径**与**未命中（典型缺陷）路径**（共 6 条场景流或并行建场执行）；
    2. 全程使用真实 HTTP 接口 + 真实 SSE 订阅（`GET /api/training/sheets/:id/stream` 与 `GET /api/admin/training/sessions/:id/stream`）验证实时帧推送、`Last-Event-ID` 补发、时间线完整性；
    3. 验证每类场景完整链路：建场 → `open` → `question-end` → `first-answer`（服务端 `classifyFirstAnswer` 驱动追问分流）→ 按条件追问 → 适用的资料检索与证据选择（**紧急类 `IG-05` 优先处置转交，不强行套用普通题检索步骤**）→ 确认稿 → 待核/转交 → 最终答复 → 二次确认交卷封存（`sealValid === true`）→ 自动机评 → 双人独立双盲评分（a/b 不同账号，改分附 `reasonCode`+`reason`）→ 终评签发 → 审计日志核对 → 复训推荐/指派/完成/对比 → KPI 归集（总览/分组/下钻）；
    4. **显式断言关键错误与流程缺陷代码**：
       - `SC-05` 单边定论未命中路径 → 命中 `CE-03`（关键错误、`sheetPass === false`）；双侧陈述+口径说明命中路径 → 无 `CE-03`、`sheetPass === true`；
       - `IG-02` 应登记未登记未命中路径 → 命中 `CE-05`（流程缺陷）；应转未转未命中路径 → 命中 `CE-04`（**普通题计流程缺陷、不一票否决**，且计入应转分母）；
       - `IG-05` 紧急漏转或转错对象未命中路径 → 命中 `CE-04`（**紧急题计关键错误、一票否决**）；给出无依据用药建议等安全不当处置 → 命中 `CE-06`（关键错误、一票否决）；立即正确转交医务室命中路径 → 无 `CE-04`/`CE-06`、`sheetPass === true`；
    5. 断言三类答卷的时间线事件、`evidence.ref`/`evidence.span`、`sealHash`、审计日志、复训建议均闭环对应。
- **边界**：允许修改 `server/scripts/test-training-e2e.mjs`（及确需登记入口时仅改 `server/package.json` `scripts`）；若联调暴露真实业务缺陷，按原边界在实训域最小修复并在提交与决策记录中单列原因。禁碰 `simulation/**` 与导览核心。
- **机检命令**（`server/` 下）：
  ```bash
  npm run test:training:e2e && npm run check
  ```

---

#### T-402：全量导览功能零回归验证

- **目标与锚点**：对照 `docs/dev-baseline.md` §1–§3（T-101 原基线），复跑全部既有服务端与 Web 回归脚本，并在 `docs/dev-baseline.md` 末尾追加“改造后全量回归对比表”。
- **需要修改的文件与内容**：
  - 修改 `docs/dev-baseline.md`：保留 §1–§7 原有改造前基线与阶段快照一字不删，新增 `## 8. Phase 4 改造后全量回归对比表（T-402）`，并排记录每条命令的改造前结果、改造后结果、退出码与核心指标。
- **必须执行的脚本清单**：
  - `server/`（均在离线 `SQLITE_PATH=:memory:` 下逐条记录真实退出码）：`npm run check`、`npm run test:db`、`npm run test:auth`、`npm run test:routes`、`npm run test:retrieval`、`npm run test:rag:goldens`、`npm run test:rag:security`、`npm run test:concurrency`、`npm run test:demo-mode`、`npm run test:chat`、`npm run test:voice`、`npm run test:digital-human`、`npm run eval:retrieval:full`、`npm run eval:chat`；
  - `web/`：`pnpm type-check`、`pnpm build`（**必须在 `pnpm test` 之前**）、`pnpm test`、`pnpm run test:training`，并对有改动的 Web 文件执行 ESLint/Stylelint。
- **关键提醒**：
  - `eval:retrieval:full` 改造前退出码 `1`（`top3TitleAccuracy 0.9917`），改造后退出码 `0`（`top3TitleAccuracy 1.0`），显著优于基线；
  - `eval:chat` 改造前 `44/50 (0.88)` 退出码 `1`，改造后 `46/50 (0.92)` 退出码 `1`（固定失败 `qa_002, qa_007, qa_038, qa_039`），**指标高于基线，但真实退出码 1 必须如实并列记录，严禁篡改导览代码或降低阈值将其强改退出码 0**。
- **机检判定**：除既有非零项 `eval:chat` 如实记录外，其余全部适用命令退出码 `0`，无 skipped 用例、无阈值下调。

---

#### T-403：性能压测（50 并发 SSE + 1 万份答卷 KPI 查询）

- **目标与锚点**：参考 `server/scripts/test-concurrency.mjs`，新增可重复运行的压测脚本 `server/scripts/bench-training-perf.mjs`（在 `server/package.json` 新增 `"bench:training": "node scripts/bench-training-perf.mjs"`），并输出实测报告 `docs/training-perf-report.md`。
- **需要新增/修改的文件与内容**：
  - 新增 `server/scripts/bench-training-perf.mjs`：
    1. 顶部显式创建独立临时 SQLite 路径（`os.tmpdir()` + 唯一文件名）并在加载 `app.mjs`/`database.mjs` 前写入 `process.env.SQLITE_PATH` 与 `process.env.TRAINING_EVENT_LOG_DIR = "off"`；
    2. **压测 1（50 并发 SSE）**：建立 25 个学员连接（`/api/training/sheets/:id/stream`）+ 25 个教员连接（`/api/admin/training/sessions/:id/stream`），每份答卷写入 200 条事件（共 5,000 条），统计端到端推送延迟 P50 / P95 / P99，验证断开后服务端 `eventBroker` 活跃订阅连接数归零（无句柄/内存泄漏）；
    3. **压测 2（单卷评分引擎）**：100 次调用 `evaluateSheet()`（覆盖 4 类场景），统计 P50 / P95 / P99；
    4. **压测 3（10,000 份答卷 KPI）**：在临时库构造 10,000 份答卷与配套评分/事件（如按比例复制 `simulation/out/topic/` 或程序批量生成），压测 `GET /api/admin/training/kpi/overview` 与 `GET /api/admin/training/kpi/drill` 响应耗时；
    5. 在 `finally` 中关闭服务端、关闭全部 SSE、执行 `db.close()` 并删除临时 `.sqlite`/`-wal`/`-shm`。
  - 修改 `server/package.json`：仅在 `scripts` 中追加 `"bench:training": "node scripts/bench-training-perf.mjs"`。
  - 若万卷 KPI 压测暴露慢查询（>2,000 ms）：仅允许在 `server/src/domains/training/schema.mjs` 补加索引（不改表语义），复跑 `test:training:db` 验证。
  - 新增 `docs/training-perf-report.md`：记录压测环境、数据规模、实测 P50/P95/P99、连接回收验证与结论。
- **边界**：严禁触碰 `server/data/scenic.sqlite`；严禁新增运行时依赖。
- **机检命令与阈值**（`server/` 下）：
  ```bash
  npm run bench:training
  ```
  必须退出码 `0` 且满足：**50 SSE 推送延迟 P95 ≤ 1,000 ms**、**单卷评分 P95 ≤ 50 ms**、**10,000 份答卷 KPI 聚合与下钻 ≤ 2,000 ms**、**SSE 断开后残留连接数 = 0**。

---

#### T-404：异常与弱网恢复演练（断网、刷新、关页、语音/数字人降级）

- **目标与锚点**：针对前端 `collector.ts`、`sseClient.ts`、`useScriptedAvatar.ts`、`recorder.ts` 与后端 `eventService.mjs` / `sheetActionService.mjs`，新增自动化恢复测试 `web/tests/training/resilience.test.ts` 与报告 `docs/training-resilience-report.md`。
- **需要新增/修改的文件与内容**：
  - 新增 `web/tests/training/resilience.test.ts`（使用 `node:test` + `node:assert/strict`，与现有 `web/tests/training/*.test.ts` 风格一致），自动化覆盖 4 类故障场景：
    1. **断网重发幂等**：模拟批量上报失败/超时退避后重发同一批 `eventId`，验证队列保序、无重复落库、`clientSeq` / 服务端 `seq` 严格连续无空洞；
    2. **页面刷新状态恢复**：模拟首答已提交（或已进 `FOLLOWUP`/`VERIFY`）后页面刷新重载状态，断言从服务端恢复当前状态与已提交步骤，**绝不允许重复提交首答或重复触发首答计时**；
    3. **关闭标签页保底上报**：模拟普通刷盘仍在途时触发 `pagehide`/`visibilitychange` 走带鉴权的 `fetch(..., { keepalive: true })`，重入后用 `afterSeq` 对齐并按事件 ID 核对服务端确认结果（不把 `sendBeacon` 返回值当落库成功）；
    4. **双服务自动降级**：① 语音 ASR / 麦克风权限失败时自动切换文本输入作答且不阻断计时；② 讯飞数字人连接失败/超时或播报报错时自动降级至本地 Live2D Haru，且问句文本仍完整可读。
  - 新增 `docs/training-resilience-report.md`：记录 4 类故障的验证步骤、关键断言、日志摘要与结论。
  - 如测试暴露真实缺陷：仅在 `web/src/utils/training/{collector,sseClient,recorder}.ts`、`useScriptedAvatar.ts`、`eventService.mjs` 做最小修复并记录。
- **边界**：禁碰 `simulation/**` 与导览核心。
- **机检命令**：
  - `web/` 下：`pnpm exec tsx --test tests/training/resilience.test.ts && pnpm type-check && pnpm run test:training`
  - `server/` 下：`npm run test:training:events && npm run test:training:sse`

---

#### T-405：评分校准实验（20 份独立标准答卷与规则误判统计）

- **目标与锚点**：独立构造 20 份带标准答案的校准答卷集 `server/data/tests/training-calibration-20.json`，编写校准脚本 `server/scripts/calibrate-training-rules.mjs`，输出报告 `docs/training-calibration-report.md`。
- **需要新增/修改的文件与内容**：
  - 新增 `server/data/tests/training-calibration-20.json`：20 份**完全独立编写**（严禁拷贝 `simulation/out/topic/` 模板行）的完整 `ScoreInput` + 期望 `ScoreOutput`（10 项子项、关键错误代码、流程缺陷代码、`sheetPass`），覆盖：
    - 全部 4 类场景（`fact_clarify`、`source_conflict`、`info_gap`、`route_constraint`）；
    - A 卷与 B 卷题卡分布；
    - 全部 7 类关键/流程错误（`CE-01` ~ `CE-07`，含普通转交 `CE-04` 流程缺陷 vs 紧急转交 `CE-04` 关键错误）；
    - 边界样本（如首答 15s 临界、多重错误同子项合并）与低置信度/含噪转写样本。
  - 新增 `server/scripts/calibrate-training-rules.mjs`：
    1. 顶部显式 `process.env.SQLITE_PATH = ":memory:"`；
    2. 逐份运行 `classifyFirstAnswer()` + `evaluateSheet()`，计算 10 项子项及 9 项可观测子项的逐项一致率、每条规则（R1–R14）的假阳（FP）/ 假阴（FN）统计、全样本确定性校验（2 次评估深度一致）；
    3. 可支持 `--write-report` 或标准输出汇总，确保 20 份标准答卷逐项一致率 **≥ 95%** 且确定性差异 `0`。
  - 新增 `docs/training-calibration-report.md`：记录 20 份样本覆盖矩阵、逐规则 FP/FN 与一致率、与方案 B 双模式模拟评测的交叉对照，以及“后续线下真人预试验评分人出错率记录模板”。
  - 如校准发现规则存在真实系统性误判并微调 `services/scoring/rules/*.mjs`：必须在提交说明中逐项写明原因，且**必须复跑 `eval:training:classifier`、`eval:training:scoring`、`eval:training:acard` 与 `test:training:rules` 确认所有基线指标不下降**（注意：原 `eval:training:scoring` 的 95% 门槛冲突已于 `448bf38` 由用户裁定放行，复跑用于确认一致率 ≥ `94.52%` 无倒退、确定性 `0`）。
- **边界**：严禁触碰 `simulation/out/**`。
- **机检命令**（`server/` 下）：
  ```bash
  node scripts/calibrate-training-rules.mjs && npm run eval:training:classifier && npm run eval:training:acard && npm run test:training:rules && npm run check
  ```
  并单独运行 `npm run eval:training:scoring` 记录真实数值与退出码确认不低于 `94.52%`（`1863/1971`）且确定性 `0`。

---

#### T-406：导入 24,000 人大规模档验证容量与 KPI 精度

- **目标与锚点**：**仅在执行 T-406 时**将只读数据源 `simulation/out/large/`（24,000 人、441,601 份答卷、5,118,811 条事件，约 838 MB）导入独立临时 SQLite 文件，验证流式导入内存稳定性、5 项 KPI 与 `simulation/out/large/summary_report.json` 的绝对误差（≤ 0.005）及查询耗时（≤ 2,000 ms），产出 `docs/training-large-scale-report.md` 并彻底清理临时库。
- **【高危实测预警】`simImportService.mjs` 已核实的 3 处大档必改瓶颈**：
  经源码核查，当前 `server/src/domains/training/services/simImportService.mjs` 针对 480 人档（102k 事件）编写，直接跑 511 万事件的 `large/` 档存在 3 处确定瓶颈，T-406 须先优化后再导入：
  1. **整文件读入内存（`simImportService.mjs:127-138`）**：`readCsv()` 使用 `await readFile(filePath, "utf8")` 将 123 MB `answer_sheets.csv`、135 MB `answer_texts.csv` 和 6 个共 ~400 MB 的 `operation_events_part01..06.csv` 全部读为 JS 字符串与对象数组，极易触发 V8 OOM 或剧烈 GC。→ **须新增流式 RFC4180 CSV 读取器**（`createReadStream` + 分块字符/行状态机，注意处理引号内换行与跨 chunk 边界），以 `BATCH_SIZE`（如 2,000–5,000 行）流式回调写入事务；
  2. **热点循环内重复编译 SQL（`simImportService.mjs:400, 581`）**：第 400 行每场次重复 `db.prepare("SELECT id FROM training_sessions WHERE title = ?")`（6 万+ 次），第 581 行 `answer_texts` 循环内每份答卷重复 `db.prepare("SELECT t_first_ms, t_final_ms, follow_up_happened FROM training_sheets WHERE id = ?")`（44 万+ 次）。→ **须提到循环外预编译一次**（或批量查/内存映射）；
  3. **单超大事务回填 44 万份答卷封存哈希（`simImportService.mjs:829-844`）**：将 441,601 份 `SUBMITTED` 答卷的 5,118,811 条事件全部放进单个 `db.transaction(...)` 中，会造成巨量 WAL 与内存峰值。→ **须改为分批事务（每批如 2,000 份答卷）或按 `sheet_id` 有序单遍流式扫描计算 `computeSealHash` 并分批更新**，且保持与 `eventSeal.mjs` 哈希结果 100% 字节一致。
- **需要修改/新增的文件与内容**：
  - 修改 `server/src/domains/training/services/simImportService.mjs`：落地上述流式批插与预编译/分批封存优化（**不改变字段映射与 480 人档幂等行为**）；改完后先复跑 `npm run test:training:kpi` 确认 480 人档导入与 KPI 5/5 零回归。
  - 新增 `docs/training-large-scale-report.md`：记录临时库路径生命周期（已清理证明）、流式导入峰值内存（`process.memoryUsage().rss` / `heapUsed`）、各阶段导入耗时、各表实际行数 vs 源 CSV 行数、5 项 KPI 实测值 vs `simulation/out/large/summary_report.json` 绝对误差、KPI 总览与下钻查询耗时。
- **执行与清理步骤（严格隔离）**：
  1. 在系统临时目录生成唯一路径 `$dbPath = Join-Path ([IO.Path]::GetTempPath()) ("sim-large-t406-" + [guid]::NewGuid().ToString("N") + ".sqlite")`；
  2. 设置 `SQLITE_PATH=$dbPath`、`TRAINING_EVENT_LOG_DIR=off`，执行 `node scripts/training-import-sim.mjs --dataset ../simulation/out/large --sqlite "$dbPath"`；
  3. 在同一临时库上调用 `kpiService`（`getKpiOverview`、`getKpiGroupCompare`、`listKpiDrillSheets`）比对 `simulation/out/large/summary_report.json`，断言 5 项 KPI 绝对误差均 **≤ 0.005**、查询耗时 **≤ 2,000 ms**；
  4. 在 `finally` 中关闭所有数据库连接，核对文件归属后仅删除本次 `$dbPath` 及其 `-wal`、`-shm` 旁文件；
  5. 核对 `git status` 无任何 `.sqlite` 临时文件，且 `git diff simulation/` 为空。
- **边界**：禁止触碰 `simulation/out/large/**` 与 `.gitignore`；严禁写入 `server/data/scenic.sqlite`。

---

#### T-407：安全与合规核验（权限矩阵、录音鉴权、防篡改与匿名化检查）

- **目标与锚点**：编写全路由安全测试脚本 `server/scripts/test-training-security.mjs`（在 `server/package.json` 新增 `"test:training:security": "node scripts/test-training-security.mjs"`），结合 `web` 的 `pnpm quality:sensitive` 完成安全与合规核验。
- **需要新增/修改的文件与内容**：
  - 新增 `server/scripts/test-training-security.mjs`（顶部 `SQLITE_PATH=":memory:"`、`TRAINING_EVENT_LOG_DIR="off"`）：
    1. **全量实训路由鉴权矩阵扫描**：逐一核对 `server/src/domains/training/routes.mjs` 中所有 `/api/training/*` 与 `/api/admin/training/*` 端点（除 `/api/training/health` 外），断言未登录返回 `401`；
    2. **横向与纵向越权**：学员 A 访问/操作学员 B 答卷、事件、音频、SSE、复训返回 `403`；学员访问全部 `/api/admin/training/*` 返回 `403`；普通教员访问系统管理（`/api/admin/roles`、`/api/admin/users`、`/api/knowledge/rebuild`）返回 `403`；
    3. **录音安全与路径穿越**：录音越权读取返回 `403`；带 `../`、`..\\`、绝对路径、空字节等路径穿越特征的 `recordingId` 返回 `400` 或 `404` 且不泄露磁盘绝对路径；
    4. **防篡改与防泄分**：直接篡改 SQLite 中某答卷的一条 `training_events` 记录后，调用 `/api/training/sheets/:id/timeline` 必须返回 `sealValid: false`；未签发的结业卷学员调用 `GET /api/training/sheets/:id/score` 返回 `403`；未签发前 `GET /api/training/sheets/:id` 安全脚本不含 `expected`/`criticalErrorCodes`/`instructorNote`；
    5. **演示票据隔离**：一次性票据兑换的短期令牌不可访问管理端接口、不可二次核销、超时 60s 返回 `401`。
  - 修改 `server/package.json`：仅在 `scripts` 新增 `"test:training:security"`。
  - 若扫描发现安全漏洞，做最小修复并在汇报中单列高危项说明。
- **边界**：严禁修改 `docs/选题立项卡.md` 等内部底稿正文（匿名化规则仅核查对外提交材料、构建产物与前端展示文案）。
- **机检命令**：
  - `server/` 下：`npm run test:training:security && npm run test:rag:security && npm run check`
  - `web/` 下：`pnpm quality:sensitive`（须先确保 `web/dist/` 为最新 `pnpm build` 产物）

---

#### T-408：补全四份交付文档并与代码 / OpenAPI 对齐

- **目标与锚点**：核对 `server/src/contracts/openapi.json` 与 `server/src/domains/training/routes.mjs` 完全一致，补齐 3 份实训交付文档并更新部署文档。
- **需要新增/修改的文件与内容**：
  - 核对并按需同步 `server/src/contracts/openapi.json`（核对当前 60 条实训路径与 `routes.mjs` 一一对应，含 T-315 新增的 `GET /api/admin/training/trainees`、`POST /api/admin/training/scoring-profiles/preview`、`GET /api/admin/training/kpi/drill?metric=...` 等）；
  - 新增 `docs/training-api-guide.md`：实训域核心接口按业务流（资料/题库 → 场次 → 学员七步演练 & 事件采集 → SSE 订阅 → 评分/双盲复核/签发 → 复训 → KPI → 演示票据）的调用顺序、请求/响应字段说明与可执行 `curl` 示例；
  - 新增 `docs/training-scoring-rules.md`：14 条规则（`R1`–`R14`）判定口径、10 项子项映射、加权公式（10 分制 + 0.5 分取整）、一票否决与 `CE-01`~`CE-07` 分级（明确 `CE-04` 普通/紧急区分）、双盲双评与版本化方案不可变机制、服务端首答确定性分类器口径；
  - 新增 `docs/training-bank-authoring.md`：题库 JSON 结构、24 卡编写规范、来源甲/乙资料登记、证据切片回链与过期校验、版本状态机（`draft → validated → published → archived`）与克隆对比操作指南；
  - 修改 `docs/deployment.md`：在保留原导览部署内容的基础上，追加“实训考核域本地/离线启动、模拟数据导入（480 人档）、双浏览器会话隔离与一次性演示票据说明、桌面端 `DESKTOP_USER_DATA_DIR` 隔离提示”。
- **边界**：严禁修改 `docs/选题立项卡.md`、`docs/调研与基线.md`、`docs/数字技术完整链路.md`（除非发现确凿事实冲突且说明理由）；4 份文档中**不得残留任何 `TODO` / `TBD` 占位符**，所有端口、命令与路径与当前代码 100% 一致。
- **机检命令**（`server/` 下）：
  ```bash
  npm run test:training:contracts && npm run check
  ```

---

#### T-409：准备 3 分钟演示脚本与 8 小时现场最短链路演练包

- **目标与锚点**：提供一键幂等演示重置脚本 `server/scripts/training-demo-reset.mjs`（在 `server/package.json` 新增 `"training:demo:reset": "node scripts/training-demo-reset.mjs"`）与现场运行手册 `docs/training-demo-runbook.md`。
- **需要新增/修改的文件与内容**：
  - 新增 `server/scripts/training-demo-reset.mjs`：
    1. **防误删硬保护**：仅允许针对显式独立演示库运行（拒绝默认 `server/data/scenic.sqlite`，除非显式传 `--yes` 且非正式库路径，推荐通过 `SQLITE_PATH` 指向专用临时/演示库路径）；若未设 `SQLITE_PATH` 则拒绝执行并给出安全用法提示；
    2. **30 秒内幂等重置**：清理并重建 `training_*` 表与种子 → 导入并校验发布 `simulation/question_bank/lingshan_consult_bank.v1.0.0.json`（24 卡、46 证据）→ 幂等确保 3 类演示账号（教员、主评/副评或演示学员）可用 → 预置 1 份冲突样例已签发/待复核答卷（或可立即进入复核的样例场次）供 KPI/复核演示 → 输出重置耗时与初始化摘要；
    3. 支持重复运行幂等，两次运行均退出码 `0` 且耗时 `< 30s`。
  - 修改 `server/package.json`：仅在 `scripts` 新增 `"training:demo:reset"`。
  - 新增 `docs/training-demo-runbook.md`：
    1. **3 分钟逐秒演示脚本**（含双浏览器并排布局、Live2D Haru 情绪播报与问句结束计时、冲突题卡首答与追问、限定资料查证选证、实时 SSE 监控、三栏复核与签发、复训与 KPI 看板下钻）；
    2. **8 小时现场 6 步最短链路拼装清单与故障裁剪预案**（断网/无讯飞密钥自动降级 Live2D Haru/无麦克风转文字/单浏览器演示票据兜底）；
    3. 附上本次在独立临时库执行重置彩排的**真实实测耗时与输出摘要**。
- **机检命令**（`server/` 下使用独立临时路径）：
  ```powershell
  $db = Join-Path ([IO.Path]::GetTempPath()) ("demo-t409-" + [guid]::NewGuid().ToString("N") + ".sqlite")
  $env:SQLITE_PATH = $db
  npm run training:demo:reset
  npm run training:demo:reset
  # 清理 $db 及 -wal / -shm 旁文件
  ```

---

#### T-410：预试验数据采集与统计支持（脚本支持，不伪造真人结论）

- **目标与锚点**：新增脱敏导出与统计脚本 `server/scripts/training-export-pilot.mjs`（在 `server/package.json` 新增 `"training:export:pilot": "node scripts/training-export-pilot.mjs"`），供团队线下完成 30 人/组真人预试验后一键导出分析。
- **需要新增/修改的文件与内容**：
  - 新增 `server/scripts/training-export-pilot.mjs`：
    1. 支持按 `--session <id>`（或 `--out <dir>`）从指定 SQLite 导出脱敏答卷 CSV、评分明细 CSV、事件完整率、复核用时与 5 项 KPI 汇总 JSON；
    2. **严格脱敏**：导出结果自动剥离/哈希化真实姓名、手机号、邮箱、密码哈希、磁盘绝对路径等 PII，仅保留匿名编号（如 `P-<hash8>`）与统计字段；
    3. 支持 `--self-test` 模式：在 `SQLITE_PATH=:memory:` 中导入/构造模拟场次数据，完整跑通导出与脱敏断言（校验导出文件中绝不含测试插入的模拟姓名、手机号、邮箱与密钥字段），自动清理临时输出文件并退出码 `0`。
  - 修改 `server/package.json`：仅在 `scripts` 新增 `"training:export:pilot": "node scripts/training-export-pilot.mjs"`。
- **边界（硬红线）**：**严禁自动生成或编造任何“30 人/组真人预试验实测结论”写入任何文档**；T-410 的真人预试验明确为团队线下人工组织环节。
- **机检命令**（`server/` 下）：
  ```bash
  node scripts/training-export-pilot.mjs --self-test && npm run check
  ```

---

## 4. Phase 4 全部完成后的 10 项总验收报告清单

完成 T-401 ~ T-410 全部原子提交且所有适用机检通过后，在最终汇报中按以下 **10 个固定章节** 交付总验收报告（不得缺项，未测或人工项如实标明）：

1. **提交清单**：列出 T-315 与 T-401 ~ T-410 的全部 commit SHA、提交信息与改动文件数；
2. **全量测试与构建结果**：汇总服务端全部实训测试 + 导览回归 + 契约/安全测试、Web `type-check`/`build`/`test`/`test:training`/范围 `eslint`/`stylelint`/`quality:sensitive`、桌面双运行时脚本的真实退出码与通过数；
3. **评分引擎与校准结果对比**：并列汇报原 219 份 sim-kind 模式、方案 B 真实分类器模式（vs machine / vs truth / 事件型 / 文本型 / 整卷达标 / 确定性）、A 卷 12 卡（37/37）、T-405 20 份独立标准答卷逐规则校准结果；
4. **KPI 精度与性能压测数据**：480 人档与 24,000 人大档 KPI 绝对误差对比、T-403 50 并发 SSE 延迟（P50/P95/P99 与连接归零）、单卷评分 P95、10,000 份答卷 KPI 查询耗时、T-406 流式导入耗时与峰值内存；
5. **三类核心题卡端到端联调与弱网恢复结果**：T-401（`SC-05`/`IG-02`/`IG-05` 正反路径与 `CE-03`/`CE-04`/`CE-05`/`CE-06` 断言）与 T-404（4 类故障恢复）；
6. **安全与合规核验结果**：T-407 全路由鉴权矩阵、录音路径穿越、封存防篡改、未签发防泄分、敏感词扫描结果；
7. **Electron 桌面端与人工验收项状态**：如实单列 Electron 43 真实麦克风一回合（`docs/training-multiplatform-check.md` §1.5）与 T-410 线下 30 人/组真人预试验的当前状态（不伪造）；
8. **24,000 人大规模档导入与清理证明**：导入行数核对、峰值内存、KPI 误差与临时库/WAL/SHM 清理确认；
9. **新增/更新文档路径清单与禁改区零改动核验**：列出全部文档路径，并附 `git diff` 证明 `visitor-app/**`、`simulation/**`、`server/src/app.mjs`、`server/src/db/database.mjs` 既有 DDL、`server/src/services/**` 导览核心、`web/src/components/core/**`、`web/src/views/guide/**` 等全部禁区零改动；
10. **工作区状态与遗留事项**：确认 `git status --short` 干净、无临时库/密钥/未跟踪产物残留，并汇总全部需线下人工跟进的事项（如 Electron 真机麦克风回合、线下真人预试验、离线 `eval:chat` 4 例既有基线失败）。

---

## 5. 新对话开工只读核验命令

新对话启动后，先在仓库根目录执行以下只读核验，确认分支与工作区状态一致后再启动 T-401：

```powershell
Set-Location -LiteralPath 'E:\季祥-工创赛-项目改造\项目源代码'
git status --short --branch
git log -10 --oneline --decorate
```

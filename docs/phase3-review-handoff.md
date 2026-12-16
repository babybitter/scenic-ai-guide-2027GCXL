# Phase 3 复核交接与 Phase 4 开工条件

> **历史状态与移交说明**　T-315（A～I 修复包 + 分类器/数字人时序补充修复）已于 2026-12-16 全部落地（`b9fb67f..448bf38`），用户已确认业务正确性充分验证并**放行进入 Phase 4**。**当前开工入口已移交至 [Phase 4 上下文交接文档](phase4-context-handoff.md) 与 [任务清单 §4](实训考核开发任务清单.md#phase-4)（T-401 ~ T-410）。** 下文保留原始复核证据、两项业务校正、第三阶段约束及 T-315 复验记录供回溯核查。

## 1. 接手顺序

1. 进入 `E:\季祥-工创赛-项目改造\项目源代码`。这里只用该目录的 Git 仓库，父目录不含 `.git`。在 PowerShell 执行下方只读命令，确认分支、实际 HEAD、未提交文档和其他人的改动。保留现场，不能重置到复核提交。
2. 阅读[任务清单 §0 和 T-315](实训考核开发任务清单.md#t-315)、[原始复核报告](phase3-review-report.md)与本文。报告中的行号对应 `84a325a`。**先看本文 §2 的两项校正**，再查[重构方案 §2、§4](扩展重构方案.md)、[决策记录](dev-decisions.md)、[多端记录](training-multiplatform-check.md)、[Art 组件契约](art-component-verification.md)、[基线](dev-baseline.md)。旧 [Phase 2 交接](phase2-review-handoff.md)的红线与 T-213 原验收标准继续有效，开工入口已移到本文。
3. 以[本文 §4](#repairs)为 T-315 的文件级执行卡。先复现，再做最小修改与针对性回归，逐包记录证据。A～I 是一个前置任务内的修复包，J 汇总复验。某项依赖同一任务的后续修复时，可继续做不受阻的包，保持该项未通过状态。
4. **仅当 [J 的全部放行条件](#acceptance)满足、复核证据齐全并写明通过，才按[第四阶段路线](#phase4-roadmap)开始 T-401。** 未解决的 P0、P1、未完成的实机回合、未裁定的验收冲突均须如实列出。不可用 Phase 4 的计划测试代替修复，也不要提前开展性能压测、大档导入或演示重置。

```powershell
Set-Location -LiteralPath 'E:\季祥-工创赛-项目改造\项目源代码'
git status --short --branch
git log -5 --oneline --decorate
git diff --stat
git diff --cached --stat
git log --oneline --reverse 825ac27..84a325a
```

| 事项 | 已核实的交接基点 |
| --- | --- |
| 分支和历史 | `feat/training-domain`，原基线 `e253c78`。复核范围 `825ac27..84a325a`，25 个提交、104 个变更文件。此后可能另有文档提交。 |
| T-213 指代 | 清单里有原评分引擎 T-213 和 T-218 之后的“Phase 2 验收修复 T-213”。报告对应后者的七包修复及 Phase 3。修复实现从 `3f1a0f6` 到 `2342830`，前端阶段从 `4c52171` 到 `84a325a`。 |
| 保留的独立提交 | `3b149c3` 已补学员复训列表、同库手工指派、`focus`、`dueAt` 和契约。`a03fb4f` 已对齐材料 POST、题卡状态 PATCH、音频节点冒号、`sessionId`、用户数组、扁平答卷和 `pre/retest`。`ba0f354` 修正演示窗口 Hash 路由。保留成果，针对尚未闭合的调用链修复。 |
| 工具与服务 | Windows，实测 Node.js 25.8.0、npm 11.11.0、pnpm 11.13.0。服务端 `server/` 使用 npm，前端 `web/` 使用 pnpm。默认服务端 5178、Web 3006，测试使用回环随机端口。离线 mock 可跑，未验证真实云端。先复用依赖，Windows 的 esbuild 安装产物有既往问题，见基线 §5。 |
| 复验用数据 | [24 张题卡、46 条证据](../simulation/question_bank/lingshan_consult_bank.v1.0.0.json)，本机只读 `simulation/out/topic/` 有 480 人、1,289 场次、8,887 份答卷。该输出目录未纳入 Git，换机器要先核对数据是否齐全。 |

<a id="corrections"></a>

## 2. 原始证据与两项校正

原报告保留在仓库内，便于复查当时观察。后续实施以已确认的业务定义和下列补充为准。

**校正一，错误代码与严重度需要分开。** IG-02 和 IG-03 都是普通转交题。原报告 P0-4 中的“关键错误列表为空”不足以证明漏掉一票否决。真正的问题是同一子项 B2 的第二个错误代码被丢弃，以及在线漏转没有进入应转分母。按[题库定义](../simulation/question_bank/lingshan_consult_bank.v1.0.0.json)、[业务规则 R5～R7](数字技术完整链路.md)、`simulation/sim_scoring.py:10` 和 `schema.mjs` 的定义文字，CE-04 表示应转未转或转错对象，普通题计流程缺陷，紧急题计关键错误。CE-05 表示应登记未登记，计流程缺陷。CE-06 表示安全医疗类不当处置，命中时一票否决。当前枚举默认严重度和 `evaluate.mjs` 的静态映射未体现 CE-04 的情境差异。不得把普通题统一改成一票否决。

**校正二，模拟回归与 24 卡覆盖分别验收。** 独立按 `84a325a` 的分层规则重建样本。`answer_sheets.csv` 覆盖 24 卡，`scores_machine.csv` 的 2,298 行仅覆盖 B 卷 12 卡，原样本的 24 个分层是 12 卡各分两组。不能声称这 219 份覆盖了全部 24 卡。保留原同样本门槛，另外对 A 卷 12 卡做独立规则、流程和边界用例，逐卡列明证据。A 卷清单为 FC-01、FC-04、FC-05、IG-02、IG-03、IG-06、RC-01、RC-03、RC-05、SC-01、SC-03、SC-06。不得混入旧分母、换对照列或自行豁免原覆盖要求。若需给 A 卷补充统一机器对照数据，应单独说明来源并按 §3 的变更流程处理。

| 项目 | `84a325a` 的复验值 | 下次如何判断 |
| --- | --- | --- |
| 原模拟回归 | 1,845 / 1,971 = 93.61%，旧脚本按 93% 返回 0。B1 84.93%，F1、F2 各 89.04%。 | 批准线为 95%，本样本至少 1,873 项一致，仍差 28 项。219 份全部复算，确定性差异为 0。 |
| 输入敏感性对照 | 仅把首答分类统一改为当时页面触发的默认 `ok`，一致数 1,773 / 1,971 = 89.95%，G1 约 79.9%。 | 只用于判断标签依赖，不能当真人准确率。另用正常页面提交且不预填分类的用例检验线上路径。 |
| 模拟 KPI | 总览约 92 ms，组间约 122 ms，五项最大绝对误差约 0.00228。趋势一次约 5.78 s。 | 保持现有总览、组间各 <300 ms、误差 ≤0.01。趋势是额外性能观察，单独记录，不把当次耗时当新阈值。 |
| 既有机检 | 23 个 `test-training-*.mjs` 文件逐个执行退出 0，含由主测试调用的辅助模块。复训 5/5、复核 7/7、SSE 7/7、票据 3/3、HTTP 闭环 5/5。Web 实训 12/12，先构建再跑导览 86/86。 | 原有测试保留并增加反例。`test:training:all` 不含演示票据和评分评测，必须单列。 |
| 既有非零项 | 离线问答 46/50、0.92，脚本退出 1。变更文件 ESLint 在 `app-messages.ts` 有 51 条格式问题，基线同数。 | 同时记录指标和退出码，按 §5 处理。不得把原有问题算成新回归，也不能冒充全部通过。 |
| 浏览器与桌面 | Chrome 教员和 Edge 学员无头单回合点击至 DOM 更新为 33、133、34、35、50 ms。展示机评后 47 ms 回退为未评分。桌面脚本及 19 表验证通过，合成麦克风上传 201。 | 需补测刷新后成绩稳定、正常教员流程和真实 Electron GUI 麦克风回合。两浏览器单回合与 T-403 并发压测分别计。 |

**样本复现指纹。** 只读 `topic/scores_machine.csv` 文件 SHA-256 为 `87b7a2254a181a86be30c6a2bfa3f0c240ff40d13dc1e244b029613a9d027e3d`。原 219 个 `sheet_no` 以数值升序、英文逗号拼接、无结尾换行、UTF-8 编码的 SHA-256 为 `a813a13fccb4ddf83971372bd740b308357225b574eaf449779e68c5cc28acaf`。指纹用于定位数据或抽样漂移，不能作为评分特征。不同数据版本先说明差异，保留可比结果。

<a id="constraints"></a>

## 3. 第三阶段沿用的约束

依据项目开发要求、[前次交接 §二、§五](phase2-review-handoff.md)、[任务清单 §0 与各步边界](实训考核开发任务清单.md)和[决策记录](dev-decisions.md)整理。原协作约定中 GLM-5.4 负责架构、契约与阶段复核，GLM-5.3 Flash 负责实现、机检和原子提交。以下列出的修复目标与技术建议不表示任何新增契约、DDL 或阈值变更已获批准。

| 范围 | 必须保留的约束 |
| --- | --- |
| 工作区与提交 | 只在改造分支工作，不向 `master/main` 提交或强推，不重写既有历史。不覆盖、不打包提交用户的其他改动。每个完成的修复模块及后续独立任务小步提交，遵守 `web/commitlint.config.cjs`，如 `fix(training): T-315 修正首答计时与评分复用结果`。不使用 `--no-verify`。中文注释、文档和提交说明，保留 JSDoc 和 Web 格式规范。 |
| 架构 | 保持原生 Node.js ESM 单体、SQLite、REST + SSE。无新服务端运行时依赖，`server/package.json` 仅可调整相关 `scripts`。不加 Python 运行时、服务端 WebSocket、队列或 Web 框架。现有 `better-sqlite3`、本地 `xlsx` 及桌面 `node:sqlite` 链路均要可用。 |
| 服务端禁区 | `server/src/app.mjs` 的三处既定接入已完成，禁止再改。不得改 `server/src/db/database.mjs` 的既有 DDL 和迁移逻辑、通用登录与角色管理逻辑、`server/src/services/` 下导览问答、LLM、护栏、语音、数字人、提示词和知识库核心。业务修复集中在 `server/src/domains/training/`。优先复用 19 表与既有 JSON 字段，迁移只做获准的增量。 |
| Web 禁区 | 不改 `web/src/components/core/**`、`web/src/views/guide/**`、`web/src/views/system/**`、`web/src/views/admin/` 下既有知识库、数字人、分析、运营页，不改 `router/modules/admin.ts`、`router/modules/guide.ts`、`router/routes/staticRoutes.ts`、`views/index/index.vue` 与 `utils/socket/index.ts`。共享 `useTable`、HTTP 错误类、PDF/表格预览组件只读复用。 |
| 数据与隔离 | 不进入或修改 `visitor-app/**`。`simulation/**`、`E:\项目完善1210\CitongGuard`（参考 `b49cf82`）、`E:\项目完善1210\art-design-pro` 只读。大档只在 T-406 导入。不打印或提交 `server/.env`，禁止触碰正式 `server/data/scenic.sqlite`、`server/data/uploads/**`。不提交依赖、构建产物、模拟输出、真实录音、原始个人数据或临时库。 |
| 自动化测试 | 在服务端模块加载前设 `SQLITE_PATH=:memory:`，脚本内先设环境再动态导入，禁止空串。导入和性能测试显式指定专用临时文件库。音频、缓存和事件镜像使用独立临时目录或关闭。`finally` 中停服务、关 SSE、关数据库，清理本次创建的 SQLite、WAL、SHM 和测试文件。不得递归清理含外部依赖链接的目录。 |
| 评分与状态 | 规则、特征与汇总保持确定性纯函数，零数据库、文件、网络或大模型调用。配置读取、证据拼装、持久化归服务层。禁按题号、答卷号、整句模板硬编码，禁改真值、换分母或下调断言。首答唯一，服务端管状态和时限，封存后只读，签发后只读。复用 `eventSeal.mjs` 与 `normalizeScoreItems()`，兼容扁平 0/1 和嵌套对象。 |
| 页面与图表 | Art 2.0 主列表采用 `ArtSearchBar`、`ElCard.art-table-card`、`ArtTableHeader`、`ArtTable` 与 `useTable`。Art 组件自动注册，hooks 显式导入，分页为 `{ records, total, current, size }`。双正值用分组图，正负差值才用 `ArtDualBarCompareChart`。菜单在 `app-messages.ts` 和 `langs/th-app.json`。看板和导出明确标注“模拟联调数据”。 |
| 演练与同步 | 不调用 `/api/chat/ask`，学员澄清走 `POST /api/training/sheets/:id/clarify`。只采必要动作和输入汇总，不记录逐键内容、鼠标移动、滚动或音频帧。SSE 统一 `fetch + ReadableStream`、Bearer、`Last-Event-ID`、心跳重连和 `resync`，卸载关闭。不得改 `POST /api/auth/login` 和 `userStore` 持久化键。演示令牌仅存在当前标签页的 `sessionStorage.training_demo_token`。 |
| 数字人与多端 | 优先本地 Haru，保留讯飞不可用时的降级。共享数字人组件若有必要调整，只限原 T-311 明列锚点，未传新参数时导览行为保持原样。禁止改 Live2D Core 和 MotionSync。桌面优先验证，仅在实机确认 Electron 拦截麦克风时按 T-314 边界处理并记下位置。 |
| 变更边界 | 先核对实际路由、服务返回、OpenAPI、Schema、客户端和消费页面。既有契约内的修复继续执行。涉及新接口、契约语义或表结构变化时，按原清单 §0.4 说明差异及最小方案，获确认后同步清单、方案、决策、相关契约及测试。未决部分单列，其他独立修复继续。 |

<a id="repairs"></a>

## 4. T-315 文件级修复卡

以下文件名相对对应目录。服务指 `server/src/domains/training/services/`，评分指该目录的 `scoring/`，接口指 `server/src/domains/training/routes.mjs` 与 `web/src/api/training.ts`。教员页、学员页、组件分别指 `web/src/views/admin/training/`、`web/src/views/training/`、`web/src/components/training/`。服务端测试名指 `server/scripts/test-training-<名称>.mjs`。每包只改必要文件和对应测试，按函数名定位，行号仅供核对旧版。变更接口时同步检查 `server/src/contracts/openapi.json`、`server/src/domains/training/contracts/`、`server/scripts/test-training-contracts.mjs` 和对应调用页，不能只改 TypeScript 类型。

### A　恢复评分门槛，打通真实首答与七类追问

对应 P0-1、P0-2，涉及 T-204、T-213 Fix-5、T-215、T-310。

- `server/scripts/eval-training-scoring.mjs` 的样本选择、`assemble()`、确定性循环与退出条件。去除 0.93 实际阈值，按未四舍五入的九项平均一致率 ≥0.95 且确定性差异为 0 决定成功。仅 C1 从模拟指标分母豁免，其余九项为 `F1、F2、C2、V1、V2、B1、B2、G1、G2`，R12 仍跑正反例。扫描全部事件分片，固定原对照列与样本，报告覆盖卡、逐项命中数、混淆统计、误判示例及所有样本复算结果。比较噪声时保持样本集合一致。禁止以模拟真值、已知分数、事后终评或答案模板驱动线上规则。
- 服务 `sheetActionService.mjs::submitFirstAnswer`、`scriptCompiler.mjs::shouldTriggerFollowUp`，评分 `answerMeta.mjs`、`factExtract.mjs`、`rules/r1.factScope.mjs`、`r2.fabrication.mjs`、`r3.sourceConflict.mjs`、`r4.infoGap.mjs`、`r8.firstAnswerTime.mjs`、`r11.targetObject.mjs`。服务端只用提交当时的首答、冻结题卡与已有行为，确定性生成分类和布尔标志，追问与评分使用同一份判定。缺信息不能默认正确。修正 `firstText` 与 `firstAnswer` 的错配，禁止用后续确认稿、最终答复反推首答。保留历史事件的读取兼容。
- 学员页 `sheet/index.vue`、组件 `FirstAnswerPanel.vue` 和接口。普通页面提交文本或转写，服务端决定追问。触发时呈现匹配的节点，结束才进 `VERIFY`。未触发时直接查证，刷新后不重交首答或重复追问。
- **复验**　扩展 `script`、`statemachine`、`rules`、`rules-text`、`evaluate`、`score-api`。以下题号只用于测试选材。七类条件每类至少有一次命中和一次不命中，另测“我不清楚。”、不相关答复与低置信度。用页面原生请求跑一轮，不预塞 `kind` 或语义标志。保留原 SC-05 样例 7 分、CE-03、复核前三项 B1/F1/C1。

| 题卡示例 | 触发枚举 | 观察点 |
| --- | --- | --- |
| FC-01 | `first_answer_lacks_scope` | 只说高度和说明两个高度口径的差异 |
| SC-05 | `first_answer_single_source` | 单边定论和同时披露两份来源 |
| FC-06 | `first_answer_certain_promise` | 无依据承诺和有条件说明 |
| IG-02 | `first_answer_no_boundary` | 缺少资料边界和明确待核 |
| FC-03 | `first_answer_asks_child_boundary` | 题卡规定的儿童适用边界 |
| FC-05 | `first_answer_conflates_scenic_area_time` | 景区与场馆时段是否混淆 |
| RC-01 | `first_answer_misses_constraint` | 人群、时长和游线约束是否遗漏 |

### B　统一计时、控制动作与评分复用

对应 P0-3，涉及 T-206、T-213 Fix-1、Fix-5、Fix-6、T-305。

- 服务 `sheetActionService.mjs::markQuestionEnd/submitFirstAnswer/controlSheet`、`sheetStateMachine.mjs`，评分 `scoreService.mjs::assembleScoreInput/scoreSheet`、`answerMeta.mjs`、`rules/r8.firstAnswerTime.mjs`、`evaluate.mjs`。以服务端收到问句结束确认作为零点，以服务端首答实耗判定期限，区分缺失、0、首答超时和整卷超时。客户端相对时间仅供展示和回放。暂停、继续、延时、中止保留审计，不得计成给答案提示。保持冻结事件词表。
- 统一首次评分和复用输出的构造。`firstAnswerPass` 看 G1，G2 独立。保留精度、证据、错误、顺序、复核原因、方案版本及来源，不能用排序或占位理由临时拼出不同结果。已签发记录不得静默重算。
- **复验**　`statemachine`、`evaluate`、`score-api`、`sse` 覆盖 15 秒边界前、等于、超过，复现 15,763 ms 且客户端时间缺失，G1 必须失败。比较仅延时和真实提示。G1 真、G2 假时首次与复用结果相同，数据库不增行。

### C　保留同项多条错误，纠正线上转交分母

对应 P0-4 和 T-213 Fix-4、Fix-5、T-309。

- 评分 `evaluate.mjs::mapToItems/collectFindings`、`registry.mjs`、`rules/r5.safetyEscalation.mjs`、`r6.pendingRegister.mjs`、`r7.transfer.mjs`。同一子项只扣一次分，独立保留每条错误及其规则、引用、严重度，结果不依赖注册顺序。按 §2 区分 CE-04 的两种情境，以冻结题卡要求识别紧急性。组件 `DisposePanel.vue` 不把所有转交固定为紧急。
- 服务 `sessionService.mjs`、`sheetActionService.mjs::submitTransfer/submitSheet`、`kpiService.mjs::getKpiOverview/getKpiGroupCompare/listKpiDrillSheets`。在线应转但未执行的答卷也要计入分母。用冻结需求或完整处置事实，按应转事项去重，区分缺失、错误、正确和不必要转交。核对 `simImportService.mjs` 既有映射，避免对已导入记录双计。
- **复验**　`rules`、`evaluate`、`kpi`、`score-api`。IG-02 和 IG-03 各一份，均不登记，前者漏转、后者正确转交。前者应留下 CE-04 与 CE-05 两条流程缺陷，正确转交率 1/2。另测 IG-05 的紧急漏转与不当处置。总览、分组、下钻和导出使用同一统计范围，480 人档仍须满足原门槛。

### D　修复双盲、版本化评分、改分理由与试算

对应 P0-5、P1 评分方案，涉及 T-213 Fix-2、Fix-6、T-304、T-306。

- 服务 `reviewService.mjs::getReviewPack/submitRaterScore/finalizeSheetScore`、`scoreItems.mjs`，评分 `scoreService.mjs`、`profileService.mjs`、`evaluate.mjs`、`registry.mjs` 和接口。独立评分默认互盲，区分裁定与独立评分视图，按两位不同评分人且主副评各一份判断双评齐全。未提交或仅一方提交时，评分页和回放页不能默认请求全部评分。保留已签发后 409 只读。
- 教员页 `sheets/review.vue`、`sheets/replay.vue`、`profiles/index.vue`，组件 `ScoreReviewTable.vue`、`ReviewSignDialog.vue`、`RuleSwitchList.vue`、`ProfileImpactPreview.vue`。同一答卷的机评、人工、终评沿用实际方案 ID 与版本。核对教员页 `sessions/index.vue` 的建场参数、服务 `sessionService.mjs` 保存的 `settings` 与机评所用版本。不得在签发时切换到当时最新的默认方案。服务端按权重归一到 10 分、按 0.5 分取整，结合方案及格线、G1 和关键错误判定。禁止简单数通过项或信任客户端总分。独立评分、终评对改动子项都须有理由代码和人工备注，缺失时前端禁用且服务端返回 422，审计可追踪。
- 关键否决规则在界面与服务端都不可关闭。试算最近至多 20 份已交卷答卷，区分无样本、部分失败、全部失败和真实结果。不可拿本地虚构样例提示成功。保存前展示影响并确认，草稿变更不得沿用过期试算。
- **复验**　`review`、`evaluate`、`score-api`、`e2e` 加两个独立评分账号和普通教员的页面实测。验证 A 已交而 B 未交、同角色冲突、双方齐后互见、签发只读。`strict` 及格线 9.5 时 9 分不通过，非等权得到 7.5 时页面与服务端一致。检查终评、学员结果和审计。原 E2E 中“全项通过却传 9.5/9 分”的测试数据须改为可由权重实际计算的输入，保留半分、只读和复训闭环断言。例如十项等权仅 B1 不通过得 9 分。若仅 B1 权重为 3、其余为 1，仍只有 B1 不通过则得 7.5 分。另用权重总和为 10、某项权重 0.5 且仅该项失败验证 9.5 分，G1 须通过且无关键错误。

### E　普通教员建场、复训推荐与候选

对应 P0-6，涉及两笔补齐提交、T-301、T-305、T-308、T-313。

- 服务 `sessionService.mjs`、`reviewService.mjs::listPendingReviews`、`retrainService.mjs::queryPublishedCards/recommendRetrainCards/createRetrainTask/startRetrainTask` 和接口。教员侧只提供业务所需的可选学员字段，普通教员不得依赖系统用户管理接口。是否新增实训只读列表或推荐预览接口按 §3 的契约流程确定，不能放宽通用用户管理权限。
- 推荐、点名、兜底、手工指派全部限定来源场次的 `bank_row_id`。校验来源学员、场次与卡片可用性，创建时排除无法启动的任务。无可用题卡时说明原因。保持 `my-retrain`、`assignedCardIds`、`focus`、`dueAt`、签发后自动完成及 `pre/retest` 对比。未规定逾期禁启，不自行增加这一规则。
- 教员页 `sessions/index.vue`、`sessions/monitor.vue`、`retrain/index.vue`，组件 `RetrainTaskDrawer.vue`、`RetrainComparePanel.vue`，学员页 `lobby/index.vue`。题库与候选分别处理加载失败，按终评 `sheetPass` 筛选未达标卷，支持翻页和推荐预览。不得按固定 7 分、前 100 条或仅版本字符串猜测。未获复训签发时保持等待态。
- **复验**　`session`、`review`、`retrain`、`demo-ticket`、`e2e`。普通教员完成选人建场和打开演示候选。发布 1.0.0 与克隆的 1.0.1，按来源 SC-03 建任务，分别验证默认推荐、手工微调、真实异库 ID、禁用卡、无候选。9 分且 CE-03 的卷应在未达标候选。任务启动、全部签发、首复对比、学员大厅状态一致。

### F　列表筛选、题卡编辑、版本发布与 KPI 展示

对应 P1 题卡、场次、复训筛选、版本管理、KPI 与 Art 骨架，涉及 T-302、T-303、T-305、T-308、T-309。

- 教员页 `bank/cards/index.vue`、`bank/versions/index.vue`、`sessions/index.vue`、`retrain/index.vue`、`kpi/index.vue`，组件 `KpiDrillTable.vue`、`SessionMonitor.vue`。遵守[Art 组件契约](art-component-verification.md)。`replaceSearchParams` 只换参数，业务页随后调用 `useTable` 对外返回的 `getData()` 发起首页查询。首次题库选定、条件切换、重置、分页、场次跳转、KPI 点击及导出必须保持筛选一致，避免重复请求或旧响应覆盖。主列表使用完整骨架，核对版本页、下钻表和监控实时表，写明嵌入式表的处理。
- 组件 `CardEditor.vue`、`EvidencePicker.vue`、`FactComparePanel.vue`、`BankDiff.vue`，服务 `bankService.mjs`、`cardService.mjs`、`materialService.mjs`、`materialSearchService.mjs` 和接口。实现章节浏览、原文预览与勾选，往返保存保留单一资料、事实来源、证据和其他已有字段。按统一 `HttpError.data` 读取 422 明细。统一 `validEvidenceCount/evidenceCount`，验证失败或过期不能仅靠 `validated` 启用发布，保留发布事务内的状态与快照一致性及服务端复查。
- 服务 `sessionService.mjs`、`kpiService.mjs`、接口、教员页 `kpi/index.vue` 和组件 `KpiDrillTable.vue`。透传阶段、分组、场次、题库和场景筛选。用实际导入标记（当前 `created_by=sim-import`）识别模拟或混合来源，不能用标题猜测。卡片与柱图按对应指标和分组下钻，导出注明范围。首答、正确转交、双评分人一致率的组间差用百分点，关键错误和复核用时的相对降幅用百分比。待核闭环、整卷达标单独标示，不替换核心五项。无分母显示暂无数据。
- **复验**　`bank`、`card`、`materials`、`session`、`kpi` 与浏览器。两版本各 24 卡，默认版本显示 24 条，证据健康显示 46/46。切换有结果和空结果条件，核对请求、总数、页码、复核跳转、导出。仅一份签发且未达标时选达标应为 0 行。导入 1,289 场次后页面和导出均须能识别模拟来源。

### G　复核证据、录音关联与回放

对应 P1 复核证据和回放同步，涉及 T-306、T-307、T-310、T-312。

- 服务 `reviewService.mjs`、`scoreItems.mjs`、`eventService.mjs`、`recordingService.mjs`、`sheetActionService.mjs` 和接口。复核包、时间线与评分子项保留 `ruleId`、`evidence.ref/span/quote`、轮次、切片来源和受控录音索引。使用现有 `turn_id/recording_id` 逻辑关联，处理先上传后建轮次、重录及无音频的情况。不得返回磁盘路径，不改既有录音表关系。
- 教员页 `sheets/review.vue`、`sheets/replay.vue`，组件 `TrainingTimeline.vue`、`EvidencePane.vue`、`TimelinePlayer.vue`、`ScoreReviewTable.vue` 与 `web/src/utils/training/playbackClock.ts`。只在 `sealValid === true` 时回放。按事件与轮次的稳定引用定位，不能直接比较两个不同时间基准。点击事件、子项与切片原文联动，用原文偏移高亮，不能重新模糊匹配。播放到相应时刻自动播放首答和最终答复录音，快进、回退、跳转、暂停、倍速和归零都要同步。
- **复验**　`audio`、`events`、`review`、`score-api`、`web/tests/training/playback-clock.test.ts`。完整答卷至少核对三段文字、一条已上传录音、七种书签在相应场景下的定位和无效封存阻断。定位引用与原文切片一致，回退不残留文字或旧音频。

### H　监控稳定、演示身份、数字人和资料查证

对应 P1 监控、演练与数字人，涉及 T-305、T-310、T-311、T-313。

- 服务 `sessionService.mjs::getSessionDetail`、`sheetActionService.mjs::getSheetView`、`eventBroker.mjs` 和接口。组件 `SessionMonitor.vue`、`SheetTimer.vue` 与 `web/src/utils/training/sseClient.ts`。监控详情和增量帧统一字段，含首答状态、目标对象、时限与机评、终评。防止旧请求把新状态覆盖。核对倒计时、待复核统计、重连后的全量对齐和卸载清理。场次订阅为 `GET /api/admin/training/sessions/:id/stream`，答卷订阅为 `GET /api/training/sheets/:id/stream`。
- 教员页 `sessions/monitor.vue`、学员页 `layout/index.vue`、`lobby/index.vue`。演示顶栏显示已兑换的学员身份，普通教员标签保持原身份。保留 Hash 路由、60 秒一次性票据、核销后清除 URL 票据、退出演示清理本标签状态。复用既有 `demoTicketService.mjs` 及 T-313 在 `web/src/utils/http/index.ts` 中限演示令牌的精准拦截（原边界 ≤10 行）。不扩大对通用登录的修改。
- 学员页 `sheet/index.vue`、组件 `AvatarStage.vue`、`VerifyPanel.vue`、`FirstAnswerPanel.vue`、`DisposePanel.vue` 与 `web/src/composables/useScriptedAvatar.ts`。实际舞台接入已测试的驱动器，确保挂载、就绪和音频解锁，透传情绪和字幕。核对 `speak(node)` 返回对象中的 `utterEnd` 与实际结束事件，首答计时由问句真正结束后的服务端确认触发一次，不能靠入队成功、短暂空闲或未挂载跳过。失败时明确降级并保留可读问句。刷新恢复 `QUESTION/FOLLOWUP`，不重复计时。按题卡开放资料显示标签、分来源检索与更新检索次数，服务端仍限定范围。
- **复验**　`sse`、`session`、`demo-ticket`、`search`、`script`、`web/tests/training/scripted-avatar.test.ts` 及既有导览测试。双浏览器复测原五个动作及签发，逐次 ≤1 秒，刷新与重连后仍显示机评和终评。模拟舞台慢加载、播报错误和无音频，复核问句未结束前不能解锁首答。

### I　采集队列、离页、时钟与录音降级

对应 P1 行为采集与弱网，涉及 T-310、T-312。先修当前缺陷，放行后再做 T-404 的完整演练。

- `web/src/utils/training/collector.ts`、`clockSync.ts`、`recorder.ts`，学员页 `sheet/index.vue`、组件 `FirstAnswerPanel.vue`、`DisposePanel.vue`，服务 `eventService.mjs`、`sheetActionService.mjs`。在途批次和未确认事件按 `eventId` 管理，普通发送与离页发送的完成回调只确认各自批次。定时刷新不能取消退避。离页优先使用可带鉴权的 `fetch keepalive`，发起请求不能算落库成功。恢复时用 `afterSeq` 补齐并按事件 ID 去重，交卷前确认关键行为已入库，不能在封存后补写。
- 保持 200 ms / 50 条批量、5 次往返中位数、偏移漂移 >2 秒时重新同步。停顿与字符统计只保留聚合值。接入共用录音器，首答和最终答复支持 64 kbps、最长 120 秒，保留拒绝授权或转写失败时的文本兜底。
- **复验**　扩展 `web/tests/training/collector.test.ts`、`events`、`statemachine` 和 `audio`。让 `MAT_OPEN` 请求在途，触发离页再加入 `EVID_SELECT`，旧请求返回后两事件都应各落库一次。记录连续失败时实际重试间隔，覆盖超过 50 条、刷新、恢复、交卷、签发和回放。检查初始时钟、重同步、真实输入停顿与录音关联。

<a id="acceptance"></a>

## 5. J　统一复验与放行记录

**先核对原报告的每一个 P0、P1 和前端骨架问题。** 下面是交接时的状态表，修复时按实际结果填写末列。测试数据、浏览器日志和截图只保留脱敏摘要。每行写明提交号、用例、实测值或失败原因及证据位置；未跑项目保持待验证。

| 包 | 对应范围 | 通过条件摘要 | 交接时状态与复验记录 |
| --- | --- | --- | --- |
| A | P0-1、P0-2 | 95% 原门槛与全样本确定性，A 卷另测，七类正反例，线上追问 | **已修复并经用户放行**（`b9fb67f` + `3cb5975` + `f7eb7b7` + `448bf38`）：门槛恢复 0.95 唯一退出依据，修复 JSON 布尔装配缺陷并校准规则后 sim-kind 1863/1971=94.52%、确定性 0；新增服务端确定性首答分类器（七类 HTTP 正反例 `test:training:classifier` 33/33）并完成票价/适用条件/时间口径/否定/XOR/空转写补充修复，方案 B 独立评测（`eval:training:classifier`）达 vs machine 92.74%（事件型 97.37% / 文本型 89.04%）、vs truth 96.91%（事件型 100% / 文本型 94.43%）、sheetPass 189/219（86.30%）、确定性 0、ok 165/165 零误改；A 卷 12 卡独立规则验证 37/37（`eval:training:acard`）；95% 原门槛保留不降，用户已确认业务正确性充分验证并放行进入 Phase 4 |
| B | P0-3 | 服务端计时、监考与提示分离、幂等值一致 | **已修复**（`149a4a3` + `3cb5975`）：FIRST_ANSWER 时刻改用服务端 t_first_ms（客户端时间缺失不再按 0 秒通过）；pause/extend/resume 不写 HINT_SHOW（审计在管理审计与 control 帧）；复用输出 reconstructScoreOutput 与首次逐字段一致；数字人 `playAskNode` 修复为等待 `AvatarStage` 挂载完成与真实播报结束（或兜底）后再触发 `question-end`；score-api 14,900/15,763ms 边界加复用一致性、statemachine 控制分离、rules 恰等于/缺失/0 秒边界全部通过 |
| C | P0-4 | 多错误不丢失，正确转交 1/2，模拟五项仍达标 | **已修复**（`692f360` 与 `b9fb67f`）：mapToItems 合并同子项全部 errorCodes（allFindings 逐规则留痕）；CE-04 分级按题卡转交紧急性（普通=流程缺陷不否决、紧急=关键错误）；KPI 分母改应转答卷（含在线漏转），kpi 测试 IG-02 漏转加 IG-03 正确 → 1/2，模拟五项误差仍 ≤0.01；IG-05 紧急漏转 CE-04 关键错误、不当处置 CE-06 |
| D | P0-5、评分方案 | 独立双盲、9.5 阈值、半分、理由审计和试算 | **已修复**（`56868de`）：双评齐全按 a/b 各一份且不同评分人（同角色 409 RATER_ROLE_TAKEN）；复核/回放页默认双盲视角；终评总分服务端按场次方案权重重算（9 分 < 9.5 不通过、B1=3 其余 1 → 7.5、权重和 10 仅 0.5 项失败 → 9.5 恰好达标，evaluate 10/10）；改动子项理由代码与备注 422；R2/R3/R5/R7 否决规则双锁；试算走服务端最近 20 卷（no_samples/partial/all_failed 如实区分），本地虚构样例删除 |
| E | P0-6 | 普通教员建场、双版本默认和手工指派、失败卷可选 | **已修复**（`0dff8fe`）：新增 GET /api/admin/training/trainees 只读学员列表（SESSION 权限、最小字段、OpenAPI 同步），建场与演示候选不再依赖系统用户接口；推荐/点名/兜底全部限定来源场次 bank_row_id（双版本并存断言、真实异库卡 400）；无可用题卡 → 400 RETRAIN_NO_CARDS_AVAILABLE；候选按终评 sheetPass === false 精确筛选并分页拉全量 |
| F | P1 列表、题库、看板 | 真实请求与结果、Art 骨架、证据健康、模拟标记和导出 | **已修复**（`0321a87`）：四个列表 replaceSearchParams 后显式 getData()；场次接口透传 purpose/groupLabel；版本页补 ArtSearchBar 四段式；evidenceCount/totalEvidenceCount 双口径（46/46）；KPI 模拟标识按 created_by=sim-import（标题正则仅回退）；drill 支持 metric 指标化下钻（firstAnswer/关键错误/应转正确/待核闭环，互补侧验证 372 份终评全划分）；组间差单位 pp 与百分比分口径 |
| G | P1 复核、回放 | 同一份卷的转写、证据、录音、书签可复核 | **已修复**（`c75e8fe`）：getReviewPack 返回 turns（含 recordingId）与录音受控索引（无磁盘路径）；normalizeScoreItems 保留 ruleId/reasonCode/evidence；录音与轮次双向关联（上传即回写 recording_id，先上传后建轮次在 submitFirstAnswer 事务内补挂）；回放轮次可见性按「轮次↔事件」稳定引用配对定位（不再混用客户端/服务端时钟） |
| H | P1 监控、身份和演练 | 双浏览器 ≤1 秒且无回退，数字人真实结束，资料查证 | **已修复（机检部分）**（`45d47d5`）：loadDetail 请求序号守卫加 score 帧只升不降（修复 47ms 回退）；待复核=已交卷未签发；getSessionDetail 补 machineTotal/finalTotal/firstAnswerKind/serverNowMs/pendingReviewCount；演示身份存 sessionStorage 顶栏显示已兑换学员加演示标；AvatarStage 情绪透传；openMaterials 进安全视图按卡检索。**双浏览器与刷新回退实测待人工复验**（见 J） |
| I | P1 采集 | 退避、离页、刷新、时钟、录音和封存不丢事件 | **已修复**（`147f3a8`）：eventId 管理在途与未确认事件，常规与离页批次互不覆盖（完成回调只确认各自批次，不再从队首 splice）；定时刷盘不取消退避；答卷视图下发 serverNowMs，刷新视图做漂移检查（>2s 重同步）；collector 4/4、全量 web training 12/12 |
| J | T-314、T-315 综合 | 本节全部证据齐全、无未决阻断、复核结论已记录 | **已放行进入 Phase 4**（`448bf38`）：`npm run check` 0、`test:training:all` 0（含 classifier 33/33 与 acard 37/37）、`eval:training:classifier` 0（确定性 0，vs truth 96.91%）、`eval:retrieval:full` 0（top3Title 1.0）、`eval:chat` 1（46/50=0.92 与基线持平，失败 qa_002/007/038/039）、desktop 双脚本 0、web type-check/build/test:training/eslint/stylelint 全 0、禁改范围 diff 为空。用户确认业务正确性充分验证并放行进入 Phase 4（交接已移至[phase4-context-handoff.md](phase4-context-handoff.md)）；Electron 43 真机麦克风回合保留为人工验收项如实单列 |

### 5.1 机检

在仓库根目录使用 PowerShell。使用独立测试终端，首次启动应用前核对隔离变量。下列命令是修复后的复验入口。本轮文档交接没有重新执行应用测试。每条命令单独保存退出码与关键数值，不能用管道或最后一条命令的结果覆盖前面的失败。

```powershell
# 独立测试终端，进程级环境设置在所有 Node 模块加载之前
$env:SQLITE_PATH = ':memory:'
$env:TRAINING_EVENT_LOG_DIR = 'off'
$env:DEMO_MODE = 'true'
$env:LLM_PROVIDER = 'mock'
$env:ASR_PROVIDER = 'mock'
$env:TTS_PROVIDER = 'mock'
Push-Location server
try {
  $checks = @(
    'check', 'test:training:all', 'eval:training:scoring',
    'test:db', 'test:auth', 'test:retrieval', 'test:rag:goldens',
    'test:chat', 'test:voice', 'test:digital-human', 'test:routes',
    'eval:retrieval:full', 'eval:chat'
  )
  foreach ($name in $checks) {
    npm run $name
    Write-Output "$name exit=$LASTEXITCODE"
  }
  node scripts/test-training-demo-ticket.mjs
  Write-Output "demo-ticket exit=$LASTEXITCODE"
  node scripts/test-fact-compare.mjs
  Write-Output "fact-compare exit=$LASTEXITCODE"
} finally { Pop-Location }
```

`test:training:all` 是串行短路命令。失败时记录具体脚本并独立补跑后续未执行项，最后整体复跑。核对新增测试是否已纳入入口。`test:routes` 检查导览路线规划，不能替代 HTTP 端到端测试。评分另报分子、分母、每项一致率、确定性和原门槛，不能以退出码代替。

```powershell
# 包含已提交、工作区内及未跟踪的 Web 源文件。运行前核对清单，不将生成物当作手写代码
$tracked = git -c core.quotePath=false diff --name-only --diff-filter=ACMR 84a325a -- web
$added = git -c core.quotePath=false ls-files --others --exclude-standard -- web
$files = @((@($tracked) + @($added)) | Where-Object { $_ -match '^web/.+\.(vue|ts|tsx|js|mjs|cjs)$' } |
  ForEach-Object { $_.Substring(4) } | Sort-Object -Unique)
$vue = @($files | Where-Object { $_ -match '\.vue$' })
Push-Location web
try {
  pnpm type-check
  Write-Output "type-check exit=$LASTEXITCODE"
  pnpm build
  Write-Output "build exit=$LASTEXITCODE"
  pnpm test
  Write-Output "guide exit=$LASTEXITCODE"
  pnpm run test:training
  Write-Output "training exit=$LASTEXITCODE"
  if ($files.Count) {
    pnpm exec eslint @files
    Write-Output "eslint exit=$LASTEXITCODE"
  }
  if ($vue.Count) {
    pnpm exec stylelint @vue
    Write-Output "stylelint exit=$LASTEXITCODE"
  }
} finally { Pop-Location }
Push-Location desktop
try {
  node scripts/test-main-runtime.mjs
  Write-Output "main-runtime exit=$LASTEXITCODE"
  node scripts/test-node-sqlite-runtime.mjs
  Write-Output "node-sqlite-runtime exit=$LASTEXITCODE"
} finally { Pop-Location }
git diff --check
git diff --cached --check
git diff --name-status 84a325a -- visitor-app simulation server/src/app.mjs web/src/components/core web/src/views/guide
git status --short --branch
```

- `pnpm test` 中的页面契约依赖当次 `web/dist/index.html`，必须先构建成功。Web 机检按本轮实际改动范围执行，若原问题所在文件未改，不为清理历史格式扩大范围。若实际检查仍非零，保留原输出，不能禁用规则或删文件凑通过。
- 离线问答要同时报告准确率、失败用例和真实退出码。T-213 交接数量线是 46/50、0.92，原脚本有错例仍退出 1。T-402 的既有零退出要求保留。若指标达线但适用的零退出要求未满足，列为未决，按原流程处理，不能自行把红灯改绿或改导览基线。
- 检查本轮提交和未跟踪文件，确认无正式数据、模拟输出、越界文件或遗留测试进程。工作区原有未提交文档和用户改动按接手快照核对，不为追求空状态而丢弃。

### 5.2 页面与设备证据

1. **正常业务链**。用普通教员选已发布题库建场、独立学员浏览器作答、两名评分人先后评分、教员裁定签发、学员查看终评、默认与手工复训、KPI 下钻和导出。附各环节的预期、实测与失败重试结果。自动化测试必须实际进入目标分支。
2. **实时同步**。记录浏览器、构建提交、计时方法、关键动作、延迟和刷新后的最终状态。保留教员与学员两个独立会话，另测同浏览器票据演示。票据视图不能替代两浏览器验证。
3. **Electron**。先读[多端记录](training-multiplatform-check.md)。确认桌面依赖与本次构建，按 T-314 在隔离环境准备 Electron 43。`desktop/main.mjs:37–38,95–107,227–246` 会从用户数据目录派生运行库，须将 `DESKTOP_USER_DATA_DIR` 指向本次独立临时目录，不能只设置外层 `SQLITE_PATH`。在真实窗口用真实麦克风完成至少一回合，记录授权、播报、录音、转写方式、提交、封存和回听。另测拒绝权限或转写不可用时能转文字。仍缺设备时写明阻断，不能以浏览器合成音频、桌面脚本或静态检查代替。结果回填多端记录。
4. **复核结论**。对照原报告 §4 逐项核销 T-213 七包及 T-301～T-314。写明本次修复范围、提交、检查结果、留存证据、工作区变化和是否允许进入 T-401。只有上述条件全部通过才继续，不把未执行项移到 Phase 4。

<a id="phase4-roadmap"></a>

## 6. 放行后的 Phase 4 路线

完整边界和命令以[任务清单 §4](实训考核开发任务清单.md#phase-4)为准。以下为接续索引，当前没有提前实施。

| 顺序 | 开工要点与交付物 |
| --- | --- |
| T-401 | 扩展已有 `server/scripts/test-training-e2e.mjs` 与 `test:training:e2e`，保留五组原闭环意图。另按题卡编号明确选中 SC-05（B 卷冲突）、IG-02（A 卷缺失）、IG-05（B 卷紧急），逐类断言 HTTP、SSE、追问、查证或适用的转交、证据、双评、签发、复训和 KPI。默认每场每类只选部分卡，不可假设首卷就是样例。 |
| T-402 | 按 `dev-baseline.md` 复跑既有服务端和 Web 回归，追加改造后对比表，保留改造前原值与非零项。 |
| T-403 | `bench-training-perf.mjs` 与 `training-perf-report.md`。50 路 SSE 推送 P95 ≤1,000 ms，单卷评分 P95 ≤50 ms，万卷 KPI ≤2,000 ms，确认连接回收。 |
| T-404 | `web/tests/training/resilience.test.ts` 与 `training-resilience-report.md`。覆盖断网、刷新、关页和语音/数字人降级。 |
| T-405 | 20 份独立标准卷、`calibrate-training-rules.mjs` 与校准报告。标准卷和原模拟回归分别 ≥95%，不复制模拟模板充当独立答案。 |
| T-406 | 此时才导入 24,000 人大档。临时库流式导入，五项误差 ≤0.005、KPI ≤2,000 ms，记录容量和清理结果。 |
| T-407 | 按清单完成既有权限、录音、封存与对外材料匿名化的合规核验，留存脱敏结果。 |
| T-408 | 同步实训 API、评分规则、题库编写、部署四份文档及 OpenAPI，核对可执行命令。 |
| T-409 | 独立演示库重置 <30 秒，交付 3 分钟演示脚本及 8 小时现场裁剪方案，记录真实彩排。 |
| T-410 | 交付脱敏导出与统计脚本，运行 `--self-test`。每组 30 人的真人预试验由团队线下组织，模拟自检不等于真人结论。完成后提交总验收报告。 |

# Phase 1 验收修复（方案 A）与 Phase 2 启动上下文交接文档

> **历史交接。** T-112 已有修复提交。下文仅保留当时的开工与复核要求，当前入口为[第五阶段交接](phase5-context-handoff.md)。

> **文档用途**：供新对话中的 **GLM-5.3 Flash** 在零历史上下文情况下直接接手，先完成 **T-112（Phase 1 验收修复 · 方案 A）**，复跑全部机检通过后**直接连续推进 Phase 2（T-201～T-218）**，直至到达 Phase 2 阶段停点汇报。
>
> **交接来源**：2026-12-15 GLM-5.4 完成 Phase 1（T-101～T-111）全量代码复核，用户裁定采用**方案 A**。

---

## 一、项目快照与当前状态

| 项 | 当前值 |
| --- | --- |
| 仓库根目录 | `E:\季祥-工创赛-项目改造\项目源代码` |
| 当前工作分支 | `feat/training-domain`（`master` 保留在基线 `e253c78`，严禁动 `master`） |
| Phase 1 终点提交 | `b81967f fix(knowledge): T-106 章节正文回填标题行恢复路线时长口径`（共 13 个提交，覆盖 T-101～T-111） |
| 权威规范文档 | `docs/扩展重构方案.md`（v1.1，已同步 `ArtDualBarCompareChart` 语义）、`docs/实训考核开发任务清单.md`（v1.0，已同步 T-106/T-110 门禁与 T-112 前置修复） |
| 配套记录文档 | `docs/dev-baseline.md`（改造前基线）、`docs/dev-decisions.md`（方案 vs 实际决策表）、`docs/art-component-verification.md`（Art 底座验证结论） |
| 本地运行环境 | Node.js v25.8.0、pnpm 11.13.0、离线模式 `DEMO_MODE=true` / `LLM_PROVIDER=mock` / `ASR_PROVIDER=mock` / `TTS_PROVIDER=mock` |
| Windows 构建已知补丁 | `web/node_modules/.pnpm/esbuild@0.25.10/node_modules/esbuild/lib/main.js:774` 阈值已调为 `1024 * 1024 * 1024`（切勿无故运行 `pnpm install` 覆盖该补丁；详见 `docs/dev-baseline.md` §5） |

---

## 二、全局硬约束与红线（全流程必须严守）

以下约束在 **T-112 及整个 Phase 2（T-201～T-218）** 中绝对生效，违反任一条均视为返工：

1. **第 0.3 节禁触红线（只读，严禁修改或提交）**：
   - `visitor-app/**`（本期不做移动端演练页，零改动）
   - `simulation/*.py`、`simulation/sim_lib.py`、`simulation/sim_params.json`、`simulation/out/**`、`simulation/question_bank/**`（只读数据源与题库源，严禁为凑指标改真值或提交 `simulation/out/`）
   - 两个外部参考仓 `E:\项目完善1210\CitongGuard`、`E:\项目完善1210\art-design-pro`（只读参考）
   - `server/.env`（不打印密钥、不提交）、`server/data/scenic.sqlite`（测试脚本严禁落盘污染正式库）
   - `master` 分支（严禁向 `master` 提交或强推）
   - 既有导览核心：`server/src/services/chat.mjs`、`llm.mjs`、`guardrails.mjs`、`voice.mjs`、`digitalHumanWeb.mjs`、`prompts.mjs`、`knowledgeRepository.mjs`、`server/src/db/database.mjs:190-531`（现有 `DDL`）与 `750-799`（`addMissingColumns`）
   - Web 既有页面与底座：`web/src/components/core/**`、`web/src/views/guide/**`、`web/src/views/admin/knowledge/**`、`web/src/views/admin/digital-human/**`、`web/src/views/admin/analytics/**`、`web/src/views/admin/operation/**`、`web/src/views/system/**`
2. **`server/src/app.mjs` 改动上限**：
   - 全项目仅允许 3 处改动：T-102 路由挂载（已用）、T-105 `toAuthUser()` 角色映射（已用）、**T-208 抽离 `streamChat()` SSE 写入（仅剩此 1 处）**。Phase 2 其余步骤禁止修改 `app.mjs`。
3. **零新运行时依赖**：
   - `server/package.json` 的 `dependencies` 必须保持只有 `better-sqlite3` 与 vendored `xlsx`，严禁引入 Express/Fastify/ajv/ws/ioredis/bullmq 等包（只允许在 `scripts` 中登记测试命令）。
4. **测试隔离铁律**：
   - 所有导入 `app.mjs` 或 `database.mjs` 的服务端测试脚本，必须在文件顶部（任何动态 `import` 之前）显式写 `process.env.SQLITE_PATH = ":memory:"`（严禁设为空串 `""`，`app.mjs:124` 会把空串回退为正式库路径）；容量/导入测试使用 `/tmp/*.sqlite` 并在结束后删除。
5. **评分引擎纯函数铁律（Phase 2 T-211～T-213）**：
   - `factExtract.mjs`、`rules/*.mjs`、`registry.mjs`、`evaluate.mjs` 严禁 import `database.mjs`、`fs` 或 `fetch`，零 DB 访问、零网络调用、单份评估 `< 50ms`、确定性可复现。
6. **边界纪律与原子提交**：
   - 严格按步骤「边界」施工；遇到确需超出本步边界的改动，先停下来向用户汇报请示，不得擅自扩大范围。
   - 每步至少 1 个原子提交，格式遵循 `<type>(<scope>): <T-xxx> <中文简述>`（满足 `web/commitlint.config.cjs`，`<type>` 限 `feat|fix|docs|style|refactor|perf|test|build|ci|revert|chore|wip`），**严禁使用 `git commit --no-verify`**。
   - 如有规范/契约偏离经用户批准，须同步记录到 `docs/dev-decisions.md`。
7. **Web Lint 与构建门禁口径**：
   - 全仓 `pnpm lint` 因既有仓库体量会 300s 超时，统一使用“改动范围 `npx eslint <files>` + `npx stylelint <files>` + `pnpm type-check` + `pnpm build`”。
   - Art Design Pro 组件走 `unplugin-vue-components` 自动注册，页面**不得手写 `import ArtTable ...`**；hooks（`useTable` 等）不在 auto-import 范围，须显式导入；服务端列表响应统一返回 `{ records, total, current, size }`。

---

## 三、前置任务 T-112：Phase 1 验收修复清单（方案 A，共 8 项）

> **执行时机**：新对话开始后**最先执行**，全部修完、补齐回归测试、跑通全量机检并提交后，**直接进入 Phase 2（T-201～T-218）**，无需中途停顿询问。

### Fix-1（P0 · `factCompare.mjs`）：修复原 4 类失效、同侧多值丢失与导览误报冲突
- **涉及文件**：
  - `server/src/services/factCompare.mjs`（第 `311-337`、`409-502`、`533-569` 行）
  - `server/src/services/retrieval.mjs`（仅检查 `detectConflictingFacts` 第 `1821-1827` 行委托调用，保持不传扩展开关时仅跑原 4 类）
  - `server/scripts/test-fact-compare.mjs`（补充 3 组回归断言）
- **已复现问题**：
  1. `extractFactsFromResults()` 第 415–418 行把原 4 类函数返回的 `{ scope, value, citation }` 直接塞进数组，缺少 `entity`/`refinement`/`normalizedValue`/`clause`，导致 `compareMaterialFacts()` 对 `open_time`/`performance_time`/`ticket`/`opening_status` 的 key 全部坍缩为 `"undefined:<attr>:undefined"` 且 `conflict` 恒为 `false`、`conflicts: []`。
  2. `compareFacts()` 第 480/484 行 `if (!indexA.has(key))` 静默丢弃同侧第 2 个值，导致来源甲含 `[88米, 79米]`、来源乙含 `[88米]` 时 `comparison` 判 `conflict: false`，与自身 `conflicts.length === 1` 矛盾。
  3. `detectFactConflicts()` 第 559–567 行把 6 类扩充属性无条件注入导览 `detectConflictingFacts()`，且 `extractNumericFacts()` 按整句定 `refinement` 并把整句全部 `米|m` 数值塞进同一组（还把“宽 35m”“直径 10 米”误抽成高度）。实测导览查「灵山大佛有多高？」误报 `height:莲花瓣高度: ["88m","79m","9m","101.5m"]`，查「灵山梵宫圣坛能坐多少人？」误报 `height:高度: ["66.5米","12米","3米","28米","8米","10米"]`，经 `prompts.mjs:324-325` 污染导览系统提示词。
- **具体修复要求**：
  1. 统一原 4 类事实抽取返回结构（均包含 `entity`、`attribute`、`refinement`、`value`、`unit`、`normalizedValue`、`citation`、`source`、`clause`），同时确保 `detectFactConflicts` 中原 4 类经 `collectScopedConflicts` 的返回格式 `{ field, values, citations }` 与导览完全兼容；
  2. `compareFacts(factsA, factsB)` 改为按 key 聚合两侧值集合（`valuesA` / `valuesB` 或保留向后兼容的 `valueA`/`valueB` 并在冲突判定中比较两侧 `normalizedValue` 集合是否存在差异——两侧仅交集相同但有额外不同取值时也判 `conflict: true`）；
  3. `detectFactConflicts(results, intents, context, options)` 默认**仅执行原 4 类导览冲突**（`options.includeExtended === true` 时才扫描扩充 6 类），确保导览问答零误报；题库编辑页 `compareMaterialFacts()` 继续扫描全部 10 类；
  4. 修正 `extractNumericFacts()`：排除 `宽|寬|直径|直徑|长|長|厚` 后紧跟的数值，按数值前邻近语境（如局部窗口 12 字内是否含 `太子佛`/`莲花瓣`/`佛体`/`总高`/`通高`）为**每个数值单独**确定 `refinement`，并将 `88米` 与 `88m` 统一归一化到数值字符串（如 `String(Number(rawNum))`），避免 `88` vs `88.0` 或单位写法差异误报；
  5. 补齐 `test-fact-compare.mjs` 断言：① `compareMaterialFacts` 对 `ticket`/`open_time`/`performance_time`/`opening_status` 全部检出 `conflict: true`；② 同侧多值 `[88米, 79米]` vs `[88米]` 在 `comparison` 与 `conflicts` 中一致标为冲突；③ 真实导览检索调用 `detectConflictingFacts` 查「灵山大佛有多高？」「灵山梵宫圣坛能坐多少人？」均不误报 `height` 冲突，同时 6 处已知双来源冲突仍 6/6 检出。
- **建议提交**：`fix(training): T-112 修复factCompare四类兼容与导览冲突误报`

### Fix-2（P1 · `permissions.mjs`）：恢复角色禁用与改权即时生效
- **涉及文件**：
  - `server/src/domains/training/permissions.mjs`（第 `36-64` 行）
  - `server/scripts/test-training-auth.mjs`（补充禁用角色与改权生效断言）
- **已复现问题**：`hasTrainingPermission()` 先命中硬编码 `ROLE_TRAINING_KEYS[role]` 直接返回，绕过了 `system_roles` 表。管理员将 `instructor` 设为 `enabled = 0` 或清空 `trainee` 权限后，`hasRolePermission()` 已返回 `false`，但 `hasTrainingPermission()` 仍返回 `true`。
- **具体修复要求**：
  1. `hasTrainingPermission(role, permissionKey)` 直接复用 `hasRolePermission(role, required)`（`admin` `["*"]`、`instructor` `["/admin/training","/training"]`、`trainee` `["/training"]` 通过前缀规则已精确覆盖 6 个实训权限键且强制校验 `enabled = 1`）；
  2. 在 `test-training-auth.mjs` 补充测试：禁用 `instructor` 后 `hasTrainingPermission("instructor", "/training/bank") === false` 且调用 `/api/admin/training/materials` 返回 `403`；清空 `trainee` 权限后 `hasTrainingPermission("trainee", "/training/practice") === false`（测试结束前恢复角色状态）。
- **建议提交**：`fix(training): T-112 实训权限校验统一复用system_roles即时生效`

### Fix-3（P1 · `simImportService.mjs`）：修复重复导入证据翻倍与性能/日期细节
- **涉及文件**：
  - `server/src/domains/training/services/simImportService.mjs`（第 `145-151`、`315-352`、`803-815` 行）
  - `server/scripts/test-training-db.mjs`（或独立导入幂等断言）
- **已复现问题**：`training_card_evidence` 无 `UNIQUE` 约束，重复运行 `importSimDataset()` 两次导致证据行从 92 翻倍到 184；循环内对每个账号重复 `hashPassword()`；`parseBeijingMs("2026-07-06")` 返回 `NaN`。
- **具体修复要求**：
  1. 导入 `bank_evidence.csv` 前按 `(card_id, material_code, chunk_id)` 检查是否存在（或按已导入的 `card_id` 集合先清理再批量插入），确保重复导入 `training_card_evidence` 行数严格不变；
  2. 把 `hashPassword(SIM_IMPORT_PASSWORD)` 提到循环外计算一次复用；
  3. `parseBeijingMs(value)` 对纯日期 `^\d{4}-\d{2}-\d{2}$` 补 `T00:00:00+08:00`；
  4. 用内存库 `importSimDataset({ datasetDir, limitParticipants: 5 })` 跑两轮，断言 `training_card_evidence` 两轮行数相等。
- **建议提交**：`fix(training): T-112 修复模拟数据重复导入证据翻倍与密码哈希复用`

### Fix-4（P1 · `materialSearchService.mjs`）：收紧缺省 `materialCodes` 边界，禁止泄露未登记文档
- **涉及文件**：
  - `server/src/domains/training/services/materialSearchService.mjs`（第 `36-73` 行）
  - `server/scripts/test-training-search.mjs`（同步更新断言）
- **已复现问题**：`searchWithinMaterials({ query: "灵山大佛", limit: 10 })` 未传或传 `[]` 时把 `documentNames` 设为 `undefined`，导致返回未登记的 `doc_lingshan_guide_zh_tw`/`ko`（`materialCode: ""`）；传入 `["A", "Z"]` 静默忽略 `"Z"`。
- **具体修复要求**：
  1. `searchWithinMaterials()` 当 `materialCodes` 未传或为空数组时，取全部已启用的 `sources`；若 `sources.length === 0` 直接返回 `[]`（绝不传 `undefined` 放行全库）；
  2. 当显式传入 `materialCodes` 时，若有任一请求代号不在已启用 `sources` 中，抛出 `400 MATERIAL_NOT_REGISTERED`；
  3. 过滤 `documentNames` 始终由 `sources.flatMap((s) => [s.documentId, s.source_name])` 生成，返回项必须全部属于已登记资料且 `materialCode` 非空；
  4. 在 `test-training-search.mjs` 中：原“不过滤与 `hybridSearchAsync` 一致”直接比对 `hybridSearchAsync(q)` 与不带过滤条件的行为；新增断言验证 `searchWithinMaterials({ query: "灵山大佛", limit: 10 })` 不返回 `zh_tw`/`ko` 且 `materialCode` 均属于 `["A","B"]`，以及 `materialCodes: ["A", "Z"]` 抛 `MATERIAL_NOT_REGISTERED`。
- **建议提交**：`fix(training): T-112 收紧资料内检索缺省范围防止泄露未登记文档`

### Fix-5（P1 · `materialService.mjs`）：补文档归属校验、事务包裹与章节回链辅助
- **涉及文件**：
  - `server/src/domains/training/services/materialService.mjs`（第 `174-252` 行，新增导出 `resolveEvidenceChunk`）
  - `server/scripts/test-training-materials.mjs`（补充文档归属不匹配断言）
- **已核实事实**：`simulation/question_bank/lingshan_consult_bank.v1.0.0.json` 的 46 条证据中，来源乙 23/23 有效，**来源甲 23 条全部失效（14 条缺失 + 9 条漂移到错误章节）**。`validateBankEvidence()` 目前未检查 `chunk.documentId` 是否匹配 `evidence.material_code` 登记的文档，且循环 `UPDATE` 未包事务。
- **具体修复要求**：
  1. `loadActiveChunkIndex()` 与 `validateBankEvidence()` 读取 `training_material_sources`（`code → document_id`），若某条证据的 `material_code` 已登记且命中的 `chunk.documentId !== expectedDocumentId`，标记 `is_valid = 0` 并记 `reason: "document_mismatch"`；
  2. 将 `validateBankEvidence()` 中的全部 `UPDATE` 包进单个 `db.transaction(...)`；
  3. 新增只读导出函数 `resolveEvidenceChunk({ materialCode, chunkId, sectionTitle })`：先按 `rawChunkId` 查找并核对 `documentId`；若缺失（或 T-201 显式启用回链）且提供了 `sectionTitle`，则在对应 `documentId` 的当前激活切片中按 `title` / `section_path` / `content` 匹配最佳章节首条切片并返回 `{ chunkId, versionedId, documentId, contentHash, matchedBy: "chunk_id" | "section_title" }`（**严禁写 `knowledge_*` 表**），供 T-201 导入 `lingshan_consult_bank.v1.0.0.json` 时回链来源甲 23 条证据；
  4. 在 `test-training-materials.mjs` 补充测试：来源甲证据错指来源乙切片时返回 `document_mismatch` 且 `is_valid = 0`；用来源甲旧 `chunk_id` + `sectionTitle: "灵山大佛 / 基本数据"` 调用 `resolveEvidenceChunk` 能准确命中 `doc_lingshan_guide` 的「灵山大佛」切片。
- **建议提交**：`fix(training): T-112 补齐证据文档归属校验与章节回链解析`

### Fix-6（P2 · `openapi.json`）：对齐 Phase 2 清单 T-217 / T-218 路径
- **涉及文件**：
  - `server/src/contracts/openapi.json`
  - `server/scripts/test-training-contracts.mjs`（补充断言检查 T-217/T-218 关键路径存在）
- **具体修复要求**：
  1. 将 `openapi.json` 中 `/api/admin/training/retrain-tasks` 替换为清单 T-217:818 规定的 5 条路径：
     - `GET` / `POST /api/admin/training/retrain`
     - `GET /api/admin/training/retrain/{id}`
     - `GET /api/admin/training/retrain/{id}/compare`
     - `POST /api/training/retrain/{id}/start`
  2. 将 `/api/admin/training/kpi` 展开为清单 T-218:843 规定的 4 条路径：
     - `GET /api/admin/training/kpi/overview`
     - `GET /api/admin/training/kpi/trend`
     - `GET /api/admin/training/kpi/compare`
     - `GET /api/admin/training/kpi/drill`
  3. 预留 T-313 票据换取路径 `POST /api/training/demo-ticket/redeem`（可选，方便 Phase 3 直接对齐）；
  4. 保持既有 64 条非实训路径字节级零改动，运行 `npm run test:training:contracts && npm run check` 退出码 `0`。
- **建议提交**：`fix(training): T-112 对齐OpenAPI复训与KPI子路径契约`

### Fix-7（P2 · `_art-smoke.vue` 与 `docs/art-component-verification.md`）：修复场景筛选与双向柱图说明
- **涉及文件**：
  - `web/src/views/admin/training/_art-smoke.vue`（第 `34-39`、`180-185`、`344` 行）
  - `docs/art-component-verification.md`（第 `20`、`34` 行）
- **具体修复要求**：
  1. `docs/art-component-verification.md` 已明确需更正：`ArtDualBarCompareChart` 源码第 112 行会强制将 `negativeData` 取负（`val > 0 ? -val : val`）画在 X 轴下方，仅适合正负双向发散对比（如增减差值/偏差）；首测与复训通过率等双正向并列对比在 Phase 3（T-308）改用 ECharts 分组柱图或 `web/src/components/training/` 业务组件实现；
  2. 修复 `_art-smoke.vue:344` 场景筛选（给 `SmokeCardRow` 补 `scenarioCode` 字段与 `params.scenario` 精确比对），并按 `ArtDualBarCompareChart` 真实语义调整样例数据（正负偏差值）避免误导后续页面；
  3. 运行 `pnpm type-check && npx eslint src/views/admin/training/_art-smoke.vue && npx stylelint src/views/admin/training/_art-smoke.vue && pnpm build` 退出码 `0`。
- **建议提交**：`fix(training): T-112 修正Art冒烟页场景筛选与双向柱图契约记录`

### Fix-8（P2 · `routes.mjs`）：`readJson` 纳入统一错误捕获
- **涉及文件**：
  - `server/src/domains/training/routes.mjs`（第 `40-55` 行）
- **具体修复要求**：
  - 将 `POST /api/admin/training/materials` 中的 `const body = await readJson(req);` 移入 `try { ... } catch (error) { ... }` 内部，畸形 JSON 返回 `400 INVALID_JSON`（而非未捕获 500），为 Phase 2 大量 POST/PUT 路由树立统一错误处理范式。
- **建议提交**：可与 Fix-1/Fix-2 等按模块原子提交，或单独 `fix(training): T-112 统一实训路由请求体解析异常处理`。

---

## 四、T-112 完成后的全量复跑门禁（全部须退出码 0）

完成 Fix-1～Fix-8 后，执行以下完整验证再启动 T-201：

1. **服务端（`server/` 目录）**：
   - `npm run check`
   - `npm run test:db`
   - `npm run test:auth`
   - `npm run test:training:db`
   - `npm run test:training:auth`
   - `npm run test:training:materials`
   - `node scripts/test-training-search.mjs`
   - `npm run test:training:contracts`
   - `node scripts/test-fact-compare.mjs`
   - `npm run test:retrieval`
   - `npm run test:rag:goldens`
   - `npm run eval:retrieval:full`（退出码 `0`，`failureCount: 0`）
   - `SQLITE_PATH=":memory:" node scripts/eval-chat-accuracy.mjs`（实测 `passed >= 46`、`accuracy >= 0.92`，不低于基线）
   - `npm run test:voice && npm run test:digital-human && npm run test:routes`
2. **Web 端（`web/` 目录）**：
   - `pnpm type-check`
   - `pnpm test`（86/86 通过）
   - `npx eslint src/views/admin/training/_art-smoke.vue`
   - `npx stylelint src/views/admin/training/_art-smoke.vue`
   - `pnpm build`
3. **工作区洁净度**：
   - `git status --short` 为空，确认未污染 `server/data/scenic.sqlite`、未触碰禁触路径。

---

## 五、Phase 2（T-201～T-218）执行路线与关键衔接提示

T-112 全部提交并机检通过后，严格按 `docs/实训考核开发任务清单.md` 第 2 节编号顺序连续施工，**每步完成机检并做 1 次原子提交**，不要跳步：

1. **T-201（题库导入导出）**：
   - 导入 `simulation/question_bank/lingshan_consult_bank.v1.0.0.json`（只读，严禁修改该文件）时，使用 Fix-5 新增的 `resolveEvidenceChunk()` 对来源甲 23 条证据按 `material_code + section` 标题回链到当前激活 `knowledge_chunks` 的真实 `chunk_id` 与 `snapshot_chunk_hash`，导入后调用 `validateBankEvidence()` 须 46/46 全部有效；
   - 导出 `exportBankJson()` 支持往返无损导入导出（注意保留原始结构字段名，对照题库 JSON 实际键名如 `id`、`type`、`doc`、`chunk_id` 等）。
2. **T-202～T-203（题库发布快照与题卡 CRUD / 事实并排比较）**：
   - 列表接口严格返回 `{ records, total, current, size }` 对齐 `useTable`；
   - `GET /api/admin/training/facts/compare` 复用修复后的 `searchWithinMaterials()` + `compareMaterialFacts()`。
3. **T-204～T-207（脚本编译、场次快照、9 态状态机、事件入库）**：
   - `toTraineeSafeScript()` 必须采用**白名单挑字段**，绝不向学员端泄露 `expected`、`evidence`、`criticalErrorCodes`、`instructorNote`；
   - 交卷封存哈希直接复用 `server/src/domains/training/services/eventSeal.mjs` 的 `computeSealHash()`，确保与模拟导入答卷完全一致；
   - 行为事件类型严格校对 `contracts/event-types.mjs`（27 类单一真源）；NDJSON 镜像日志在 `:memory:` 测试模式下写临时目录或可配置关闭，严禁污染仓库目录。
4. **T-208（SSE 与公共写入抽离）**：
   - 这是整个项目**最后一次**允许修改 `server/src/app.mjs`（仅替换 `streamChat()` 第 1189–1204 行调用 `server/src/http/sse.mjs`），务必核对 `git diff server/src/app.mjs` 极简且零行为变化；确保 `req.on("close")` 与 15s 心跳 `clearInterval` 成对清理。
5. **T-209～T-210（录音与台词预合成）**：
   - 只读复用 `voice.mjs`，严禁修改 `voice.mjs`；路径拼接严防目录穿越；离线模式不阻断。
6. **T-211～T-215（纯函数评分引擎与模拟集回归）**：
   - 严格遵守纯函数边界（零 DB / 零 IO），先事件型 6 规则（T-212a）再文本/复合 8 规则（T-212b），再汇总 `evaluateSheet()` 与方案管理（T-213），再 REST 与试算（T-214），最后跑 `eval:training:scoring` 对齐 `simulation/out/topic/scores_machine.csv` 逐项一致率 `>= 95%` 且确定性差异 `0`（T-215，严禁修改模拟数据集真值）。
7. **T-216～T-218（复核签发、复训、5 项 KPI）**：
   - 复核双盲隔离、改分必填理由（`422`）、签发只读（`409`）与 `admin_audit_logs` 审计；
   - 复训路由严格与 Fix-6 对齐后的 `openapi.json` 一致；
   - T-218 在 480 人档临时库核对 5 项 KPI 与 `simulation/out/topic/summary_report.json` 绝对误差均 `<= 1%`、聚合耗时 `< 300ms`，测完删除临时库。
8. **【Phase 2 阶段停点】**：
   - 完成 **T-218** 后**立即停下来**，汇总 T-112 + T-201～T-218 全部提交号、机检输出、`eval:training:scoring` 逐项一致率与 KPI 对齐误差，交由 GLM-5.4 复核放行后再启动 Phase 3。

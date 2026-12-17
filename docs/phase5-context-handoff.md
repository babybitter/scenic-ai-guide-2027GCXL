# 第五阶段开发交接 · 从 T-501 开始

2026-12-17 立项，12-18 整理交接 · 代码基点 `a80f1db` · [本阶段方案](phase5-development-plan.md) · [任务清单](实训考核开发任务清单.md#phase-5) · [云端资料和联调台账](phase5-cloud-integration.md)

> **2026-12-18 第五阶段开发与验收已完成。** SC-05 端到端选证失配已修复并 10/10 通过；两分钟默认题库 `v1.1.0`（保留旧版 `v1.0.0`）、真实播报结束驱动倒计时、凭证安全隔离、DeepSeek / 讯飞 TTS / 讯飞 ASR / **工创赛云端数字人（`8f352acd` / `Sophia 201350001`）与本地 Live2D 双模式自由切换**、双系统角色导航及全系统口语化文案均已落地并通过离线回归与真实浏览器验证。详见 [第五阶段验收报告](phase5-acceptance-report.md) 与 [云端配置与实测台账](phase5-digital-human-setup.md)。

## 1. 从哪里开始

| 位置 | 已核实情况 |
| --- | --- |
| 本机仓库 | `E:\季祥-工创赛-项目改造\项目源代码`。父目录不含 Git，同级 `本地部署-20261217-230224` 是独立部署副本，更新源码不会自动更新该副本 |
| 目标分支 | [feat/training-domain](https://github.com/babybitter/scenic-ai-guide-2027GCXL/tree/feat/training-domain) 本地与远端核对时均为 `a80f1db1c184ece29f4546e658408eab54deaf4f`。初始工作区干净 |
| 对照分支 | [main](https://github.com/babybitter/scenic-ai-guide-2027GCXL/tree/main) 已抓取为 `origin/main`，基点 `6c0035e946a74973142c55d9ea86f5aac15d92b3`。本地 `master@e253c78` 是改造前快照，不能代替远端 main |
| 历史关系 | 仓库非浅克隆，实训分支根为 `e253c78`，main 根为 `9ca3884`，`git merge-base` 无共同祖先。以两端文件树和行为比对，避免强行合并历史或整目录覆盖 |
| 现有环境 | 本机 Node.js v25.8.0、PowerShell 7，`server/node_modules`、`web/node_modules` 和两档模拟输出已存在。未发现 `desktop/node_modules`。默认 API 端口 5178、开发 Web 端口 3006，独立测试使用回环随机端口 |

接手时在仓库根目录执行以下只读核对。若远端已更新，另记新的提交号和新增差异，保留本交接的原始对照。

```powershell
git status --short --branch
git log -5 --oneline --decorate
git rev-parse HEAD origin/main
git diff --ignore-space-at-eol --stat origin/main HEAD -- server/src web/src/router web/src/views
git diff --name-only a80f1db -- server web desktop visitor-app simulation
git ls-files --others --exclude-standard
git check-ignore -v server/.env web/.env.local
```

<a id="history"></a>

## 2. 前四阶段实际交付与遗留

| 阶段 | 已交付和追溯入口 | 第五阶段要保住的行为 |
| --- | --- | --- |
| 一　底座和资料 | [T-112 复核](phase1-review-handoff.md)、[设计基线](dev-baseline.md)。实训路由、角色、19 张表、事件契约、资料回链、冲突比对、模拟导入与组件验证 | 角色禁用和改权生效，资料检索限授权范围，知识库切片变化后按文档和章节校验 |
| 二　服务端闭环 | [T-213 复核](phase2-review-handoff.md)，验收修复至 `2342830`。版本题库、九态答卷、语音与事件、确定性规则、独立评分、签发、复训和统计 | 首答唯一、封存防改、评分改动须写原因与备注、双评必须不同人、签发只读 |
| 三　前端与多端 | [原审查](phase3-review-report.md)、[T-315 复核](phase3-review-handoff.md#acceptance)，放行记录 `448bf38`。教员、学员、监考、回放、结果和演示票据，补充分类器及播报时序修复 | 普通教员能独立操作，学员看不到未签发结业成绩。合成麦克风、驱动单测与真实设备分别取证 |
| 四　联调与验证 | [原交接](phase4-context-handoff.md)。T-401 `7797c8c`、402 `1edb0ea`、403 `6aaa266`、404 `72ae89b`、405 `bd9f2cd`、406 `c35bb38`、407 `305d9f7`、408 `4bade69`、409 `f5a5892`、410 `86110d4`，另有 `318bd02` 格式修正 | 已有三类核心题流程、导览回归、压测、恢复、校准、安全、演示重置和脱敏导出。真人预试验未由脚本代替 |
| 四阶段后续修复 | `a80f1db` 调整建场和大厅、答题布局、评分版本、选证事件、结业卷推送、演示与导出 | 建场冻结方案 ID 和版本，后续评分沿用绑定版本。客户端不能自报选证正确。已签发样例与待开始的现场卷分开 |

### 历史测量只供对照

- [导览回归](dev-baseline.md) T-402 的 `eval:retrieval:full` 标题前三命中率为 1.0。`eval:chat` 为 46/50，退出码 1，既有失败 `qa_002/007/038/039`。本轮 `test:chat` 的 28 个用例是另一套测试。
- [评分校准](training-calibration-report.md) 独立标准卷 20 份共 200/200 子项一致。原 219 份模拟机评对照 1863/1971，94.52%，低于 95% 原线，保留原退出状态与[历史裁定](dev-decisions.md)。真实服务端分类器在同一模拟集对机器为 92.74%、对模拟真值为 96.91%，确定性差异为 0。A 卷 37/37 独立记录。均不能作为真人培训成效。
- [性能](training-perf-report.md) 50 连接实时推送 P95 约 195 ms，单卷评分 P95 约 0.38 ms。[大档](training-large-scale-report.md) 24,000 名模拟参与者、441,601 卷、5,118,811 事件，常用分组与下钻在 2 秒内，全档总览约 8.30 秒、全档分组约 9.87 秒。演示优先选场次，避免承诺整库两秒。
- [异常恢复](training-resilience-report.md) 验过 HTTP、事件重发、重入和驱动器降级，不能证明实际 Vue 舞台或当前云端授权有效。[多端记录](training-multiplatform-check.md) 中 Electron 43 图形窗口与真实麦克风仍需实测。每组 30 人的真人预试验另由团队组织。

<a id="baseline"></a>

## 3. 本轮离线抽测与第一处待修项

在 `a80f1db` 使用内存 SQLite、独立临时音频与上传目录、关闭事件文件镜像、供应商模拟模式，未加载真实联调配置。临时目录已清理。以下是本轮命令的实际结果，未列出的全量测试、构建、真实设备与云端验收尚未执行。

| 目录及命令 | 结果 | 覆盖范围 |
| --- | --- | --- |
| `server` · `npm run test:training:contracts` | 10/10，退出 0 | 契约、样例、事件枚举 |
| `server` · `npm run test:training:session`、`npm run test:training:statemachine` | 5/5、11/11，均退出 0 | 建场、本人答卷、状态流转与延时 |
| `server` · `npm run test:training:e2e` | **退出 1**，前 6 组通过，第 7 组中止 | SC-05 正例实得 9 分，断言期望 10 分。第 8–10 组未在原脚本此次运行中执行 |
| `server` · `npm run test:training:security` | 6/6，退出 0 | 实训授权、录音、封存、成绩与票据 |
| `server` · `npm run test:digital-human`、`npm run test:voice`、`npm run test:chat` | 均退出 0，聊天 28/28 | 既有数字人、语音及问答测试，无真实云端连通结论 |
| `web` · `pnpm run test:training` | 16/16，退出 0 | 采集、回放、脚本控制器、弱网恢复 |

**定位证据。** `server/scripts/test-training-e2e.mjs` 第 674 行向 `EVID_SELECT` 写死 `chunk_guide_13_035` 并附 `correct:true`，第 686 行要求 10 分。当前导入后，SC-05 冻结到的两条证据为 `chunk_guide_08_030` 和 `chunk_spot_LS-013`。`eventService.mjs` 在入库前剔除客户端正确性声明，R10 核对冻结清单后仅 V2 失败。此卷仍满足整卷达标条件。

**对照与修复边界。** 仅在内存中改用当次冻结的来源甲切片和来源标记，保留全部评分与断言，10 组均通过，退出 0。此对照没有写回测试文件，原命令仍需修复。接手时让测试按来源选取经核验的有效证据，增加伪报正确的反例。不要把另一个切片 ID 写死、放宽 10 分断言、让评分器信任客户端或改旧题库。第 694 行还以机评帧作为学员流结束条件，结业卷当前只向教员场次流推送机评，需改用可见的交卷事件并检查无泄分。

<a id="transfer-check"></a>

### 附加核验 · 转交统计遗漏了哪份答卷

12 月 18 日在上述内存对照流程的第 10 组，额外读取同一场次的 `GET /api/admin/training/kpi/overview` 和 `GET /api/admin/training/kpi/drill`。后者传 `metric=correctTransfer`，分别查询 `passed=true` 和 `passed=false`。以下两场均已签发，只有第二份答卷的转交行为不同。

| 题目 | 总览 | 正确明细 | 未正确明细 | 应有结果 |
| --- | --- | --- | --- | --- |
| IG-02，第二份应转未转 | 2 份应转、1 份正确、1 份漏转，50% | 1 份 | **0 份** | 应列出漏转的 1 份 |
| IG-05，第二份转错对象 | 2 份应转、1 份正确、1 份错转，50% | 1 份 | 1 份 | 与总览一致 |

原脚本检查了转交总览和整卷达标明细，未覆盖上述按转交指标查看的明细。故 10 组对照通过仍有这处遗漏。[T-504](实训考核开发任务清单.md#t-504) 应保留 1/2 的总览口径，断言相同已签发样本范围内，两侧明细互斥、合并后恰好覆盖应转答卷。另测不必要转交不进入应转分母。

<a id="code"></a>

## 4. 代码、数据库与调用关系

### 两个分支可直接复用的部分

`git diff --ignore-space-at-eol origin/main HEAD` 在本次文档编辑前统计为 217 个差异文件。导览、原管理、帮助的路由模块和导览、知识库、数字人配置、运营、会话、系统页面已存在于实训分支。对照两个 `server/src/contracts/openapi.json` 的 `paths`，main 的 64 条路径定义逐项一致，实训分支另有 60 条实训路径，共 124 条。这个数字只统计契约文件，不能代替运行时路由清单。

`server/src/services/{chat,llm,voice,digitalHumanWeb}.mjs` 在两端一致。实训分支在 `app.mjs` 接实训分发与角色，抽出 `http/sse.mjs`，扩展 `database.mjs`、`auth.mjs`、`roleAdmin.mjs`，调整 `knowledgeBuild.mjs`、`retrieval.mjs`、`retrieval/fusion.mjs` 并新增 `factCompare.mjs`。Web 数字人组件增加播报事件与情绪支持。不可直接用 main 覆盖这些模块。main 另有根 README 和三个工作流，桌面打包与移动端也有差异，需按功能核对，尤其不能直接恢复旧的密钥注入流程。

| 流程 | 前端入口与服务端调用 | 数据与边界 |
| --- | --- | --- |
| 登录、菜单和切换 | `web/src/api/auth.ts` → `/api/auth/login`、`/api/auth/me` → `MenuProcessor` → 路由注册、`store/modules/menu.ts` 与 `art-sidebar-menu`。`HOME_PAGE_PATH` 为空时依赖第一项可见菜单 | `admin_users`、`system_roles`、`admin_audit_logs`。实训二次校验见 `domains/training/permissions.mjs`。`/training` 的前缀授权不自动开放管理操作 |
| 题库和建场 | `web/src/api/training.ts` → `/api/admin/training/*` → `routes.mjs` → `materialService`、`bankService`、`cardService`、`sessionService` | `training_material_sources`、`training_banks`、`training_cards`、`training_card_evidence`、`training_scoring_profiles` → `training_sessions`、`training_sheets`。要求已发布题库、活动知识索引和启用的学员。题卡快照、索引、时限和评分版本与场次绑定 |
| 学员接待 | `views/training/{lobby,sheet,result}` → `/api/training/sheets/{id}` 及动作 → `sheetActionService`、`scriptCompiler`、`materialSearchService`、`recordingService`、`eventService` | `training_turns/events/recordings/pending_items/transfers` 表组。客户端事件按 ID 去重，服务端序号排序。答卷与场次双通道推送，断线按游标补发。资料检索限题卡范围 |
| 评分、签发、复训 | `submit` → `eventSeal.mjs` → `scoring/scoreService.mjs` → `evaluateSheet` → `reviewService.mjs` → `retrainService.mjs`、`kpiService.mjs` | `training_scores` 分系统建议、独立评分、终评三层。`training_retrain_tasks` 关联原卷与重测。交卷后作答只读，签发后成绩只读，改评有理由与审计。模拟场次按 `created_by='sim-import'` 识别 |
| 游客、地图、运营 | `api/guide.ts`、`api/map-guide.ts`、`api/digital-human.ts`、`api/admin.ts` → `/api/chat/*`、`/api/voice/*`、`/api/map-guide/*`、`/api/routes/*`、`/api/feedback` 及管理接口 | `knowledge_documents/chunks/index_versions` 表组、`scenic_spots`、`digital_human_configs`、`visitor_sessions`、`messages`、`feedback`、`tourist_behavior`、`route_selections`。共用景区资料，不把演练结果写入真实游客会话 |

答卷正常路径为 `INIT → QUESTION → AWAIT_FIRST_ANSWER → 可选 FOLLOWUP → VERIFY → DRAFT_CONFIRMED → FINAL_REPLIED → SUBMITTED`，中止为 `ABORTED`。时限见[计时设计](phase5-development-plan.md#timing)，接口细节见[调用指南](training-api-guide.md)，评分依据见[规则说明](training-scoring-rules.md)。

### 实施前优先核对的差异

1. `web/src/router/modules/index.ts` 当前把导览和管理排在实训之前。`training.ts` 中教员 4 个可见子页、5 个隐藏入口，学员 1 个可见子页、2 个隐藏页。大厅为独立布局。登录页有教员从大厅重定向的特殊处理，调整首页时一并验证。
2. `CardEditor.vue` 新建、重置和缺省回填为 15 秒，首答控件最大 60 秒。`sessionService.toMsLimits`、新库 DDL、答题页准备提示仍有 15000 毫秒缺省值。`training-demo-reset.mjs` 直接读 v1.0.0。`simImportService.mjs` 的历史兼容值另行保留。
3. `SheetTimer.vue` 已有分秒格式，但剩余秒向下取整。`AvatarStage.vue` 仍按状态轮询或估计时长结束，`useScriptedAvatar.ts` 的测试通过不等于真实舞台已接通。挂载恢复只显式续播 `QUESTION`。监控台当前延长 30 秒只传 `extendMs`，首答另需 `extendFirstMs`。暂停和继续当前是通知与审计，不扣除停表时间。
4. `voice.mjs` 的模拟 WAV、浏览器听写、短期会话、桌面桥接与真实通道容易混淆。逐项按[联调台账](phase5-cloud-integration.md)核对，尤其注意长录音格式和真实口型。导览知识库变动须复查已发布题库的证据回链。
5. `views/training/result/index.vue` 使用 100/0 表示达标，把 C 维度标成“冲突处理”，与题库“需求澄清”不符。`kpiService.mjs` 的 `computeTransferStats` 会补入无记录的漏转，`metricDrillClause` 中未正确转交分支却要求存在转交记录。见[附加核验](#transfer-check)。

<a id="checks"></a>

## 5. 后续开发的回归清单

**隔离先于启动。** 在仓库根目录新开无云端凭证的 PowerShell 终端。以下是后续离线回归的命令，不代表本次已全量执行。命令逐条记录退出码。服务端加载应用前显式指定内存库，禁用正式事件目录，临时文件仅放本次专用目录。不要照旧记录清理正式库里的评测会话。

```powershell
$runDir = Join-Path ([IO.Path]::GetTempPath()) ("training-p5-" + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $runDir | Out-Null
$env:CONFIG_ENV_FILE = Join-Path $runDir 'offline-no-secrets.env'
$env:SQLITE_PATH = ':memory:'
$env:TRAINING_EVENT_LOG_DIR = 'off'
$env:TRAINING_AUDIO_DIR = Join-Path $runDir 'audio'
$env:TRAINING_TTS_CACHE_DIR = Join-Path $runDir 'tts'
$env:UPLOAD_DIR = Join-Path $runDir 'uploads'
$env:DEMO_MODE = 'true'
$env:LLM_PROVIDER = $env:ASR_PROVIDER = $env:TTS_PROVIDER = 'mock'
$env:RAG_REMOTE_ENABLED = 'false'
Push-Location server
try {
  $checks = @(
    'check', 'test:training:contracts', 'test:training:all', 'test:training:security',
    'eval:training:classifier', 'eval:training:acard', 'eval:training:scoring',
    'test:db', 'test:auth', 'test:routes', 'test:retrieval', 'test:rag:goldens',
    'test:rag:security', 'test:concurrency', 'test:demo-mode', 'test:chat',
    'test:voice', 'test:digital-human', 'test:analytics', 'test:service-quality',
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
  node scripts/calibrate-training-rules.mjs
  Write-Output "calibration exit=$LASTEXITCODE"
  node scripts/training-export-pilot.mjs --self-test
  Write-Output "pilot self-test exit=$LASTEXITCODE"
} finally { Pop-Location }
```

- `test:training:all` 遇错短路，仅覆盖当前 `package.json` 列出的脚本。失败后独立补跑遗漏项，修复后再跑完整入口。`test:routes` 只测路线规划。对照旧数据时保留模拟分母、原阈值与退出码，记录每项差异。
- Web 在同一隔离环境中进入 `web/`，逐条执行 `pnpm type-check`、`pnpm build`、`pnpm test`、`pnpm run test:training`、`pnpm quality:sensitive`。按本轮变更及新文件执行 `pnpm exec eslint` 与 `pnpm exec stylelint` 的适用范围。构建先于页面性能契约测试。Windows 历史构建问题见[基线 §5](dev-baseline.md)。不要把服务端云端变量传入构建进程。
- 在 `desktop/` 运行 `npm test`，覆盖主进程、环境、包校验和 `node:sqlite` 运行时。另按[多端记录](training-multiplatform-check.md)验证真实窗口、麦克风、回听和权限拒绝。游客端若有变化，按[移动端说明](../visitor-app/README.md)核对相关平台编译和实际交互。未装工具或无设备的项目单列。
- 压测 `npm run bench:training`、持久化演示和迁移比对使用独立临时文件。演示重置只指向新建专用路径或有脚本标记的演示库，依[演练手册](training-demo-runbook.md)执行两次。已发布题库和在途、封存、签发卷的前后比对在测试副本完成。大档只在改动导入、聚合或确有容量复验需要时复跑。进程、订阅、数据库关闭后核对归属，只清理本次临时文件及其旁文件。
- 联网测试使用独立服务端环境，不与上述离线命令混跑。按[四项服务证据表](phase5-cloud-integration.md#evidence)逐项核对，分别模拟外网故障与本机服务不可达。

<a id="delivery"></a>

## 6. 验收与回退

| 交付物 | 必须写清的内容 |
| --- | --- |
| 修改清单 | 基点、逐任务文件与变更、数据及接口兼容性、保留的原导览子菜单和角色权限、旧题库及新题库差异 |
| 测试结果 | 环境、命令、通过数、退出码、已知偏差、新增失败、未跑项目及原因。附五类身份、三类题卡、回放、复训、反馈、断线恢复、旧卷一致性与真实设备记录 |
| 真实接入 | DeepSeek、讯飞听写、合成、云端形象与口型分项结论，含实际来源、网络状态、脱敏证据、故障动作和恢复结果。未测、仅配置、已连接、已播报分别标记 |
| 操作与答辩 | 教员、学员、游客及运维简明步骤，快讲与可延时体验脚本，预置记录标识、演示库恢复办法、现场限制和匿名材料核对 |
| 仍需人工处理 | 供应商产品与额度、实机声画和麦克风、首次使用者体验、两位评分人的独立复核、团队真人预试验与现场许可。逐项注明影响、责任角色、下一步和是否阻断演示 |

出现异常先保留错误类别和脱敏复现步骤。云端故障切本机服务与字幕、键盘，防止重复播放和提交。发现新题库问题则停止用该版本创建新场次，旧场次继续按冻结快照运行。应用回退使用已验证版本和对应配置，先检查数据兼容性，禁止通过演示重置、删除事件、覆盖正式库或重算历史成绩回退。

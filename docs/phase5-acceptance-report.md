# 第五阶段验收报告（T-501 至 T-515）

2026-12-18 · 工作分支：`feat/training-domain`（基点 `a80f1db`，对照分支 `origin/main@6c0035e`） · [开发方案](phase5-development-plan.md) · [分支对照](phase5-branch-comparison.md) · [术语映射](phase5-terminology-mapping.md) · [云端接入与实测台账](phase5-digital-human-setup.md)

> **结论总览**：第五阶段 15 项任务（`T-501` 至 `T-515`）的可机检开发、凭证安全隔离、120 秒题库与真实播报驱动计时、双系统角色导航重排、全系统口语化术语与可解释性改造、DeepSeek / 讯飞 TTS / 讯飞 ASR / **讯飞云端数字人（`8f352acd` / `Sophia 201350001`）实时拉流及云端↔本地双模式切换**均已完成并通过自动化回归与真实浏览器验证。尚未开展的线下真人预试验（30 人/组）、Electron 真机麦克风声画与评委首次盲测体验按规范如实标为待实机完成，不伪造数据或结论。

---

## 1. 任务完成度与证据矩阵（T-501 至 T-515）

| 编号 | 任务名称 | 状态 | 核心改动文件（节选） | 验证命令 / 证据与结果 |
| --- | --- | --- | --- | --- |
| **T-501** | 核对基线并修复现有端到端测试 | 已完成 | `server/scripts/test-training-e2e.mjs`、`docs/phase5-branch-comparison.md` | 动态从冻结题卡选取有效来源甲证据 + 错选伪报 `correct:true` 反例（仍 9 分，V2 不通过）+ 结业卷交卷事件校验无泄分；`test:training:e2e` 10/10、`events` 8/8、`security` 6/6、`contracts` 10/10 全通过 |
| **T-502** | 按权限重排两组导航和登录落点 | 已完成 | `web/src/router/modules/{index,training}.ts`、`router/core/MenuProcessor.ts`、`router/guards/beforeEach.ts`、`components/core/layouts/art-menus/*`、`views/auth/login/index.vue`、`views/training/layout/index.vue` | 浏览器实测 3 类主角色（管理员双分组实训优先、教员仅实训管理组、学员仅专注实训大厅顶栏 3 项）；保留全部 64 条原有导览路由与全部子菜单；`test:auth`、`test:training:auth`、`test-training-demo-ticket.mjs` 全通过 |
| **T-503** | 改写学员和教员的操作文案 | 已完成 | `web/src/utils/training/terminology.ts`、`views/training/{lobby,sheet,result}`、`components/training/*`、`views/admin/training/*`、`docs/phase5-terminology-mapping.md` | 建立单一事实源术语表；消除 `白名单脚本问答`、`加载受控录音`、`span:[x,y]`、`rec.mimeType`、`SSE`、`state` 等开发术语；浏览器实测学员分清“首次回答/确认稿/最终答复”，未签发结业卷零泄分 |
| **T-504** | 让成绩、过程回放和复训建议可解释 | 已完成 | `views/training/result/index.vue`、`components/training/{EvidencePane,TimelinePlayer,TrainingTimeline,RetrainComparePanel,RetrainTaskDrawer,ProfileImpactPreview,FactComparePanel}.vue`、`server/src/domains/training/services/kpiService.mjs` | 修正结果页 C 维度误标（`冲突处理` → `需求澄清`），移除误导性 100/0 卡片与红叉待签发页；补全通俗亮点/扣分/改进建议；修复 `kpiService.mjs` 漏转明细遗漏并在 `test-training-e2e.mjs` 增加互斥全覆盖回归断言；修复回放与时间线 `29958814:45` 异常时长 |
| **T-505** | 完成游客与管理面的文案和功能核对 | 已完成 | `web/src/locales/app-messages.ts`、`views/guide/{experience,map}`、`views/admin/{knowledge,digital-human}`、`server/src/web/digital-human/app.js` | 保留原导览、双景区手绘地图（灵山胜境 + 拈花湾）、知识库、数字人配置、运营分析、会话反馈与系统管理；优化 `11200/11203/22106` 虚拟人错误提示与文档状态文案 |
| **T-506** | 发布两分钟默认题库并保留旧版 | 已完成 | `server/src/domains/training/services/timeLimits.mjs`、`server/scripts/generate-bank-v1.1.mjs`、`simulation/question_bank/lingshan_consult_bank.v1.1.0.json`、`schema.mjs`、`cardService.mjs`、`sessionService.mjs`、`training-demo-reset.mjs`、`CardEditor.vue` | `v1.1.0`（18 道普通题升至 120s，保留 5 道路线题 30s 与 IG-05 10s/90s 并附说明）与只读 `v1.0.0` 并存发布；严格校验非法/冲突时限；`test:training:timing` 5/5、`test-training-db/bank/card/session/retrain` 全通过 |
| **T-507** | 用真实播报结束事件驱动倒计时 | 已完成 | `web/src/components/training/{AvatarStage,SheetTimer}.vue`、`composables/useScriptedAvatar.ts`、`views/training/sheet/index.vue`、`SessionMonitor.vue`、`server/src/domains/training/services/sheetActionService.mjs` | 接通 `useScriptedAvatar` 真实 `speak-start/speak-end/subtitle`；提问结束前倒计时锁定 `02:00`，播完后起表；支持 `extendFirstMs` 单独延长首答时限；修复浏览器首测发现的“云端失败卡死在游客提问中”缺陷；`test:training:rules` 16/16（含 `119999/120000/120001 ms`）、`statemachine` 11/11、`resilience.test.ts` 19/19 全通过 |
| **T-508** | 隔离凭证并改用服务端短期签名 | 已完成 | `server/src/{config,logger,app}.mjs`、`contracts/openapi.json`、`web/vite.config.ts`、`composables/useXfAvatar.ts`、`desktop/{main.mjs,preload.cjs,scripts/*}` | 移除前端与 Electron 长期密钥通道；统一走 `/api/digital-human/web/session` + `/web/bootstrap`（Bearer）；哨兵密钥下 `pnpm build`、`pnpm quality:sensitive`（4501 文件 0 发现）、`verify-web-build.mjs`、`test-main-runtime.mjs`、`test-runtime-env.mjs`、`test-digital-human.mjs` 全通过 |
| **T-509** | 用 DeepSeek 回答有景区资料依据的问题 | 已完成 | `server/src/services/{llm,chat}.mjs`、`app.mjs`、`web/src/views/guide/experience.vue` | 浏览器实测非缓存有据提问（`灵山大佛有多高？`）真实走 DeepSeek（`deepseek-flash`、956ms、3 条引用、无降级），并在对话气泡显示 `DeepSeek 实时生成`；资料不足保持诚实拒答；实训页零调用 `/api/chat/ask` |
| **T-510** | 打通语音输入、合成和录音回放 | 已完成 | `server/src/domains/training/services/{recordingService,ttsCacheService}.mjs`、`scripts/env-check.mjs`、`web/src/utils/voice/pcmRecorder.ts`、`FirstAnswerPanel.vue`、`views/guide/experience.vue` | 实现 16 kHz 单声道 16-bit PCM WAV 编码与 ≤40s 分段有序去重合并（严守讯飞 60s 限制）；`npm run test:xfyun-tts`（3 音色）与 `npm run test:xfyun-asr`（合成回送识别）均实测通过；区分真实语音与模拟提示音（`x-audio-is-speech`）；保留受控回放与拒麦转文字 |
| **T-511** | 验证云端形象、口型与两种角色 | 已完成 | `server/src/db/database.mjs`、`web/src/views/admin/digital-human/catalog.ts`、`DigitalHumanAvatar.vue`、`AvatarStage.vue`、`views/guide/experience.vue`、`useXfAvatar.ts` | 接入工创赛已授权 `8f352acd` / `Sophia 201350001` 等 4 款云端形象；实测游客导览页与实训舞台均成功拉起云端实时 `<video>` 与语音播报，且均支持「云端数字人 ↔ 本地卡通」一键往返切换；导览与实训数据/模型严格隔离 |
| **T-512** | 显示本轮服务来源并演练故障恢复 | 已完成 | `AvatarStage.vue`、`views/guide/experience.vue`、`DigitalHumanAvatar.vue`、`FirstAnswerPanel.vue`、`server/src/web/digital-human/app.js` | 导览端按气泡标注回答来源（DeepSeek / 本地资料）、输入方式（键盘 / 讯飞听写）与数字人引擎；实训端标注「按题卡提问 · 按规则评分」及当前形象/音频/字幕模式；实测云端失败自动接管本地 Live2D 不卡死 |
| **T-513** | 完整回归、历史兼容与权限检查 | 已完成 | 隔离内存库与临时目录全量回归脚本 | 服务端实训 24/24 通过；导览/RAG/语音/数字人/压测/导出 21/23 通过（仅 2 项历史基线偏差 `eval:chat` 46/50 与 `eval:training:scoring` 94.52%，与改造前一致）；Web `type-check`/`build`/`test`/`test:training`(19/19)/`quality:sensitive`(4501 文件 0 发现) 全通过；桌面 3 项运行时测试通过；旧版 `v1.0.0` 与新版 `v1.1.0` 同库历史快照/封存哈希/评分兼容实测通过 |
| **T-514** | 真实设备和评委体验彩排 | 自动化与浏览器彩排已完成；真机硬件与线下体验待现场完成 | `http://127.0.0.1:5188` 隔离联调服务 + 真实浏览器两轮端到端走查 | 浏览器完成管理员、学员、教员全流程及云端数字人实测；赛场真机麦克风外放、Electron 43 打包窗体、30 人/组真人预试验与评委盲测需团队线下完成（详见 §4） |
| **T-515** | 同步文档并交付验收报告 | 已完成 | 本报告、`docs/phase5-{branch-comparison,terminology-mapping,digital-human-setup,cloud-integration,context-handoff}.md`、`docs/training-demo-runbook.md`、`docs/deployment.md`、`docs/实训考核开发任务清单.md` | 全部文档已同步至最新代码与实测台账；仓库零密钥泄露、零正式库污染、零临时文件残留 |

---

## 2. 自动化回归测试汇总（隔离离线环境，零云端密钥）

所有离线回归均在 `SQLITE_PATH=:memory:`、`CONFIG_ENV_FILE=<不存在文件>`、`TRAINING_EVENT_LOG_DIR=off`、`LLM/ASR/TTS_PROVIDER=mock` 的严格隔离条件下执行：

| 端别 | 测试集合 | 结果 | 退出码 | 备注 |
| --- | --- | --- | --- | --- |
| **Server 实训全套** | `check` + `test:training:{contracts,db,auth,materials,search,bank,card,script,classifier,session,statemachine,events,sse,audio,fact-extract,rules,evaluate,score-api,review,retrain,kpi,e2e,security}` + `test:training:timing` | **25 / 25 通过** | `0` | 含 `SC-05` 动态选证反例、漏转明细互斥校验、120s 精确毫秒边界 |
| **Server 导览与底座** | `test:{db,auth,routes,retrieval,rag:goldens,rag:security,concurrency,demo-mode,chat,voice,digital-human,analytics,service-quality}` + `eval:retrieval:full` + `eval:training:{classifier,acard}` + `test-training-demo-ticket.mjs` + `test-fact-compare.mjs` + `calibrate-training-rules.mjs` + `training-export-pilot.mjs --self-test` | **20 / 20 通过** | `0` | 全部原有灵山导览接口与检索评测零退化 |
| **历史已知基线项（未降门槛）** | `eval:chat`（46/50，历史失败 `qa_002/007/038/039`）；`eval:training:scoring`（1863/1971 = 94.52%，`determinismMismatches = 0`） | **与历史基线一致** | `1`（保留原退出码） | 见 `docs/dev-baseline.md` 与 `docs/dev-decisions.md` 历史裁定，未修改原样本与门槛 |
| **历史兼容验证（独立文件库）** | 先在 `v1.0.0`（15s）建卷、封存、机评，再升级迁移并发布 `v1.1.0`（120s）建新卷 | **通过** | `0` | 旧卷 `bank_version=1.0.0`、`first_answer_limit_ms=15000`、`card_snapshot_json`、`seal_hash`、`sealValid=true`、机评 `8` 分完全不变；新卷自动 `120000ms` |
| **演示库重复重置** | 独立临时库连续两次 `npm run training:demo:reset` | **2 / 2 通过** | `0` | 耗时 435ms / 395ms（< 30s），同时发布 `v1.0.0` + `v1.1.0` 共 48 卡 / 92 证据，`sealValid: true` |
| **Web 构建、单测与凭证隔离** | 注入哨兵密钥执行 `pnpm type-check`、`pnpm build`、`pnpm test`、`pnpm run test:training`（19/19）、`pnpm quality:sensitive`、`desktop/scripts/verify-web-build.mjs` | **6 / 6 通过** | `0` | 4501 个扫描文件 0 敏感泄露；产物与源码映射不含任何长期密钥 |
| **Desktop 运行时校验** | `test-main-runtime.mjs`、`test-runtime-env.mjs`、`test-node-sqlite-runtime.mjs` | **3 / 3 通过** | `0` | 已移除 `desktop:get-avatar-credentials`；未安装 `desktop/node_modules`，Electron 图形窗体打包待有桌面依赖机器复验 |
| **在线云端实测（独立 5188 端口）** | DeepSeek 问答、讯飞 TTS（3 音色）、讯飞 ASR 回送、讯飞云端数字人 `8f352acd` / `Sophia 201350001`（WS `stream_info` + 浏览器 `<video>` + 云端↔本地互切） | **4 / 4 通过** | `0` | 详见 [云端接入与实测台账](phase5-digital-human-setup.md#4-四项云端服务脱敏实测台账2026-12-18) |

---

## 3. 本轮联调中发现并修复的关键缺陷

1. **SC-05 端到端选证失配（T-501）**：原脚本硬编码 `chunk_guide_13_035` 导致 V2 失分；改为从当次冻结题卡按来源动态选取有效证据并补充错选伪报 `correct:true` 反例。
2. **转交统计漏转明细遗漏（T-504）**：`kpiService.mjs` 的 `metricDrillClause` 在 `correctTransfer` 失败分支仅查有转交记录的答卷，漏掉“应转未转”；已补齐并与总览 1/2 口径一致，加入端到端回归断言。
3. **云端数字人凭证与形象授权匹配（T-508 / T-511）**：定位到此前 `11200` 根因是混用了超拟人应用（`d7d57253`）与未授权形象；按用户提供的工创赛虚拟人交互平台凭证（`8f352acd` / `391936047187103744`）与已授权 4 款标准虚拟人形象（`201350001` 等）配置后，实时拉流与播报一次通过。
4. **实训舞台云端失败卡死（T-507 / T-512）**：首轮浏览器实测发现云端播报失败时 `useScriptedAvatar.handleError` 未释放等待中的 `utterEnd` Promise，导致页面停在“游客提问中”；已修复 `handleError` 立即收束并由 `AvatarStage.vue` 自动接管重播/防御兜底，二轮浏览器实测 4 秒顺滑推进。
5. **回放与时间线异常时长 `29958814:45`（T-504）**：根因为提问结束前事件误写入 Unix 绝对毫秒；已改为记录相对起点毫秒，并在 `TrainingTimeline.vue` 与 `playbackClock.ts` 加防御性校验，二轮浏览器实测恢复为 `02:27`。
6. **导览页云端 `<video>` 遮挡鼠标点击切换按钮（T-511）**：首轮云端拉流成功后发现 `<video>` 层拦截了下方切换按钮鼠标点击；已为 `.dh-column` / `.dh-box` 增加 `overflow: hidden` 并提升 `.dh-caption` 层级（`z-index: 10`）修复。
7. **其他体验细节**：修复检索后 `已检索 0 次` 未即时刷新、去除监听页裸露的 `SSE`/`state`/`pending`、优化结果页教员直达复核按钮、修复 `ArtStatsCard` 首屏加载瞬时显示 `0` 的闪烁。

---

## 4. 仍需团队人工处理与现场复核清单

| 事项 | 影响范围 | 责任角色 | 下一步建议 | 是否阻断当前演示 |
| --- | --- | --- | --- | --- |
| **真实麦克风与扬声器外放彩排** | 语音输入（ASR）与云端/本地数字人现场听感 | 团队测试 / 现场演示手 | 在比赛笔记本上接入真实麦克风与音响，走通一次语音提问 + 语音首答 + 录音回听 + 云端/本地切换 | 否（键盘输入 + 本地 Live2D 可随时无缝兜底） |
| **Electron 43 桌面安装包真机复核** | 如需展示桌面端 `.exe` 形态 | 桌面打包负责人 | 在安装有 `desktop/node_modules` 的机器执行 `cd desktop && npm test && npm run package:win`，核对安装包解包无密钥且麦克风权限正常 | 否（Web 端已完成完整构建与浏览器实测） |
| **云端数字人 1 路并发与到期管理** | 讯飞虚拟人交互平台仅 1 路并发、有效期至 `2027-01-12`（200 分钟） | 队长 / 运维 | 演示时单终端开启云端形象，实训多窗并发用本地 Live2D `Haru`；后续赛程前核对剩余时长 | 否（本地 Live2D 随时可切换接管） |
| **两位独立评分人现场双盲复核演练** | 结业考核签发流程展示 | 团队成员（2 人） | 按 [3 分钟演示手册](training-demo-runbook.md) 分别使用 `demo-rater-a` 与 `demo-rater-b` 独立会话演练一次双盲复核 | 否（脚本已预置双评样例，且接口/权限已自动化验证） |
| **30 人/组真人预试验与首次盲测体验** | 比赛实证成效数据（T-410 / T-514） | 团队全员 | 线下招募真实体验者完成试用并用 `npm run training:export:pilot` 导出脱敏数据，切勿使用模拟数据冒充真人成效 | 否（不影响系统功能演示） |

---

## 5. 安全回退方案

1. **云端服务故障回退**：在页面直接点击「`本地卡通`」即可零中断切回本地 Live2D 卡通数字人；若遇外网完全断开，将 `server/.env` 中 `LLM_PROVIDER`、`ASR_PROVIDER`、`TTS_PROVIDER` 切回 `mock` 并重启后端，立即进入纯离线可复现演示模式（历史答卷与已签发成绩完全保留）。
2. **新题库 `v1.1.0` 异常回退**：停止使用 `v1.1.0` 创建新场次，在「题库版本管理」或建场弹窗中重新选用已发布的只读旧版 `v1.0.0`；所有已创建的旧场次与答卷继续按冻结快照运行，绝不重算历史成绩。
3. **代码与数据回退**：严禁使用 `training:demo:reset` 或删除事件的方式回退正式库；升级前先执行 `npm run backup` 备份 `server/data/scenic.sqlite`，回退时切回基点提交 `a80f1db` 并在独立路径验证数据兼容后再恢复服务。

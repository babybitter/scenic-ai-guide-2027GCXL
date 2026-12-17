# 第五阶段双分支功能对照与整合审查（T-501）

2026-12-18 · 基线分支 `feat/training-domain@a80f1db` · 参考分支 `origin/main@6c0035e`

> 两个分支不存在共同 Git 祖先（`feat/training-domain` 根为 `e253c78`，`origin/main` 根为 `9ca3884`）。本阶段严格采用文件级差异分析、功能核对与选择性增量整合，**不使用 `--allow-unrelated-histories` 强行合并，不以 `main` 整目录覆盖**。

## 1. 分支与工作区基线

| 项目 | 核对结果 |
| --- | --- |
| 工作目录 | `E:\季祥-工创赛-项目改造\项目源代码` |
| 当前工作分支 | `feat/training-domain`（`a80f1db1c184ece29f4546e658408eab54deaf4f`，与 `origin/feat/training-domain` 一致） |
| 参考主干分支 | `origin/main`（`6c0035e946a74973142c55d9ea86f5aac15d92b3`） |
| 本地历史快照 | `master`（`e253c78 chore: 改造前基线`，不代表 `origin/main`） |
| 同级独立副本 | `E:\季祥-工创赛-项目改造\本地部署-20261217-230224`（保留不动，不覆盖、不删除） |
| 工作区未提交变更 | 文档规划与交接更新（`docs/*.md`、`desktop/README.md`），全部保留 |
| 云端环境配置目录 | `E:\季祥-工创赛-项目改造\工创赛-数字人env`（含 DeepSeek Key、讯飞鉴权文本与控制台截图，只读核对、严禁入库或打印明文） |

## 2. 目录与代码差异分析（`origin/main` vs `feat/training-domain`）

以 `git diff --ignore-space-at-eol --name-status origin/main HEAD` 核对，差异共涉及 6 大目录：

### 2.1 服务端（`server/`）

| 模块/文件 | 与 `origin/main` 的关系 | 结论与第五阶段处理 |
| --- | --- | --- |
| `server/src/contracts/openapi.json` | `main` 64 条路径 **100% 保留**；实训分支新增 60 条实训路径（共 124 条） | T-508 补录既有 `/api/digital-human/web/session` 与 `/bootstrap` 契约时保留原 64 条断言 |
| `server/src/app.mjs` | 保留全部导览/管理路由；实训分支仅在 `toAuthUser()` 补充 `instructor`/`trainee` 并在 `route()` 末尾挂载 `handleTrainingRoute` | 保持增量结构；仅在 T-508/T-509/T-510 必要处做脱敏、来源元数据与异常降级加固 |
| `server/src/db/database.mjs` | 保留原导览 DDL 与种子；增量追加 `instructor`/`trainee` 角色种子及 `TRAINING_DDL` 迁移 | 保持原导览表零破坏 |
| `server/src/services/{chat,llm,voice,digitalHumanWeb,prompts,guardrails}.mjs` | 与 `origin/main` 一致 | 第五阶段在 T-508~T-512 范围内做凭证隔离、DeepSeek 来源/降级、讯飞 ASR/TTS 与分段识别增强 |
| `server/src/services/{knowledgeBuild,retrieval,factCompare}.mjs`、`retrieval/fusion.mjs` | 实训分支已含 T-106 切片修复与 T-108/109 事实冲突抽取和文档过滤 | **不可被 `main` 覆盖**；继续保持 `eval:retrieval:full` top3=1.0 |
| `server/src/domains/training/**`、`server/src/http/sse.mjs` | 实训分支新增（19 张表、状态机、采集、确定性评分、双盲复核、复训、KPI） | 第五阶段持续演进与回归验证 |

### 2.2 Web 前端（`web/`）

| 模块/文件 | 与 `origin/main` 的关系 | 结论与第五阶段处理 |
| --- | --- | --- |
| 路由模块 `router/modules/{admin,guide,help,exception}.ts` | 与 `origin/main` 完全保留 | 原有 15 项导览与管理功能页面文件均完整存在，无需从 `main` 复制 |
| `router/modules/index.ts`、`training.ts` | 实训分支仅追加 `trainingAdminRoutes`、`trainingTraineeRoutes`，但排在导览之后 | T-502 重排为“实训教评系统”与“灵山胜境 AI 导览”双分组，并补齐实训大厅子菜单 |
| `views/guide/**`、`views/admin/{knowledge,digital-human,analytics,operation}/**`、`views/system/**` | 与 `origin/main` 一致，完整保留 | T-505 核对并优化文案、入口、状态来源显示，保留全部既有功能 |
| `components/digital-human/{DigitalHumanAvatar,Live2dAvatar,XfAvatar}.vue`、`useLive2dAvatar.ts`、`useXfAvatar.ts`、`Haru.model3.json` | 实训分支已增量补齐 `speak-start/speak-end/subtitle` 与 Haru 8 表情映射 | **不可被 `main` 覆盖**；T-507/T-508/T-511 接入真实舞台与短期签名 |
| `views/auth/login/index.vue`、`utils/http/index.ts` | 实训分支新增演示账号快捷填入与 `sessionStorage.training_demo_token` 短期票据支持 | T-502 保留双角色隔离并修正登录后默认落点 |

### 2.3 桌面端（`desktop/`）与移动端（`visitor-app/`）

| 模块 | 差异说明 | 处理策略 |
| --- | --- | --- |
| `desktop/main.mjs`、`package.json`、`electron-builder.yml` | 产品名由“数智游踪”更新为“云叙山河”；`main` 另有 Linux `rpm` 目标 | T-508 同步清理桌面桥接中的长期数字人凭证读取，保留现有兼容与打包校验 |
| `visitor-app/**` | 仅品牌名调整，其余与 `main` 一致 | 保持原有游客导览与受控 WebView 兼容，不扩大移动端实训改造 |

## 3. 既有导览功能完整性清单（对照 `origin/main`）

逐项核对以下原有导览与管理能力在 `feat/training-domain` 中的保留状态：

1. **AI 数字人导览**（`/guide/experience`）：页面与 `/api/chat/ask`、`/api/chat/stream` 完整保留。
2. **景区地图导览**（`/guide/map`）：双景区手绘地图、Leaflet/腾讯地图切换、路线规划与讲解完整保留。
3. **景区资料检索与知识问答**：`retrieval.mjs`、`chat.mjs`、`guardrails.mjs` 完整保留。
4. **知识库管理**（`/admin/knowledge/{documents,spots,faq,search-test}`）：4 个子菜单与页面完整保留。
5. **数字人配置**（`/admin/digital-human/config`）：形象/音色/引擎配置完整保留。
6. **运营分析与会话反馈**（`/admin/analytics/dashboard`、`/admin/operation/{conversations,feedback,service-quality}`）：完整保留。
7. **系统管理与帮助**（`/system/{user,role}`、`/help/docs`、`/change/log`）：完整保留。

## 4. 基线缺陷与第五阶段整改入口

1. **SC-05 端到端测试选证失配（已复现并修复）**：`server/scripts/test-training-e2e.mjs` 原硬编码旧切片 `chunk_guide_13_035` 并附 `correct: true`，导致 V2 失败（9 分 vs 10 分），且结业卷学员 SSE 流错误等待 `score` 帧。T-501 已改为从答卷冻结题卡快照按来源动态选取已核验有效证据，增加错选伪报 `correct: true` 反例断言（验证服务端剥离客户端正确性且 V2 不通过），并以 `SUBMIT` 事件及 403/无泄分断言确认结业卷完成。
2. **IG-02 漏转明细缺失（已定位）**：`server/src/domains/training/services/kpiService.mjs` 的 `metricDrillClause` 在 `correctTransfer` 未达成侧强制要求存在 `training_transfers` 行，漏掉了无转交记录的普通漏转答卷。安排在 T-504 修复并补测。
3. **首次回答时限与真实播报结束（已定位）**：`schema.mjs`、`sessionService.mjs`、`CardEditor.vue`、`sheet/index.vue` 仍存在 15 秒/60 秒上限旧值；`AvatarStage.vue` 仍使用状态轮询与估时等待，未接入 `useScriptedAvatar` 与真实 `speak-end`。安排在 T-506、T-507 完整改造。
4. **凭证隔离与云端接入（已定位）**：`web/vite.config.ts`、`useXfAvatar.ts`、`avatar-credentials.ts` 与桌面桥接仍保留编译期/桥接长期密钥路径。安排在 T-508 优先彻底隔离后再开展真实云端验证。

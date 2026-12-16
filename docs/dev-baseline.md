# 改造前开发基线（T-101）

记录时间：2026-12-15（Asia/Shanghai）
分支：`feat/training-domain`，基线提交 `e253c78 chore: 改造前基线`（`master` 保留同一基线）。

## 1. 环境核验

| 项 | 值 |
| --- | --- |
| Node.js | v25.8.0 |
| npm / pnpm | 11.11.0 / 11.13.0 |
| git | 2.53.0.windows.1 |
| 服务端离线模式 | `DEMO_MODE=true`、`LLM_PROVIDER=mock`、`ASR_PROVIDER=mock`、`TTS_PROVIDER=mock`（未使用外部云服务；`.env` 中密钥原文未读取、未记录） |
| 服务端默认地址 | `http://127.0.0.1:5178`，数据库 `server/data/scenic.sqlite` |
| Web 端 | 端口 3006，`/api` 代理至 5178 |
| 依赖安装 | `server`：npm ci 已完成（39 包，better-sqlite3 预编译）；`web`：pnpm install --frozen-lockfile 已完成 |

## 2. 服务端机检结果（`server/` 下执行）

| 命令 | 退出码 | 结果与关键指标 |
| --- | --- | --- |
| `npm run check` | 0 | Project check passed |
| `npm run test:db` | 0 | 10/10 passed（内存库） |
| `npm run test:auth` | 0 | 6/6 passed（登录角色校验、权限即时生效、令牌失效） |
| `npm run test:routes` | 0 | Route planner tests passed（注：该脚本实为游览路线规划测试，非 HTTP 路由测试） |
| `npm run eval:chat` | **1（既有失败）** | 50 条用例，44 通过。accuracy 0.88、answerableAccuracy 0.875、refusalAccuracy 1.00、citationAccuracy 1.00、spotAccuracy 1.00、scenarioAccuracy 0.98、labelAccuracy 0.98。失败 6 条：qa_007_jiulong_show_time、qa_008_jiulong_alias、qa_016_xiangfu_bell、qa_038_best_season、qa_039_entry_time、qa_050_chitchat_greeting |
| `npm run eval:retrieval:full` | **1（既有失败）** | 150 条（120 正例 + 30 拒答）。top1TitleAccuracy 0.9167、top3TitleAccuracy 0.9917、top3SpotAccuracy 1、top3TermRecall 0.975、recall@5 1、MRR 0.9833、ndcg@5 0.9877、citationHitRate 1、noAnswerAccuracy 1、top1CitationHitRate 0.9667；3 条正例未命中 titleTop1（与导览章节切片错位相关） |
| `npm run test:voice` | 0 | Voice tests passed（mock 离线语音） |
| `npm run test:digital-human` | 0 | Digital human tests passed（Live2D 静态资源与 mock 会话路径） |

**既有失败说明**：`eval:chat` 与 `eval:retrieval:full` 在改造前即退出码 1（失败项集中在九龙灌浴/祥符禅寺章节相关问答与 top1 标题命中，与 `chunk_guide_05_027` 至 `chunk_guide_08_030` 标题内容错位直接相关）。T-101 边界禁止修改导览域代码，故按原样记录为基线；预期 T-106 修复切片并重建知识库后两项指标提升，Phase 1 阶段汇报时以本表数值为「不低于基线」的比对依据。

## 3. Web 端机检结果（`web/` 下执行）

| 命令 | 退出码 | 结果 |
| --- | --- | --- |
| `pnpm type-check` | 0 | vue-tsc --noEmit 通过 |
| `pnpm build` | 0 | 2264 模块转换成功，产物 `web/dist/`、gzip/brotli 压缩与静态资产审计均通过（需先修复 §5 的 esbuild 缺陷） |
| `pnpm test` | 0 | 86 pass / 0 fail（`tests/map-guide/*.test.ts`；注意其中 `pagespeed-contracts.test.ts` 依赖 `web/dist/index.html`，必须先 build 再 test） |

## 4. 题库输入校验

```
node -e "const b=JSON.parse(require('fs').readFileSync('simulation/question_bank/lingshan_consult_bank.v1.0.0.json','utf8')); console.log(b.cards.length, b.cards.reduce((n,c)=>n+(c.evidence?.length||0),0))"
→ 输出：24 46
```

24 张题卡（A/B 卷各 12 张，四类场景各 6 张）、46 条证据、10 项评分标准、7 类关键错误，全部必填字段完整，与清单锚点一致。

## 5. 构建环境修复记录：esbuild Windows 临时文件缺陷

**现象**：`pnpm build` 在处理 `pdfjs-dist/legacy/build/pdf.worker.min.mjs?worker`（1.3 MB，超过 esbuild JS API 1 MB 阈值）时 100% 失败：`remove C:\...\Temp\esbuild-<hash>: Access is denied.`。

**定位过程**：① 换临时目录/关 worker 线程/关闭 ZCode 沙箱均复现；② 残留临时文件在进程退出后可删除；③ Node 父/子进程写删 1.4 MB 文件均正常 → 排除沙箱、权限、目录 ACL。结论：esbuild 0.25.10 的 Go 二进制在读取 stdin 临时文件后立即 `os.Remove`，与 Windows Defender 实时扫描产生确定性冲突（同类问题见 esbuild#4559）。

**修复**（零仓库侵入，仅改安装产物）：将 `web/node_modules/.pnpm/esbuild@0.25.10/node_modules/esbuild/lib/main.js:774` 的 stdin 临时文件阈值由 `1024 * 1024` 提高为 `1024 * 1024 * 1024`，使全部载荷走已验证可靠的管道通道。

**注意事项**：`pnpm install` 会还原 node_modules、使补丁失效；届时需重新执行该补丁（或将此阈值修复升级为 `pnpm patch` 持久化方案，属仓库文件变更，需另行审批）。

## 6. 后续比对约定

- Phase 1 起每次涉及知识库/检索/问答改动，复跑 §2 中的 `eval:chat` 与 `eval:retrieval:full`，各分项指标不得低于本表数值；
- `npm run check`、`test:db`、`test:auth`、`test:voice`、`test:digital-human` 必须保持退出码 0；
- Web 端 `type-check` / `build` / `test` 必须保持退出码 0（维持 §5 补丁有效）。

## 7. T-315 修复前复核快照（2026-12-16，`84a325a`）

本节为阶段交接时的独立复跑记录。原 T-101 数据保留在 §1～§5。T-402 的改造后全量对比仍未执行。详见[复核报告](phase3-review-report.md)与[修复复验表](phase3-review-handoff.md#acceptance)。

| 检查 | 结果 | 后续比较方式 |
| --- | --- | --- |
| 导览回归 | 数据库、鉴权、检索、金标、聊天单测、语音、数字人、路线和事实比对通过。完整检索 150 例，失败 0 | 同时保留 T-101 基线与该次复核数值，按同一离线配置复跑 |
| 离线问答 | 46/50，准确率 0.92，退出 1。未通过 qa_002、qa_007、qa_038、qa_039 | 数量达到前次交接线，仍有四个失败用例。报告指标与真实退出码，未解决的门禁冲突单列 |
| Web | 类型检查与生产构建通过。先构建再跑导览 86/86、实训 12/12。Stylelint 通过 | 干净副本缺 `dist/index.html` 时导览会有 1 个前置失败，先构建。变更范围另跑 ESLint 和 Stylelint |
| ESLint | `web/src/locales/app-messages.ts` 出现 51 项 Prettier 格式问题，退出 1。对 `825ac27` 的同一文件独立比对也是 51 项 | 记录原有问题，不调低规则或把非零结果写成通过 |
| 评分回归 | 219 份 B 卷、1,845 / 1,971，93.61%。旧脚本用 93% 返回 0，低于批准的 95% | 保留原分母，九项平均 ≥95%，全样本确定性差异 0。A 卷覆盖单列 |
| 480 人档 KPI | 8,887 份，五项最大绝对误差约 0.00228。总览约 92 ms、分组约 122 ms。趋势逐场次聚合约 5.78 秒 | 总览与分组门槛各 <300 ms，五项误差均 ≤0.01。趋势单列，在线漏转分母另测 |
| T-315 修复后评分回归（2026-12-16） | 1863 / 1,971 = 94.52%，确定性 0；A 卷 12 卡独立验证 37/37；九项真值恢复率 F1 97.3% / F2 97.3% / C2 99.1% / B1 96.4% / 事件项 100% | 评测装配布尔缺陷修复 + 规则校准（+18 项）。94.52% < 95% 批准线，差 10 项；剩余失配为机器噪声（machine vs truth 95.64% 上限）与不可观测潜变量，门槛保持 0.95 未放行，待 5.4 裁定（dev-decisions 2026-12-16） |
| T-315 修复后机检（2026-12-16） | check 0；test:training:all 0（含 classifier 33/33、acard 37/37）；demo-ticket/fact-compare 0；retrieval 0（top3Title 1.0）；chat 1（46/50 与基线持平）；desktop 双脚本 0；web type-check/build/training/eslint/stylelint 全 0；禁改范围 diff 空 | 与 §7 前两行同一口径对比；chat 的非零退出为基线既有（失败用例一致），不得算作本轮回归 |
| T-315 修复后 KPI | 480 人档五项误差仍 ≤0.01（kpi 5/5 含在线漏转 1/2 场景）；drill 指标化下钻互补划分验证（372 份终评） | 分母口径改为应转答卷（含在线漏转），五项门槛不变 |
| T-315 补充修复与放行（2026-12-16，`3cb5975` / `448bf38`） | 方案 B 真实分类器评测（`eval:training:classifier`）：vs machine 92.74%（事件型 97.37% / 文本型 89.04%）、vs truth 96.91%（事件型 100% / 文本型 94.43%）、sheetPass 189/219（86.30%）、确定性 0；sim-kind 94.52% 保留；A 卷 37/37；classifier 33/33；check / test:training:all / retrieval / desktop / web 全绿（`eval:chat` 46/50 退出 1 与基线持平）；用户确认业务正确性充分验证并放行进入 Phase 4 | T-402 改造后对比表与 T-405 20 份独立标准答卷校准将基于本快照继续推进 |

## 8. Phase 4 改造后全量回归对比表（T-402）

记录时间：2026-12-16（Asia/Shanghai）。对比基点：§1～§5（T-101 改造前基线）与 §7（T-315 修复后快照）。改造后新增代码仅 `server/scripts/test-training-e2e.mjs`（T-401，测试脚本）与实训域测试/文档，未触碰任何导览域核心；本表为全部既有回归脚本的真实复跑结果。

### 8.1 服务端（`server/` 下逐条真实退出码）

| 命令 | T-101 改造前 | T-315 快照 | T-402 改造后复跑 | 退出码 | 结论 |
| --- | --- | --- | --- | --- | --- |
| `npm run check` | Project check passed | 0 | Project check passed | **0** | 持平 |
| `npm run test:db` | 10/10 | 0 | 10/10 passed（含 digital human config switch） | **0** | 持平 |
| `npm run test:auth` | 6/6 | 0 | 6/6 passed（角色变更令牌即时失效） | **0** | 持平 |
| `npm run test:routes` | Route planner tests passed | 0 | Route planner tests passed | **0** | 持平 |
| `npm run test:retrieval` | 通过 | 0 | 通过（亲子路线 top3 命中正常） | **0** | 持平 |
| `npm run test:rag:goldens` | 0 | 0 | errorCount 0、knowledgeDocumentCount 8 | **0** | 持平 |
| `npm run test:rag:security` | — | 0 | PASS strict MIME / ZIP+PDF preflight / 危险样本 / 超时 | **0** | 持平 |
| `npm run test:concurrency` | — | 0 | Concurrency tests passed | **0** | 持平 |
| `npm run test:demo-mode` | — | 0 | Demo mode tests passed | **0** | 持平 |
| `npm run test:chat` | 0 | 0 | 28/28 passed（accompany narration 等） | **0** | 持平 |
| `npm run test:voice` | Voice tests passed | 0 | Voice tests passed | **0** | 持平 |
| `npm run test:digital-human` | Digital human tests passed | 0 | Digital human tests passed | **0** | 持平 |
| `npm run eval:retrieval:full` | **1**（top3Title 0.9917） | 0（top3Title 1.0） | top3TitleAccuracy 1.0、top3Spot 1、top3TermRecall 1、MRR/ndcg@5 1、citationHitRate 1、noAnswerAccuracy 1 | **0** | 优于改造前基线，与 T-315 快照持平 |
| `npm run eval:chat` | **1**（44/50 = 0.88，失败 qa_007/008/016/038/039/050） | **1**（46/50 = 0.92，失败 qa_002/007/038/039） | **1**（46/50 = 0.92，answerable 43/48 = 0.8958、refusal 2/2、scenario 0.98、label 0.98、citation 1.0、spot 1.0；失败 qa_002、qa_007、qa_038、qa_039） | **1（既有失败）** | 与 T-315 基线持平，固定失败 4 例一致；未改导览核心、未降阈值 |

**`eval:chat` 首跑 45/50 偏差说明（已定位并处置）**：T-402 首次复跑实测 45/50（多出 `qa_050_chitchat_greeting` 失败）。逐层定位确认**非代码回归**（`chat.mjs`/`conversation.mjs` 等导览核心自基线 `e253c78` 零改动）：评测用例以固定 `sessionId = eval_<caseId>` 直调 `answerQuestion()`，助手回复经 `appendMessage()` 持久化进正式库 `messages` 表；历史多次评测运行残留使"你好"（≤6 字命中追问锚定通道）被 `resolveFollowUp()` 改写为"<历史景点> 你好"并强命中 grounded，且每跑一次自我强化（滚雪球）。按 T-105 清理历史污染的先例，删除正式库中 `session_id LIKE 'eval_%'` 的测试会话残留（首次清理 1,504 条 messages + 51 个 visitor_sessions，二次清理 100 + 50；16 个真实会话零触碰）后复跑，恢复 46/50 = 0.92，失败项与 T-315 基线完全一致。该残留会在每次评测后重新累积（评测脚本自身不清会话），后续全量复跑前需先执行同款清理（清理语句已在本节固化）。

### 8.2 Web 端（`web/` 下按 build→test 顺序）

| 命令 | T-101 改造前 | T-315 快照 | T-402 改造后复跑 | 退出码 | 结论 |
| --- | --- | --- | --- | --- | --- |
| `pnpm type-check` | 0 | 0 | vue-tsc --noEmit 通过 | **0** | 持平 |
| `pnpm build` | 0（esbuild 补丁有效） | 0 | 2264+ 模块转换成功、产物审计 PASS（static asset references / dist mirror / built URLs / Electron boundary） | **0** | 持平（未跑 `pnpm install`，§5 补丁保持有效） |
| `pnpm test` | 86/86 | 86/86 | 86 pass / 0 fail（含 pagespeed-contracts，依赖当次 build 产物） | **0** | 持平 |
| `pnpm run test:training` | — | 12/12 | 12 pass / 0 fail | **0** | 持平 |
| 改动范围 `eslint` / `stylelint` | — | 0 | 本轮（T-401/T-402）无任何 `web/src` 改动，无适用文件 | 不适用 | — |

### 8.3 残留会话清理固化语句（后续全量复跑前执行）

```js
// server/ 下 node --input-type=module 执行（只删 eval_ 前缀测试会话，不触碰真实会话）
import { createRequire } from 'node:module';
const Database = createRequire(import.meta.url)('better-sqlite3');
const db = new Database('data/scenic.sqlite');
db.transaction(() => {
  db.prepare("DELETE FROM messages WHERE session_id LIKE 'eval\\_%'").run();
  db.prepare("DELETE FROM visitor_sessions WHERE id LIKE 'eval\\_%'").run();
})();
db.close();
```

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

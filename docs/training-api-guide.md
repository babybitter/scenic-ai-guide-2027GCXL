# 实训考核域接口调用指南

> 第五阶段接续时以现有字段和路径为基准。新时限、播报完成和恢复的验收口径见[首次回答计时方案](phase5-development-plan.md#timing)。答卷详情中的 `firstAnswerLimitMs`、`totalLimitMs`、`questionEndAt`、`tFirstMs` 与 `serverNowMs` 均以毫秒为单位。客户端用 `GET /api/training/time` 校时。

> 对应实现：`server/src/domains/training/routes.mjs`（实训域全部 `/api/training/*` 与 `/api/admin/training/*` 路由），契约 `server/src/contracts/openapi.json`（60 条实训路径），一致性由 `npm run test:training:contracts`（10/10）持续校验。
> 服务端默认监听 `http://127.0.0.1:5178`（离线 `DEMO_MODE=true`）；Web 端 `http://127.0.0.1:3006`，`/api` 由 Vite 代理转发。以下 `curl` 示例均以 `http://127.0.0.1:5178` 为基地址。
> 鉴权：除 `GET /api/training/health`、`GET /api/training/time`（登录前对时）与 `POST /api/training/demo-ticket/redeem`（一次性票据核销）外，全部端点要求 `Authorization: Bearer <token>`；未登录 401、越权 403。三类角色权限键：`/training/bank`、`/training/session`、`/training/score`、`/training/retrain`、`/training/report`（admin 全量，instructor 前五项 + 演示票据，trainee 仅 `/training/practice`）。

## 0. 登录与角色

```bash
curl -s -X POST http://127.0.0.1:5178/api/auth/login \
  -H "content-type: application/json" \
  -d '{"username":"ins-01","password":"Teach@12345","role":"instructor"}'
# → {"success":true,"data":{"token":"<JWT>","user":{...}}}
```

角色：`admin` / `instructor`（教员）/ `trainee`（学员）。后续示例把令牌存入变量：

```bash
TOKEN=$(curl -s -X POST http://127.0.0.1:5178/api/auth/login -H "content-type: application/json" \
  -d '{"username":"ins-01","password":"Teach@12345","role":"instructor"}' | sed -E 's/.*"token":"([^"]+)".*/\1/')
```

## 1. 资料来源与题库管理（教员/管理员）

| 步骤 | 接口 | 说明 |
| --- | --- | --- |
| 登记资料来源 | `GET/POST /api/admin/training/materials` | 来源甲/乙登记（`{code,title,documentId,remark}`），证据回链依赖文档归属 |
| 导入题库 | `POST /api/admin/training/banks/import` | body `{bank: <题库 JSON>}` → `{bankRowId}` |
| 校验 | `POST /api/admin/training/banks/{rowId}/validate` | 证据切片回链与过期校验 → `{evidence:{invalid:[]}}`，`invalid` 非空不得发布 |
| 发布 | `POST /api/admin/training/banks/{rowId}/publish` | 状态机 `draft → validated → published → archived` |
| 克隆/对比/归档 | `POST .../{rowId}/clone`、`GET /api/admin/training/banks/diff`、`POST .../{rowId}/archive` | 发布后题卡只读，改题须克隆新版本 |
| 题卡维护 | `GET/POST /api/admin/training/cards`、`PUT .../cards/{id}`、`POST .../cards/{id}/status` | 题库编写见 `docs/training-bank-authoring.md` |

```bash
curl -s -X POST http://127.0.0.1:5178/api/admin/training/banks/$ROW_ID/validate -H "authorization: Bearer $TOKEN"
```

## 2. 创建场次（结业测/练习/复训）

```bash
curl -s -X POST http://127.0.0.1:5178/api/admin/training/sessions \
  -H "authorization: Bearer $TOKEN" -H "content-type: application/json" \
  -d '{"title":"12 月结业测 A 卷","mode":"graduation","purpose":"post","groupLabel":"treatment",
       "bankRowId":1,"paper":"A","traineeIds":["tra-01","tra-02"],
       "settings":{"scoringProfileId":"default"}}'
# → 201 {"data":{"sessionId":12,"sheets":16,"cardsPerTrainee":8}}
```

- `mode`: `practice` / `graduation` / `retrain`；`purpose`: `pre` / `post` / `retest` / `practice`；`paper`: `A` / `B`；
- 不传 `cardIds` 时按卷别自动选"四类场景各 2 张"共 8 张；显式 `cardIds`（题卡数据库 ID）用于复训/定点演练，可精确到单卡；
- 建场前提：题库已发布、存在活动知识索引版本、学员账号存在。

## 3. 学员七步演练（答卷状态机）

学员查询自己的答卷：`GET /api/training/my-sheets?sessionId=12`（`{records:[{id,cardCode,state,firstAnswerLimitMs,totalLimitMs}]}`）。单份答卷九态状态机：`INIT → QUESTION → AWAIT_FIRST_ANSWER → (FOLLOWUP) → VERIFY → DRAFT_CONFIRMED → FINAL_REPLIED → SUBMITTED`（可 `ABORTED`）；交卷封存后只读（409 `SHEET_SEALED`）。

| 步骤 | 接口（`POST /api/training/sheets/{id}/…`） | 请求体 | 关键响应 |
| --- | --- | --- | --- |
| ① 开场 | `open` | `{}` | `{state:"QUESTION"}` |
| ② 问句播报结束 | `question-end` | `{}` | `{state:"AWAIT_FIRST_ANSWER",questionEndAt}`（服务端计时零点） |
| ③ 首答（唯一） | `first-answer` | `{text,modality?,asrConfidence?,clientTMs?}` | `{state:"VERIFY"|"FOLLOWUP",kind,overTime,tFirstMs,followUp}`——kind 由服务端分类器生成，追问按题卡条件自动分流 |
| ③′ 追问播报结束 | `followup-end` | `{}` | `{state:"VERIFY"}` |
| ④ 澄清/查证（可选） | `clarify` / `search` | `{question}` / `{query,limit?}` | 澄清走画像问答白名单（结业卷 3 次上限）；检索限题卡开放资料，`{results,retrievalCount}` |
| ⑤ 确认稿 | `draft-confirm`（`draft-revise` 回退） | `{text}` | `{state:"DRAFT_CONFIRMED"}` |
| ⑥ 登记待核 / 转交 | `pending` / `transfer` | `{item,reasonCode,slaHours}` / `{target,critical?}` | 与题卡 `expected.pending/transfer` 比对（原因代码不一致判 CE-05，对象错误判 CE-04） |
| ⑦ 最终答复 + 交卷 | `final-reply` → `submit` | `{text}` / `{}` | `submit` 单事务计算事件序列 SHA-256 封存哈希并触发自动机评 |

行为事件批量上报按 `eventId` 去重。下面的 `<selectedChunkId>` 换成学员在当前开放资料中实际选中的片段编号，`materialCode` 填实际来源。服务端过滤客户端自报的正确性，按冻结清单判断选证是否正确，见[联调记录](phase5-context-handoff.md#baseline)。

```bash
curl -s -X POST http://127.0.0.1:5178/api/training/sheets/301/events \
  -H "authorization: Bearer $TOKEN" -H "content-type: application/json" \
  -d '{"events":[{"eventId":"<uuid>","type":"EVID_SELECT","actor":"trainee","modality":"none",
       "target":"<selectedChunkId>","payload":{"materialCode":"A"},"clientT":{"tMs":5200},"clientSeq":7}]}'
# → {"data":{"inserted":1,"deduplicated":0,"firstSeq":7,"lastSeq":7,"sheetState":"VERIFY"}}
```

27 类事件枚举见 `server/src/domains/training/contracts/event-types.mjs`；`eventId` 为幂等键，断网重发同批 ID 服务端精准去重。时间线增量读取：`GET /api/training/sheets/{id}/timeline?afterSeq=<seq>` → `{sheet,events,turns,recordings,sealValid}`（封存后 `sealValid=true`，篡改事件后 `false`）。

## 4. SSE 实时订阅（学员答卷频道 + 教员会话频道）

```
GET /api/training/sheets/{id}/stream            # 学员端（本人答卷）
GET /api/admin/training/sessions/{id}/stream    # 教员端（会话聚合：state/score/review/control/key-event）
```

- 必须携带 `Authorization: Bearer`（原生 `EventSource` 无法带鉴权，前端统一使用 `web/src/utils/training/sseClient.ts` 的 `fetch + ReadableStream` 实现）；
- 断线重连携带 `Last-Event-ID`（或 `?afterSeq=`）从环形缓冲（最近 200 帧）补发；游标早于缓冲起点时服务端发 `event: resync`，客户端改走 REST 时间线全量对齐；
- 帧类型：`state`（状态变化）、`log`（答卷频道逐事件）、`key-event`（会话频道关键事件：首答/确认稿/交卷）、`score`（评分落库）、`ping`（15s 心跳）。
- 结业测的系统评分只推送到教员场次频道。学员端依据交卷状态确认提交完成，签发前不得期待或展示机评分数。15 秒心跳与答题时限独立。

## 5. 评分、双盲复核与签发

```
GET  /api/training/sheets/{id}/score            # 学员：结业测未签发 403 SCORE_HIDDEN；签发后返回 final 层
POST /api/training/sheets/{id}/score            # 教员：{recompute:true} 显式重算（已签发 409）
POST /api/training/sheets/{id}/reviews          # 双盲评分：{role:"a"|"b", items:{F1:{pass},...}, reviewTimeMs, overrideReason}
GET  /api/admin/training/sheets/{id}/review-pack # 复核视图（双盲解除前仅见本人）
POST /api/training/sheets/{id}/finalize         # 终评签发：{items, criticalCodes, reviewOutcome}
```

- 交卷后自动机评（`training_scores` layer=`machine`）；评分输出 `{items,totalScore,criticalErrors,processDefects,verdict.sheetPass,review,retrain,provenance.sealHash}`；
- 双评必须两位不同评分人（同人 409 `RATER_ROLE_TAKEN`）；改动机器建议任一子项必须带 `reasonCode` + 备注（缺漏 422 `REASON_REQUIRED`）并写审计日志；
- 终评总分由服务端按场次绑定方案重算（10 分制、0.5 分取整），整卷达标 = 无关键错误 ∧ G1 ∧ 总分 ≥8；签发后只读（409）。规则详见 `docs/training-scoring-rules.md`。

## 6. 复训闭环

```
POST /api/admin/training/retrain                 # {sourceSessionId,sourceSheetIds,traineeId,errorCodes,assignedCardIds?,dueAt?}
GET  /api/admin/training/retrain                 # 任务列表；GET .../retrain/{id} 详情；GET .../retrain/{id}/compare 首复对比
POST /api/training/retrain/{id}/start            # 学员本人启动（越权 403）→ 生成复训场次与答卷
```

复训答卷全部签发后任务自动 `completed`，`compare.retest.totalScore` 给出重测均分。

## 7. KPI 归集（教员/管理员）

```
GET /api/admin/training/kpi/overview?sessionId=12[&purpose=post&groupLabel=treatment&bankVersion=1.0.0]
GET /api/admin/training/kpi/trend?bankVersion=1.0.0
GET /api/admin/training/kpi/compare?sessionId=12
GET /api/admin/training/kpi/drill?sessionId=12&passed=true[&metric=...&size=100&current=1]
```

- `overview` 五项：`firstAnswerPass`（终评 G1 占已签发比例）、`sheetPass`、`criticalError`（含 `byCode`）、`correctTransfer`（应转分母 = 已转 + 在线漏转，区分 `missed/wrongTarget/unnecessary`）、`pendingClosure`；另有 `reviewTimeMedianS` 与 `raterAgreement`；
- `drill` 支持整卷 `passed` 过滤。按指标查看时，`metric` 使用 `firstAnswer`、`sheetPass`、`criticalError`、`correctTransfer` 或 `pendingClosure`。其中 `criticalError` 的 `passed=false` 对应存在关键错误。

## 8. 一次性演示票据（单浏览器双角色）

```
POST /api/admin/training/demo-ticket      # 教员签发：{traineeId, sessionId?} → {ticket}（60 秒一次性）
POST /api/training/demo-ticket/redeem     # 核销：{ticket} → {token, user:{role:"trainee"}}（单次即作废，超时 401）
```

换取的短期令牌仅限该学员本人答卷访问，任何管理端接口一律 403；前端存在 `sessionStorage.training_demo_token`（仅当前标签页），用于单浏览器演示双角色（详见 `docs/training-demo-runbook.md`）。

## 9. 错误码速查

| 状态码 | 错误码 | 场景 |
| --- | --- | --- |
| 400 | `INVALID_JSON` / `EVENT_INVALID` / `CARD_NOT_IN_BANK` | 畸形请求体 / 事件信封非法 / 显式题卡不属于题库 |
| 401 | `UNAUTHENTICATED` / `DEMO_TICKET_*` | 未登录 / 票据无效、已用、过期 |
| 403 | `SHEET_FORBIDDEN` / `SCORE_HIDDEN` / `FORBIDDEN` | 越权 / 未签发查分 / 无权限键 |
| 404 | `SHEET_NOT_FOUND` / `TRAINING_ROUTE_NOT_FOUND` | 资源不存在 / 命名空间未匹配（不落 SPA 回退） |
| 409 | `SHEET_SEALED` / `INVALID_STATE_TRANSITION` / `RATER_ROLE_TAKEN` / `SHEET_FINALIZED` / `ALREADY_FINALIZED` / `BANK_NOT_PUBLISHED` | 封存只读 / 状态机非法转移 / 双评同人 / 已签发重复评分或签发 / 题库未发布 |
| 422 | `REASON_REQUIRED` | 改动机器子项缺理由代码或备注 |

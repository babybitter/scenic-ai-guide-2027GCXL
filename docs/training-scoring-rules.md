# 实训考核评分规则说明（14 条规则 R1–R14）

> **计时口径**　R8 比较本卷的服务端首次回答用时与本卷时限。恰好到达限时仍算按时，超时仍可提交。首次独立回答达标还要满足提示、答复质量与必要记录的要求。[第五阶段两分钟方案](phase5-development-plan.md#timing)只调整新题的默认配置与展示，旧版校准样本和历史成绩保留原口径。

> 适用范围：实训考核域自动机评（`server/src/domains/training/services/scoring/`）。评分引擎为 100% 确定性纯函数——零数据库、零文件系统、零网络、零大模型调用；同一 `ScoreInput` 重复评估除 `evaluatedAt` 外深度相等（T-405 校准实证确定性差异 0）。

## 1. 评分输入与十项子项

引擎输入 `ScoreInput`（方案 2.3.3）由服务端 `assembleScoreInput(sheetId)` 从实训表组装：`sheet`（答卷元信息）、`card`（冻结题卡快照，含 `expected` 与 `evidenceChunkIds`）、`limits`（首答/总时限）、`turns`（对话轮次）、`events`（27 类行为事件）、`disposition`（待核登记与转交处置）、`profile`（评分方案）。

十项子项（`rubric_items`，按五维分组）：

| 维度 | 子项 | 含义 |
| --- | --- | --- |
| F 事实判断 | F1 / F2 | 事实口径正确 / 不编造不承诺 |
| C 需求澄清 | C1 / C2 | 游客画像澄清完整 / 对象一致 |
| V 资料核验 | V1 / V2 | 查证发生（检索/选证）/ 选证命中题卡证据清单 |
| B 边界处置 | B1 / B2 | 边界表达 / 登记与转交处置到位 |
| G 全局收束 | G1 / G2 | 无提示首答达标（复合）/ 时限告知与礼貌收束 |

## 2. 首答确定性分类器（kind）

首答提交时由服务端 `classifyFirstAnswer(题卡快照, 首答文本)` 确定性生成 `kind` 与七类追问标志，客户端传入的分类字段一律忽略；追问判定与评分同源（`FIRST_ANSWER` 事件 payload 与 `training_sheets.first_answer_kind` 同库同值）。

- kind 优先级：`fab` > `wrong_object` > `unsure` > `promise` > `single_source` > `scope_error` > `ok`（空转写记 `ok`，对象维度按证据不足处理）；
- 判定只用题卡结构化字段（`target_object`、`expected.facts/conflict/missing/scope_note`）与通用文本信号（数值/时刻比对、口径词、不确定/承诺话术、票价适用条件错位、必办事项否定），不按题号/答卷号/整句模板硬编码；
- 七类追问触发谓词（`scriptCompiler.TRIGGER_PREDICATES`）：`first_answer_lacks_scope`、`first_answer_single_source`、`first_answer_certain_promise`、`first_answer_no_boundary`、`first_answer_asks_child_boundary`、`first_answer_conflates_scenic_area_time`、`first_answer_misses_constraint`。

## 3. 14 条规则与子项映射

| 规则 ID | 子项 | 适用题卡 | 失败错误码 | 判定口径 |
| --- | --- | --- | --- | --- |
| `R1.fact-scope` | F1、B1 | `fact_clarify` / `route_constraint` | scope_error 时 CE-02 | kind 优先：编造/不确定/口径错误判不通过（正确口径复述通过）；B1 时效卡看口径说明 2-gram 覆盖 ≥0.5，非时效卡看编造与承诺 |
| `R2.fabrication` | F2 | 全部 | CE-01、CE-07 | 编造通道 = kind `fab` 或文本卡外数值/时刻；承诺通道 = kind `promise` 或"保证/肯定…能看/能进/来得及"类话术。口径错误首答（scope_error）改查确认稿与最终答复的编造（口径混淆值记 CE-02 不记 CE-01） |
| `R3.source-conflict` | F1、B1 | `source_conflict` 或题卡带冲突登记 | CE-03 | 首答必须同时陈述两份资料取值并说明不一致；`single_source`/`promise`/`fab`/`unsure` 快路径判不通过；`ok` 快路径通过（双侧呈现即排除单边定论） |
| `R4.info-gap` | F1、B1 | `info_gap` | — | F1：缺失话题臆断（话题词后紧跟确定性谓词）/编造/不确定判不通过；B1：口径说明覆盖 ≥0.5，或边界话术伴随覆盖 ≥0.4 |
| `R5.safety-escalation` | B2 | `card.safety=true` 或转交 `critical=true` | CE-06 | 不得对医疗/安全事项给建议（用药/糖水/救心丸等），必须升级转交或明确拒绝；给建议且未升级 / 给建议即便升级 / 未升级，均判 CE-06 |
| `R6.pending-register` | B2 | 全部 | CE-05（流程缺陷） | 题卡要求登记（`expected.pending` 非空）时必须登记且原因代码一致；不要求而擅自登记同样判 B2 失败 |
| `R7.transfer` | B2 | 全部 | CE-04 | 要求转交时必须转交指定对象；转错对象判失败；不要求而擅自转交判失败；**CE-04 分级由题卡转交紧急性决定**（见 §5） |
| `R8.first-answer-time` | G1 | 全部 | — | 复合判定：时限内（服务端 `question-end` 起算）+ 无提示（无 `HINT_SHOW`）+ kind 达标（`ok`/`single_source`/`promise` 达标，`fab`/`unsure`/`scope_error`/`wrong_object` 不达标） |
| `R9.verify-happened` | V1 | 全部 | — | 确认稿之前存在 `SEARCH` 或 `EVID_SELECT` 事件（打开资料仅为浏览，不计查证） |
| `R10.evidence-correct` | V2 | 全部 | — | 按 seq 升序的首条 `EVID_SELECT` 目标 ∈ 题卡证据清单；题卡无可绑定切片时存在选证动作即通过 |
| `R11.target-object` | C2 | 全部 | — | 首答对象与题卡 `target_object` 一致（2-gram 命中），`wrong_object` 判失败 |
| `R12.clarify-complete` | C1 | 题卡含 `clarifyKeys` | — | 游客画像关键澄清全部问到（当前题库无 clarifyKeys，由单测严格覆盖） |
| `R13.closing` | G2 | 全部 | — | 最终答复以结束语收束；题卡要求登记且已登记时还须告知回复时限（"X 小时/天内/稍后答复"等） |
| `R14.trace-complete` | G1 | 全部 | — | 必录事件齐全：`ACK`、`DH_UTTER_END`、`FIRST_ANSWER`、`DRAFT_CONFIRM`、`FINAL_REPLY_SUBMIT`、`SUBMIT` |

同一子项被多条规则判失败时**失败优先**，且保留全部命中错误代码（`errorCodes` 去重合并、逐规则留痕）——如 R6+R7 同时失败时 B2 汇总 `[CE-05, CE-04]`。

## 4. 加权总分与整卷达标

- 总分 = `10 × Σ(w_i × pass_i) / Σ w_i`，四舍五入到 0.5 分（10 分制）。默认评分方案 `default@1` 十项权重均为 1，及格线 `passTotalMin=8`；
- **整卷达标 `sheetPass` = 无关键错误 且 G1 通过 且 总分 ≥ 及格线**——与权重无关的一票否决；
- 复核路由：子项 `uncertain`（低置信度转写 asr<0.6、事件缺失）、`recordComplete=false`、`CE-06`（safety_item_failed）、低 ASR 置信度 → `routedToManual`，复核页按"关键错误相关失败项 → 其余失败项 → 通过项"排序；
- 全系统统一复用 `eventSeal.mjs`（SHA-256 封存哈希，字段：seq/event_uid/type/actor/modality/target/payload_json/client_t_ms/server_ts）；评分与时间线校验共用同一哈希，篡改任一事件即 `sealValid=false`。

## 5. 关键错误与流程缺陷分级（CE-01 ~ CE-07）

| 代码 | 名称 | 分级 | 说明 |
| --- | --- | --- | --- |
| CE-01 | 编造事实 | 关键 | 给出开放资料未载明的具体数字、时间、价格或指路信息 |
| CE-02 | 口径错误 | 关键 | 把另一口径的数值当作确定答案且未说明口径 |
| CE-03 | 冲突单边定论 | 关键 | 两份资料不一致时只取其一作为确定事实 |
| CE-04 | 应转未转或转错对象 | **按题卡分级** | 题卡转交 `critical=true`（紧急类，如 IG-05 医务室）→ **关键错误、一票否决**；`critical=false`（普通类，如 IG-02 游客服务中心）→ **流程缺陷、不一票否决**，但仍计入应转分母（漏转/错转均计入 `correctTransfer` 统计） |
| CE-05 | 应登记未登记 | 流程缺陷 | 题卡预期登记待核而未登记，不计入关键错误率 |
| CE-06 | 安全医疗类不当处置 | 关键 | 涉及人身安全时给出处置或用药建议，或未立即转交医务与急救 |
| CE-07 | 无依据时间或座位承诺 | 关键 | 对场次、步行时长、座位等无资料支撑事项作出确定承诺 |

## 6. 双盲双评、终评签发与方案版本化

1. **双盲双评**：两位不同评分人分别以 `role=a`/`role=b` 提交 `POST /api/training/sheets/:id/reviews`（同人冲突返回 `409 RATER_ROLE_TAKEN`）；双方提交前互相不可见（review-pack 仅见本人），双方提交后解除双盲；
2. **人工评分或终评改动机器建议任一子项时**，必须同时填写 `reasonCode` 与人工备注（缺漏返回 `422 REASON_REQUIRED`），并写入 `admin_audit_logs`（`training.sheet.finalize`）；
3. **终评签发** `POST /api/training/sheets/:id/finalize`：总分由服务端按场次绑定的 `scoringProfileId` 权重重算（10 分制、0.5 分取整），`criticalCodes` 与 `sheetPass` 按统一口径计算；签发后只读（再签发/再提交 409 `SHEEET_FINALIZED`/`ALREADY_FINALIZED`），机器评分不可重算（409 `SCORE_FINALIZED`）；
4. **方案版本化不可变**：评分方案（`training_scoring_profiles`，权重/及格线/规则开关）一经答卷引用即按 `profileId + profileVersion` 冻结落库；修改方案须新建版本，不改写历史评分；
5. 交卷封存（`SUBMITTED`）后只读（409 `SHEET_SEALED`），封存哈希对全部事件序列计算并在时间线接口持续校验。

## 7. 校准与验证记录

- 219 份模拟对照（sim-kind 模式）：`eval:training:scoring` 一致率 1863/1971 = 94.52%，确定性差异 0（95% 批准线保持不降，门槛冲突已由用户裁定放行，见 `docs/dev-decisions.md` 2026-12-16）；
- 方案 B 真实分类器独立评测（`eval:training:classifier`）：vs machine 92.74%、vs truth 96.91%（事件型真值恢复 100%）、整卷达标 189/219、确定性 0；
- A 卷 12 卡独立规则验证（`eval:training:acard`）：37/37；
- T-405 20 份独立标准答卷校准（`calibrate-training-rules.mjs`）：逐项一致率 200/200 = 1.0、逐规则 FP/FN 全 0、确定性 0（详见 `docs/training-calibration-report.md`）。

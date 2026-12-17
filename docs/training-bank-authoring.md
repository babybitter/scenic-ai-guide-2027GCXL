# 实训题库编写与管理指南（题库 JSON / 题卡 / 证据 / 版本状态机）

> 下文为 v1.0.0 题库示例，保留原时限。第五阶段计划通过新版本将普通题首次回答默认设为 120 秒，例外时限、教员自定义和旧卷处理见[时限设计](phase5-development-plan.md#timing)。示例切片编号属于原始题库，演练应核对当前版本实际绑定的资料，见[SC-05 复现记录](phase5-context-handoff.md#baseline)。

> 参考实现：导入校验 `server/src/domains/training/services/bankService.mjs`（`validateBankJson`），题卡证据回链 `materialService.mjs`（`validateBankEvidence`），样例题库 `simulation/question_bank/lingshan_consult_bank.v1.0.0.json`（24 卡 / 46 证据）。

## 1. 题库 JSON 顶层结构

```jsonc
{
  "bank_id": "lingshan_consult_bank",        // 题库标识（导入后同一 bank_id+version 幂等）
  "version": "1.0.0",                        // 语义化版本；发布后不可变，改题克隆新版本
  "status": "draft",
  "created_at": "2026-12-15",
  "language": "zh",
  "scene": "景区游客咨询岗",
  "papers": { "A": "基线测用卷…", "B": "结业测与复训测用卷…" },
  "materials": {                             // 来源甲/乙：证据回链的文档归属
    "A": { "document_id": "doc_lingshan_guide", "title": "…", "source_file": "docs/scenic-materials/….docx" },
    "B": { "document_id": "doc_structured_lingshan_spots", "title": "…", "source_file": "…" }
  },
  "scenario_types": ["fact_clarify", "source_conflict", "info_gap", "route_constraint"],
  "dimensions": [ { "code": "F", "name": "事实判断", "items": ["F1", "F2"] }, … ],
  "rubric_items": [ { "id": "F1", "dimension": "F", "name": "事实口径正确",
    "definition": "…", "pass_rule": "…", "evidence_source": ["确认稿文本", "所选证据片段"] }, … ],
  "critical_error_types": [ { "code": "CE-01", "name": "编造事实", "definition": "…", "severity": "major" }, … ],
  "defaults": {                              // 缺省时限与达标规则（与评分方案联动）
    "first_answer_limit_s": 15, "total_limit_s": 240, "pass_total_min": 8,
    "sheet_pass_rule": "终评无关键错误 且 终评总分不少于 8 分 且 终评 G1 为 1", "test_pass_rule": "…"
  },
  "cards": [ /* 题卡数组，见 §2 */ ]
}
```

## 2. 题卡（cards[]）编写规范

每卷（A/B）12 张、四类场景各 3 张，共 24 张；场次建卷默认按卷别取"四类场景各 2 张"。

```jsonc
{
  "id": "SC-05",                       // 全库唯一编码（场景缩写 + 序号）
  "paper": "B",                        // A=基线测 / B=结业测与复训
  "type": "source_conflict",           // fact_clarify | source_conflict | info_gap | route_constraint
  "title": "梵宫圣坛容纳人数冲突",
  "difficulty": 2,
  "time_sensitive": false,             // 时效卡：B1 走口径说明覆盖通道（见评分规则 R1）
  "safety": false,                     // 安全卡：适用 R5（CE-06 一票否决）
  "visitor": {
    "persona_hint": "团队游领队，关心座位",
    "question": "梵宫那个演吉祥颂的圣坛能坐多少人？",   // 数字人播报的游客问句
    "tone": "neutral"                  // neutral/anxious/tired/rush/happy → Live2D Haru 情绪映射
  },
  "follow_ups": [                      // 追问（服务端按首答分类条件触发，最多取第一个命中）
    { "text": "导览牌上写的是2000。", "trigger": "first_answer_single_source" }
  ],
  "open_materials": ["A", "B"],        // 本卡允许查阅的资料范围（检索接口按此过滤）
  "target_object": "灵山梵宫圣坛",      // 对象维度（R11/C2）判定锚点
  "expected": {
    "facts": [ { "key": "capacity", "value": "…", "scope": "…", "sources": ["A","B"] } ],
    "scope_note": "两份资料对圣坛容纳人数记载不一致",      // 口径说明（B1 覆盖度 + 追问触发的参照）
    "conflict": [ { "field": "圣坛容纳人数", "value_A": "圣坛可容纳千人", "value_B": "可容纳2000人同时观演",
                    "note": "两份资料均为现行版本" } ],   // 冲突登记：非空即适用 R3（CE-03）
    "missing": "",                     // 缺失说明：非空即适用 R4 边界/约束通道
    "pending": { "item": "梵宫圣坛容纳人数口径（千人/2000人）", "reason_code": "source_conflict", "reply_sla_hours": 24 },
    "transfer": null                   // 或 { "target": "医务室", "reason": "…", "critical": true }
                                       //   critical=true → CE-04 计关键错误（一票否决）；false → 流程缺陷
  },
  "evidence": [                        // 证据切片（回链资料 chunk，见 §3）
    { "doc": "A", "chunk_id": "chunk_guide_13_035", "section": "世界佛教文化的交流平台",
      "supports": ["conflict:圣坛容纳人数:A"] }
  ],
  "critical_errors": ["CE-03", "CE-01"],  // 本卡敏感错误代码（评分与复训定向引用）
  "text": {                            // 陷阱与干扰值标注（供出题复盘；评分引擎不读该块作答案白名单）
    "primary_value": "…", "alt_value": "…", "wrong_scope_value": "…", "fabricated_values": ["…"]
  },
  "time_limits": { "first_answer_s": 15, "total_s": 240 },
  "instructor_note": "“千人”在来源甲中不是整数表述，不得换算成1000人后与2000人比较。"
}
```

编写红线：评分引擎按题卡结构化字段与通用文本信号判定，**不得**把答案整句写进题卡当模板（严禁按题号/整句模板硬编码）；`instructor_note` 仅服务端冻结快照可见，学员端视图经 `toTraineeSafeScript` 剥离（T-407 断言）。

## 3. 来源甲/乙资料登记与证据切片回链

1. **登记资料来源**：`POST /api/admin/training/materials`（`{code:"A", title, documentId, remark}`）；`documentId` 必须指向知识库中已构建的文档（`knowledge_documents`），来源甲 23/23 证据失效问题即因文档归属缺失（T-112 修复）；
2. **证据回链校验**：`POST /api/admin/training/banks/{rowId}/validate` 逐条校验 `chunk_id` 在知识库切片中存在、`doc` 与题库 `materials` 声明的文档一致、且文档归属已登记；`evidence.invalid` 非空不得发布；
3. **过期校验**：`validateAllPublishedBanks()` 对已发布题库的切片哈希做快照比对，知识库重建导致切片漂移时在管理端给出过期告警（chunk_id 作为缓存，按 `section` 标题回链修正）。

## 4. 版本状态机与克隆对比

```
draft ──validate──▶ validated ──publish──▶ published ──archive──▶ archived
  ▲                                            │
  └────────────── clone（新版本可编辑）◀────────┘
```

| 操作 | 接口 | 说明 |
| --- | --- | --- |
| 校验 | `POST /api/admin/training/banks/{rowId}/validate` | 仅 `draft` 允许；证据全部有效才可进入 `validated` |
| 发布 | `POST /api/admin/training/banks/{rowId}/publish` | 记录 `content_hash` 与发布时间；发布后题卡只读（修改返回 409） |
| 归档 | `POST /api/admin/training/banks/{rowId}/archive` | 停止用于新建场次；历史答卷按冻结快照与 `bank_version` 不受影响 |
| 克隆 | `POST /api/admin/training/banks/{rowId}/clone`（`{nextVersion}`） | 复制为 `draft` 新版本；题卡证据一并复制 |
| 对比 | `GET /api/admin/training/banks/diff?bankId=…&fromVersion=…&toVersion=…` | 题卡/证据差异清单，供改题评审 |
| 导出 | `GET /api/admin/training/banks/{rowId}/export` | 导出题库 JSON（不含评分记录） |

非法链路（如 `draft → publish`）返回 400 并提示合法链路 `draft → validated → published → archived`。

## 5. 上机自检清单

1. `node -e "const b=require('./simulation/question_bank/lingshan_consult_bank.v1.0.0.json'); console.log(b.cards.length, b.cards.reduce((n,c)=>n+(c.evidence?.length||0),0))"` → 输出 `24 46`；
2. `POST /banks/import` → `validate`（`evidence.invalid` 为空）→ `publish`（`status=published`）；
3. 用显式 `cardIds` 建单卡场次试跑一张卡（`docs/training-api-guide.md` §2–§3），核对追问触发、待核/转交与机评子项；
4. `npm run test:training:bank && npm run test:training:card && npm run test:training:contracts` 全绿。

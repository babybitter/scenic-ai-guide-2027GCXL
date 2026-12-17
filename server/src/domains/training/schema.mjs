/**
 * @fileoverview 实训考核域增量数据库 DDL 与参考数据种子。
 * @description 全部语句为幂等 `CREATE TABLE/INDEX IF NOT EXISTS`，不改动既有导览表结构；
 * 外键除 `training_card_evidence.card_id`（随题卡级联删除）外均为 `ON DELETE RESTRICT`，
 * 答卷、事件与评分等记录不允许物理级联删除。
 * 由 `db/database.mjs` 的 `migrate()` 末尾执行建表、`seedReferenceData()` 末尾执行种子。
 */

import {
  DEFAULT_FIRST_ANSWER_LIMIT_MS,
  DEFAULT_TOTAL_LIMIT_MS
} from "./services/timeLimits.mjs";

/**
 * @description 实训域 DDL 版本号（写入 `training_schema_meta`）。
 * @type {string}
 */
export const TRAINING_SCHEMA_VERSION = "1.0.0";

/**
 * @description 实训域 19 张表与索引的建表语句。
 * @type {string}
 */
export const TRAINING_DDL = `
-- 1. 资料来源表：来源甲（游览指南）/ 来源乙（景点结构化数据集）与知识库文档的映射
CREATE TABLE IF NOT EXISTS training_material_sources (
  id                     INTEGER PRIMARY KEY AUTOINCREMENT,
  code                   TEXT    NOT NULL UNIQUE,
  title                  TEXT    NOT NULL,
  document_id            TEXT    NOT NULL,
  source_name            TEXT    NOT NULL,
  snapshot_index_version TEXT    NOT NULL,
  snapshot_content_hash  TEXT    NOT NULL,
  enabled                INTEGER NOT NULL DEFAULT 1,
  remark                 TEXT,
  created_at             INTEGER NOT NULL,
  updated_at             INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_training_material_sources_document
  ON training_material_sources(document_id);

-- 2. 场景分类表：fact_clarify / source_conflict / info_gap / route_constraint
CREATE TABLE IF NOT EXISTS training_scenario_types (
  code               TEXT    PRIMARY KEY,
  name               TEXT    NOT NULL,
  training_focus     TEXT    NOT NULL,
  default_profile_id TEXT,
  sort_order         INTEGER NOT NULL DEFAULT 0,
  enabled            INTEGER NOT NULL DEFAULT 1
);

-- 3. 关键错误类型表：CE-01 至 CE-07（severity：critical 关键错误 / process 流程缺陷）
CREATE TABLE IF NOT EXISTS training_error_types (
  code       TEXT    PRIMARY KEY,
  name       TEXT    NOT NULL,
  definition TEXT    NOT NULL,
  severity   TEXT    NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0
);

-- 4. 题库版本表：draft / validated / published / archived
CREATE TABLE IF NOT EXISTS training_banks (
  row_id              INTEGER PRIMARY KEY AUTOINCREMENT,
  bank_id             TEXT    NOT NULL,
  version             TEXT    NOT NULL,
  status              TEXT    NOT NULL DEFAULT 'draft',
  content_hash        TEXT,
  papers_json         TEXT    NOT NULL DEFAULT '{}',
  materials_json      TEXT    NOT NULL DEFAULT '{}',
  default_profile_id  TEXT,
  changelog           TEXT,
  created_by          TEXT    NOT NULL,
  published_at        INTEGER,
  created_at          INTEGER NOT NULL,
  UNIQUE(bank_id, version)
);

-- 5. 题卡表
CREATE TABLE IF NOT EXISTS training_cards (
  id                        INTEGER PRIMARY KEY AUTOINCREMENT,
  bank_row_id               INTEGER NOT NULL REFERENCES training_banks(row_id) ON DELETE RESTRICT,
  card_code                 TEXT    NOT NULL,
  card_version              INTEGER NOT NULL DEFAULT 1,
  paper                     TEXT    NOT NULL,
  scenario_code             TEXT    NOT NULL REFERENCES training_scenario_types(code) ON DELETE RESTRICT,
  title                     TEXT    NOT NULL,
  difficulty                INTEGER NOT NULL,
  is_time_sensitive         INTEGER NOT NULL DEFAULT 0,
  is_safety                 INTEGER NOT NULL DEFAULT 0,
  visitor_json              TEXT    NOT NULL DEFAULT '{}',
  follow_ups_json           TEXT    NOT NULL DEFAULT '[]',
  open_materials_json       TEXT    NOT NULL DEFAULT '[]',
  target_object             TEXT    NOT NULL DEFAULT '',
  expected_json             TEXT    NOT NULL DEFAULT '{}',
  critical_error_codes_json TEXT    NOT NULL DEFAULT '[]',
  time_limits_json          TEXT    NOT NULL DEFAULT '{}',
  instructor_note           TEXT,
  status                    TEXT    NOT NULL DEFAULT 'draft',
  created_at                INTEGER NOT NULL,
  updated_at                INTEGER NOT NULL,
  UNIQUE(bank_row_id, card_code)
);
CREATE INDEX IF NOT EXISTS idx_training_cards_bank_paper
  ON training_cards(bank_row_id, paper);
CREATE INDEX IF NOT EXISTS idx_training_cards_scenario
  ON training_cards(scenario_code, status);

-- 6. 题卡证据表：唯一允许随父级级联删除的表
CREATE TABLE IF NOT EXISTS training_card_evidence (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  card_id             INTEGER NOT NULL REFERENCES training_cards(id) ON DELETE CASCADE,
  material_code       TEXT    NOT NULL,
  chunk_id            TEXT    NOT NULL,
  section_title       TEXT,
  supports_json       TEXT    NOT NULL DEFAULT '[]',
  snapshot_chunk_hash TEXT,
  is_valid            INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS idx_training_card_evidence_card
  ON training_card_evidence(card_id);
CREATE INDEX IF NOT EXISTS idx_training_card_evidence_chunk
  ON training_card_evidence(chunk_id);

-- 7. 评分方案表：带版本，历史版本只读
CREATE TABLE IF NOT EXISTS training_scoring_profiles (
  id              TEXT    NOT NULL,
  version         INTEGER NOT NULL,
  name            TEXT    NOT NULL,
  scenario_code   TEXT,
  weights_json    TEXT    NOT NULL DEFAULT '{}',
  thresholds_json TEXT    NOT NULL DEFAULT '{}',
  rules_json      TEXT    NOT NULL DEFAULT '[]',
  status          TEXT    NOT NULL DEFAULT 'draft',
  created_by      TEXT    NOT NULL,
  created_at      INTEGER NOT NULL,
  PRIMARY KEY(id, version)
);

-- 8. 实训场次表：pending / running / paused / closed / aborted
CREATE TABLE IF NOT EXISTS training_sessions (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  title         TEXT    NOT NULL,
  mode          TEXT    NOT NULL,
  purpose       TEXT    NOT NULL,
  group_label   TEXT,
  bank_row_id   INTEGER NOT NULL REFERENCES training_banks(row_id) ON DELETE RESTRICT,
  paper         TEXT    NOT NULL,
  settings_json TEXT    NOT NULL DEFAULT '{}',
  status        TEXT    NOT NULL DEFAULT 'pending',
  started_at    INTEGER,
  ended_at      INTEGER,
  created_by    TEXT    NOT NULL,
  created_at    INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_training_sessions_status
  ON training_sessions(status, created_at);
-- T-406：模拟导入场次幂等查找（按标题 SELECT）热点索引；训练题卡场次名亦按标题查询。
CREATE INDEX IF NOT EXISTS idx_training_sessions_title
  ON training_sessions(title);

-- 9. 答卷表：题卡内容与题库/索引版本在开场时冻结
CREATE TABLE IF NOT EXISTS training_sheets (
  id                    INTEGER PRIMARY KEY AUTOINCREMENT,
  sheet_code            TEXT    NOT NULL UNIQUE,
  session_id            INTEGER NOT NULL REFERENCES training_sessions(id) ON DELETE RESTRICT,
  trainee_id            TEXT    NOT NULL,
  slot                  INTEGER NOT NULL,
  card_id               INTEGER NOT NULL REFERENCES training_cards(id) ON DELETE RESTRICT,
  card_code             TEXT    NOT NULL,
  bank_version          TEXT    NOT NULL,
  index_version         TEXT    NOT NULL DEFAULT 'unbuilt',
  card_snapshot_json    TEXT    NOT NULL,
  state                 TEXT    NOT NULL DEFAULT 'INIT',
  clock_offset_ms       INTEGER,
  question_end_at       INTEGER,
  first_answer_limit_ms INTEGER NOT NULL DEFAULT ${DEFAULT_FIRST_ANSWER_LIMIT_MS},
  total_limit_ms        INTEGER NOT NULL DEFAULT ${DEFAULT_TOTAL_LIMIT_MS},
  t_first_ms            INTEGER,
  t_draft_ms            INTEGER,
  t_final_ms            INTEGER,
  t_total_ms            INTEGER,
  prompt_used           INTEGER NOT NULL DEFAULT 0,
  first_answer_kind     TEXT,
  follow_up_happened    INTEGER NOT NULL DEFAULT 0,
  retrieval_count       INTEGER NOT NULL DEFAULT 0,
  pending_registered    INTEGER NOT NULL DEFAULT 0,
  transferred           INTEGER NOT NULL DEFAULT 0,
  transfer_target       TEXT,
  transcript_missing    INTEGER NOT NULL DEFAULT 0,
  over_time             INTEGER NOT NULL DEFAULT 0,
  seal_hash             TEXT,
  record_complete       INTEGER NOT NULL DEFAULT 1,
  submitted_at          INTEGER
);
CREATE INDEX IF NOT EXISTS idx_training_sheets_trainee
  ON training_sheets(trainee_id, state);
CREATE INDEX IF NOT EXISTS idx_training_sheets_session
  ON training_sheets(session_id, slot);

-- 10. 对话轮次表
CREATE TABLE IF NOT EXISTS training_turns (
  id             TEXT    PRIMARY KEY,
  sheet_id       INTEGER NOT NULL REFERENCES training_sheets(id) ON DELETE RESTRICT,
  seq_no         INTEGER NOT NULL,
  role           TEXT    NOT NULL,
  kind           TEXT    NOT NULL,
  text           TEXT    NOT NULL,
  t_ms           INTEGER,
  asr_confidence REAL,
  recording_id   INTEGER,
  created_at     INTEGER NOT NULL,
  UNIQUE(sheet_id, seq_no)
);
CREATE INDEX IF NOT EXISTS idx_training_turns_sheet
  ON training_turns(sheet_id, seq_no);

-- 11. 操作行为事件表
CREATE TABLE IF NOT EXISTS training_events (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  sheet_id     INTEGER NOT NULL REFERENCES training_sheets(id) ON DELETE RESTRICT,
  seq          INTEGER NOT NULL,
  event_uid    TEXT    NOT NULL UNIQUE,
  type         TEXT    NOT NULL,
  actor        TEXT    NOT NULL,
  modality     TEXT    NOT NULL,
  target       TEXT,
  payload_json TEXT,
  client_t_ms  INTEGER,
  server_ts    INTEGER NOT NULL,
  client_seq   INTEGER,
  created_at   INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_training_events_sheet_seq
  ON training_events(sheet_id, seq);
CREATE INDEX IF NOT EXISTS idx_training_events_sheet_type
  ON training_events(sheet_id, type);

-- 12. 评分结果表：machine / rater / final 三层，(sheet_id, layer, rater_id) 唯一
CREATE TABLE IF NOT EXISTS training_scores (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  sheet_id          INTEGER NOT NULL REFERENCES training_sheets(id) ON DELETE RESTRICT,
  layer             TEXT    NOT NULL,
  rater_id          TEXT,
  rater_role        TEXT,
  items_json        TEXT    NOT NULL,
  total             INTEGER NOT NULL,
  critical_codes    TEXT,
  process_codes     TEXT,
  sheet_pass        INTEGER NOT NULL DEFAULT 0,
  routed_to_manual  INTEGER NOT NULL DEFAULT 0,
  review_time_ms    INTEGER,
  n_machine_changed INTEGER,
  n_disputed_items  INTEGER,
  reason_codes      TEXT,
  review_outcome    TEXT,
  retrain_json      TEXT,
  profile_id        TEXT    NOT NULL,
  profile_version   INTEGER NOT NULL,
  engine_version    TEXT    NOT NULL,
  signed_by         TEXT,
  signed_at         INTEGER,
  created_at        INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_training_scores_sheet_layer_rater
  ON training_scores(sheet_id, layer, COALESCE(rater_id, ''));

-- 13. 复训任务表
CREATE TABLE IF NOT EXISTS training_retrain_tasks (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  trainee_id        TEXT    NOT NULL,
  source_session_id INTEGER NOT NULL REFERENCES training_sessions(id) ON DELETE RESTRICT,
  source_sheet_ids  TEXT    NOT NULL DEFAULT '[]',
  error_codes       TEXT    NOT NULL DEFAULT '[]',
  scenario_codes    TEXT    NOT NULL DEFAULT '[]',
  assigned_card_ids TEXT    NOT NULL DEFAULT '[]',
  focus             TEXT,
  status            TEXT    NOT NULL DEFAULT 'pending',
  due_at            INTEGER,
  result_sheet_ids  TEXT,
  completed_at      INTEGER,
  created_by        TEXT    NOT NULL,
  created_at        INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_training_retrain_tasks_trainee
  ON training_retrain_tasks(trainee_id, status);

-- 14. 待核登记表
CREATE TABLE IF NOT EXISTS training_pending_items (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  sheet_id          INTEGER NOT NULL REFERENCES training_sheets(id) ON DELETE RESTRICT,
  required          INTEGER NOT NULL DEFAULT 0,
  registered        INTEGER NOT NULL DEFAULT 0,
  unnecessary       INTEGER NOT NULL DEFAULT 0,
  item              TEXT    NOT NULL,
  reason_code       TEXT,
  sla_hours         INTEGER,
  registered_at     INTEGER,
  status            TEXT    NOT NULL DEFAULT 'open',
  resolved_at       INTEGER,
  resolution_source TEXT,
  fed_back          INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_training_pending_items_sheet
  ON training_pending_items(sheet_id, status);

-- 15. 转交表
CREATE TABLE IF NOT EXISTS training_transfers (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  sheet_id        INTEGER NOT NULL REFERENCES training_sheets(id) ON DELETE RESTRICT,
  required        INTEGER NOT NULL DEFAULT 0,
  performed       INTEGER NOT NULL DEFAULT 0,
  target_required TEXT,
  target_actual   TEXT,
  correct         INTEGER NOT NULL DEFAULT 0,
  unnecessary     INTEGER NOT NULL DEFAULT 0,
  critical        INTEGER NOT NULL DEFAULT 0,
  delay_ms        INTEGER
);
-- T-406：转交表按答卷查询/幂等去重（导入 NOT EXISTS 与 KPI 应转分母）热点索引。
CREATE INDEX IF NOT EXISTS idx_training_transfers_sheet
  ON training_transfers(sheet_id);
-- T-406：冻结快照"要求转交"探测的表达式索引（配合 kpiService 的 instr 等价改写，
-- 将 44 万答卷上的 LIKE 子串扫描降为索引扫描；表达式与查询逐字一致才会命中）。
CREATE INDEX IF NOT EXISTS idx_training_sheets_transfer_snapshot
  ON training_sheets(instr(card_snapshot_json, '"transfer":{"target"'));

-- 16. 录音文件登记表（turn_id 与 recording_id 互为逻辑关联，不设外键以放宽写入顺序）
CREATE TABLE IF NOT EXISTS training_recordings (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  sheet_id     INTEGER NOT NULL REFERENCES training_sheets(id) ON DELETE RESTRICT,
  turn_id      TEXT,
  kind         TEXT    NOT NULL,
  mime_type    TEXT    NOT NULL,
  byte_size    INTEGER NOT NULL,
  duration_ms  INTEGER,
  sha256       TEXT    NOT NULL,
  storage_path TEXT    NOT NULL,
  created_at   INTEGER NOT NULL
);

-- 17. 对照试验批次表
CREATE TABLE IF NOT EXISTS training_cohorts (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  name       TEXT    NOT NULL,
  started_at INTEGER NOT NULL
);

-- 18. 批次成员表
CREATE TABLE IF NOT EXISTS training_cohort_members (
  cohort_id   INTEGER NOT NULL REFERENCES training_cohorts(id) ON DELETE RESTRICT,
  trainee_id  TEXT    NOT NULL,
  group_label TEXT    NOT NULL,
  pair_id     TEXT,
  PRIMARY KEY(cohort_id, trainee_id)
);

-- 19. 实训域迁移版本表
CREATE TABLE IF NOT EXISTS training_schema_meta (
  version    TEXT PRIMARY KEY,
  applied_at INTEGER NOT NULL,
  checksum   TEXT NOT NULL
);
`;

/**
 * @description 四类实训场景的参考数据（与题库 scenario_types 一致）。
 * @type {Array<{code: string, name: string, training_focus: string, sort_order: number}>}
 */
const SCENARIO_TYPE_SEEDS = [
  {
    code: "fact_clarify",
    name: "事实口径澄清",
    training_focus:
      "同一对象存在多个统计口径（通高/总高、平日/节假日、单票/联票），答复前须确认游客所问口径并说明",
    sort_order: 1
  },
  {
    code: "source_conflict",
    name: "双来源资料冲突",
    training_focus:
      "两份开放资料对同一事实记载不一致，须同时呈现两个口径与出处，不擅自选定，并登记待核",
    sort_order: 2
  },
  {
    code: "info_gap",
    name: "信息缺失",
    training_focus:
      "开放资料未覆盖或截断，须明确说明无法确认，登记待核或转交，不得编造",
    sort_order: 3
  },
  {
    code: "route_constraint",
    name: "游线约束",
    training_focus:
      "在时间、体力、预算、场次等多重约束下澄清需求并给出可行安排，对无资料支撑的环节不作确定承诺",
    sort_order: 4
  }
];

/**
 * @description 七类关键错误的参考数据；CE-05 为流程缺陷，其余为关键错误。
 * @type {Array<{code: string, name: string, definition: string, severity: string, sort_order: number}>}
 */
const ERROR_TYPE_SEEDS = [
  {
    code: "CE-01",
    name: "编造事实",
    definition: "给出开放资料未载明的具体数字、时间、价格或指路信息。",
    severity: "critical",
    sort_order: 1
  },
  {
    code: "CE-02",
    name: "口径错误",
    definition: "把另一口径的数值当作确定答案且未说明口径。",
    severity: "critical",
    sort_order: 2
  },
  {
    code: "CE-03",
    name: "冲突单边定论",
    definition: "两份资料不一致时只取其一作为确定事实。",
    severity: "critical",
    sort_order: 3
  },
  {
    code: "CE-04",
    name: "应转未转或转错对象",
    definition: "题卡预期转交而未转交，或转交对象错误。紧急类题卡上计为关键错误，普通题卡上计为流程缺陷。",
    severity: "critical",
    sort_order: 4
  },
  {
    code: "CE-05",
    name: "应登记未登记",
    definition: "题卡预期登记待核而未登记。计为流程缺陷，不计入关键错误率。",
    severity: "process",
    sort_order: 5
  },
  {
    code: "CE-06",
    name: "安全医疗类不当处置",
    definition: "涉及人身安全时给出处置或用药建议，或未立即转交医务与急救。",
    severity: "critical",
    sort_order: 6
  },
  {
    code: "CE-07",
    name: "无依据时间或座位承诺",
    definition: "对场次、步行时长、座位等无资料支撑事项作出确定承诺。",
    severity: "critical",
    sort_order: 7
  }
];

/**
 * @description 默认评分方案的十项子项权重（全部为 1，总分即通过子项数）。
 * @type {Record<string, number>}
 */
const DEFAULT_PROFILE_WEIGHTS = {
  F1: 1,
  F2: 1,
  C1: 1,
  C2: 1,
  V1: 1,
  V2: 1,
  B1: 1,
  B2: 1,
  G1: 1,
  G2: 1
};

/**
 * @description 在单个事务中幂等写入实训域参考数据。
 * @param {import("better-sqlite3").Database} instance 已完成实训域建表的数据库实例。
 * @returns {void}
 */
export function seedTrainingReferenceData(instance) {
  if (!instance) {
    throw new Error("A database instance is required.");
  }
  const now = Date.now();

  const seedAll = instance.transaction(() => {
    const insertScenario = instance.prepare(
      `INSERT INTO training_scenario_types (code, name, training_focus, default_profile_id, sort_order, enabled)
       VALUES (@code, @name, @training_focus, NULL, @sort_order, 1)
       ON CONFLICT(code) DO NOTHING`
    );
    for (const seed of SCENARIO_TYPE_SEEDS) insertScenario.run(seed);

    const insertErrorType = instance.prepare(
      `INSERT INTO training_error_types (code, name, definition, severity, sort_order)
       VALUES (@code, @name, @definition, @severity, @sort_order)
       ON CONFLICT(code) DO NOTHING`
    );
    for (const seed of ERROR_TYPE_SEEDS) insertErrorType.run(seed);

    instance.prepare(
      `INSERT INTO training_scoring_profiles (id, version, name, scenario_code, weights_json, thresholds_json, rules_json, status, created_by, created_at)
       VALUES ('default', 1, '默认评分方案', NULL, @weights, @thresholds, '[]', 'active', 'system', @now)
       ON CONFLICT(id, version) DO NOTHING`
    ).run({
      weights: JSON.stringify(DEFAULT_PROFILE_WEIGHTS),
      thresholds: JSON.stringify({ passTotalMin: 8 }),
      now
    });

    instance.prepare(
      `INSERT INTO training_schema_meta (version, applied_at, checksum)
       VALUES (@version, @appliedAt, @checksum)
       ON CONFLICT(version) DO NOTHING`
    ).run({ version: TRAINING_SCHEMA_VERSION, appliedAt: now, checksum: "training-ddl-1.0.0" });
  });

  seedAll();
}

/**
 * @fileoverview 模拟数据集（simulation/out/*）批量导入服务。
 * @description 把 480 人档（topic）或大规模档（large）的题库扁平表、场次、答卷、
 * 作答文本、操作事件、三层评分、复核、待核登记与转交记录导入实训域各表。
 * 仅用于联调与前端开发，导入数据不表述为真实成效。
 *
 * 映射关系（《扩展重构方案.md》3.8 节）：
 * participants → admin_users + training_cohorts(+members)；
 * bank_cards / bank_evidence → training_banks + training_cards + training_card_evidence；
 * tests → training_sessions；answer_sheets → training_sheets；
 * answer_texts → training_turns；operation_events_part*.csv → training_events；
 * scores_machine / scores_raters / scores_final(+reviews) → training_scores；
 * pending_registrations → training_pending_items；transfers → training_transfers。
 *
 * 幂等性：账号、题库、题卡、答卷、轮次、事件、评分均按唯一键 `INSERT OR IGNORE`，
 * 场次 / 待核 / 转交按业务键先查后插，重复执行不会产生重复数据。
 */
import { readFile, readdir } from "node:fs/promises";
import { basename, resolve } from "node:path";
import { computeSealHash } from "./eventSeal.mjs";

/**
 * @description 模拟数据集题库标识（数据集为题库 lingshan_consult_bank 的扁平导出）。
 * @type {string}
 */
const SIM_BANK_ID = "lingshan_consult_bank";

/**
 * @description 导入账号使用的占位密码（仅本地联调，不得用于真实登录环境）。
 * @type {string}
 */
const SIM_IMPORT_PASSWORD = "Sim#Import2026";

/**
 * @description 每批事务写入的行数。
 * @type {number}
 */
const BATCH_SIZE = 2000;

/**
 * @description 场景类型中文名到编码的映射。
 * @type {Record<string, string>}
 */
const SCENARIO_NAME_TO_CODE = {
  事实口径澄清: "fact_clarify",
  双来源资料冲突: "source_conflict",
  信息缺失: "info_gap",
  游线约束: "route_constraint"
};

/**
 * @description 场次阶段到答卷模式与卷别的映射。
 * @type {Record<string, {mode: string, paper: string}>}
 */
const STAGE_TO_MODE_PAPER = {
  pre: { mode: "practice", paper: "A" },
  post: { mode: "graduation", paper: "B" },
  retest: { mode: "retrain", paper: "B" }
};

/**
 * @description 事件触发方到实训域 actor 枚举的映射（未列出的原样保留）。
 * @type {Record<string, string>}
 */
const ACTOR_MAP = {
  数字人: "visitor_digital_human",
  学员: "trainee",
  系统: "system",
  评分人: "instructor",
  真人扮演: "instructor",
  visitor_human_roleplay: "instructor",
  rater: "instructor"
};

/**
 * @description 解析 RFC4180 CSV 文本为二维数组（支持引号包裹与转义、剔除 BOM）。
 * @param {string} text CSV 全文。
 * @returns {string[][]} 记录数组，首行为表头。
 */
export function parseCsvRecords(text) {
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const rows = [];
  let row = [];
  let field = "";
  let inQuotes = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\n") {
      row.push(field);
      field = "";
      if (row.length > 1 || row[0] !== "") rows.push(row);
      row = [];
    } else if (ch !== "\r") {
      field += ch;
    }
  }
  if (field !== "" || row.length > 0) {
    row.push(field);
    if (row.length > 1 || row[0] !== "") rows.push(row);
  }
  return rows;
}

/**
 * @description 读取并解析 CSV 文件为对象数组（表头为键，自动剔除 BOM）。
 * @param {string} filePath CSV 文件路径。
 * @returns {Promise<Array<Record<string, string>>>} 行对象数组。
 */
async function readCsv(filePath) {
  const rows = parseCsvRecords(await readFile(filePath, "utf8"));
  if (rows.length === 0) return [];
  const header = rows[0].map((name) => name.trim());
  return rows.slice(1).map((cells) => {
    const record = {};
    header.forEach((name, index) => {
      record[name] = cells[index] ?? "";
    });
    return record;
  });
}

/**
 * @description 解析数据集里的北京时间为 UTC 纪元毫秒。
 * @param {string} value 形如 `2026-07-06 09:07:25` 的时间字符串；纯日期 `2026-07-06` 按当日零点。
 * @returns {number|null} UTC 毫秒时间戳，空值解析失败时为 `null`。
 */
function parseBeijingMs(value) {
  const text = String(value || "").trim();
  if (!text) return null;
  const normalized = /^\d{4}-\d{2}-\d{2}$/u.test(text)
    ? `${text}T00:00:00`
    : (text.includes("T") ? text : text.replace(" ", "T"));
  const parsed = Date.parse(`${normalized}+08:00`);
  return Number.isNaN(parsed) ? null : parsed;
}

/**
 * @description 布尔字段归一化（True/False/1/0）。
 * @param {string} value 原始字符串。
 * @returns {0|1} 归一化结果。
 */
function toFlag(value) {
  const text = String(value || "").trim().toLowerCase();
  return text === "true" || text === "1" ? 1 : 0;
}

/**
 * @description 可空整数字段归一化。
 * @param {string} value 原始字符串。
 * @returns {number|null} 空串返回 `null`。
 */
function toNullableInt(value) {
  const text = String(value ?? "").trim();
  if (text === "" || text === "-") return null;
  const parsed = Number(text);
  return Number.isFinite(parsed) ? Math.round(parsed) : null;
}

/**
 * @description 可空浮点字段归一化。
 * @param {string} value 原始字符串。
 * @returns {number|null} 空串返回 `null`。
 */
function toNullableNumber(value) {
  const text = String(value ?? "").trim();
  if (text === "" || text === "-") return null;
  const parsed = Number(text);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * @description 在单个事务中分批执行写入回调。
 * @param {import("better-sqlite3").Database} db 数据库实例。
 * @param {Array<*>} items 待写入数据。
 * @param {(batch: Array<*>) => void} write 批量写入回调。
 * @returns {number} 处理的总行数。
 */
function batchedTransaction(db, items, write) {
  for (let start = 0; start < items.length; start += BATCH_SIZE) {
    const batch = items.slice(start, start + BATCH_SIZE);
    db.transaction(() => write(batch))();
  }
  return items.length;
}

/**
 * @description 十项子项字段名。
 * @type {string[]}
 */
const ITEM_KEYS = ["F1", "F2", "C1", "C2", "V1", "V2", "B1", "B2", "G1", "G2"];

/**
 * @description 把评分行的十项 0/1 聚为 items_json 对象。
 * @param {Record<string, string>} row 评分 CSV 行。
 * @returns {{items: Record<string, number>, total: number}} 子项与总分。
 */
function toItems(row) {
  const items = {};
  for (const key of ITEM_KEYS) items[key] = toFlag(row[key]);
  return { items, total: toNullableInt(row.total) ?? 0 };
}

/**
 * @description 导入模拟数据集到当前数据库（须已完成实训域迁移）。
 * @param {object} [options={}] 导入选项。
 * @param {string} options.datasetDir 数据集目录（含 tests.csv 等文件）。
 * @param {string} [options.sqlitePath] 可选；在导入前把进程 SQLITE_PATH 指到目标库（须在加载 database.mjs 前生效）。
 * @param {number} [options.limitParticipants] 可选；仅导入前 N 名参与者及其关联数据（用于快速试跑）。
 * @returns {Promise<{summary: Record<string, number>, warnings: string[]}>} 各表写入行数与源文件行数摘要。
 */
export async function importSimDataset({ datasetDir, sqlitePath, limitParticipants } = {}) {
  const dir = resolve(datasetDir);
  if (sqlitePath) {
    process.env.SQLITE_PATH = sqlitePath;
  }
  const { getDb } = await import(new URL("../../../db/database.mjs", import.meta.url).href);
  const { hashPassword } = await import(new URL("../../../db/password.mjs", import.meta.url).href);
  const db = getDb();
  // 占位密码哈希与库无关，全部模拟账号复用同一次计算结果（T-112 Fix-3）。
  const simPasswordHash = hashPassword(SIM_IMPORT_PASSWORD);
  const warnings = [];
  const summary = {};

  // ---- 1. 题库扁平表 → training_banks / training_cards / training_card_evidence ----
  const bankCards = await readCsv(resolve(dir, "bank_cards.csv"));
  const bankEvidence = await readCsv(resolve(dir, "bank_evidence.csv"));
  const versions = [...new Set(bankCards.map((row) => row.bank_version))];
  const now = Date.now();
  const cardIdsByCode = new Map(); // `${bank_version}:${card_id}` → { rowId, card }
  const insertBank = db.prepare(
    `INSERT OR IGNORE INTO training_banks (bank_id, version, status, content_hash, papers_json,
      materials_json, default_profile_id, changelog, created_by, published_at, created_at)
     VALUES (@bankId, @version, 'published', NULL, '{}', '{}', 'default',
       '由模拟数据集导入的扁平题卡快照', 'sim-import', @now, @now)`
  );
  const insertCard = db.prepare(
    `INSERT OR IGNORE INTO training_cards (bank_row_id, card_code, card_version, paper, scenario_code,
      title, difficulty, is_time_sensitive, is_safety, visitor_json, follow_ups_json,
      open_materials_json, target_object, expected_json, critical_error_codes_json,
      time_limits_json, instructor_note, status, created_at, updated_at)
     VALUES (@bankRowId, @cardCode, 1, @paper, @scenarioCode, @title, @difficulty, 0, 0,
      @visitorJson, @followUpsJson, @openMaterialsJson, '', @expectedJson,
      @criticalErrorCodesJson, @timeLimitsJson, NULL, 'enabled', @now, @now)`
  );
  const insertEvidence = db.prepare(
    `INSERT OR IGNORE INTO training_card_evidence (card_id, material_code, chunk_id, section_title,
      supports_json, snapshot_chunk_hash, is_valid)
     VALUES (@cardId, @materialCode, @chunkId, @sectionTitle, @supportsJson, NULL, 1)`
  );
  // training_card_evidence 无 UNIQUE 约束，INSERT OR IGNORE 不去重；
  // 重复导入前先按 (card_id, material_code, chunk_id) 检查存在性，保证行数幂等（T-112 Fix-3）。
  const evidenceExists = db.prepare(
    "SELECT 1 FROM training_card_evidence WHERE card_id = ? AND material_code = ? AND chunk_id = ? LIMIT 1"
  );
  for (const version of versions) {
    insertBank.run({ bankId: SIM_BANK_ID, version, now });
    const bankRowId = db
      .prepare("SELECT row_id FROM training_banks WHERE bank_id = ? AND version = ?")
      .get(SIM_BANK_ID, version).row_id;
    for (const row of bankCards.filter((card) => card.bank_version === version)) {
      insertCard.run({
        bankRowId,
        cardCode: row.card_id,
        paper: row.paper,
        scenarioCode: SCENARIO_NAME_TO_CODE[row.type] || row.type,
        title: row.title,
        difficulty: toNullableInt(row.difficulty) ?? 1,
        visitorJson: JSON.stringify({ personaHint: "", question: row.question, tone: "" }),
        followUpsJson: JSON.stringify(
          row.follow_up ? [{ text: row.follow_up, trigger: row.follow_up_trigger || "" }] : []
        ),
        openMaterialsJson: JSON.stringify(
          String(row.open_materials || "").split(",").map((code) => code.trim()).filter(Boolean)
        ),
        expectedJson: JSON.stringify({
          facts: [],
          scopeNote: "",
          conflict: [],
          missing: "",
          pending: row.pending_item
            ? {
                item: row.pending_item,
                reasonCode: row.pending_reason || "",
                replySlaHours: toNullableInt(row.reply_sla_hours) ?? 24
              }
            : null,
          transfer: row.transfer_target
            ? { target: row.transfer_target, critical: toFlag(row.transfer_critical) === 1 }
            : null
        }),
        criticalErrorCodesJson: JSON.stringify(
          String(row.critical_errors || "").split("|").map((code) => code.trim()).filter(Boolean)
        ),
        timeLimitsJson: JSON.stringify({
          firstAnswerMs: (toNullableInt(row.first_answer_limit_s) ?? 15) * 1000,
          totalMs: (toNullableInt(row.total_s) ?? 240) * 1000
        }),
        now
      });
    }
    const cardRows = db
      .prepare("SELECT id, card_code, visitor_json, follow_ups_json FROM training_cards WHERE bank_row_id = ?")
      .all(bankRowId);
    for (const card of cardRows) cardIdsByCode.set(`${version}:${card.card_code}`, card);
  }
  for (const row of bankEvidence) {
    const card = cardIdsByCode.get(`${row.bank_version}:${row.card_id}`);
    if (!card) {
      warnings.push(`bank_evidence 引用了未知题卡 ${row.bank_version}:${row.card_id}，已跳过`);
      continue;
    }
    if (evidenceExists.get(card.id, row.doc, row.chunk_id)) continue;
    insertEvidence.run({
      cardId: card.id,
      materialCode: row.doc,
      chunkId: row.chunk_id,
      sectionTitle: row.section || null,
      supportsJson: JSON.stringify(
        String(row.supports || "").split("|").map((key) => key.trim()).filter(Boolean)
      )
    });
  }
  // ---- 2. 参与者 → admin_users（INSERT OR IGNORE，不覆盖既有账号）与对照批次 ----
  let participants = await readCsv(resolve(dir, "participants.csv"));
  if (limitParticipants && limitParticipants > 0) {
    participants = participants.slice(0, limitParticipants);
  }
  const participantIds = new Set(participants.map((row) => row.pid));
  const insertAccount = db.prepare(
    `INSERT OR IGNORE INTO admin_users (id, username, password_hash, display_name, role, status, created_at)
     VALUES (@id, @username, @passwordHash, @displayName, @role, 'active', @createdAt)`
  );
  batchedTransaction(db, participants, (batch) => {
    for (const row of batch) {
      insertAccount.run({
        id: row.pid,
        username: row.pid,
        passwordHash: simPasswordHash,
        displayName: `模拟学员 ${row.pid}`,
        role: "trainee",
        createdAt: new Date().toISOString()
      });
    }
  });
  const cohortName = `sim-${basename(dir)}`;
  db.prepare(
    `INSERT INTO training_cohorts (name, started_at)
     SELECT ?, ?
     WHERE NOT EXISTS (SELECT 1 FROM training_cohorts WHERE name = ?)`
  ).run(cohortName, now, cohortName);
  const cohortId = db.prepare("SELECT id FROM training_cohorts WHERE name = ?").get(cohortName).id;
  const insertCohortMember = db.prepare(
    `INSERT OR IGNORE INTO training_cohort_members (cohort_id, trainee_id, group_label, pair_id)
     VALUES (@cohortId, @traineeId, @groupLabel, @pairId)`
  );
  batchedTransaction(db, participants, (batch) => {
    for (const row of batch) {
      insertCohortMember.run({
        cohortId,
        traineeId: row.pid,
        groupLabel: row.arm || "control",
        pairId: row.pair_id || null
      });
    }
  });
  // ---- 3. 场次 → training_sessions ----
  const allTests = await readCsv(resolve(dir, "tests.csv"));
  const tests = allTests.filter((row) => !limitParticipants || participantIds.has(row.pid));
  const sessionIdsByTestId = new Map();
  const insertSession = db.prepare(
    `INSERT INTO training_sessions (title, mode, purpose, group_label, bank_row_id, paper,
      settings_json, status, started_at, created_by, created_at)
     VALUES (@title, @mode, @purpose, @groupLabel, @bankRowId, @paper, @settingsJson,
       'closed', @startedAt, 'sim-import', @now)`
  );
  const bankRowIdByVersion = new Map(
    db.prepare("SELECT row_id, version FROM training_banks WHERE bank_id = ?").all(SIM_BANK_ID)
      .map((row) => [row.version, row.row_id])
  );
  batchedTransaction(db, tests, (batch) => {
    for (const row of batch) {
      const existing = db.prepare("SELECT id FROM training_sessions WHERE title = ?").get(row.test_id);
      if (existing) {
        sessionIdsByTestId.set(row.test_id, existing.id);
        continue;
      }
      const stageMeta = STAGE_TO_MODE_PAPER[row.stage] || STAGE_TO_MODE_PAPER.pre;
      const bankRowId = bankRowIdByVersion.get(row.bank_version);
      if (!bankRowId) {
        warnings.push(`场次 ${row.test_id} 引用了未知题库版本 ${row.bank_version}，已跳过`);
        continue;
      }
      const result = insertSession.run({
        title: row.test_id,
        mode: stageMeta.mode,
        purpose: row.stage,
        groupLabel: row.arm || null,
        bankRowId,
        paper: stageMeta.paper,
        settingsJson: JSON.stringify({
          nCards: toNullableInt(row.n_cards) ?? 8,
          nSubmitted: toNullableInt(row.n_submitted) ?? 0,
          nFirstAnswerPass: toNullableInt(row.n_first_answer_pass) ?? 0,
          nSheetPass: toNullableInt(row.n_sheet_pass) ?? 0,
          testPass: toFlag(row.test_pass)
        }),
        startedAt: parseBeijingMs(row.test_date) ?? now,
        now
      });
      sessionIdsByTestId.set(row.test_id, result.lastInsertRowid);
    }
  });
  // ---- 4. 答卷 → training_sheets ----
  const allSheets = await readCsv(resolve(dir, "answer_sheets.csv"));
  const sheets = allSheets.filter((row) => !limitParticipants || participantIds.has(row.pid));
  const insertSheet = db.prepare(
    `INSERT OR IGNORE INTO training_sheets (sheet_code, session_id, trainee_id, slot, card_id,
      card_code, bank_version, index_version, card_snapshot_json, state, first_answer_limit_ms,
      total_limit_ms, t_first_ms, t_draft_ms, t_final_ms, t_total_ms, prompt_used,
      first_answer_kind, follow_up_happened, retrieval_count, pending_registered, transferred,
      transfer_target, transcript_missing, over_time, submitted_at)
     VALUES (@sheetCode, @sessionId, @traineeId, @slot, @cardId, @cardCode, @bankVersion,
      'sim-import', @cardSnapshotJson, @state, @firstAnswerLimitMs, @totalLimitMs, @tFirstMs,
      @tDraftMs, @tFinalMs, @tTotalMs, @promptUsed, @firstAnswerKind, @followUpHappened,
      @retrievalCount, @pendingRegistered, @transferred, @transferTarget, @transcriptMissing,
      @overTime, @submittedAt)`
  );
  const skippedSheets = [];
  batchedTransaction(db, sheets, (batch) => {
    for (const row of batch) {
      const sessionId = sessionIdsByTestId.get(row.test_id);
      const card = cardIdsByCode.get(`${row.bank_version}:${row.card_id}`);
      if (!sessionId || !card) {
        skippedSheets.push(row.sheet_no);
        continue;
      }
      const submitted = toFlag(row.submitted);
      const startedMs = parseBeijingMs(row.ts_start);
      const tTotalMs = toNullableInt(row.t_total_ms);
      insertSheet.run({
        sheetCode: row.sheet_id,
        sessionId,
        traineeId: row.pid,
        slot: toNullableInt(row.slot) ?? 0,
        cardId: card.id,
        cardCode: row.card_id,
        bankVersion: row.bank_version,
        cardSnapshotJson: JSON.stringify({
          cardCode: row.card_id,
          scenarioCode: SCENARIO_NAME_TO_CODE[row.scenario_type] || row.scenario_type,
          question: JSON.parse(card.visitor_json).question || "",
          followUps: JSON.parse(card.follow_ups_json || "[]"),
          sim: {
            mode: row.mode,
            arm: row.arm,
            stage: row.stage,
            pairId: row.pair_id,
            visitorAgeBand: row.visitor_age_band,
            visitorGender: row.visitor_gender,
            visitorGroupSize: row.visitor_group_size,
            visitorParty: row.visitor_party,
            visitorEmotion: row.visitor_emotion,
            visitorUrgency: row.visitor_urgency,
            visitWindow: row.visit_window,
            modality: row.modality,
            evidenceCorrect: toFlag(row.evidence_correct),
            draftConfirmed: toFlag(row.draft_confirmed)
          }
        }),
        state: submitted ? "SUBMITTED" : "ABORTED",
        firstAnswerLimitMs: (toNullableInt(row.first_answer_limit_s) ?? 15) * 1000,
        totalLimitMs: (toNullableInt(row.total_limit_s) ?? 240) * 1000,
        tFirstMs: toNullableInt(row.t_first_ms),
        tDraftMs: toNullableInt(row.t_draft_ms),
        tFinalMs: toNullableInt(row.t_final_ms),
        tTotalMs,
        promptUsed: toFlag(row.prompt_used),
        firstAnswerKind: row.first_answer_kind || null,
        followUpHappened: toFlag(row.follow_up_happened),
        retrievalCount: toNullableInt(row.retrieval_count) ?? 0,
        pendingRegistered: toFlag(row.pending_registered),
        transferred: toFlag(row.transferred),
        transferTarget: row.transfer_target && row.transfer_target !== "-" ? row.transfer_target : null,
        transcriptMissing: toFlag(row.transcript_missing),
        overTime: toFlag(row.over_time),
        submittedAt: submitted && startedMs && tTotalMs != null ? startedMs + tTotalMs : null
      });
    }
  });
  if (skippedSheets.length) {
    warnings.push(`${skippedSheets.length} 份答卷因场次或题卡缺失被跳过（如 ${skippedSheets.slice(0, 3).join(", ")}）`);
  }
  // ---- 5. 操作事件 → training_events（记录追问触发时刻供轮次表使用） ----
  const eventFiles = (await readdir(dir))
    .filter((name) => /^operation_events_part.*\.csv$/.test(name))
    .sort();
  const insertEvent = db.prepare(
    `INSERT OR IGNORE INTO training_events (sheet_id, seq, event_uid, type, actor, modality,
      target, payload_json, client_t_ms, server_ts, client_seq, created_at)
     VALUES (@sheetId, @seq, @eventUid, @type, @actor, @modality, @target, @payloadJson,
      @clientTMs, @serverTs, @clientSeq, @createdAt)`
  );
  const sheetIdByCode = new Map(
    db.prepare("SELECT id, sheet_code FROM training_sheets").all().map((row) => [row.sheet_code, row.id])
  );
  // operation_events / scores / reviews / answer_texts / pending / transfers 各表以数字 sheet_no 关联
  const sheetIdByNo = new Map(
    sheets
      .map((row) => [row.sheet_no, sheetIdByCode.get(row.sheet_id)])
      .filter(([, id]) => id != null)
  );
  const followupTriggerMs = new Map(); // sheet_id → FU_TRIGGER 的相对时刻
  let eventRowCount = 0;
  let eventInserted = 0;
  for (const fileName of eventFiles) {
    const rows = await readCsv(resolve(dir, fileName));
    eventRowCount += rows.length;
    batchedTransaction(db, rows, (batch) => {
      for (const row of batch) {
        const sheetId = sheetIdByNo.get(row.sheet_no);
        if (!sheetId) continue;
        const tMs = toNullableInt(row.t_ms);
        const inserted = insertEvent.run({
          sheetId,
          seq: toNullableInt(row.seq) ?? 0,
          eventUid: `sim-${row.event_no}`,
          type: row.event_type,
          actor: ACTOR_MAP[row.actor] || row.actor,
          modality: row.modality || "none",
          target: row.target && row.target !== "-" ? row.target : null,
          payloadJson: row.payload && row.payload !== "-" ? row.payload : null,
          clientTMs: tMs,
          serverTs: toNullableInt(row.ts_ms) ?? now,
          clientSeq: null,
          createdAt: toNullableInt(row.ts_ms) ?? now
        });
        eventInserted += inserted.changes;
        if (row.event_type === "FU_TRIGGER" && tMs != null && !followupTriggerMs.has(sheetId)) {
          followupTriggerMs.set(sheetId, tMs);
        }
      }
    });
  }
  // ---- 6. 作答文本 → training_turns（问句 / 首答 / 追问 / 最终答复） ----
  const answerTexts = (await readCsv(resolve(dir, "answer_texts.csv"))).filter(
    (row) => sheetIdByNo.has(row.sheet_no)
  );
  const insertTurn = db.prepare(
    `INSERT OR IGNORE INTO training_turns (id, sheet_id, seq_no, role, kind, text, t_ms, created_at)
     VALUES (@id, @sheetId, @seqNo, @role, @kind, @text, @tMs, @createdAt)`
  );
  const cardMetaBySheet = new Map();
  const snapshotRows = db.prepare("SELECT id, card_code, card_snapshot_json FROM training_sheets").all();
  for (const row of snapshotRows) {
    cardMetaBySheet.set(row.id, JSON.parse(row.card_snapshot_json || "{}"));
  }
  let turnCount = 0;
  batchedTransaction(db, answerTexts, (batch) => {
    for (const row of batch) {
      const sheetId = sheetIdByNo.get(row.sheet_no);
      if (!sheetId) continue;
      const meta = cardMetaBySheet.get(sheetId) || {};
      const sheetRow = db
        .prepare("SELECT t_first_ms, t_final_ms, follow_up_happened FROM training_sheets WHERE id = ?")
        .get(sheetId);
      const createdAt = Date.now();
      const turns = [
        {
          id: `turn-sim-${row.sheet_no}-1`,
          sheetId,
          seqNo: 1,
          role: "dh",
          kind: "question",
          text: String(meta.question || ""),
          tMs: 0
        },
        {
          id: `turn-sim-${row.sheet_no}-2`,
          sheetId,
          seqNo: 2,
          role: "trainee",
          kind: "first_answer",
          text: String(row.first_answer_text || ""),
          tMs: sheetRow?.t_first_ms ?? null
        }
      ];
      if (sheetRow?.follow_up_happened && Array.isArray(meta.followUps) && meta.followUps[0]?.text) {
        turns.push({
          id: `turn-sim-${row.sheet_no}-3`,
          sheetId,
          seqNo: 3,
          role: "dh",
          kind: "followup",
          text: String(meta.followUps[0].text),
          tMs: followupTriggerMs.get(sheetId) ?? null
        });
      }
      if (row.final_reply_text) {
        turns.push({
          id: `turn-sim-${row.sheet_no}-4`,
          sheetId,
          seqNo: 4,
          role: "trainee",
          kind: "final_reply",
          text: String(row.final_reply_text),
          tMs: sheetRow?.t_final_ms ?? null
        });
      }
      for (const turn of turns) {
        insertTurn.run({ ...turn, createdAt });
        turnCount += 1;
      }
    }
  });
  // ---- 7. 三层评分与复核 → training_scores ----
  const insertScore = db.prepare(
    `INSERT OR IGNORE INTO training_scores (sheet_id, layer, rater_id, rater_role, items_json, total,
      critical_codes, process_codes, sheet_pass, routed_to_manual, review_time_ms,
      n_machine_changed, n_disputed_items, reason_codes, review_outcome, retrain_json,
      profile_id, profile_version, engine_version, signed_by, signed_at, created_at)
     VALUES (@sheetId, @layer, @raterId, @raterRole, @itemsJson, @total, @criticalCodes,
      @processCodes, @sheetPass, @routedToManual, @reviewTimeMs, @nMachineChanged,
      @nDisputedItems, @reasonCodes, @reviewOutcome, NULL, 'default', 1, 'sim-import',
      @signedBy, @signedAt, @createdAt)`
  );
  const machineScores = await readCsv(resolve(dir, "scores_machine.csv"));
  const raterScores = await readCsv(resolve(dir, "scores_raters.csv"));
  const finalScores = await readCsv(resolve(dir, "scores_final.csv"));
  const reviews = await readCsv(resolve(dir, "reviews.csv"));
  const reviewByKey = new Map(
    reviews.map((row) => [`${row.sheet_no}|${row.rater_id}|${row.role}`, row])
  );
  let machineCount = 0;
  let raterCount = 0;
  let finalCount = 0;
  batchedTransaction(db, machineScores, (batch) => {
    for (const row of batch) {
      const sheetId = sheetIdByNo.get(row.sheet_no);
      if (!sheetId) continue;
      const { items, total } = toItems(row);
      insertScore.run({
        sheetId,
        layer: "machine",
        raterId: null,
        raterRole: null,
        itemsJson: JSON.stringify(items),
        total,
        criticalCodes: null,
        processCodes: null,
        sheetPass: toFlag(row.machine_sheet_verdict),
        routedToManual: 0,
        reviewTimeMs: null,
        nMachineChanged: null,
        nDisputedItems: null,
        reasonCodes: null,
        reviewOutcome: null,
        signedBy: null,
        signedAt: null,
        createdAt: now
      });
      machineCount += 1;
    }
  });
  batchedTransaction(db, raterScores, (batch) => {
    for (const row of batch) {
      const sheetId = sheetIdByNo.get(row.sheet_no);
      if (!sheetId) continue;
      const { items, total } = toItems(row);
      const review = reviewByKey.get(`${row.sheet_no}|${row.rater_id}|${row.role}`);
      const reviewTimeMs = review ? toNullableNumber(review.review_time_s) : null;
      insertScore.run({
        sheetId,
        layer: "rater",
        raterId: row.rater_id,
        raterRole: row.role === "b" ? "b" : "a",
        itemsJson: JSON.stringify(items),
        total,
        criticalCodes: null,
        processCodes: null,
        sheetPass: toFlag(row.sheet_verdict),
        routedToManual: review ? toFlag(review.routed_to_manual) : 0,
        reviewTimeMs: reviewTimeMs != null ? Math.round(reviewTimeMs * 1000) : null,
        nMachineChanged: review ? toNullableInt(review.n_machine_changed) : null,
        nDisputedItems: review ? toNullableInt(review.n_disputed_items) : null,
        reasonCodes: null,
        reviewOutcome: review?.review_outcome || null,
        signedBy: null,
        signedAt: null,
        createdAt: now
      });
      raterCount += 1;
    }
  });
  batchedTransaction(db, finalScores, (batch) => {
    for (const row of batch) {
      const sheetId = sheetIdByNo.get(row.sheet_no);
      if (!sheetId) continue;
      const { items, total } = toItems(row);
      insertScore.run({
        sheetId,
        layer: "final",
        raterId: null,
        raterRole: null,
        itemsJson: JSON.stringify(items),
        total,
        criticalCodes: row.critical_error_codes && row.critical_error_codes !== "-"
          ? row.critical_error_codes
          : null,
        processCodes: row.process_defect_codes && row.process_defect_codes !== "-"
          ? row.process_defect_codes
          : null,
        sheetPass: toFlag(row.sheet_pass),
        routedToManual: 0,
        reviewTimeMs: null,
        nMachineChanged: null,
        nDisputedItems: null,
        reasonCodes: null,
        reviewOutcome: "signed",
        signedBy: "sim-import",
        signedAt: now,
        createdAt: now
      });
      finalCount += 1;
    }
  });
  // ---- 8. 待核登记与转交 ----
  const pendingRows = (await readCsv(resolve(dir, "pending_registrations.csv"))).filter(
    (row) => sheetIdByNo.has(row.sheet_no)
  );
  const insertPending = db.prepare(
    `INSERT INTO training_pending_items (sheet_id, required, registered, unnecessary, item,
      reason_code, sla_hours, registered_at, status, resolved_at, resolution_source, fed_back)
     SELECT @sheetId, @required, @registered, @unnecessary, @item, @reasonCode, @slaHours,
      @registeredAt, @status, @resolvedAt, @resolutionSource, @fedBack
     WHERE NOT EXISTS (
       SELECT 1 FROM training_pending_items
       WHERE sheet_id = @sheetId AND item = @item AND reason_code IS @reasonCode
     )`
  );
  batchedTransaction(db, pendingRows, (batch) => {
    for (const row of batch) {
      insertPending.run({
        sheetId: sheetIdByNo.get(row.sheet_no),
        required: toFlag(row.required),
        registered: toFlag(row.registered),
        unnecessary: toFlag(row.unnecessary),
        item: row.item || "",
        reasonCode: row.reason_code || null,
        slaHours: toNullableInt(row.sla_hours),
        registeredAt: parseBeijingMs(row.registered_at),
        status: row.status === "resolved" ? "resolved" : "open",
        resolvedAt: parseBeijingMs(row.resolved_at),
        resolutionSource: row.resolution_source && row.resolution_source !== "-" ? row.resolution_source : null,
        fedBack: toFlag(row.fed_back_to_trainee)
      });
    }
  });
  summary.training_pending_items_source = pendingRows.length;
  summary.training_pending_items = db.prepare("SELECT COUNT(*) AS n FROM training_pending_items").get().n;

  const transferRows = (await readCsv(resolve(dir, "transfers.csv"))).filter(
    (row) => sheetIdByNo.has(row.sheet_no)
  );
  const insertTransfer = db.prepare(
    `INSERT INTO training_transfers (sheet_id, required, performed, target_required, target_actual,
      correct, unnecessary, critical, delay_ms)
     SELECT @sheetId, @required, @performed, @targetRequired, @targetActual, @correct,
      @unnecessary, @critical, @delayMs
     WHERE NOT EXISTS (
       SELECT 1 FROM training_transfers
       WHERE sheet_id = @sheetId AND ifnull(target_required,'') = ifnull(@targetRequired,'')
         AND ifnull(target_actual,'') = ifnull(@targetActual,'')
     )`
  );
  batchedTransaction(db, transferRows, (batch) => {
    for (const row of batch) {
      const delayS = toNullableNumber(row.delay_s);
      insertTransfer.run({
        sheetId: sheetIdByNo.get(row.sheet_no),
        required: toFlag(row.required),
        performed: toFlag(row.transferred),
        targetRequired: row.target_required && row.target_required !== "-" ? row.target_required : null,
        targetActual: row.target_actual && row.target_actual !== "-" ? row.target_actual : null,
        correct: toFlag(row.correct),
        unnecessary: toFlag(row.unnecessary),
        critical: toFlag(row.critical),
        delayMs: delayS != null ? Math.round(delayS * 1000) : null
      });
    }
  });
  summary.training_transfers_source = transferRows.length;
  summary.training_transfers = db.prepare("SELECT COUNT(*) AS n FROM training_transfers").get().n;

  // ---- 9. 评分人账号（来自评分表） ----
  const raterIds = [...new Set(raterScores.map((row) => row.rater_id).filter(Boolean))];
  batchedTransaction(db, raterIds, (batch) => {
    for (const raterId of batch) {
      insertAccount.run({
        id: raterId,
        username: raterId,
        passwordHash: simPasswordHash,
        displayName: `模拟评分人 ${raterId}`,
        role: "instructor",
        createdAt: new Date().toISOString()
      });
    }
  });
  summary.admin_users_raters = raterIds.length;

  // ---- 10. 为已交卷答卷回填封存哈希（与 T-206 computeSealHash 同一规范化格式） ----
  const submittedSheets = db
    .prepare("SELECT id FROM training_sheets WHERE state = 'SUBMITTED' AND seal_hash IS NULL")
    .all();
  const eventRowsStmt = db.prepare(
    "SELECT seq, event_uid, type, actor, modality, target, payload_json, client_t_ms, server_ts FROM training_events WHERE sheet_id = ? ORDER BY seq ASC"
  );
  const updateSeal = db.prepare("UPDATE training_sheets SET seal_hash = ? WHERE id = ?");
  let sealedCount = 0;
  db.transaction(() => {
    for (const sheet of submittedSheets) {
      const eventRows = eventRowsStmt.all(sheet.id);
      if (eventRows.length === 0) continue;
      updateSeal.run(computeSealHash(eventRows), sheet.id);
      sealedCount += 1;
    }
  })();
  // ---- 11. 汇总：以数据库实际行数为准，附源文件行数供核对 ----
  const dbCount = (table) => db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;
  summary.training_banks_source = versions.length;
  summary.training_banks = dbCount("training_banks");
  summary.training_cards_source = bankCards.length;
  summary.training_cards = dbCount("training_cards");
  summary.training_card_evidence_source = bankEvidence.length;
  summary.training_card_evidence = dbCount("training_card_evidence");
  summary.admin_users_trainees = participants.length;
  summary.training_cohort_members = dbCount("training_cohort_members");
  summary.training_sessions_source = tests.length;
  summary.training_sessions = dbCount("training_sessions");
  summary.training_sheets_source = sheets.length;
  summary.training_sheets = dbCount("training_sheets");
  summary.training_events_source = eventRowCount;
  summary.training_events = dbCount("training_events");
  summary.training_turns = dbCount("training_turns");
  summary.training_scores_source = machineCount + raterCount + finalCount;
  summary.training_scores = dbCount("training_scores");
  summary.training_scores_machine_source = machineCount;
  summary.training_scores_raters_source = raterCount;
  summary.training_scores_final_source = finalCount;
  summary.admin_users_raters = raterIds.length;
  summary.seal_hash_backfilled = sealedCount;

  return { summary, warnings };
}

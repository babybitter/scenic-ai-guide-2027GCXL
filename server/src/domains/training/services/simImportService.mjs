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
 *
 * T-406 流式改造（24,000 人大档 ~838MB、511 万事件适配）：
 * - 全部 CSV 改为 `createReadStream` 流式逐行读取（RFC4180 状态机，支持引号内换行
 *   与跨 chunk 边界），按 `BATCH_SIZE` 分批事务写入，杜绝整文件读入内存；
 * - 热点循环内的 `db.prepare`（场次按标题查询、答卷计时列查询）提升到循环外预编译；
 * - 44 万份答卷封存哈希回填由单超大事务改为按 2,000 份分批事务（哈希算法与
 *   `eventSeal.mjs` 逐字节一致）；
 * - 复核表改走 SQLite TEMP 表 JOIN（原内存 Map 对 80 万行复核记录峰值过高）；
 * - 题卡话术元数据按 card_code 建 ≤24 条小映射，替代全量答卷快照大映射。
 */
import { createReadStream } from "node:fs";
import { readdir } from "node:fs/promises";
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
 * @description 封存哈希回填的每批答卷数（分批事务，避免 44 万份单事务巨量 WAL）。
 * @type {number}
 */
const SEAL_BATCH_SIZE = 2000;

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
 * 保留用于小体量内联解析与既有调用方兼容；大体量文件请用 `streamCsvRecords`。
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
 * @description 流式逐行读取 RFC4180 CSV（createReadStream + 跨 chunk 状态机）。
 * 支持引号包裹字段、双引号转义、引号内换行、`\r\n`/`\n` 行尾与跨 chunk 截断；
 * 首行为表头，之后每行以 `{表头: 值}` 对象回调 `onRecord`。
 * @param {string} filePath CSV 文件路径。
 * @param {(record: Record<string, string>, index: number) => void|Promise<void>} onRecord 行回调。
 * @returns {Promise<{header: string[], dataRows: number}>} 表头与数据行数。
 */
export function streamCsvRecords(filePath, onRecord) {
  return new Promise((resolvePromise, rejectPromise) => {
    const stream = createReadStream(filePath, { encoding: "utf8" });
    // 跨 chunk 状态：row/field/inQuotes 由 consume 闭包持久，无需残片重放。
    let row = [];
    let field = "";
    let inQuotes = false;
    let header = null;
    let dataRows = 0;

    /**
     * @description 消化一段文本（可含多行与引号内换行），状态跨调用保持。
     * @param {string} text 文本片段。
     * @returns {Promise<void>} 行回调可能异步。
     */
    async function consume(text) {
      let position = 0;
      const length = text.length;
      while (position < length) {
        if (inQuotes) {
          // 引号内：找到下一个双引号（"" 转义成对处理）。
          const quoteIndex = text.indexOf('"', position);
          if (quoteIndex === -1) {
            field += text.slice(position);
            position = length;
            break;
          }
          field += text.slice(position, quoteIndex);
          if (text[quoteIndex + 1] === '"') {
            field += '"';
            position = quoteIndex + 2;
          } else {
            inQuotes = false;
            position = quoteIndex + 1;
          }
          continue;
        }
        const nextQuote = text.indexOf('"', position);
        const nextComma = text.indexOf(",", position);
        const nextLf = text.indexOf("\n", position);
        // 取最近的分隔符；都不存在则整段并入字段。
        let next = length;
        let kind = "end";
        if (nextQuote !== -1 && nextQuote < next) { next = nextQuote; kind = "quote"; }
        if (nextComma !== -1 && nextComma < next) { next = nextComma; kind = "comma"; }
        if (nextLf !== -1 && nextLf < next) { next = nextLf; kind = "lf"; }
        field += text.slice(position, next);
        position = next;
        if (kind === "quote") {
          inQuotes = true;
          position += 1;
        } else if (kind === "comma") {
          row.push(field);
          field = "";
          position += 1;
        } else if (kind === "lf") {
          position += 1;
          row.push(field);
          field = "";
          // 行尾归一：剔除行尾 \r（\r\n 场景）。
          const lastCell = row[row.length - 1];
          if (typeof lastCell === "string" && lastCell.endsWith("\r")) {
            row[row.length - 1] = lastCell.slice(0, -1);
          }
          if (header === null) {
            header = row.map((name) => String(name).trim());
            if (header[0] && header[0].charCodeAt(0) === 0xfeff) header[0] = header[0].slice(1);
          } else if (row.length > 1 || row[0] !== "") {
            const record = {};
            for (let index = 0; index < header.length; index += 1) {
              record[header[index]] = row[index] ?? "";
            }
            await onRecord(record, dataRows);
            dataRows += 1;
          }
          row = [];
        } else {
          position = length;
        }
      }
    }

    stream.on("data", (chunk) => {
      // 暂停流，逐行消化后恢复（回调可能写库，背压交给流控制）。
      stream.pause();
      consume(chunk)
        .then(() => {
          stream.resume();
        })
        .catch((error) => {
          stream.destroy();
          rejectPromise(error);
        });
    });
    stream.on("end", () => {
      const finish = async () => {
        // 文件末行无换行符的收尾。
        if (field !== "" || row.length > 0) {
          row.push(field);
          field = "";
          const lastCell = row[row.length - 1];
          if (typeof lastCell === "string" && lastCell.endsWith("\r")) {
            row[row.length - 1] = lastCell.slice(0, -1);
          }
          if (header === null) {
            header = row.map((name) => String(name).trim());
          } else if (row.length > 1 || row[0] !== "") {
            const record = {};
            for (let index = 0; index < header.length; index += 1) {
              record[header[index]] = row[index] ?? "";
            }
            await onRecord(record, dataRows);
            dataRows += 1;
          }
          row = [];
        }
        resolvePromise({ header: header || [], dataRows });
      };
      finish().catch((error) => rejectPromise(error));
    });
    stream.on("error", (error) => rejectPromise(error));
  });
}

/**
 * @description 创建分批事务写入器：缓冲行数达到 BATCH_SIZE 时以单事务刷盘。
 * @param {import("better-sqlite3").Database} db 数据库实例。
 * @param {(row: Record<string, string>) => void} rowHandler 行处理器（事务内执行）。
 * @param {number} [batchSize=BATCH_SIZE] 批大小。
 * @returns {{add: (row: Record<string, string>) => void, end: () => number, buffered: () => number}} 写入器。
 */
function createBatchWriter(db, rowHandler, batchSize = BATCH_SIZE) {
  let buffer = [];
  let bufferedTotal = 0;
  const flush = () => {
    if (buffer.length === 0) return 0;
    const batch = buffer;
    buffer = [];
    db.transaction(() => {
      for (const row of batch) rowHandler(row);
    })();
    return batch.length;
  };
  return {
    add(row) {
      buffer.push(row);
      bufferedTotal += 1;
      if (buffer.length >= batchSize) flush();
    },
    end() {
      flush();
      return bufferedTotal;
    },
    buffered: () => buffer.length
  };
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
  const now = Date.now();
  const matchParticipant = (row) => !limitParticipants || limitParticipants <= 0 || participantIds.has(row.pid);

  const phaseStart = Date.now();
  const logPhase = (name, extra = "") => console.error();
  console.error("[sim-import] 开始导入", dir);
  // ---- 1. 题库扁平表 → training_banks / training_cards / training_card_evidence ----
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
  const bankRowIdByVersion = new Map(
    db.prepare("SELECT row_id, version FROM training_banks WHERE bank_id = ?").all(SIM_BANK_ID)
      .map((row) => [row.version, row.row_id])
  );
  const cardIdsByCode = new Map(); // `${bank_version}:${card_id}` → { id, card_code, visitor_json, follow_ups_json }
  let bankCardsSourceRows = 0;
  let bankVersionsTouched = new Set();
  await streamCsvRecords(resolve(dir, "bank_cards.csv"), (row) => {
    bankCardsSourceRows += 1;
    const version = row.bank_version;
    bankVersionsTouched.add(version);
  });
  // 题库与题卡按版本幂等写入（小表，单事务足够）。
  db.transaction(() => {
    for (const version of bankVersionsTouched) {
      insertBank.run({ bankId: SIM_BANK_ID, version, now });
      const bankRowId = db
        .prepare("SELECT row_id FROM training_banks WHERE bank_id = ? AND version = ?")
        .get(SIM_BANK_ID, version).row_id;
      bankRowIdByVersion.set(version, bankRowId);
    }
  })();
  const cardWriter = createBatchWriter(db, (row) => {
    const bankRowId = bankRowIdByVersion.get(row.bank_version);
    if (!bankRowId) return;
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
  });
  await streamCsvRecords(resolve(dir, "bank_cards.csv"), (row) => cardWriter.add(row));
  cardWriter.end();
  for (const [version, bankRowId] of bankRowIdByVersion) {
    const cardRows = db
      .prepare("SELECT id, card_code, visitor_json, follow_ups_json FROM training_cards WHERE bank_row_id = ?")
      .all(bankRowId);
    for (const card of cardRows) cardIdsByCode.set(`${version}:${card.card_code}`, card);
  }
  let bankEvidenceSourceRows = 0;
  const evidenceWriter = createBatchWriter(db, (row) => {
    const card = cardIdsByCode.get(`${row.bank_version}:${row.card_id}`);
    if (!card) {
      warnings.push(`bank_evidence 引用了未知题卡 ${row.bank_version}:${row.card_id}，已跳过`);
      return;
    }
    if (evidenceExists.get(card.id, row.doc, row.chunk_id)) return;
    insertEvidence.run({
      cardId: card.id,
      materialCode: row.doc,
      chunkId: row.chunk_id,
      sectionTitle: row.section || null,
      supportsJson: JSON.stringify(
        String(row.supports || "").split("|").map((key) => key.trim()).filter(Boolean)
      )
    });
  });
  await streamCsvRecords(resolve(dir, "bank_evidence.csv"), (row) => {
    bankEvidenceSourceRows += 1;
    evidenceWriter.add(row);
  });
  evidenceWriter.end();

  logPhase("1.题库/题卡/证据");
  // ---- 2. 参与者 → admin_users（INSERT OR IGNORE，不覆盖既有账号）与对照批次 ----
  const insertAccount = db.prepare(
    `INSERT OR IGNORE INTO admin_users (id, username, password_hash, display_name, role, status, created_at)
     VALUES (@id, @username, @passwordHash, @displayName, @role, 'active', @createdAt)`
  );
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
  const participantIds = new Set();
  let participantsSourceRows = 0;
  const accountWriter = createBatchWriter(db, (row) => {
    insertAccount.run({
      id: row.pid,
      username: row.pid,
      passwordHash: simPasswordHash,
      displayName: `模拟学员 ${row.pid}`,
      role: "trainee",
      createdAt: new Date().toISOString()
    });
  });
  const cohortWriter = createBatchWriter(db, (row) => {
    insertCohortMember.run({
      cohortId,
      traineeId: row.pid,
      groupLabel: row.arm || "control",
      pairId: row.pair_id || null
    });
  });
  await streamCsvRecords(resolve(dir, "participants.csv"), (row) => {
    if (limitParticipants && limitParticipants > 0 && participantIds.size >= limitParticipants) return;
    participantsSourceRows += 1;
    participantIds.add(row.pid);
    accountWriter.add(row);
    cohortWriter.add(row);
  });
  accountWriter.end();
  cohortWriter.end();

  logPhase("2.参与者/批次");
  // ---- 3. 场次 → training_sessions（热点查询提升到循环外预编译，T-406） ----
  const selectSessionIdByTitle = db.prepare("SELECT id FROM training_sessions WHERE title = ?");
  const insertSession = db.prepare(
    `INSERT INTO training_sessions (title, mode, purpose, group_label, bank_row_id, paper,
      settings_json, status, started_at, created_by, created_at)
     VALUES (@title, @mode, @purpose, @groupLabel, @bankRowId, @paper, @settingsJson,
       'closed', @startedAt, 'sim-import', @now)`
  );
  const sessionIdsByTestId = new Map();
  let testsSourceRows = 0;
  const sessionWriter = createBatchWriter(db, (row) => {
    const existing = selectSessionIdByTitle.get(row.test_id);
    if (existing) {
      sessionIdsByTestId.set(row.test_id, existing.id);
      return;
    }
    const stageMeta = STAGE_TO_MODE_PAPER[row.stage] || STAGE_TO_MODE_PAPER.pre;
    const bankRowId = bankRowIdByVersion.get(row.bank_version);
    if (!bankRowId) {
      warnings.push(`场次 ${row.test_id} 引用了未知题库版本 ${row.bank_version}，已跳过`);
      return;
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
  });
  await streamCsvRecords(resolve(dir, "tests.csv"), (row) => {
    if (!matchParticipant(row)) return;
    testsSourceRows += 1;
    sessionWriter.add(row);
  });
  sessionWriter.end();

  logPhase("3.场次");
  // ---- 4. 答卷 → training_sheets（流式 + sheet_no → id/card_code 映射） ----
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
  const selectSheetIdByCode = db.prepare("SELECT id FROM training_sheets WHERE sheet_code = ?");
  const sheetIdByNo = new Map(); // 源表数字主键 sheet_no → training_sheets.id
  const cardCodeBySheetNo = new Map(); // sheet_no → card_code（供作答文本的话术元数据小映射查询）
  let sheetsSourceRows = 0;
  let skippedSheetCount = 0;
  const sheetWriter = createBatchWriter(db, (row) => {
    const sessionId = sessionIdsByTestId.get(row.test_id);
    const card = cardIdsByCode.get(`${row.bank_version}:${row.card_id}`);
    if (!sessionId || !card) {
      skippedSheetCount += 1;
      return;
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
    const sheetId = selectSheetIdByCode.get(row.sheet_id)?.id;
    if (sheetId != null) {
      sheetIdByNo.set(row.sheet_no, sheetId);
      cardCodeBySheetNo.set(row.sheet_no, row.card_id);
    }
  });
  await streamCsvRecords(resolve(dir, "answer_sheets.csv"), (row) => {
    if (!matchParticipant(row)) return;
    sheetsSourceRows += 1;
    sheetWriter.add(row);
  });
  sheetWriter.end();
  if (skippedSheetCount > 0) {
    warnings.push(`${skippedSheetCount} 份答卷因场次或题卡缺失被跳过`);
  }

  logPhase("4.答卷");
  // ---- 5. 操作事件 → training_events（流式逐文件，追问触发时刻供轮次表使用） ----
  const eventFiles = (await readdir(dir))
    .filter((name) => /^operation_events_part.*\.csv$/.test(name))
    .sort();
  const insertEvent = db.prepare(
    `INSERT OR IGNORE INTO training_events (sheet_id, seq, event_uid, type, actor, modality,
      target, payload_json, client_t_ms, server_ts, client_seq, created_at)
     VALUES (@sheetId, @seq, @eventUid, @type, @actor, @modality, @target, @payloadJson,
      @clientTMs, @serverTs, @clientSeq, @createdAt)`
  );
  const followupTriggerMs = new Map(); // sheet_id → FU_TRIGGER 的相对时刻
  let eventRowCount = 0;
  let eventInserted = 0;
  for (const fileName of eventFiles) {
    const eventWriter = createBatchWriter(db, (row) => {
      const sheetId = sheetIdByNo.get(row.sheet_no);
      if (!sheetId) return;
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
    });
    await streamCsvRecords(resolve(dir, fileName), (row) => {
      eventRowCount += 1;
      eventWriter.add(row);
    });
    eventWriter.end();
  }

  logPhase("5.操作事件");
  // ---- 6. 作答文本 → training_turns（话术元数据按 card_code 小映射，计时列预编译查询） ----
  const insertTurn = db.prepare(
    `INSERT OR IGNORE INTO training_turns (id, sheet_id, seq_no, role, kind, text, t_ms, created_at)
     VALUES (@id, @sheetId, @seqNo, @role, @kind, @text, @tMs, @createdAt)`
  );
  const selectSheetTiming = db.prepare(
    "SELECT t_first_ms, t_final_ms, follow_up_happened FROM training_sheets WHERE id = ?"
  );
  // T-406：话术元数据（问句/追问文本）只依赖题卡，≤24 条小映射替代全量答卷快照大映射。
  const cardMetaByCode = new Map();
  for (const card of cardIdsByCode.values()) {
    cardMetaByCode.set(card.card_code, {
      question: JSON.parse(card.visitor_json || "{}").question || "",
      followUpText: (JSON.parse(card.follow_ups_json || "[]")[0] || {}).text || ""
    });
  }
  let turnCount = 0;
  let answerTextsRows = 0;
  const turnWriter = createBatchWriter(db, (row) => {
    const sheetId = sheetIdByNo.get(row.sheet_no);
    if (!sheetId) return;
    const meta = cardMetaByCode.get(cardCodeBySheetNo.get(row.sheet_no) || "") || {};
    const sheetRow = selectSheetTiming.get(sheetId);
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
    if (sheetRow?.follow_up_happened && meta.followUpText) {
      turns.push({
        id: `turn-sim-${row.sheet_no}-3`,
        sheetId,
        seqNo: 3,
        role: "dh",
        kind: "followup",
        text: String(meta.followUpText),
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
  });
  await streamCsvRecords(resolve(dir, "answer_texts.csv"), (row) => {
    if (!sheetIdByNo.has(row.sheet_no)) return;
    answerTextsRows += 1;
    turnWriter.add(row);
  });
  turnWriter.end();

  logPhase("6.作答文本");
  // ---- 7. 三层评分与复核 → training_scores（复核走 TEMP 表 JOIN，避免大内存 Map） ----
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
  // 复核表入 TEMP 表（会话结束自动释放，不落目标库 schema）。
  db.exec(`CREATE TEMP TABLE IF NOT EXISTS temp_sim_reviews (
    sheet_no TEXT NOT NULL, rater_id TEXT NOT NULL, role TEXT NOT NULL,
    review_time_s TEXT, routed_to_manual TEXT, n_machine_changed TEXT,
    n_disputed_items TEXT, review_outcome TEXT
  )`);
  db.exec("DELETE FROM temp_sim_reviews");
  db.exec("CREATE INDEX IF NOT EXISTS temp_sim_reviews_key ON temp_sim_reviews(sheet_no, rater_id, role)");
  const insertTempReview = db.prepare(
    `INSERT INTO temp_sim_reviews (sheet_no, rater_id, role, review_time_s, routed_to_manual,
      n_machine_changed, n_disputed_items, review_outcome)
     VALUES (@sheetNo, @raterId, @role, @reviewTimeS, @routedToManual, @nMachineChanged,
      @nDisputedItems, @reviewOutcome)`
  );
  let reviewsSourceRows = 0;
  const reviewWriter = createBatchWriter(db, (row) => {
    insertTempReview.run({
      sheetNo: row.sheet_no,
      raterId: row.rater_id,
      role: row.role,
      reviewTimeS: row.review_time_s ?? null,
      routedToManual: row.routed_to_manual ?? null,
      nMachineChanged: row.n_machine_changed ?? null,
      nDisputedItems: row.n_disputed_items ?? null,
      reviewOutcome: row.review_outcome ?? null
    });
  });
  await streamCsvRecords(resolve(dir, "reviews.csv"), (row) => {
    reviewsSourceRows += 1;
    reviewWriter.add(row);
  });
  reviewWriter.end();
  const selectReviewByKey = db.prepare(
    `SELECT review_time_s, routed_to_manual, n_machine_changed, n_disputed_items, review_outcome
     FROM temp_sim_reviews WHERE sheet_no = ? AND rater_id = ? AND role = ? LIMIT 1`
  );

  let machineCount = 0;
  const machineWriter = createBatchWriter(db, (row) => {
    const sheetId = sheetIdByNo.get(row.sheet_no);
    if (!sheetId) return;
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
  });
  await streamCsvRecords(resolve(dir, "scores_machine.csv"), (row) => machineWriter.add(row));
  machineWriter.end();

  const raterIds = new Set();
  let raterCount = 0;
  const raterWriter = createBatchWriter(db, (row) => {
    const sheetId = sheetIdByNo.get(row.sheet_no);
    if (!sheetId) return;
    const { items, total } = toItems(row);
    const review = selectReviewByKey.get(row.sheet_no, row.rater_id, row.role);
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
    if (row.rater_id) raterIds.add(row.rater_id);
    raterCount += 1;
  });
  await streamCsvRecords(resolve(dir, "scores_raters.csv"), (row) => raterWriter.add(row));
  raterWriter.end();

  let finalCount = 0;
  const finalWriter = createBatchWriter(db, (row) => {
    const sheetId = sheetIdByNo.get(row.sheet_no);
    if (!sheetId) return;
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
  });
  await streamCsvRecords(resolve(dir, "scores_final.csv"), (row) => finalWriter.add(row));
  finalWriter.end();
  db.exec("DROP TABLE IF EXISTS temp_sim_reviews");

  logPhase("7.三层评分");
  // ---- 8. 待核登记与转交 ----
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
  let pendingRowsCount = 0;
  const pendingWriter = createBatchWriter(db, (row) => {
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
  });
  await streamCsvRecords(resolve(dir, "pending_registrations.csv"), (row) => {
    if (!sheetIdByNo.has(row.sheet_no)) return;
    pendingRowsCount += 1;
    pendingWriter.add(row);
  });
  pendingWriter.end();
  summary.training_pending_items_source = pendingRowsCount;
  summary.training_pending_items = db.prepare("SELECT COUNT(*) AS n FROM training_pending_items").get().n;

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
  let transferRowsCount = 0;
  const transferWriter = createBatchWriter(db, (row) => {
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
  });
  await streamCsvRecords(resolve(dir, "transfers.csv"), (row) => {
    if (!sheetIdByNo.has(row.sheet_no)) return;
    transferRowsCount += 1;
    transferWriter.add(row);
  });
  transferWriter.end();
  summary.training_transfers_source = transferRowsCount;
  summary.training_transfers = db.prepare("SELECT COUNT(*) AS n FROM training_transfers").get().n;

  logPhase("8.待核/转交");
  // ---- 9. 评分人账号（来自评分表流式收集的 raterIds） ----
  const raterIdList = [...raterIds];
  const raterAccountWriter = createBatchWriter(db, (raterId) => {
    insertAccount.run({
      id: raterId,
      username: raterId,
      passwordHash: simPasswordHash,
      displayName: `模拟评分人 ${raterId}`,
      role: "instructor",
      createdAt: new Date().toISOString()
    });
  });
  for (const raterId of raterIdList) raterAccountWriter.add(raterId);
  raterAccountWriter.end();
  summary.admin_users_raters = raterIdList.length;

  logPhase("9.评分人账号");
  // ---- 10. 为已交卷答卷回填封存哈希（分批事务；与 T-206 computeSealHash 同一规范化格式） ----
  // keyset 分页遍历，避免一次性装载 44 万答卷 ID；哈希算法与 eventSeal.mjs 逐字节一致。
  const selectUnsealedBatch = db.prepare(
    `SELECT id FROM training_sheets
     WHERE state = 'SUBMITTED' AND seal_hash IS NULL AND id > ?
     ORDER BY id ASC LIMIT ${SEAL_BATCH_SIZE}`
  );
  const eventRowsStmt = db.prepare(
    "SELECT seq, event_uid, type, actor, modality, target, payload_json, client_t_ms, server_ts FROM training_events WHERE sheet_id = ? ORDER BY seq ASC"
  );
  const updateSeal = db.prepare("UPDATE training_sheets SET seal_hash = ? WHERE id = ?");
  let sealedCount = 0;
  let lastSheetId = 0;
  for (;;) {
    const batch = selectUnsealedBatch.all(lastSheetId);
    if (batch.length === 0) break;
    db.transaction(() => {
      for (const sheet of batch) {
        const eventRows = eventRowsStmt.all(sheet.id);
        if (eventRows.length === 0) continue;
        updateSeal.run(computeSealHash(eventRows), sheet.id);
        sealedCount += 1;
      }
    })();
    lastSheetId = batch[batch.length - 1].id;
    if (batch.length < SEAL_BATCH_SIZE) {
      // 可能仍有剩余（被 continue 跳过的无事件行不影响 keyset 推进，但保险再扫一轮）。
      const rest = selectUnsealedBatch.all(lastSheetId);
      if (rest.length === 0) break;
    }
  }

  logPhase("10.封存哈希回填");
  // ---- 11. 汇总：以数据库实际行数为准，附源文件行数供核对 ----
  const dbCount = (table) => db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;
  summary.training_banks_source = bankVersionsTouched.size;
  summary.training_banks = dbCount("training_banks");
  summary.training_cards_source = bankCardsSourceRows;
  summary.training_cards = dbCount("training_cards");
  summary.training_card_evidence_source = bankEvidenceSourceRows;
  summary.training_card_evidence = dbCount("training_card_evidence");
  summary.admin_users_trainees = participantsSourceRows;
  summary.training_cohort_members = dbCount("training_cohort_members");
  summary.training_sessions_source = testsSourceRows;
  summary.training_sessions = dbCount("training_sessions");
  summary.training_sheets_source = sheetsSourceRows;
  summary.training_sheets = dbCount("training_sheets");
  summary.training_events_source = eventRowCount;
  summary.training_events = dbCount("training_events");
  summary.training_turns = dbCount("training_turns");
  summary.training_turns_source = answerTextsRows;
  summary.training_scores_source = machineCount + raterCount + finalCount;
  summary.training_scores = dbCount("training_scores");
  summary.training_scores_machine_source = machineCount;
  summary.training_scores_raters_source = raterCount;
  summary.training_scores_final_source = finalCount;
  summary.reviews_source = reviewsSourceRows;
  summary.admin_users_raters = raterIdList.length;
  summary.seal_hash_backfilled = sealedCount;

  return { summary, warnings };
}

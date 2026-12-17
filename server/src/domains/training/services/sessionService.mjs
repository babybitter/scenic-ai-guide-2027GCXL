/**
 * @fileoverview 实训场次与答卷生成服务（T-205）。
 * @description
 * `createSession()` 校验题库已发布（否则 409 BANK_NOT_PUBLISHED），按卷别取
 * "四类场景各 2 张"共 8 张题卡（支持显式 `cardIds` 用于复训场次），并在**单事务**内
 * 写入 1 条场次与每名学员 8 条答卷：题卡完整内容冻结进 `card_snapshot_json`，
 * 同时冻结 `bank_version`、`index_version` 与两项时限（毫秒）。
 * 学员接口 `my-sessions` / `my-sheets` 强制按 `trainee_id = Token.uid` 过滤，
 * 忽略前端传入的任何学员参数。
 */
import { getDb } from "../../../db/database.mjs";
import {
  toMsLimits,
  validateAndNormalizeTimeLimits,
  SPECIAL_TIME_LIMIT_EXPLANATIONS
} from "./timeLimits.mjs";

/**
 * @description 场次模式与用途的合法取值。
 * @type {Readonly<{modes: string[], purposes: string[]}>}
 */
const SESSION_ENUMS = Object.freeze({
  modes: ["practice", "graduation", "retrain"],
  purposes: ["pre", "post", "retest", "practice"]
});

/**
 * @description 每份答卷的题卡数量：四类场景各 2 张。
 * @type {number}
 */
const CARDS_PER_SHEET_SET = 8;

/**
 * @description 每类场景抽取的题卡数。
 * @type {number}
 */
const CARDS_PER_SCENARIO = 2;

/**
 * @description 抛出 409 BANK_NOT_PUBLISHED。
 * @param {string} version 题库版本。
 * @returns {never} 永远抛出。
 */
function throwBankNotPublished(version) {
  const error = new Error(`题库版本 ${version} 尚未发布，不能用于建场次。`);
  error.statusCode = 409;
  error.code = "BANK_NOT_PUBLISHED";
  throw error;
}

/**
 * @description 按卷别挑选答卷题卡集合：四类场景各 2 张（card_code 升序取前 2）。
 * @param {object} db 数据库实例。
 * @param {number} bankRowId 题库行 ID。
 * @param {string} paper 卷别。
 * @param {number[]} [cardIds] 显式题卡列表（复训场次）。
 * @returns {Array<object>} 题卡行列表。
 */
function selectSessionCards(db, bankRowId, paper, cardIds) {
  if (Array.isArray(cardIds) && cardIds.length > 0) {
    const wanted = cardIds.map((id) => Number(id)).filter(Number.isInteger);
    const rows = db
      .prepare(
        `SELECT * FROM training_cards WHERE bank_row_id = ? AND id IN (${wanted.map(() => "?").join(",")})
         ORDER BY paper ASC, card_code ASC`
      )
      .all(bankRowId, ...wanted);
    if (rows.length !== wanted.length) {
      const error = new Error("指定的题卡编号不存在或不属于该题库版本。");
      error.statusCode = 400;
      error.code = "CARD_NOT_IN_BANK";
      throw error;
    }
    return rows;
  }
  return db
    .prepare(
      `SELECT * FROM (
         SELECT *, ROW_NUMBER() OVER (PARTITION BY scenario_code ORDER BY card_code ASC) AS rn
         FROM training_cards WHERE bank_row_id = ? AND paper = ? AND status != 'disabled'
       ) WHERE rn <= ?
       ORDER BY paper ASC, card_code ASC`
    )
    .all(bankRowId, paper, CARDS_PER_SCENARIO);
}

/**
 * @description 冻结题卡完整内容为答卷快照（评分敏感的 instructorNote 仅服务端可见）。
 * @param {object} db 数据库实例。
 * @param {object} card 题卡行。
 * @returns {object} 快照对象。
 */
function freezeCardSnapshot(db, card) {
  const evidence = db
    .prepare("SELECT material_code, chunk_id, section_title, supports_json, snapshot_chunk_hash FROM training_card_evidence WHERE card_id = ? ORDER BY id ASC")
    .all(card.id)
    .map((item) => ({
      materialCode: item.material_code,
      chunkId: item.chunk_id,
      sectionTitle: item.section_title,
      supports: JSON.parse(item.supports_json || "[]"),
      snapshotChunkHash: item.snapshot_chunk_hash
    }));
  return {
    cardId: card.id,
    cardCode: card.card_code,
    cardVersion: card.card_version,
    paper: card.paper,
    scenarioCode: card.scenario_code,
    title: card.title,
    difficulty: card.difficulty,
    isTimeSensitive: card.is_time_sensitive === 1,
    isSafety: card.is_safety === 1,
    visitor: JSON.parse(card.visitor_json || "{}"),
    followUps: JSON.parse(card.follow_ups_json || "[]"),
    openMaterials: JSON.parse(card.open_materials_json || "[]"),
    targetObject: card.target_object,
    expected: JSON.parse(card.expected_json || "{}"),
    criticalErrorCodes: JSON.parse(card.critical_error_codes_json || "[]"),
    timeLimits: JSON.parse(card.time_limits_json || "{}"),
    instructorNote: card.instructor_note,
    status: card.status,
    evidence
  };
}

/**
 * @description 创建实训场次并为每名学员生成 8 份答卷（单事务，题卡快照冻结）。
 * @param {object} input 创建输入。
 * @param {string} input.title 场次名。
 * @param {"practice"|"graduation"|"retrain"} input.mode 模式。
 * @param {"pre"|"post"|"retest"|"practice"} input.purpose 用途。
 * @param {string} [input.groupLabel] 对照分组（control/treatment）。
 * @param {number} input.bankRowId 已发布题库行 ID。
 * @param {"A"|"B"} input.paper 卷别。
 * @param {string[]} input.traineeIds 学员账号 ID 列表。
 * @param {number[]} [input.cardIds] 显式题卡列表（复训）。
 * @param {object} [input.settings] 场次设置（允许提示、回放次数、澄清上限等）。
 * @param {{uid?: string, role?: string}} [input.actor] 操作人。
 * @returns {{sessionId: number, sheets: number, cardsPerTrainee: number, bankVersion: string,
 *   indexVersion: string}} 创建结果。
 * @throws {Error & {statusCode: 409, code: "BANK_NOT_PUBLISHED"}} 题库未发布。
 * @throws {Error & {statusCode: 400}} 参数非法（模式/用途/卷别/学员不存在）。
 */
export function createSession({ title, mode, purpose, groupLabel, bankRowId, paper, traineeIds, cardIds, settings, actor = {} } = {}) {
  const db = getDb();
  if (!SESSION_ENUMS.modes.includes(String(mode))) {
    const error = new Error(`场次 mode「${mode}」非法，仅允许 ${SESSION_ENUMS.modes.join("/")}`);
    error.statusCode = 400;
    error.code = "SESSION_MODE_INVALID";
    throw error;
  }
  if (!SESSION_ENUMS.purposes.includes(String(purpose))) {
    const error = new Error(`场次 purpose「${purpose}」非法，仅允许 ${SESSION_ENUMS.purposes.join("/")}`);
    error.statusCode = 400;
    error.code = "SESSION_PURPOSE_INVALID";
    throw error;
  }
  if (!["A", "B"].includes(String(paper))) {
    const error = new Error("场次卷别 paper 必须为 A 或 B。");
    error.statusCode = 400;
    error.code = "SESSION_PAPER_INVALID";
    throw error;
  }
  const ids = [...new Set((Array.isArray(traineeIds) ? traineeIds : []).map((id) => String(id || "").trim()).filter(Boolean))];
  if (ids.length === 0) {
    const error = new Error("至少需要 1 名参训学员。");
    error.statusCode = 400;
    error.code = "TRAINEE_REQUIRED";
    throw error;
  }
  const bank = db.prepare("SELECT row_id, bank_id, version, status FROM training_banks WHERE row_id = ?").get(Number(bankRowId));
  if (!bank) {
    const error = new Error("Training bank not found.");
    error.statusCode = 404;
    error.code = "BANK_NOT_FOUND";
    throw error;
  }
  if (bank.status !== "published") throwBankNotPublished(bank.version);
  const missingTrainees = ids
    .filter((id) => !db.prepare("SELECT id FROM admin_users WHERE id = ? AND role = 'trainee' AND status = 'active'").get(id));
  if (missingTrainees.length > 0) {
    const error = new Error(`学员账号不存在、未启用或角色不符：${missingTrainees.join(", ")}`);
    error.statusCode = 400;
    error.code = "TRAINEE_NOT_FOUND";
    throw error;
  }
  const profileId = String(settings?.scoringProfileId || "").trim() || "default";
  const version = settings?.scoringProfileVersion;
  const profile = version == null
    ? db.prepare("SELECT id, version FROM training_scoring_profiles WHERE id = ? ORDER BY version DESC LIMIT 1").get(profileId)
    : db.prepare("SELECT id, version FROM training_scoring_profiles WHERE id = ? AND version = ?").get(profileId, Number(version));
  if (!profile) {
    throw Object.assign(new Error("指定的评分方案或版本不存在，请重新选择。"), {
      statusCode: 400, code: "SCORING_PROFILE_NOT_FOUND"
    });
  }
  const frozenSettings = {
    ...(settings && typeof settings === "object" ? settings : {}),
    scoringProfileId: profile.id,
    scoringProfileVersion: profile.version
  };
  // 支持教员在建场时显式覆盖本首次回答时限（秒或毫秒），覆盖前严格校验不得超过各题总时限。
  const hasFirstOverride = settings && typeof settings === "object"
    && (settings.firstAnswerLimitOverrideS !== undefined || settings.firstAnswerLimitOverrideMs !== undefined);
  const firstOverrideObj = hasFirstOverride
    ? (settings.firstAnswerLimitOverrideMs !== undefined
        ? { firstAnswerMs: settings.firstAnswerLimitOverrideMs }
        : { first_answer_s: settings.firstAnswerLimitOverrideS })
    : null;
  const activeIndex = db
    .prepare("SELECT index_version FROM knowledge_index_versions WHERE active = 1 LIMIT 1")
    .get();
  if (!activeIndex) {
    const error = new Error("No active knowledge index version.");
    error.statusCode = 409;
    error.code = "KNOWLEDGE_INDEX_NOT_ACTIVE";
    throw error;
  }
  const cards = selectSessionCards(db, bank.row_id, paper, cardIds);
  if (cards.length !== CARDS_PER_SHEET_SET && !Array.isArray(cardIds)) {
    const error = new Error(`题库 ${bank.version} ${paper} 卷可用题卡不足（需要 ${CARDS_PER_SHEET_SET} 张，实际 ${cards.length} 张）。`);
    error.statusCode = 409;
    error.code = "BANK_CARDS_INSUFFICIENT";
    throw error;
  }
  const now = Date.now();
  const sessionIdHolder = { value: null };
  const applyCreate = db.transaction(() => {
    const sessionResult = db
      .prepare(
        `INSERT INTO training_sessions (title, mode, purpose, group_label, bank_row_id, paper,
          settings_json, status, started_at, created_by, created_at)
         VALUES (@title, @mode, @purpose, @groupLabel, @bankRowId, @paper, @settingsJson,
          'pending', @startedAt, @createdBy, @now)`
      )
      .run({
        title: String(title || "").trim() || `${bank.bank_id}@${bank.version} ${paper} 卷实训`,
        mode,
        purpose,
        groupLabel: groupLabel ? String(groupLabel) : null,
        bankRowId: bank.row_id,
        paper,
        settingsJson: JSON.stringify(frozenSettings),
        startedAt: now,
        createdBy: actor.uid ? String(actor.uid) : "instructor",
        now
      });
    sessionIdHolder.value = Number(sessionResult.lastInsertRowid);
    // 冻结快照在事务内逐卡构建。
    const snapshots = cards.map((card) => freezeCardSnapshot(db, card));
    const sheetSpecs = snapshots.map((snapshot) => {
      let effectiveTimeLimits = snapshot.timeLimits;
      if (firstOverrideObj) {
        const baseCheck = validateAndNormalizeTimeLimits(snapshot.timeLimits, { allowDefault: true });
        const merged = firstOverrideObj.firstAnswerMs !== undefined
          ? { firstAnswerMs: firstOverrideObj.firstAnswerMs, totalMs: baseCheck.totalMs }
          : { first_answer_s: firstOverrideObj.first_answer_s, total_s: baseCheck.total_s };
        const overrideCheck = validateAndNormalizeTimeLimits(merged, {
          allowDefault: false,
          prefix: `${snapshot.cardCode}: `
        });
        if (overrideCheck.errors.length > 0) {
          const err = new Error(overrideCheck.errors.join("；"));
          err.statusCode = 422;
          err.code = "CARD_TIME_LIMITS_INVALID";
          throw err;
        }
        effectiveTimeLimits = merged;
      }
      const limits = toMsLimits(effectiveTimeLimits);
      if (hasFirstOverride) {
        snapshot.timeLimits = {
          ...(snapshot.timeLimits && typeof snapshot.timeLimits === "object" ? snapshot.timeLimits : {}),
          firstAnswerMs: limits.firstAnswerMs,
          totalMs: limits.totalMs
        };
      }
      const special = SPECIAL_TIME_LIMIT_EXPLANATIONS[snapshot.cardCode];
      const timeLimitReason = snapshot.timeLimits?.time_limit_reason
        || (special && limits.firstAnswerMs === special.firstAnswerS * 1000 ? special.reason : null);
      return { limits, timeLimitReason };
    });
    const insertSheet = db.prepare(
      `INSERT INTO training_sheets (sheet_code, session_id, trainee_id, slot, card_id, card_code,
        bank_version, index_version, card_snapshot_json, state, first_answer_limit_ms, total_limit_ms)
       VALUES (@sheetCode, @sessionId, @traineeId, @slot, @cardId, @cardCode, @bankVersion,
        @indexVersion, @cardSnapshotJson, 'INIT', @firstAnswerLimitMs, @totalLimitMs)`
    );
    for (const traineeId of ids) {
      for (const [slot, card] of cards.entries()) {
        // sheet_code 用下一个自增 ID 预生成（单写者 SQLite，事务内 MAX+1 安全）。
        const nextId = db.prepare("SELECT COALESCE(MAX(id), 0) + 1 AS n FROM training_sheets").get().n;
        const snapshot = snapshots[slot];
        const { limits, timeLimitReason } = sheetSpecs[slot];
        insertSheet.run({
          sheetCode: `S${String(nextId).padStart(9, "0")}`,
          sessionId: sessionIdHolder.value,
          traineeId,
          slot: slot + 1,
          cardId: card.id,
          cardCode: card.card_code,
          bankVersion: bank.version,
          indexVersion: activeIndex.index_version,
          cardSnapshotJson: JSON.stringify(snapshot),
          firstAnswerLimitMs: limits.firstAnswerMs,
          totalLimitMs: limits.totalMs
        });
        if (timeLimitReason && !snapshot.timeLimits?.time_limit_reason) {
          snapshot.timeLimits = { ...(snapshot.timeLimits || {}), time_limit_reason: timeLimitReason };
          db.prepare("UPDATE training_sheets SET card_snapshot_json = ? WHERE sheet_code = ?")
            .run(JSON.stringify(snapshot), `S${String(nextId).padStart(9, "0")}`);
        }
      }
    }
  });
  applyCreate();
  // T-210：设置 preSynthesize: true 时异步触发台词预合成（fire-and-forget，绝不阻断建场次）。
  if (settings && typeof settings === "object" && settings.preSynthesize === true) {
    import("./ttsCacheService.mjs")
      .then(({ preSynthesizeSession }) => preSynthesizeSession(sessionIdHolder.value))
      .then((summary) => {
        console.info(`[session] TTS pre-synthesized for session ${sessionIdHolder.value}: ${summary.synthesized} synthesized, ${summary.cached} cached`);
      })
      .catch((error) => {
        console.error(`[session] TTS pre-synthesize failed for session ${sessionIdHolder.value}: ${error?.message || error}`);
      });
  }
  return {
    sessionId: sessionIdHolder.value,
    sheets: ids.length * cards.length,
    cardsPerTrainee: cards.length,
    bankVersion: bank.version,
    indexVersion: activeIndex.index_version
  };
}

/**
 * @description 管理端分页查询场次列表（含各状态答卷统计）。
 * @param {{current?: number, size?: number, mode?: string, status?: string}} [filters={}] 筛选。
 * @returns {{records: Array<object>, total: number, current: number, size: number}} 分页结果。
 */
export function listSessions(filters = {}) {
  const db = getDb();
  const current = Math.max(Number(filters.current || 1), 1);
  const size = Math.min(Math.max(Number(filters.size || 20), 1), 100);
  const conditions = [];
  const params = {};
  if (filters.mode) {
    conditions.push("s.mode = @mode");
    params.mode = String(filters.mode);
  }
  if (filters.status) {
    conditions.push("s.status = @status");
    params.status = String(filters.status);
  }
  // T-315 F（P1）：阶段（purpose）与对照分组（groupLabel）筛选透传。
  if (filters.purpose) {
    conditions.push("s.purpose = @purpose");
    params.purpose = String(filters.purpose);
  }
  if (filters.groupLabel) {
    conditions.push("s.group_label = @groupLabel");
    params.groupLabel = String(filters.groupLabel);
  }
  const where = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
  const total = db.prepare(`SELECT COUNT(*) AS n FROM training_sessions s ${where}`).get(params).n;
  const records = db
    .prepare(
      `SELECT s.id, s.title, s.mode, s.purpose, s.group_label AS groupLabel, s.paper,
         s.bank_row_id AS bankRowId, s.status, s.started_at AS startedAt, s.created_by AS createdBy,
         CASE WHEN s.created_by = 'sim-import' THEN 1 ELSE 0 END AS simImported,
         b.version AS bankVersion,
         (SELECT COUNT(*) FROM training_sheets sh WHERE sh.session_id = s.id) AS sheetCount,
         (SELECT COUNT(*) FROM training_sheets sh WHERE sh.session_id = s.id AND sh.state = 'SUBMITTED') AS submittedCount,
         (SELECT COUNT(DISTINCT sh.trainee_id) FROM training_sheets sh WHERE sh.session_id = s.id) AS traineeCount
       FROM training_sessions s
       JOIN training_banks b ON b.row_id = s.bank_row_id
       ${where}
       ORDER BY s.created_at DESC, s.id DESC
       LIMIT @limit OFFSET @offset`
    )
    .all({ ...params, limit: size, offset: (current - 1) * size });
  return { records, total, current, size };
}

/**
 * @description 读取场次详情（含每份答卷摘要）。
 * @param {number} sessionId 场次 ID。
 * @returns {object|null} 场次详情。
 */
export function getSessionDetail(sessionId) {
  const db = getDb();
  const session = db.prepare("SELECT * FROM training_sessions WHERE id = ?").get(Number(sessionId));
  if (!session) return null;
  const bank = db
    .prepare("SELECT bank_id, version FROM training_banks WHERE row_id = ?")
    .get(session.bank_row_id);
  const sheets = db
    .prepare(
      `SELECT sh.id, sh.sheet_code AS sheetCode, sh.trainee_id AS traineeId, sh.slot,
         sh.card_code AS cardCode, sh.state, sh.bank_version AS bankVersion,
         sh.index_version AS indexVersion,
         sh.first_answer_limit_ms AS firstAnswerLimitMs, sh.total_limit_ms AS totalLimitMs,
         sh.over_time, sh.seal_hash IS NOT NULL AS sealed, sh.submitted_at AS submittedAt,
         sh.question_end_at AS questionEndAt, sh.first_answer_kind AS firstAnswerKind,
         sh.follow_up_happened AS followUpHappened,
         m.total AS machineTotal, m.sheet_pass AS machineSheetPass,
         f.total AS finalTotal, f.sheet_pass AS finalSheetPass
       FROM training_sheets sh
       LEFT JOIN training_scores m ON m.sheet_id = sh.id AND m.layer = 'machine'
       LEFT JOIN training_scores f ON f.sheet_id = sh.id AND f.layer = 'final'
       WHERE sh.session_id = ? ORDER BY sh.trainee_id ASC, sh.slot ASC`
    )
    .all(session.id);
  // T-315 H（P1）：待复核统计按"已交卷且未签发"口径（已签发卷不再计入待复核）。
  const pendingReviewCount = sheets.filter((row) => row.state === "SUBMITTED" && row.finalTotal == null).length;
  const now = Date.now();
  return {
    pendingReviewCount,
    id: session.id,
    title: session.title,
    mode: session.mode,
    purpose: session.purpose,
    groupLabel: session.group_label,
    paper: session.paper,
    bank: bank ? { bankId: bank.bank_id, version: bank.version } : null,
    settings: JSON.parse(session.settings_json || "{}"),
    status: session.status,
    startedAt: session.started_at,
    createdBy: session.created_by,
    // T-315 H（P1）：服务端时刻与全卷剩余时间（未交卷答卷按问句结束+总时限估算下限）。
    serverNowMs: now,
    sheets
  };
}

/**
 * @description 学员端：我参加的场次（按 Token.uid 过滤，忽略任何前端参数）。
 * @param {string} traineeId 学员账号 ID（来自令牌载荷）。
 * @param {{current?: number, size?: number}} [pagination={}] 分页。
 * @returns {{records: Array<object>, total: number, current: number, size: number}} 分页结果。
 */
export function listTraineeSessions(traineeId, pagination = {}) {
  const db = getDb();
  const current = Math.max(Number(pagination.current || 1), 1);
  const size = Math.min(Math.max(Number(pagination.size || 20), 1), 100);
  const total = db
    .prepare("SELECT COUNT(DISTINCT session_id) AS n FROM training_sheets WHERE trainee_id = ?")
    .get(String(traineeId)).n;
  const records = db
    .prepare(
      `SELECT s.id, s.title, s.mode, s.purpose, s.paper, s.status AS sessionStatus,
         b.version AS bankVersion,
         COUNT(sh.id) AS mySheetCount,
         SUM(CASE WHEN sh.state = 'SUBMITTED' THEN 1 ELSE 0 END) AS mySubmittedCount,
         MIN(sh.id) AS firstSheetId
       FROM training_sessions s
       JOIN training_sheets sh ON sh.session_id = s.id AND sh.trainee_id = @traineeId
       JOIN training_banks b ON b.row_id = s.bank_row_id
       GROUP BY s.id
       ORDER BY s.created_at DESC, s.id DESC
       LIMIT @limit OFFSET @offset`
    )
    .all({ traineeId: String(traineeId), limit: size, offset: (current - 1) * size });
  return { records, total, current, size };
}

/**
 * @description 学员端：我的答卷列表（强制 trainee_id = Token.uid）。
 * @param {string} traineeId 学员账号 ID。
 * @param {{current?: number, size?: number, sessionId?: number}} [filters={}] 筛选。
 * @returns {{records: Array<object>, total: number, current: number, size: number}} 分页结果。
 */
export function listTraineeSheets(traineeId, filters = {}) {
  const db = getDb();
  const current = Math.max(Number(filters.current || 1), 1);
  const size = Math.min(Math.max(Number(filters.size || 20), 1), 100);
  const conditions = ["sh.trainee_id = @traineeId"];
  const params = { traineeId: String(traineeId) };
  if (filters.sessionId) {
    conditions.push("sh.session_id = @sessionId");
    params.sessionId = Number(filters.sessionId);
  }
  const where = `WHERE ${conditions.join(" AND ")}`;
  const total = db.prepare(`SELECT COUNT(*) AS n FROM training_sheets sh ${where}`).get(params).n;
  const records = db
    .prepare(
      `SELECT sh.id, sh.sheet_code AS sheetCode, sh.session_id AS sessionId, sh.slot,
         sh.card_code AS cardCode, sh.state, sh.bank_version AS bankVersion,
         json_extract(sh.card_snapshot_json, '$.title') AS cardTitle,
         json_extract(sh.card_snapshot_json, '$.scenarioCode') AS scenarioCode,
         json_extract(sh.card_snapshot_json, '$.timeLimits.time_limit_reason') AS timeLimitReason,
         sh.first_answer_limit_ms AS firstAnswerLimitMs, sh.total_limit_ms AS totalLimitMs,
         sh.submitted_at AS submittedAt, sh.over_time AS overTime,
         f.total AS finalTotal, f.sheet_pass AS finalSheetPass,
         s.title AS sessionTitle, s.mode AS sessionMode, s.purpose AS sessionPurpose
       FROM training_sheets sh
       JOIN training_sessions s ON s.id = sh.session_id
       LEFT JOIN training_scores f ON f.sheet_id = sh.id AND f.layer = 'final'
       ${where}
       ORDER BY sh.session_id DESC, sh.slot ASC
       LIMIT @limit OFFSET @offset`
    )
    .all({ ...params, limit: size, offset: (current - 1) * size });
  return { records, total, current, size };
}


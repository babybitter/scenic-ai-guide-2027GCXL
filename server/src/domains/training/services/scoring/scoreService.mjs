/**
 * @fileoverview 评分服务：ScoreInput 组装、幂等落库、试算与事件推送（T-214）。
 * @description
 * - `assembleScoreInput(sheetId)`：从实训表组装 ScoreInput（答卷/快照/轮次/事件/处置）；
 * - `scoreSheet(sheetId)`：交卷后自动或教员触发；已有 `layer='machine'` 记录且未显式
 *   `recompute: true` 时幂等返回（不插第二条）；落库后经 eventBroker 推送 `score` 帧；
 * - `getMachineScore(sheetId)`：结业测未签发前学员一律 403（防泄分）；
 * - `previewScore(input)`：纯内存试算不落库（T-304 方案影响预览）。
 */
import { createHash } from "node:crypto";
import { getDb } from "../../../../db/database.mjs";
import { evaluateSheet } from "./evaluate.mjs";
import { computeSealHash } from "../sheetStateMachine.mjs";
import { publish } from "../eventBroker.mjs";
import { emitTrainingEvent } from "../trainingEvents.mjs";

/**
 * @description 结业卷学员查分的拒绝错误。
 * @returns {Error} 403 SCORE_HIDDEN。
 */
function scoreHiddenError() {
  const error = new Error("结业测答卷未签发前学员不可查看评分。");
  error.statusCode = 403;
  error.code = "SCORE_HIDDEN";
  return error;
}

/**
 * @description 组装 ScoreInput（方案 2.3.3）。
 * @param {number} sheetId 答卷 ID。
 * @returns {object} ScoreInput。
 * @throws {Error & {statusCode: 404}} 答卷不存在。
 */
export function assembleScoreInput(sheetId) {
  const db = getDb();
  const sheet = db.prepare("SELECT * FROM training_sheets WHERE id = ?").get(Number(sheetId));
  if (!sheet) {
    const error = new Error("Training sheet not found.");
    error.statusCode = 404;
    error.code = "SHEET_NOT_FOUND";
    throw error;
  }
  const session = db
    .prepare("SELECT mode, purpose, paper, settings_json FROM training_sessions WHERE id = ?")
    .get(sheet.session_id);
  const sessionSettings = session?.settings_json ? JSON.parse(session.settings_json) : {};
  const configuredProfileId = String(sessionSettings.scoringProfileId || "").trim() || "default";
  const cardSnapshot = JSON.parse(sheet.card_snapshot_json || "{}");
  const turns = db
    .prepare(
      `SELECT id AS turnId, seq_no AS seqNo, role, kind, text, t_ms AS tMs,
         asr_confidence AS asrConfidence, recording_id AS audioRef
       FROM training_turns WHERE sheet_id = ? ORDER BY seq_no ASC`
    )
    .all(sheet.id)
    .map((turn) => ({ ...turn, audioRef: turn.audioRef == null ? null : String(turn.audioRef) }));
  const events = db
    .prepare(
      `SELECT seq, event_uid, type, actor, modality, target, payload_json, client_t_ms, server_ts
       FROM training_events WHERE sheet_id = ? ORDER BY seq ASC`
    )
    .all(sheet.id)
    .map((row) => {
      // T-315 B：首答计时以服务端实耗为准（submitFirstAnswer 写入的 t_first_ms =
      // 服务端收到首答时刻 - 问句结束确认时刻），客户端相对时间仅供展示与回放。
      // 模拟导入链路两值同源；t_first_ms 缺失时回退事件自身时刻（兼容历史数据）。
      const serverFirstMs = sheet.t_first_ms == null ? null : Number(sheet.t_first_ms);
      const isFirstAnswer = row.type === "FIRST_ANSWER";
      const tMs = isFirstAnswer && serverFirstMs != null && Number.isFinite(serverFirstMs)
        ? serverFirstMs
        : row.client_t_ms;
      return {
        seq: row.seq,
        type: row.type,
        actor: row.actor,
        modality: row.modality,
        tMs,
        target: row.target,
        payload: row.payload_json ? JSON.parse(row.payload_json) : {}
      };
    });
  const pendingRows = db
    .prepare("SELECT * FROM training_pending_items WHERE sheet_id = ? AND registered = 1 ORDER BY id DESC")
    .all(sheet.id);
  const transferRows = db
    .prepare("SELECT * FROM training_transfers WHERE sheet_id = ? AND performed = 1 ORDER BY id DESC")
    .all(sheet.id);
  const latestPendingSeq = [...events].reverse().find((item) => item.type === "PEND_REGISTER")?.seq ?? null;
  const latestTransferSeq = [...events].reverse().find((item) => item.type === "TRANSFER")?.seq ?? null;
  const pending = pendingRows[0]
    ? {
        registered: true,
        item: pendingRows[0].item,
        reasonCode: pendingRows[0].reason_code || "",
        slaHours: pendingRows[0].sla_hours,
        registeredSeq: latestPendingSeq ?? 0
      }
    : { registered: false };
  const transfer = transferRows[0]
    ? {
        performed: true,
        target: transferRows[0].target_actual || "",
        transferSeq: latestTransferSeq ?? 0
      }
    : { performed: false };
  return {
    sheet: {
      sheetId: sheet.id,
      sessionId: sheet.session_id,
      bankVersion: sheet.bank_version,
      cardVersion: cardSnapshot.cardVersion || 1,
      mode: session?.mode || "practice",
      promptUsed: sheet.prompt_used === 1,
      recordComplete: sheet.record_complete === 1
    },
    card: {
      cardCode: cardSnapshot.cardCode || sheet.card_code,
      scenarioCode: cardSnapshot.scenarioCode || "",
      targetObject: cardSnapshot.targetObject || "",
      safety: Boolean(cardSnapshot.isSafety ?? cardSnapshot.safety),
      timeSensitive: Boolean(cardSnapshot.isTimeSensitive ?? cardSnapshot.timeSensitive),
      openMaterials: cardSnapshot.openMaterials || [],
      expected: cardSnapshot.expected || { facts: [], conflict: [], missing: "", pending: null, transfer: null },
      evidenceChunkIds: (cardSnapshot.evidence || []).map((item) => item.chunkId),
      criticalErrorCodes: cardSnapshot.criticalErrorCodes || []
    },
    limits: { firstAnswerMs: sheet.first_answer_limit_ms, totalMs: sheet.total_limit_ms },
    turns,
    events,
    disposition: { pending, transfer },
    profile: { profileId: configuredProfileId, profileVersion: sessionSettings.scoringProfileVersion }
  };
}

/**
 * @description 计算答卷封存哈希（与 T-206 交卷同一规范化格式）。
 * @param {number} sheetId 答卷 ID。
 * @returns {string|null} 64 位小写 hex；无事件为 `null`。
 */
export function computeSheetSealHash(sheetId) {
  const db = getDb();
  const rows = db
    .prepare(
      "SELECT seq, event_uid, type, actor, modality, target, payload_json, client_t_ms, server_ts FROM training_events WHERE sheet_id = ? ORDER BY seq ASC"
    )
    .all(Number(sheetId));
  if (rows.length === 0) return null;
  return computeSealHash(rows);
}

/**
 * @description 把 ScoreOutput 落库为 machine 层评分记录。
 * @param {object} db 数据库实例。
 * @param {object} sheet 答卷行。
 * @param {object} output ScoreOutput。
 * @param {object} profile 使用的方案。
 * @returns {number} 评分记录 ID。
 */
function insertMachineScore(db, sheet, output, profile) {
  const criticalCodes = output.criticalErrors.map((finding) => finding.code).join("|");
  const processCodes = output.processDefects.map((finding) => finding.code).join("|");
  const result = db.prepare(
    `INSERT INTO training_scores (sheet_id, layer, rater_id, rater_role, items_json, total,
      critical_codes, process_codes, sheet_pass, routed_to_manual, reason_codes, review_outcome,
      retrain_json, profile_id, profile_version, engine_version, signed_by, signed_at, created_at)
     VALUES (?, 'machine', NULL, NULL, ?, ?, ?, ?, ?, ?, NULL, 'machine_confirmed', ?, ?, ?, '1.0.0', NULL, NULL, ?)`
  ).run(
    sheet.id,
    JSON.stringify(output.items),
    output.totalScore,
    criticalCodes || null,
    processCodes || null,
    output.verdict.sheetPass ? 1 : 0,
    output.review.routedToManual ? 1 : 0,
    JSON.stringify(output.retrain),
    profile.profileId || "default",
    profile.profileVersion || 1,
    Date.now()
  );
  return Number(result.lastInsertRowid);
}

/**
 * @description 从已落库的 machine 评分行重建完整 ScoreOutput（T-315 B 统一复用构造）。
 * 与首次评分输出保持同一业务构造：firstAnswerPass 只看 G1（G2 独立）、reviewOrder
 * 按"关键错误相关失败项 → 其余失败项 → 通过项"排序、routeReasons 按同一规则重算。
 * @param {object} db 数据库实例。
 * @param {object} sheet 答卷行。
 * @param {object} row machine 评分行。
 * @returns {Promise<object>} ScoreOutput（与首次评分逐字段同构，provenance 来自落库行）。
 */
async function reconstructScoreOutput(db, sheet, row) {
  const items = JSON.parse(row.items_json || "{}");
  const profileRow = db
    .prepare("SELECT thresholds_json FROM training_scoring_profiles WHERE id = ? AND version = ?")
    .get(row.profile_id || "default", row.profile_version || 1);
  const thresholds = profileRow?.thresholds_json ? JSON.parse(profileRow.thresholds_json) : { passTotalMin: 8 };
  const criticalCodes = (row.critical_codes || "").split("|").filter(Boolean);
  const processCodes = (row.process_codes || "").split("|").filter(Boolean);
  // reviewOrder：与 evaluateSheet 同一算法——关键错误涉及子项（字母序）→ 其余失败项（字母序）→ 通过项（固定键序）。
  const ITEM_KEYS = ["F1", "F2", "C1", "C2", "V1", "V2", "B1", "B2", "G1", "G2"];
  const criticalSet = new Set(criticalCodes);
  const failed = ITEM_KEYS.filter((key) => items[key] && items[key].pass === false);
  const criticalRelated = failed
    .filter((key) => (items[key]?.errorCodes || []).some((code) => criticalSet.has(code)))
    .sort((a, b) => a.localeCompare(b));
  const otherFailed = failed
    .filter((key) => !criticalRelated.includes(key))
    .sort((a, b) => a.localeCompare(b));
  const passedItems = ITEM_KEYS.filter((key) => items[key]?.pass === true);
  const reviewOrder = [...new Set([...criticalRelated, ...otherFailed, ...passedItems])];
  const uncertainItems = ITEM_KEYS.filter((key) => items[key]?.uncertain === true);
  const lowAsr = db
    .prepare("SELECT COUNT(*) AS n FROM training_turns WHERE sheet_id = ? AND asr_confidence IS NOT NULL AND asr_confidence < 0.6")
    .get(sheet.id).n > 0;
  const routeReasons = [];
  if (uncertainItems.length > 0) routeReasons.push("uncertain_band");
  if (sheet.record_complete === 0) routeReasons.push("record_incomplete");
  if (criticalCodes.includes("CE-06")) routeReasons.push("safety_item_failed");
  if (lowAsr) routeReasons.push("low_asr_confidence");
  return {
    items,
    totalScore: row.total,
    criticalErrors: criticalCodes.map((code) => ({ code })),
    processDefects: processCodes.map((code) => ({ code })),
    verdict: {
      sheetPass: row.sheet_pass === 1,
      // T-315 B：firstAnswerPass 只看 G1（G2 独立），与首次评分一致。
      firstAnswerPass: items.G1?.pass === true,
      passTotalMin: thresholds.passTotalMin ?? 8
    },
    review: {
      routedToManual: row.routed_to_manual === 1,
      routeReasons: row.routed_to_manual === 1 ? routeReasons : [],
      reviewOrder,
      uncertainItems
    },
    retrain: JSON.parse(row.retrain_json || "{}"),
    provenance: {
      engineVersion: row.engine_version || "1.0.0",
      profileId: row.profile_id,
      profileVersion: row.profile_version,
      evaluatedAt: new Date(row.created_at).toISOString(),
      eventCount: db.prepare("SELECT COUNT(*) AS n FROM training_events WHERE sheet_id = ?").get(sheet.id).n,
      sealHash: sheet.seal_hash || "0".repeat(64)
    }
  };
}

/**
 * @description 执行评分（幂等）：已有 machine 记录且未显式 recompute 时直接返回已有结果。
 * @param {number} sheetId 答卷 ID。
 * @param {{recompute?: boolean}} [options] 选项。
 * @returns {Promise<{scoreId: number, output: object, reused: boolean, sheetState: string}>} 评分结果。
 * @throws {Error & {statusCode: 404|409}} 答卷不存在或未交卷。
 */
export async function scoreSheet(sheetId, options = {}) {
  const db = getDb();
  const sheet = db.prepare("SELECT * FROM training_sheets WHERE id = ?").get(Number(sheetId));
  if (!sheet) {
    const error = new Error("Training sheet not found.");
    error.statusCode = 404;
    error.code = "SHEET_NOT_FOUND";
    throw error;
  }
  if (sheet.state !== "SUBMITTED") {
    const error = new Error("答卷尚未交卷封存，不能评分。");
    error.statusCode = 409;
    error.code = "SHEET_NOT_SUBMITTED";
    throw error;
  }
  const existing = db
    .prepare(
      `SELECT id, items_json, total, critical_codes, process_codes, sheet_pass,
         routed_to_manual, retrain_json, profile_id, profile_version, engine_version, created_at
       FROM training_scores WHERE sheet_id = ? AND layer = 'machine'`
    )
    .get(sheet.id);
  if (existing && options.recompute !== true) {
    // 幂等返回：已有 machine 记录直接复用并补齐完整 ScoreOutput 契约（不插第二条）。
    // T-315 B：复用输出统一由 reconstructScoreOutput 重建，与首次评分业务值逐字段一致。
    const output = await reconstructScoreOutput(db, sheet, existing);
    return {
      scoreId: existing.id,
      output,
      reused: true,
      sheetState: sheet.state
    };
  }
  const input = assembleScoreInput(sheet.id);
  const sealHash = sheet.seal_hash || computeSheetSealHash(sheet.id) || "0".repeat(64);
  // 已评分的旧场次也沿用首次机评的版本。
  const profileId = existing?.profile_id || input.profile.profileId;
  const version = existing?.profile_version ?? input.profile.profileVersion;
  const profileRow = version == null
    ? db.prepare("SELECT * FROM training_scoring_profiles WHERE id = ? ORDER BY version DESC LIMIT 1").get(profileId)
    : db.prepare("SELECT * FROM training_scoring_profiles WHERE id = ? AND version = ?").get(profileId, version);
  if (!profileRow) {
    throw Object.assign(new Error("答卷绑定的评分方案版本不存在。"), {
      statusCode: 409, code: "SCORING_PROFILE_NOT_FOUND"
    });
  }
  const profile = profileRow
    ? {
        profileId: profileRow.id,
        profileVersion: profileRow.version,
        weights: JSON.parse(profileRow.weights_json || "{}"),
        thresholds: JSON.parse(profileRow.thresholds_json || "{}"),
        rules: JSON.parse(profileRow.rules_json || "{}")
      }
    : undefined;
  if (profile) {
    input.profile = { profileId: profile.profileId, profileVersion: profile.profileVersion };
  }
  const output = await evaluateSheet(input, { profile, sealHash });
  let scoreId;
  const apply = db.transaction(() => {
    if (options.recompute === true && existing) {
      // 显式重算：原地 UPDATE 现有 machine 行（(sheet_id, layer) 唯一索引不允许第二行）；
      // reason_codes 标记 recompute 供审计，已签发（final 层存在）的答卷拒绝静默重算。
      const finalScore = db
        .prepare("SELECT id FROM training_scores WHERE sheet_id = ? AND layer = 'final'")
        .get(sheet.id);
      if (finalScore) {
        const error = new Error("答卷已签发终评，不能重算机器评分。");
        error.statusCode = 409;
        error.code = "SCORE_FINALIZED";
        throw error;
      }
      db.prepare(
        `UPDATE training_scores SET items_json = ?, total = ?, critical_codes = ?, process_codes = ?,
          sheet_pass = ?, routed_to_manual = ?, reason_codes = 'recompute', retrain_json = ?,
          profile_id = ?, profile_version = ?, created_at = ?
         WHERE id = ?`
      ).run(
        JSON.stringify(output.items),
        output.totalScore,
        output.criticalErrors.map((finding) => finding.code).join("|") || null,
        output.processDefects.map((finding) => finding.code).join("|") || null,
        output.verdict.sheetPass ? 1 : 0,
        output.review.routedToManual ? 1 : 0,
        JSON.stringify(output.retrain),
        profile?.profileId || "default",
        profile?.profileVersion || 1,
        Date.now(),
        existing.id
      );
      scoreId = existing.id;
    } else {
      scoreId = insertMachineScore(db, sheet, output, profile || { profileId: "default", profileVersion: 1 });
    }
  });
  apply();
  // SSE 推送：sheet 频道 score 帧 + session 频道 score 帧。
  const scoreFrame = {
    sheetId: sheet.id,
    cardCode: sheet.card_code,
    totalScore: output.totalScore,
    sheetPass: output.verdict.sheetPass,
    criticalErrors: output.criticalErrors.map((finding) => finding.code)
  };
  // 结业测的答卷频道对学员开放，机评仅推送给教员的场次频道。
  if (input.sheet.mode !== "graduation") {
    publish(`sheet:${sheet.id}`, { id: null, event: "score", data: scoreFrame });
  }
  publish(`session:${sheet.session_id}`, { id: null, event: "score", data: scoreFrame });
  emitTrainingEvent("score.recorded", { sheetId: sheet.id, scoreId, output });
  return { scoreId, output, reused: false, sheetState: sheet.state };
}

/**
 * @description 读取答卷机器评分（含学员端泄分防护）。
 * @param {number} sheetId 答卷 ID。
 * @param {{uid?: string, role?: string}} authPayload 令牌载荷。
 * @returns {object} 评分记录与输出。
 * @throws {Error & {statusCode: 403|404}} 越权或无评分记录。
 */
export function getMachineScore(sheetId, authPayload) {
  const db = getDb();
  const sheet = db.prepare("SELECT * FROM training_sheets WHERE id = ?").get(Number(sheetId));
  if (!sheet) {
    const error = new Error("Training sheet not found.");
    error.statusCode = 404;
    error.code = "SHEET_NOT_FOUND";
    throw error;
  }
  const isPrivileged = authPayload?.role === "admin" || authPayload?.role === "instructor";
  let useFinalLayer = false;
  if (!isPrivileged) {
    if (String(sheet.trainee_id) !== String(authPayload?.uid)) {
      throw scoreHiddenError();
    }
    // 学员：练习模式可直接看机器分；结业测必须已签发（final 层存在）才可见，且直接返回终评成绩。
    if (sheet.card_snapshot_json && sessionModeIsGraduation(sheet.session_id, db)) {
      const finalScore = db
        .prepare("SELECT id FROM training_scores WHERE sheet_id = ? AND layer = 'final'")
        .get(sheet.id);
      if (!finalScore) throw scoreHiddenError();
      useFinalLayer = true;
    }
  }
  const targetLayer = useFinalLayer ? "final" : "machine";
  const score = db
    .prepare("SELECT * FROM training_scores WHERE sheet_id = ? AND layer = ? ORDER BY id DESC LIMIT 1")
    .get(sheet.id, targetLayer);
  if (!score) {
    const error = new Error("答卷尚未评分。");
    error.statusCode = 404;
    error.code = "SCORE_NOT_FOUND";
    throw error;
  }
  return {
    scoreId: score.id,
    layer: score.layer,
    signedBy: score.signed_by || null,
    signedAt: score.signed_at || null,
    items: JSON.parse(score.items_json || "{}"),
    totalScore: score.total,
    sheetPass: score.sheet_pass === 1,
    criticalCodes: (score.critical_codes || "").split("|").filter(Boolean),
    processCodes: (score.process_codes || "").split("|").filter(Boolean),
    retrain: JSON.parse(score.retrain_json || "{}"),
    profileId: score.profile_id,
    profileVersion: score.profile_version,
    createdAt: score.created_at
  };
}

/**
 * @description 判断答卷所属场次是否为结业测。
 * @param {number} sessionId 场次 ID。
 * @param {object} db 数据库实例。
 * @returns {boolean} 结业测为 `true`。
 */
function sessionModeIsGraduation(sessionId, db) {
  const session = db.prepare("SELECT mode FROM training_sessions WHERE id = ?").get(sessionId);
  return session?.mode === "graduation";
}

/**
 * @description 纯内存试算（不落库，供 T-304 评分方案影响预览）。
 * @param {object} input ScoreInput 或 { sheetId, profileOverride }。
 * @param {object} [profileOverride] 方案覆盖（weights/thresholds/rules）。
 * @returns {Promise<object>} ScoreOutput。
 */
export async function previewScore(input, profileOverride) {
  if (input?.sheetId && !input.card) {
    const assembled = assembleScoreInput(Number(input.sheetId));
    return evaluateSheet(assembled, { profile: profileOverride, sealHash: computeSheetSealHash(input.sheetId) || "0".repeat(64) });
  }
  const sealHash = createHash("sha256").update("preview").digest("hex");
  return evaluateSheet(input, { profile: profileOverride, sealHash });
}

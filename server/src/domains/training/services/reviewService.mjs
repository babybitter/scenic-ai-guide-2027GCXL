/**
 * @fileoverview 双人独立评分、分歧裁定、终评签发与复核审计服务（T-216，T-213 Fix-2 修复）。
 * @description
 * - `getReviewPack(sheetId)`：复核所需全部数据（机器建议、双评分、时间线、证据）；
 *   双盲解除条件（满足其一）：双人评分已齐（`raterRows.length >= 2`）、已签发（final 存在）、
 *   教员/管理员带 `?includeAllRaters=true`；仅 1 人提交且当前用户即提交人时只返回自己 1 条；
 *   当前用户尚未提交且无豁免时返回空数组；
 * - `submitRaterScore(sheetId, raterPayload, body)`：评分人（role a/b）独立提交十项子项；
 *   已签发答卷拒绝（409 SHEET_FINALIZED）；同一 `(sheet_id, layer='rater', rater_id)` 重复提交 409；
 *   改动机器建议子项必填理由（422）；计算 `n_disputed_items`（与另一评分人的逐项差异）与
 *   `review_time_ms`，按真实口径写入 `sheet_pass`（无关键错误 && G1 达标 && 总分 ≥ 方案及格线）；
 * - `finalizeSheetScore(sheetId, actorPayload, body)`：教员终评签发（layer='final'）；
 *   仅限 `SUBMITTED` 答卷（409 SHEET_NOT_SUBMITTED）；已签发 409 ALREADY_FINALIZED；
 *   及格线取自 `training_scoring_profiles` 默认方案；审计日志记录真实改动子项列表；
 *   签发后经 eventBroker 推送 `review` 帧，并触发 `trainingEvents.emit("review.signed", ...)`；
 * - `listPendingReviews(filters)`：待复核/已签发答卷分页列表（`GET /api/admin/training/reviews`）。
 */
import { getDb } from "../../../db/database.mjs";
import { recordAdminAudit } from "../../../services/adminAudit.mjs";
import { publish } from "./eventBroker.mjs";
import { emitTrainingEvent } from "./trainingEvents.mjs";
import { normalizeScoreItems, countItemDisputes, ITEM_KEYS } from "./scoreItems.mjs";
import { getScoringProfile } from "./scoring/profileService.mjs";

/**
 * @description 改分理由代码冻结词表（与复核前端 REASON_OPTIONS 一致）。
 * @type {ReadonlyArray<string>}
 */
export const REASON_CODES = Object.freeze([
  "evidence_verified",
  "asr_ambiguity",
  "edge_case_policy",
  "rater_dispute"
]);

/**
 * @description 抛出 404。
 * @param {string} message 错误信息。
 * @returns {never} 永远抛出。
 */
function throwNotFound(message) {
  const error = new Error(message);
  error.statusCode = 404;
  error.code = "SHEET_NOT_FOUND";
  throw error;
}

/**
 * @description 加载答卷行或抛 404。
 * @param {number} sheetId 答卷 ID。
 * @returns {object} 答卷行。
 */
function requireSheet(sheetId) {
  const sheet = getDb().prepare("SELECT * FROM training_sheets WHERE id = ?").get(Number(sheetId));
  if (!sheet) throwNotFound(`答卷 ${sheetId} 不存在。`);
  return sheet;
}

/**
 * @description 读取答卷所属场次绑定的评分方案（T-315 D：终评/独立评分与机评同一方案）。
 * 优先使用既有机评的版本，否则读取建场时冻结的版本。
 * @param {object} db 数据库实例。
 * @param {object} sheet 答卷行。
 * @returns {{profileId: string, profileVersion: number, weights: Record<string, number>,
 *   thresholds: {passTotalMin: number}}} 方案。
 */
function getSessionProfile(db, sheet) {
  const session = db
    .prepare("SELECT settings_json FROM training_sessions WHERE id = ?")
    .get(sheet.session_id);
  const settings = JSON.parse(session?.settings_json || "{}");
  const machine = getScoreRow(db, sheet.id, "machine");
  const profileId = machine?.profile_id || settings.scoringProfileId || "default";
  const version = machine?.profile_version ?? settings.scoringProfileVersion;
  const profile = getScoringProfile(profileId, version);
  if (profile.profileId !== profileId || (version != null && profile.profileVersion !== Number(version))) {
    throw Object.assign(new Error("答卷绑定的评分方案版本不存在。"), {
      statusCode: 409, code: "SCORING_PROFILE_NOT_FOUND"
    });
  }
  const passTotalMin = Number(profile?.thresholds?.passTotalMin);
  return {
    profileId: String(profile.profileId || "default"),
    profileVersion: Number(profile.profileVersion || 1),
    weights: profile.weights || {},
    thresholds: { passTotalMin: Number.isFinite(passTotalMin) ? passTotalMin : 8 }
  };
}

/**
 * @description 按方案权重计算总分：10 × Σ(w_i·pass_i)/Σ(w_i)，四舍五入到 0.5 精度。
 * T-315 D：总分由服务端按方案权重重算，禁止简单数通过项或信任客户端总分。
 * @param {Record<string, number>} weights 十项权重。
 * @param {Record<string, {pass: boolean}>} normalizedItems 统一子项结构。
 * @returns {number} 总分（0-10，0.5 精度）。
 */
function computeWeightedTotal(weights, normalizedItems) {
  let weightSum = 0;
  let weightedSum = 0;
  for (const key of ITEM_KEYS) {
    const weight = Math.max(Number(weights?.[key] ?? 1), 0);
    weightSum += weight;
    weightedSum += weight * (normalizedItems[key]?.pass === true ? 1 : 0);
  }
  const raw = weightSum > 0 ? (10 * weightedSum) / weightSum : 0;
  return Math.round(raw * 2) / 2;
}

/**
 * @description 按统一口径计算 sheet_pass（无关键错误 && G1 达标 && 总分 ≥ 方案及格线）。
 * @param {string[]} criticalCodes 关键错误代码列表。
 * @param {Record<string, {pass: boolean|null}>} normalizedItems 统一子项结构。
 * @param {number} total 总分。
 * @param {number} passTotalMin 方案及格线。
 * @returns {boolean} 是否达标。
 */
function computeSheetPass(criticalCodes, normalizedItems, total, passTotalMin) {
  return criticalCodes.length === 0
    && normalizedItems.G1?.pass === true
    && total >= passTotalMin;
}

/**
 * @description 读取评分记录行（按层）。
 * @param {object} db 数据库实例。
 * @param {number} sheetId 答卷 ID。
 * @param {"machine"|"rater"|"final"} layer 层。
 * @param {string} [raterId] 评分人 ID（rater 层用）。
 * @returns {object|null} 评分行。
 */
function getScoreRow(db, sheetId, layer, raterId = null) {
  if (raterId) {
    return db
      .prepare("SELECT * FROM training_scores WHERE sheet_id = ? AND layer = ? AND rater_id = ?")
      .get(Number(sheetId), layer, String(raterId));
  }
  return db
    .prepare("SELECT * FROM training_scores WHERE sheet_id = ? AND layer = ? ORDER BY id DESC LIMIT 1")
    .get(Number(sheetId), layer);
}

/**
 * @description 评分行 → 复核视图（items_json 经统一解析为结构化对象）。
 * @param {object} row 评分行。
 * @returns {object} 复核视图。
 */
function toScoreView(row) {
  return {
    scoreId: row.id,
    layer: row.layer,
    raterId: row.rater_id,
    raterRole: row.rater_role,
    items: normalizeScoreItems(row.items_json),
    total: row.total,
    criticalCodes: (row.critical_codes || "").split("|").filter(Boolean),
    processCodes: (row.process_codes || "").split("|").filter(Boolean),
    sheetPass: row.sheet_pass === 1,
    nMachineChanged: row.n_machine_changed,
    nDisputedItems: row.n_disputed_items,
    reviewTimeMs: row.review_time_ms,
    reasonCodes: (row.reason_codes || "").split("|").filter(Boolean),
    reviewOutcome: row.review_outcome,
    profileId: row.profile_id,
    profileVersion: row.profile_version,
    signedBy: row.signed_by,
    signedAt: row.signed_at,
    createdAt: row.created_at
  };
}

/**
 * @description 读取复核数据包（双盲隔离）。
 * @param {number} sheetId 答卷 ID。
 * @param {{uid?: string, role?: string}} authPayload 令牌载荷。
 * @param {{includeAllRaters?: boolean|string}} [query] 教员裁定视角豁免。
 * @returns {object} 复核数据包。
 */
export function getReviewPack(sheetId, authPayload, query = {}) {
  const db = getDb();
  const sheet = requireSheet(sheetId);
  const machineRow = getScoreRow(db, sheet.id, "machine");
  const raterRows = db
    .prepare("SELECT * FROM training_scores WHERE sheet_id = ? AND layer = 'rater' ORDER BY id ASC")
    .all(sheet.id);
  const finalRow = getScoreRow(db, sheet.id, "final");
  // 双盲隔离（T-213 Fix-2）：双人已齐 / 已签发 / 教员带豁免参数 → 互见全部评分；
  // 仅 1 人提交且当前用户即提交人 → 只返回自己；当前用户尚未提交且无豁免 → 返回空。
  const myRaterRow = raterRows.find((row) => row.rater_id === String(authPayload?.uid));
  const isFinalized = finalRow != null;
  // T-315 D（P0-5）：双评齐全按"主副评各一份且来自两位不同评分人"判定——
  // a/b 角色各占一条且 rater_id 不同；仅按记录数判定会漏掉同角色两份的情况。
  const roles = new Set(raterRows.map((row) => row.rater_role));
  const distinctRaters = new Set(raterRows.map((row) => row.rater_id)).size >= raterRows.length;
  const doubleBlindComplete = roles.has("a") && roles.has("b") && distinctRaters && raterRows.length >= 2;
  const includeAll = query.includeAllRaters === true
    || query.includeAllRaters === "true"
    || isFinalized
    || doubleBlindComplete;
  const visibleRaters = includeAll
    ? raterRows
    : myRaterRow
      ? [myRaterRow]
      : [];
  const events = db
    .prepare("SELECT seq, type, actor, modality, target, payload_json, client_t_ms, server_ts FROM training_events WHERE sheet_id = ? ORDER BY seq ASC")
    .all(sheet.id)
    .map((row) => ({ ...row, payload: row.payload_json ? JSON.parse(row.payload_json) : null }));
  const profile = getSessionProfile(db, sheet);
  // T-315 G（P1）：复核包返回对话轮次（含受控录音索引 recordingId）与录音登记
  //（受控索引：id/turnId/kind/时长/哈希，不返回磁盘路径）——修复复核页
  // "暂无对话转写记录 / 本答卷无上传录音"。
  const turns = db
    .prepare(
      `SELECT id AS turnId, seq_no AS seqNo, role, kind, text, t_ms AS tMs,
         asr_confidence AS asrConfidence, recording_id AS recordingId
       FROM training_turns WHERE sheet_id = ? ORDER BY seq_no ASC`
    )
    .all(sheet.id);
  const recordings = db
    .prepare(
      `SELECT id AS recordingId, turn_id AS turnId, kind, mime_type AS mimeType,
         byte_size AS byteSize, duration_ms AS durationMs, sha256, created_at AS createdAt
       FROM training_recordings WHERE sheet_id = ? ORDER BY id ASC`
    )
    .all(sheet.id);
  return {
    sheet: {
      sheetId: sheet.id,
      sheetCode: sheet.sheet_code,
      cardCode: sheet.card_code,
      state: sheet.state,
      sealHash: sheet.seal_hash,
      recordComplete: sheet.record_complete === 1
    },
    turns,
    recordings,
    machine: machineRow ? toScoreView(machineRow) : null,
    raters: visibleRaters.map(toScoreView),
    final: finalRow ? toScoreView(finalRow) : null,
    // 双盲状态：released = 已签发/双评齐全/显式豁免；complete = 主副评各自一份。
    doubleBlindReleased: includeAll,
    doubleBlindComplete,
    isFinalized,
    myRaterRole: myRaterRow?.rater_role || null,
    hasMySubmission: myRaterRow != null,
    profile,
    events,
    pendingItems: db.prepare("SELECT * FROM training_pending_items WHERE sheet_id = ?").all(sheet.id),
    transfers: db.prepare("SELECT * FROM training_transfers WHERE sheet_id = ?").all(sheet.id)
  };
}

/**
 * @description 评分人独立提交评分（双盲隔离、幂等 409、改动必填理由 422）。
 * @param {number} sheetId 答卷 ID。
 * @param {{uid?: string, role?: string}} authPayload 令牌载荷。
 * @param {{role: "a"|"b", items: Record<string, {pass: boolean, reason?: string}>,
 *   total: number, criticalCodes?: string[], reasonCodes?: string[],
 *   reviewTimeMs?: number}} body 评分内容。
 * @returns {{scoreId: number, raterRole: string, nMachineChanged: number,
 *   nDisputedItems: number, sheetPass: boolean}} 提交结果。
 * @throws {Error & {statusCode: 400|409|422}} 参数/幂等/理由校验失败。
 */
export function submitRaterScore(sheetId, authPayload, body = {}) {
  const db = getDb();
  const sheet = requireSheet(sheetId);
  if (sheet.state !== "SUBMITTED") {
    const error = new Error("答卷尚未交卷，不能提交评分。");
    error.statusCode = 409;
    error.code = "SHEET_NOT_SUBMITTED";
    throw error;
  }
  // T-213 Fix-2：签发后全只读——存在 final 层评分时拒绝任何新的人工评分。
  const existingFinal = getScoreRow(db, sheet.id, "final");
  if (existingFinal) {
    const error = new Error("答卷已签发终评，评分只读，不能再提交评分。");
    error.statusCode = 409;
    error.code = "SHEET_FINALIZED";
    throw error;
  }
  const raterRole = String(body?.role || "").trim();
  if (!["a", "b"].includes(raterRole)) {
    const error = new Error(`评分人角色「${raterRole}」非法，仅允许 a/b。`);
    error.statusCode = 400;
    error.code = "RATER_ROLE_INVALID";
    throw error;
  }
  const raterId = String(authPayload?.uid || "");
  const machineRow = getScoreRow(db, sheet.id, "machine");
  if (!machineRow) {
    const error = new Error("答卷还没有机器评分，不能提交人工评分。");
    error.statusCode = 409;
    error.code = "MACHINE_SCORE_MISSING";
    throw error;
  }
  const existing = db
    .prepare("SELECT id FROM training_scores WHERE sheet_id = ? AND layer = 'rater' AND rater_id = ?")
    .get(sheet.id, raterId);
  if (existing) {
    const error = new Error("同一评分人对同一答卷只能提交一次。");
    error.statusCode = 409;
    error.code = "RATER_ALREADY_SUBMITTED";
    throw error;
  }
  // T-315 D（P0-5）：主副评角色唯一——同一答卷上同一角色只允许一位评分人，
  // 双评齐全必须是 a、b 各一份且来自两位不同评分人。
  const roleTaken = db
    .prepare("SELECT rater_id FROM training_scores WHERE sheet_id = ? AND layer = 'rater' AND rater_role = ?")
    .get(sheet.id, raterRole);
  if (roleTaken) {
    const error = new Error(`主评角色「${raterRole}」已由其他评分人占用，双评须各一名独立评分人。`);
    error.statusCode = 409;
    error.code = "RATER_ROLE_TAKEN";
    throw error;
  }
  const items = body?.items || {};
  const machineItems = normalizeScoreItems(machineRow.items_json);
  const normalizedItems = {};
  let nMachineChanged = 0;
  const missingReasons = [];
  for (const key of ITEM_KEYS) {
    const item = items[key];
    if (!item || typeof item.pass !== "boolean") {
      const error = new Error(`子项 ${key} 缺少 pass 布尔值。`);
      error.statusCode = 400;
      error.code = "RATER_ITEMS_INVALID";
      throw error;
    }
    const machinePass = machineItems[key]?.pass;
    const changed = machinePass != null && item.pass !== machinePass;
    if (changed) {
      nMachineChanged += 1;
      // T-315 D：改动子项必须同时给出理由代码（冻结词表）与人工备注。
      const reasonCode = String(item.reasonCode || "").trim();
      if (!REASON_CODES.includes(reasonCode) || !String(item.reason || "").trim()) {
        missingReasons.push(key);
      }
    }
    normalizedItems[key] = {
      pass: item.pass,
      ...(item.reason ? { reason: item.reason } : {}),
      ...(item.reasonCode ? { reasonCode: String(item.reasonCode) } : {}),
      ruleId: machineItems[key]?.ruleId || ""
    };
  }
  if (missingReasons.length > 0) {
    const error = new Error(`改动机器建议的子项必须填写理由代码与人工备注：${missingReasons.join("、")}`);
    error.statusCode = 422;
    error.code = "REASON_REQUIRED";
    error.details = missingReasons;
    throw error;
  }
  // T-213 Fix-2：另一名评分人已提交时，计算十项子项逐项差异（n_disputed_items）。
  const otherRaterRow = db
    .prepare("SELECT * FROM training_scores WHERE sheet_id = ? AND layer = 'rater' AND rater_id != ? ORDER BY id ASC LIMIT 1")
    .get(sheet.id, raterId);
  const nDisputedItems = otherRaterRow
    ? countItemDisputes(normalizeScoreItems(otherRaterRow.items_json), normalizedItems).count
    : null;
  // review_time_ms：优先取 body.reviewTimeMs，否则按交卷时刻粗估（提交时刻 - submitted_at）。
  const reviewTimeMs = Number.isFinite(Number(body?.reviewTimeMs))
    ? Math.max(0, Math.round(Number(body.reviewTimeMs)))
    : sheet.submitted_at
      ? Math.max(0, Date.now() - Number(sheet.submitted_at))
      : null;
  // T-315 D：总分由服务端按答卷所属场次方案权重重算，不信任客户端总分。
  const profile = getSessionProfile(db, sheet);
  const total = computeWeightedTotal(profile.weights, normalizedItems);
  const criticalCodes = (body?.criticalCodes || []).map((code) => String(code)).filter(Boolean);
  const passTotalMin = profile.thresholds.passTotalMin;
  const sheetPass = computeSheetPass(criticalCodes, normalizedItems, total, passTotalMin);
  const apply = db.transaction(() => {
    db.prepare(
      `INSERT INTO training_scores (sheet_id, layer, rater_id, rater_role, items_json, total,
        critical_codes, process_codes, sheet_pass, routed_to_manual, review_time_ms,
        n_machine_changed, n_disputed_items, reason_codes, review_outcome, retrain_json,
        profile_id, profile_version, engine_version, signed_by, signed_at, created_at)
       VALUES (?, 'rater', ?, ?, ?, ?, ?, NULL, ?, 0, ?, ?, ?, ?, 'independent_double_score',
        NULL, ?, ?, '1.0.0', NULL, NULL, ?)`
    ).run(
      sheet.id,
      raterId,
      raterRole,
      JSON.stringify(normalizedItems),
      total,
      criticalCodes.join("|") || null,
      sheetPass ? 1 : 0,
      reviewTimeMs,
      nMachineChanged,
      nDisputedItems,
      (body?.reasonCodes || []).join("|") || null,
      profile.profileId,
      profile.profileVersion,
      Date.now()
    );
  });
  apply();
  return {
    scoreId: db
      .prepare("SELECT id FROM training_scores WHERE sheet_id = ? AND layer = 'rater' AND rater_id = ?")
      .get(sheet.id, raterId).id,
    raterRole,
    nMachineChanged,
    nDisputedItems,
    sheetPass
  };
}

/**
 * @description 教员终评签发（layer='final'，已签发 409；仅限已交卷答卷）。
 * @param {number} sheetId 答卷 ID。
 * @param {{uid?: string, role?: string}} authPayload 令牌载荷（须教员/管理员）。
 * @param {{items: Record<string, {pass: boolean, reason?: string}>, total: number,
 *   criticalCodes?: string[], processCodes?: string[], reasonCodes?: string[],
 *   reviewOutcome?: string}} body 终评内容。
 * @returns {object} 签发结果。
 * @throws {Error & {statusCode: 403|409}} 非教员、未交卷或已签发。
 */
export function finalizeSheetScore(sheetId, authPayload, body = {}) {
  const isPrivileged = authPayload?.role === "admin" || authPayload?.role === "instructor";
  if (!isPrivileged) {
    const error = new Error("只有教员或管理员可以签发终评。");
    error.statusCode = 403;
    error.code = "FINALIZE_FORBIDDEN";
    throw error;
  }
  const db = getDb();
  const sheet = requireSheet(sheetId);
  // T-213 Fix-2：签发必须发生在交卷封存之后。
  if (sheet.state !== "SUBMITTED") {
    const error = new Error("答卷尚未交卷（仅 SUBMITTED 状态可签发终评）。");
    error.statusCode = 409;
    error.code = "SHEET_NOT_SUBMITTED";
    throw error;
  }
  const existingFinal = getScoreRow(db, sheet.id, "final");
  if (existingFinal) {
    const error = new Error("答卷已签发终评，不能重复签发。");
    error.statusCode = 409;
    error.code = "ALREADY_FINALIZED";
    throw error;
  }
  const items = body?.items || {};
  const normalizedItems = {};
  const machineRow = getScoreRow(db, sheet.id, "machine");
  const machineItems = machineRow ? normalizeScoreItems(machineRow.items_json) : {};
  const missingReasons = [];
  for (const key of ITEM_KEYS) {
    const item = items[key];
    if (!item || typeof item.pass !== "boolean") {
      const error = new Error(`子项 ${key} 缺少 pass 布尔值。`);
      error.statusCode = 400;
      error.code = "FINAL_ITEMS_INVALID";
      throw error;
    }
    // T-315 D：终评改动机器建议的子项必须同时给出理由代码与人工备注（422）。
    const machinePass = machineItems[key]?.pass;
    if (machinePass != null && item.pass !== machinePass) {
      const reasonCode = String(item.reasonCode || "").trim();
      if (!REASON_CODES.includes(reasonCode) || !String(item.reason || "").trim()) {
        missingReasons.push(key);
      }
    }
    normalizedItems[key] = {
      pass: item.pass,
      ...(item.reason ? { reason: item.reason } : {}),
      ...(item.reasonCode ? { reasonCode: String(item.reasonCode) } : {})
    };
  }
  if (missingReasons.length > 0) {
    const error = new Error(`终评改动机器建议的子项必须填写理由代码与人工备注：${missingReasons.join("、")}`);
    error.statusCode = 422;
    error.code = "REASON_REQUIRED";
    error.details = missingReasons;
    throw error;
  }
  // T-315 D（P0-5）：总分由服务端按答卷所属场次方案权重重算（归一到 10 分、0.5 精度），
  // 不信任客户端总分；及格线与机评同一方案（非默认方案不得回落 default）。
  const profile = getSessionProfile(db, sheet);
  const total = computeWeightedTotal(profile.weights, normalizedItems);
  const criticalCodes = (body?.criticalCodes || []).map((code) => String(code)).filter(Boolean);
  const processCodes = (body?.processCodes || []).map((code) => String(code)).filter(Boolean);
  const passTotalMin = profile.thresholds.passTotalMin;
  const sheetPass = computeSheetPass(criticalCodes, normalizedItems, total, passTotalMin);
  const signedBy = String(authPayload?.uid || "");
  const signedAt = Date.now();
  const reviewOutcome = String(body?.reviewOutcome || "manual_full");
  // T-213 Fix-2：审计日志记录与机器建议对比后的真实改动子项编码列表。
  const changedItems = machineRow
    ? countItemDisputes(machineItems, normalizedItems).changedKeys
    : [];
  const apply = db.transaction(() => {
    db.prepare(
      `INSERT INTO training_scores (sheet_id, layer, rater_id, rater_role, items_json, total,
        critical_codes, process_codes, sheet_pass, routed_to_manual, reason_codes, review_outcome,
        retrain_json, profile_id, profile_version, engine_version, signed_by, signed_at, created_at)
       VALUES (?, 'final', NULL, NULL, ?, ?, ?, ?, ?, 0, ?, ?, NULL, ?, ?, '1.0.0', ?, ?, ?)`
    ).run(
      sheet.id,
      JSON.stringify(normalizedItems),
      total,
      criticalCodes.join("|") || null,
      processCodes.join("|") || null,
      sheetPass ? 1 : 0,
      (body?.reasonCodes || []).join("|") || null,
      reviewOutcome,
      profile.profileId,
      profile.profileVersion,
      signedBy,
      signedAt,
      Date.now()
    );
  });
  apply();
  recordAdminAudit({
    actorId: signedBy,
    actorRole: authPayload?.role || "",
    action: "training.sheet.finalize",
    targetType: "training_sheet",
    targetId: String(sheet.id),
    status: "success",
    details: {
      total,
      sheetPass,
      passTotalMin,
      criticalCodes,
      changedItems,
      nItemsChanged: changedItems.length,
      reasonCodes: body?.reasonCodes || [],
      reviewOutcome
    }
  });
  const reviewFrame = { sheetId: sheet.id, cardCode: sheet.card_code, total, sheetPass, signedBy };
  publish(`sheet:${sheet.id}`, { id: null, event: "review", data: reviewFrame });
  publish(`session:${sheet.session_id}`, { id: null, event: "review", data: reviewFrame });
  // T-213 Fix-2：签发后广播领域事件（复训闭环监听 review.signed 自动回写任务状态）。
  emitTrainingEvent("review.signed", { sheetId: sheet.id, finalScore: total });
  return {
    sheetId: sheet.id,
    total,
    sheetPass,
    passTotalMin,
    criticalCodes,
    signedBy,
    signedAt,
    reviewOutcome
  };
}

/**
 * @description 待复核/已签发答卷分页列表（T-213 Fix-2 补齐 `GET /api/admin/training/reviews`）。
 * @param {{current?: number, size?: number, sessionId?: string|number, status?: string}} [filters]
 *   `status`：`pending`（未签发）/ `signed`（已签发）/ 缺省为全部已交卷答卷。
 * @returns {{records: Array<object>, total: number, current: number, size: number}} 分页列表。
 */
export function listPendingReviews({ current = 1, size = 20, sessionId = "", status = "" } = {}) {
  const db = getDb();
  const pageNum = Math.max(1, Number(current) || 1);
  const sizeNum = Math.min(200, Math.max(1, Number(size) || 20));
  const where = ["s.state = 'SUBMITTED'"];
  const params = [];
  if (sessionId) {
    where.push("s.session_id = ?");
    params.push(Number(sessionId));
  }
  const finalExists = "EXISTS (SELECT 1 FROM training_scores f WHERE f.sheet_id = s.id AND f.layer = 'final')";
  if (status === "pending") where.push(`NOT ${finalExists}`);
  else if (status === "signed") where.push(finalExists);
  const whereSql = where.join(" AND ");
  const total = db.prepare(`SELECT COUNT(*) AS n FROM training_sheets s WHERE ${whereSql}`).get(...params).n;
  const records = db
    .prepare(
      `SELECT s.id AS sheetId, s.sheet_code AS sheetCode, s.session_id AS sessionId,
         s.card_code AS cardCode, s.trainee_id AS traineeId, s.submitted_at AS submittedAt,
         s.record_complete AS recordComplete,
         (SELECT COUNT(*) FROM training_scores r WHERE r.sheet_id = s.id AND r.layer = 'rater') AS raterCount,
         (SELECT m.total FROM training_scores m WHERE m.sheet_id = s.id AND m.layer = 'machine'
           ORDER BY m.id DESC LIMIT 1) AS machineTotal,
         (SELECT f.total FROM training_scores f WHERE f.sheet_id = s.id AND f.layer = 'final'
           ORDER BY f.id DESC LIMIT 1) AS finalTotal,
         (SELECT f.sheet_pass FROM training_scores f WHERE f.sheet_id = s.id AND f.layer = 'final'
           ORDER BY f.id DESC LIMIT 1) AS sheetPass,
         ${finalExists} AS finalized
       FROM training_sheets s
       WHERE ${whereSql}
       ORDER BY s.submitted_at DESC, s.id DESC
       LIMIT ? OFFSET ?`
    )
    .all(...params, sizeNum, (pageNum - 1) * sizeNum)
    .map((row) => ({
      ...row,
      recordComplete: row.recordComplete === 1,
      finalized: row.finalized === 1,
      // T-315 E：终评达标标记（null=未签发），供复训未达标候选按 sheetPass === false 精确筛选。
      sheetPass: row.sheetPass == null ? null : row.sheetPass === 1
    }));
  return { records, total, current: pageNum, size: sizeNum };
}

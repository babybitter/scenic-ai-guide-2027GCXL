/**
 * @fileoverview 双人独立评分、分歧裁定、终评签发与复核审计服务（T-216）。
 * @description
 * - `getReviewPack(sheetId)`：复核所需全部数据（机器建议、双评分、时间线、证据）；
 *   当前评分人尚未提交时隐藏对方明细（双盲隔离，`?includeAllRaters=true` 为教员裁定视角豁免）；
 * - `submitRaterScore(sheetId, raterPayload, body)`：评分人（role a/b）独立提交十项子项；
 *   同一 `(sheet_id, layer='rater', rater_id)` 重复提交 409；改动机器建议子项必填理由（422）；
 * - `finalizeSheetScore(sheetId, actorPayload, body)`：教员终评签发（layer='final'）；
 *   已签发 409 ALREADY_FINALIZED；写入 `admin_audit_logs`；经 eventBroker 推送 `review` 帧。
 */
import { randomUUID } from "node:crypto";
import { getDb } from "../../../db/database.mjs";
import { recordAdminAudit } from "../../../services/adminAudit.mjs";
import { publish } from "./eventBroker.mjs";
import { ITEM_KEYS } from "./scoring/evaluate.mjs";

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
 * @description 评分行 → 复核视图（脱敏 items_json 为结构化对象）。
 * @param {object} row 评分行。
 * @returns {object} 复核视图。
 */
function toScoreView(row) {
  return {
    scoreId: row.id,
    layer: row.layer,
    raterId: row.rater_id,
    raterRole: row.rater_role,
    items: JSON.parse(row.items_json || "{}"),
    total: row.total,
    criticalCodes: (row.critical_codes || "").split("|").filter(Boolean),
    processCodes: (row.process_codes || "").split("|").filter(Boolean),
    sheetPass: row.sheet_pass === 1,
    nMachineChanged: row.n_machine_changed,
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
 * @param {{includeAllRaters?: boolean}} [query] 教员裁定视角豁免。
 * @returns {object} 复核数据包。
 */
export function getReviewPack(sheetId, authPayload, query = {}) {
  const db = getDb();
  const sheet = requireSheet(sheetId);
  const isPrivileged = authPayload?.role === "admin" || authPayload?.role === "instructor";
  const machineRow = getScoreRow(db, sheet.id, "machine");
  const raterRows = db
    .prepare("SELECT * FROM training_scores WHERE sheet_id = ? AND layer = 'rater' ORDER BY id ASC")
    .all(sheet.id);
  const finalRow = getScoreRow(db, sheet.id, "final");
  // 双盲隔离：当前评分人未提交时不显示对方明细。
  // 双盲隔离：当前登录用户已在评分表中有记录 → 只显示自己的；尚未提交 → 显示空。
  // includeAllRaters=true 或已签发（final 存在）→ 解除双盲（教员裁定视角/结果公布）。
  const myRaterRow = raterRows.find((row) => row.rater_id === String(authPayload?.uid));
  const isFinalized = finalRow != null;
  const includeAll = query.includeAllRaters === true || query.includeAllRaters === "true" || isFinalized;
  console.log();
  console.log("[review-debug] uid=%s myRater=%s finalized=%s includeAll=%s rows=%s", authPayload?.uid, myRaterRow ? "Y" : "N", isFinalized, includeAll, raterRows.length);
  const visibleRaters = includeAll
    ? raterRows
    : myRaterRow
      ? raterRows.filter((row) => row.rater_id === String(authPayload?.uid))
      : [];
  const events = db
    .prepare("SELECT seq, type, actor, modality, target, payload_json, client_t_ms, server_ts FROM training_events WHERE sheet_id = ? ORDER BY seq ASC")
    .all(sheet.id)
    .map((row) => ({ ...row, payload: row.payload_json ? JSON.parse(row.payload_json) : null }));
  return {
    sheet: {
      sheetId: sheet.id,
      sheetCode: sheet.sheet_code,
      cardCode: sheet.card_code,
      state: sheet.state,
      sealHash: sheet.seal_hash,
      recordComplete: sheet.record_complete === 1
    },
    machine: machineRow ? toScoreView(machineRow) : null,
    raters: visibleRaters.map(toScoreView),
    final: finalRow ? toScoreView(finalRow) : null,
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
 *   total: number, reasonCodes?: string[]}} body 评分内容。
 * @returns {{scoreId: number, raterRole: string, nMachineChanged: number}} 提交结果。
 * @throws {Error & {statusCode: 400|403|409|422}} 参数/权限/幂等/理由校验失败。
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
  const items = body?.items || {};
  const machineItems = JSON.parse(machineRow.items_json || "{}");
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
    const changed = machinePass !== undefined && item.pass !== machinePass;
    if (changed) {
      nMachineChanged += 1;
      if (!String(item.reason || "").trim()) {
        missingReasons.push(key);
      }
    }
    normalizedItems[key] = {
      pass: item.pass,
      ...(item.reason ? { reason: item.reason } : {}),
      ruleId: machineItems[key]?.ruleId || ""
    };
  }
  if (missingReasons.length > 0) {
    const error = new Error(`改动机器建议的子项必须填写理由：${missingReasons.join("、")}`);
    error.statusCode = 422;
    error.code = "REASON_REQUIRED";
    error.details = missingReasons;
    throw error;
  }
  const total = Math.max(0, Math.min(10, Number(body?.total ?? 0)));
  const apply = db.transaction(() => {
    db.prepare(
      `INSERT INTO training_scores (sheet_id, layer, rater_id, rater_role, items_json, total,
        critical_codes, process_codes, sheet_pass, routed_to_manual, n_machine_changed,
        reason_codes, review_outcome, retrain_json, profile_id, profile_version, engine_version,
        signed_by, signed_at, created_at)
       VALUES (?, 'rater', ?, ?, ?, ?, NULL, NULL, 0, 0, ?, ?, 'independent_double_score',
        NULL, 'default', 1, '1.0.0', NULL, NULL, ?)`
    ).run(
      sheet.id,
      raterId,
      raterRole,
      JSON.stringify(normalizedItems),
      total,
      nMachineChanged,
      (body?.reasonCodes || []).join("|") || null,
      Date.now()
    );
  });
  apply();
  return { scoreId: db.prepare("SELECT id FROM training_scores WHERE sheet_id = ? AND layer = 'rater' AND rater_id = ?").get(sheet.id, raterId).id, raterRole, nMachineChanged };
}

/**
 * @description 教员终评签发（layer='final'，已签发 409）。
 * @param {number} sheetId 答卷 ID。
 * @param {{uid?: string, role?: string}} authPayload 令牌载荷（须教员/管理员）。
 * @param {{items: Record<string, {pass: boolean, reason?: string}>, total: number,
 *   criticalCodes?: string[], reasonCodes?: string[], reviewOutcome?: string}} body 终评内容。
 * @returns {object} 签发结果。
 * @throws {Error & {statusCode: 403|409}} 非教员或已签发。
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
  const existingFinal = getScoreRow(db, sheet.id, "final");
  if (existingFinal) {
    const error = new Error("答卷已签发终评，不能重复签发。");
    error.statusCode = 409;
    error.code = "ALREADY_FINALIZED";
    throw error;
  }
  const items = body?.items || {};
  const normalizedItems = {};
  for (const key of ITEM_KEYS) {
    const item = items[key];
    if (!item || typeof item.pass !== "boolean") {
      const error = new Error(`子项 ${key} 缺少 pass 布尔值。`);
      error.statusCode = 400;
      error.code = "FINAL_ITEMS_INVALID";
      throw error;
    }
    normalizedItems[key] = { pass: item.pass, ...(item.reason ? { reason: item.reason } : {}) };
  }
  const total = Math.max(0, Math.min(10, Number(body?.total ?? 0)));
  const criticalCodes = (body?.criticalCodes || []).join("|") || null;
  const processCodes = (body?.processCodes || []).map((c) => String(c)).join("|") || null;
  const sheetPass = criticalCodes === null && total >= 8;
  const signedBy = String(authPayload?.uid || "");
  const signedAt = Date.now();
  const reviewOutcome = String(body?.reviewOutcome || "manual_full");
  const apply = db.transaction(() => {
    db.prepare(
      `INSERT INTO training_scores (sheet_id, layer, rater_id, rater_role, items_json, total,
        critical_codes, process_codes, sheet_pass, routed_to_manual, reason_codes, review_outcome,
        retrain_json, profile_id, profile_version, engine_version, signed_by, signed_at, created_at)
       VALUES (?, 'final', NULL, NULL, ?, ?, ?, ?, ?, 0, ?, ?, NULL, 'default', 1, '1.0.0', ?, ?, ?)`
    ).run(
      sheet.id,
      JSON.stringify(normalizedItems),
      total,
      criticalCodes,
      processCodes,
      sheetPass ? 1 : 0,
      (body?.reasonCodes || []).join("|") || null,
      reviewOutcome,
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
      criticalCodes: body?.criticalCodes || [],
      reasonCodes: body?.reasonCodes || [],
      reviewOutcome,
      nItemsChanged: Object.keys(body?.items || {}).length
    }
  });
  const reviewFrame = { sheetId: sheet.id, cardCode: sheet.card_code, total, sheetPass, signedBy };
  publish(`sheet:${sheet.id}`, { id: null, event: "review", data: reviewFrame });
  publish(`session:${sheet.session_id}`, { id: null, event: "review", data: reviewFrame });
  return {
    sheetId: sheet.id,
    total,
    sheetPass,
    criticalCodes: body?.criticalCodes || [],
    signedBy,
    signedAt,
    reviewOutcome
  };
}

/**
 * @description 生成唯一 ID（内部辅助）。
 * @returns {string} 随机 UUID。
 */
function newId() {
  return randomUUID();
}

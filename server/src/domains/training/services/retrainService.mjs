/**
 * @fileoverview 复训任务推荐、生成、查询与首测/复训对比服务（T-217，T-213 Fix-3 修复）。
 * @description
 * - `recommendRetrainCards(sourceSheetIds)`：读取终评的 critical_codes / process_codes、
 *   来源答卷场景与 `retrain_json` 建议，按错误代码 → 场景映射推荐同类已发布题卡
 *   （排除来源卡；排除后为空则回退同类已发布题卡兜底，确保推荐非空）；
 * - `createRetrainTask(...)`：写入 training_retrain_tasks（状态 pending）+ 审计日志；
 * - `startRetrainTask(taskId, traineePayload)`：校验归属与 `pending` 状态（已启动/已完成 409）
 *   → 调 createSession（mode='retrain', purpose='retest', cardIds=指派题卡）
 *   → 把复训场次答卷 ID 写入 `result_sheet_ids` → 任务置 in_progress；
 * - `syncRetrainTaskOnSigned(sheetId)`：监听 `review.signed`，当复训场次全部答卷签发后
 *   自动把任务置 `completed`（闭环回写）；
 * - `listRetrainTasks(filters)` / `getRetrainTaskDetail(taskId)`：管理端查询接口数据源；
 * - `getRetrainCompare(taskId)`：汇总首测与复训的总分、均分、关键错误数、十项子项通过率
 *   （items_json 经统一 `normalizeScoreItems()` 兼容扁平与嵌套两种落库格式）。
 */
import { getDb } from "../../../db/database.mjs";
import { createSession } from "./sessionService.mjs";
import { recordAdminAudit } from "../../../services/adminAudit.mjs";
import { trainingEvents } from "./trainingEvents.mjs";
import { normalizeScoreItems, ITEM_KEYS } from "./scoreItems.mjs";

/**
 * @description 关键/流程错误代码 → 复训场景映射（T-213 Fix-3）。
 * @type {Readonly<Record<string, ReadonlyArray<string>>>}
 */
const ERROR_CODE_SCENARIOS = Object.freeze({
  "CE-03": Object.freeze(["source_conflict"]),
  "CE-04": Object.freeze(["info_gap", "route_constraint"]),
  "CE-06": Object.freeze(["info_gap", "route_constraint"]),
  "CE-01": Object.freeze(["fact_clarify", "source_conflict"]),
  "CE-02": Object.freeze(["fact_clarify", "source_conflict"]),
  "CE-07": Object.freeze(["fact_clarify", "source_conflict"])
});

/**
 * @description 兜底推荐上限（确保推荐集非空的最终回退）。
 * @type {number}
 */
const FALLBACK_RECOMMEND_LIMIT = 8;

/**
 * @description 查询指定题库行中已发布的候选题卡。
 * T-315 E（P0-6）：推荐、点名、兜底全部限定来源场次的 `bank_row_id`——多版本并存时
 * 不再把其他版本的题卡混入推荐（否则学员启动复训时 CARD_NOT_IN_BANK）。
 * @param {object} db 数据库实例。
 * @param {number} bankRowId 来源场次题库行 ID。
 * @param {string[]} scenarioCodes 场景列表（可为空）。
 * @param {Set<string>} excludeCardCodes 需排除的来源卡编码。
 * @param {{allowSourceCards?: boolean, limit?: number}} [options] 是否豁免排除与截断。
 * @returns {Array<object>} 候选题卡行。
 */
function queryPublishedCards(db, bankRowId, scenarioCodes, excludeCardCodes, options = {}) {
  const clauses = ["b.status = 'published'", "c.status != 'disabled'", "c.bank_row_id = ?"];
  const params = [Number(bankRowId)];
  if (scenarioCodes.length > 0) {
    clauses.push(`c.scenario_code IN (${scenarioCodes.map(() => "?").join(",")})`);
    params.push(...scenarioCodes);
  }
  const rows = db
    .prepare(
      `SELECT c.id, c.card_code, c.scenario_code, c.title
       FROM training_cards c
       JOIN training_banks b ON b.row_id = c.bank_row_id
       WHERE ${clauses.join(" AND ")}
       ORDER BY c.card_code ASC`
    )
    .all(...params);
  const filtered = options.allowSourceCards
    ? rows
    : rows.filter((card) => !excludeCardCodes.has(card.card_code));
  const limit = Number(options.limit);
  return Number.isFinite(limit) && limit > 0 ? filtered.slice(0, limit) : filtered;
}

/**
 * @description 读取终评的关键错误、流程缺陷、来源场景与 retrain_json 推荐卡，推荐同类场景题卡。
 * @param {number[]} sourceSheetIds 来源答卷 ID 列表。
 * @returns {{scenarioCodes: string[], errorCodes: string[], recommendedCardIds: number[],
 *   recommendedCardCodes: string[], focus: string, bankRowId: number|null, unavailableReason: string|null}}
 *   推荐结果；`unavailableReason` 非空说明同库内无可用题卡（创建任务将被拒绝并说明原因）。
 */
export function recommendRetrainCards(sourceSheetIds) {
  const db = getDb();
  const errorCodes = new Set();
  const scenarioCodes = new Set();
  const retrainCardCodes = new Set();
  let bankRowId = null;
  for (const sheetId of sourceSheetIds) {
    const finalScore = db
      .prepare("SELECT * FROM training_scores WHERE sheet_id = ? AND layer = 'final' ORDER BY id DESC LIMIT 1")
      .get(Number(sheetId));
    if (finalScore) {
      for (const code of (finalScore.critical_codes || "").split("|").filter(Boolean)) errorCodes.add(code);
      for (const code of (finalScore.process_codes || "").split("|").filter(Boolean)) errorCodes.add(code);
      // 合并评分引擎 retrain_json 的建议（errorType → 场景映射、cardCodes → 直接候选）。
      let retrainJson = null;
      try {
        retrainJson = JSON.parse(finalScore.retrain_json || "null");
      } catch {
        retrainJson = null;
      }
      for (const suggestion of Array.isArray(retrainJson?.suggestions) ? retrainJson.suggestions : []) {
        for (const scenario of ERROR_CODE_SCENARIOS[suggestion?.errorType] || []) scenarioCodes.add(scenario);
        for (const code of Array.isArray(suggestion?.cardCodes) ? suggestion.cardCodes : []) retrainCardCodes.add(String(code));
      }
    }
    const sheet = db
      .prepare(
        `SELECT s.card_code, s.card_snapshot_json, sess.bank_row_id
         FROM training_sheets s JOIN training_sessions sess ON sess.id = s.session_id
         WHERE s.id = ?`
      )
      .get(Number(sheetId));
    if (sheet) {
      if (sheet.bank_row_id != null && bankRowId == null) bankRowId = Number(sheet.bank_row_id);
      const snapshot = JSON.parse(sheet.card_snapshot_json || "{}");
      if (snapshot.scenarioCode) scenarioCodes.add(snapshot.scenarioCode);
    }
  }
  if (bankRowId == null && sourceSheetIds.length > 0) {
    const firstSheet = db
      .prepare("SELECT session_id FROM training_sheets WHERE id = ?")
      .get(Number(sourceSheetIds[0]));
    bankRowId = firstSheet
      ? db.prepare("SELECT bank_row_id FROM training_sessions WHERE id = ?").get(firstSheet.session_id)?.bank_row_id ?? null
      : null;
  }
  for (const code of errorCodes) {
    for (const scenario of ERROR_CODE_SCENARIOS[code] || []) scenarioCodes.add(scenario);
  }
  const sourceCardCodes = new Set();
  for (const sheetId of sourceSheetIds) {
    const sheet = db.prepare("SELECT card_code FROM training_sheets WHERE id = ?").get(Number(sheetId));
    if (sheet) sourceCardCodes.add(sheet.card_code);
  }
  // 推荐全部限定来源题库行；无 bankRowId 时无法安全推荐。
  let recommended = [];
  let unavailableReason = null;
  if (bankRowId == null) {
    unavailableReason = "来源答卷没有可识别的题库版本，无法安全推荐题卡。";
  } else {
    // 1) 同类场景（排除来源卡）∪ retrain_json 点名卡（同库内）。
    recommended = queryPublishedCards(db, bankRowId, [...scenarioCodes], sourceCardCodes);
    const pickedCodes = new Set(recommended.map((card) => card.card_code));
    if (retrainCardCodes.size > 0) {
      const namedCards = queryPublishedCards(db, bankRowId, [], new Set())
        .filter((card) => retrainCardCodes.has(card.card_code) && !sourceCardCodes.has(card.card_code) && !pickedCodes.has(card.card_code));
      recommended.push(...namedCards);
      for (const card of namedCards) pickedCodes.add(card.card_code);
    }
    // 2) 排除来源卡后为空 → 回退同库同类题卡（不排除来源卡）。
    if (recommended.length === 0) {
      recommended.push(...queryPublishedCards(db, bankRowId, [...scenarioCodes], sourceCardCodes, { allowSourceCards: true }));
    }
    // 3) 仍为空 → 同库任意题卡兜底；同库完全没有可用题卡时如实报告原因（不跨库凑数）。
    if (recommended.length === 0) {
      recommended.push(...queryPublishedCards(db, bankRowId, [], new Set(), { allowSourceCards: true, limit: FALLBACK_RECOMMEND_LIMIT }));
    }
    if (recommended.length === 0) {
      unavailableReason = "来源题库版本内没有已发布且未禁用的可用题卡（无候选）。";
    }
  }
  return {
    scenarioCodes: [...scenarioCodes],
    errorCodes: [...errorCodes],
    recommendedCardIds: recommended.map((card) => card.id),
    recommendedCardCodes: recommended.map((card) => card.card_code),
    focus: errorCodes.size > 0 ? `针对 ${[...errorCodes].join("、")} 进行复训` : "",
    bankRowId,
    unavailableReason
  };
}

/**
 * @description 校验教员微调的指派题卡：须全部属于来源场次的题库行且未禁用
 *   （与 `selectSessionCards()` 显式 cardIds 口径一致，避免学员启动复训时 CARD_NOT_IN_BANK）。
 * @param {object} db 数据库实例。
 * @param {number} sourceSessionId 来源场次 ID。
 * @param {number[]} cardIds 教员指定的题卡 ID 列表。
 * @returns {Array<{id: number, card_code: string}>} 合法题卡行（保持传入顺序）。
 * @throws {Error & {statusCode: 400, details: object}} 任一题卡非法。
 */
function assertAssignableCards(db, sourceSessionId, cardIds) {
  const wanted = [...new Set(cardIds.map((id) => Number(id)).filter(Number.isInteger))];
  if (wanted.length === 0) {
    const error = new Error("assignedCardIds 不能为空数组。");
    error.statusCode = 400;
    error.code = "RETRAIN_CARD_INVALID";
    throw error;
  }
  const bankRowId = db.prepare("SELECT bank_row_id FROM training_sessions WHERE id = ?").get(Number(sourceSessionId))?.bank_row_id;
  const rows = bankRowId
    ? db
        .prepare(
          `SELECT id, card_code FROM training_cards
           WHERE bank_row_id = ? AND id IN (${wanted.map(() => "?").join(",")})`
        )
        .all(bankRowId, ...wanted)
    : [];
  const validById = new Map(rows.map((row) => [Number(row.id), row]));
  const invalidIds = wanted.filter((id) => !validById.has(id));
  if (invalidIds.length > 0) {
    const error = new Error("指派题卡不存在或不属于来源场次的题库版本。");
    error.statusCode = 400;
    error.code = "RETRAIN_CARD_INVALID";
    error.details = { invalidCardIds: invalidIds };
    throw error;
  }
  // 已禁用题卡不可指派（显式 cardIds 不经 paper/status 过滤，故在此前置拦截）。
  const disabledIds = db
    .prepare(
      `SELECT id FROM training_cards WHERE bank_row_id = ? AND status = 'disabled' AND id IN (${wanted.map(() => "?").join(",")})`
    )
    .all(bankRowId, ...wanted)
    .map((row) => Number(row.id));
  if (disabledIds.length > 0) {
    const error = new Error("指派题卡包含已禁用题卡。");
    error.statusCode = 400;
    error.code = "RETRAIN_CARD_INVALID";
    error.details = { disabledCardIds: disabledIds };
    throw error;
  }
  return wanted.map((id) => validById.get(id));
}

/**
 * @description 创建复训任务（写入 training_retrain_tasks + 审计日志）。
 * 推荐结果（错误代码、场景、推荐题卡）由来源答卷自动推导；教员可在推荐基础上微调：
 * `assignedCardIds`（非空时校验覆盖）、`focus`（非空时覆盖）、`dueAt`（正整数毫秒时间戳）。
 * @param {object} input 创建输入。
 * @param {string} input.traineeId 学员 ID（缺省时取首张来源答卷的学员）。
 * @param {number} input.sourceSessionId 来源场次 ID（缺省时取首张来源答卷的场次）。
 * @param {number[]} input.sourceSheetIds 来源答卷 ID 列表。
 * @param {number[]} [input.assignedCardIds] 教员微调后的指派题卡 ID（缺省用系统推荐）。
 * @param {string} [input.focus] 教员填写的复训聚焦说明（缺省用系统生成）。
 * @param {number} [input.dueAt] 截止时间（毫秒时间戳）。
 * @param {{uid?: string, role?: string}} input.actor 操作人。
 * @returns {{taskId: number, errorCodes: string[], assignedCardIds: number[]}} 创建结果。
 * @throws {Error & {statusCode: 400}} 指派题卡非法或截止时间非法。
 */
export function createRetrainTask(input = {}) {
  const db = getDb();
  const sourceSheetIds = Array.isArray(input.sourceSheetIds)
    ? input.sourceSheetIds.map(Number).filter(Number.isFinite)
    : (input.sourceSheetId != null && Number.isFinite(Number(input.sourceSheetId)) ? [Number(input.sourceSheetId)] : []);
  let sourceSessionId = Number(input.sourceSessionId || 0);
  let traineeId = String(input.traineeId || "").trim();
  if (sourceSheetIds.length > 0 && (!sourceSessionId || !traineeId)) {
    const firstSheet = db
      .prepare("SELECT session_id, trainee_id FROM training_sheets WHERE id = ?")
      .get(sourceSheetIds[0]);
    if (firstSheet) {
      if (!sourceSessionId) sourceSessionId = firstSheet.session_id;
      if (!traineeId) traineeId = String(firstSheet.trainee_id || "");
    }
  }
  const recommendation = recommendRetrainCards(sourceSheetIds);
  // 教员微调：显式指派题卡时校验覆盖系统推荐；聚焦说明非空时覆盖。
  const assignedCards = Array.isArray(input.assignedCardIds) && input.assignedCardIds.length > 0
    ? assertAssignableCards(db, sourceSessionId, input.assignedCardIds)
    : null;
  if (assignedCards) {
    recommendation.recommendedCardIds = assignedCards.map((card) => Number(card.id));
    recommendation.recommendedCardCodes = assignedCards.map((card) => card.card_code);
  }
  // T-315 E（P0-6）：创建时统一校验"可启动"——推荐集为空或全部不可用时拒绝建任务
  // 并说明原因，避免创建一个注定 CARD_NOT_IN_BANK 的任务。
  if (recommendation.unavailableReason || recommendation.recommendedCardIds.length === 0) {
    const error = new Error(recommendation.unavailableReason || "来源题库内没有可指派的题卡，复训任务无法启动。");
    error.statusCode = 400;
    error.code = "RETRAIN_NO_CARDS_AVAILABLE";
    error.details = {
      bankRowId: recommendation.bankRowId,
      scenarioCodes: recommendation.scenarioCodes,
      errorCodes: recommendation.errorCodes
    };
    throw error;
  }
  // 推荐集（非显式指派时）也须全部属于来源题库行——多版本并存时防跨库混入。
  if (!assignedCards) {
    assertAssignableCards(db, sourceSessionId, recommendation.recommendedCardIds);
  }
  const focus = String(input.focus || "").trim() || recommendation.focus;
  // 截止时间：未传为空；传值须为正整数毫秒时间戳。
  let dueAt = null;
  if (input.dueAt != null && input.dueAt !== "") {
    dueAt = Number(input.dueAt);
    if (!Number.isInteger(dueAt) || dueAt <= 0) {
      const error = new Error("dueAt 须为正整数毫秒时间戳。");
      error.statusCode = 400;
      error.code = "RETRAIN_DUE_INVALID";
      throw error;
    }
  }
  const now = Date.now();
  const taskIdHolder = { value: null };
  const apply = db.transaction(() => {
    const result = db.prepare(
      `INSERT INTO training_retrain_tasks (trainee_id, source_session_id, source_sheet_ids,
        error_codes, scenario_codes, assigned_card_ids, focus, status, created_by, created_at, due_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)`
    ).run(
      traineeId,
      sourceSessionId,
      JSON.stringify(sourceSheetIds),
      JSON.stringify(recommendation.errorCodes),
      JSON.stringify(recommendation.scenarioCodes),
      JSON.stringify(recommendation.recommendedCardIds),
      focus,
      input.actor?.uid ? String(input.actor.uid) : "instructor",
      now,
      dueAt
    );
    taskIdHolder.value = Number(result.lastInsertRowid);
  });
  apply();
  recordAdminAudit({
    actorId: input.actor?.uid ? String(input.actor.uid) : "",
    actorRole: input.actor?.role || "",
    action: "training.retrain.create",
    targetType: "training_retrain_task",
    targetId: String(taskIdHolder.value),
    status: "success",
    details: {
      errorCodes: recommendation.errorCodes,
      cards: recommendation.recommendedCardIds.length,
      assignedAdjusted: Boolean(assignedCards),
      dueAt
    }
  });
  return { taskId: taskIdHolder.value, ...recommendation, focus, dueAt };
}

/**
 * @description 学员启动复训任务（校验归属与 pending 状态 → 创建复训场次 → 回写答卷与 in_progress）。
 * @param {number} taskId 任务 ID。
 * @param {{uid?: string, role?: string}} authPayload 令牌载荷。
 * @returns {{sessionId: number, taskId: number, sheets: number, retrainSheetIds: number[]}} 启动结果。
 * @throws {Error & {statusCode: 403|404|409}} 任务不存在/越权/重复启动。
 */
export function startRetrainTask(taskId, authPayload) {
  const db = getDb();
  const task = db.prepare("SELECT * FROM training_retrain_tasks WHERE id = ?").get(Number(taskId));
  if (!task) {
    const error = new Error("Retrain task not found.");
    error.statusCode = 404;
    error.code = "TASK_NOT_FOUND";
    throw error;
  }
  const isPrivileged = authPayload?.role === "admin" || authPayload?.role === "instructor";
  if (!isPrivileged && task.trainee_id !== String(authPayload?.uid)) {
    const error = new Error("不能启动其他学员的复训任务。");
    error.statusCode = 403;
    error.code = "TASK_FORBIDDEN";
    throw error;
  }
  // T-213 Fix-3：已启动/已完成的任务拒绝重复启动。
  if (task.status !== "pending") {
    const error = new Error(`复训任务当前状态为 ${task.status}，不能重复启动。`);
    error.statusCode = 409;
    error.code = "TASK_ALREADY_STARTED";
    throw error;
  }
  const assignedCardIds = JSON.parse(task.assigned_card_ids || "[]");
  const session = createSession({
    title: `复训 ${task.id}`,
    mode: "retrain",
    purpose: "retest",
    bankRowId: db.prepare(
      "SELECT bank_row_id FROM training_sessions WHERE id = ?"
    ).get(task.source_session_id)?.bank_row_id,
    paper: "B",
    traineeIds: [task.trainee_id],
    cardIds: assignedCardIds,
    actor: authPayload
  });
  // T-213 Fix-3：把复训场次答卷 ID 回写 result_sheet_ids（签发完成时据此判定闭环）。
  const retrainSheetIds = db
    .prepare("SELECT id FROM training_sheets WHERE session_id = ? ORDER BY slot ASC")
    .all(session.sessionId)
    .map((row) => Number(row.id));
  db.prepare(
    "UPDATE training_retrain_tasks SET status = 'in_progress', result_sheet_ids = ? WHERE id = ?"
  ).run(JSON.stringify(retrainSheetIds), task.id);
  return { sessionId: session.sessionId, taskId: task.id, sheets: session.sheets, retrainSheetIds };
}

/**
 * @description 复训任务签发闭环同步（T-213 Fix-3）：`review.signed` 事件监听入口。
 * 当任务关联的复训场次全部答卷均已签发（存在 final 层评分）时，任务置 `completed`。
 * @param {number|string} sheetId 刚签发的答卷 ID。
 * @returns {{sheetId: number, updatedTasks: Array<{taskId: number, status: string}>}|null} 同步结果。
 */
export function syncRetrainTaskOnSigned(sheetId) {
  const numericId = Number(sheetId);
  if (!Number.isFinite(numericId)) return null;
  const db = getDb();
  const openTasks = db
    .prepare("SELECT * FROM training_retrain_tasks WHERE status IN ('pending', 'in_progress')")
    .all();
  const updatedTasks = [];
  for (const task of openTasks) {
    let sheetIds = [];
    try {
      sheetIds = JSON.parse(task.result_sheet_ids || "[]").map(Number).filter(Number.isFinite);
    } catch {
      sheetIds = [];
    }
    if (!sheetIds.includes(numericId)) continue;
    const allSigned = sheetIds.length > 0
      && sheetIds.every((id) => db
        .prepare("SELECT 1 AS ok FROM training_scores WHERE sheet_id = ? AND layer = 'final' LIMIT 1")
        .get(id));
    if (allSigned) {
      db.prepare("UPDATE training_retrain_tasks SET status = 'completed', completed_at = ? WHERE id = ?")
        .run(Date.now(), task.id);
      updatedTasks.push({ taskId: task.id, status: "completed" });
    }
  }
  return { sheetId: numericId, updatedTasks };
}

// T-213 Fix-3：签发事件驱动复训任务自动闭环（失败不影响签发主流程）。
trainingEvents.on("review.signed", (payload) => {
  try {
    syncRetrainTaskOnSigned(payload?.sheetId);
  } catch (error) {
    console.error(`[training] retrain sync failed for sheet ${payload?.sheetId}: ${error?.message || error}`);
  }
});

/**
 * @description 将 `training_retrain_tasks` 行规整为管理端/学员端统一的任务摘要对象。
 * @param {object} db 数据库实例。
 * @param {object} row 数据库行。
 * @returns {object} 任务摘要。
 */
function mapRetrainTaskRow(db, row) {
  let resultSheetIds = [];
  try {
    resultSheetIds = JSON.parse(row.result_sheet_ids || "[]");
  } catch {
    resultSheetIds = [];
  }
  const signedCount = resultSheetIds.filter((id) => db
    .prepare("SELECT 1 AS ok FROM training_scores WHERE sheet_id = ? AND layer = 'final' LIMIT 1")
    .get(Number(id))).length;
  return {
    taskId: row.taskId,
    traineeId: row.traineeId,
    status: row.status,
    focus: row.focus,
    errorCodes: JSON.parse(row.error_codes || "[]"),
    scenarioCodes: JSON.parse(row.scenario_codes || "[]"),
    assignedCardCount: JSON.parse(row.assigned_card_ids || "[]").length,
    sourceSessionId: row.sourceSessionId,
    retrainSheetCount: resultSheetIds.length,
    signedSheetCount: signedCount,
    dueAt: row.dueAt ?? null,
    createdAt: row.createdAt,
    completedAt: row.completedAt
  };
}

/**
 * @description 复训任务分页列表（T-213 Fix-3 补齐 `GET /api/admin/training/retrain`）。
 * @param {{current?: number, size?: number, status?: string, traineeId?: string|number}} [filters] 筛选。
 * @returns {{records: Array<object>, total: number, current: number, size: number}} 分页列表。
 */
export function listRetrainTasks({ current = 1, size = 20, status = "", traineeId = "" } = {}) {
  const db = getDb();
  const pageNum = Math.max(1, Number(current) || 1);
  const sizeNum = Math.min(200, Math.max(1, Number(size) || 20));
  const where = ["1 = 1"];
  const params = [];
  if (status) {
    where.push("t.status = ?");
    params.push(String(status));
  }
  if (traineeId) {
    where.push("t.trainee_id = ?");
    params.push(String(traineeId));
  }
  const whereSql = where.join(" AND ");
  const total = db.prepare(`SELECT COUNT(*) AS n FROM training_retrain_tasks t WHERE ${whereSql}`).get(...params).n;
  const rows = db
    .prepare(
      `SELECT t.id AS taskId, t.trainee_id AS traineeId, t.status, t.focus, t.error_codes,
         t.scenario_codes, t.assigned_card_ids, t.source_session_id AS sourceSessionId,
         t.result_sheet_ids, t.due_at AS dueAt, t.created_at AS createdAt, t.completed_at AS completedAt
       FROM training_retrain_tasks t
       WHERE ${whereSql}
       ORDER BY t.created_at DESC, t.id DESC
       LIMIT ? OFFSET ?`
    )
    .all(...params, sizeNum, (pageNum - 1) * sizeNum);
  const records = rows.map((row) => mapRetrainTaskRow(db, row));
  return { records, total, current: pageNum, size: sizeNum };
}

/**
 * @description 学员端：我的复训任务分页列表（`GET /api/training/my-retrain`，强制 `trainee_id = Token.uid`）。
 * @param {string|number} traineeId 学员账号 ID。
 * @param {{current?: number, size?: number, status?: string}} [filters] 筛选与分页。
 * @returns {{records: Array<object>, total: number, current: number, size: number}} 分页列表。
 */
export function listTraineeRetrainTasks(traineeId, { current = 1, size = 20, status = "" } = {}) {
  const db = getDb();
  const pageNum = Math.max(1, Number(current) || 1);
  const sizeNum = Math.min(100, Math.max(1, Number(size) || 20));
  const where = ["t.trainee_id = ?"];
  const params = [String(traineeId)];
  if (status) {
    where.push("t.status = ?");
    params.push(String(status));
  }
  const whereSql = where.join(" AND ");
  const total = db.prepare(`SELECT COUNT(*) AS n FROM training_retrain_tasks t WHERE ${whereSql}`).get(...params).n;
  const rows = db
    .prepare(
      `SELECT t.id AS taskId, t.trainee_id AS traineeId, t.status, t.focus, t.error_codes,
         t.scenario_codes, t.assigned_card_ids, t.source_session_id AS sourceSessionId,
         t.result_sheet_ids, t.due_at AS dueAt, t.created_at AS createdAt, t.completed_at AS completedAt
       FROM training_retrain_tasks t
       WHERE ${whereSql}
       ORDER BY t.created_at DESC, t.id DESC
       LIMIT ? OFFSET ?`
    )
    .all(...params, sizeNum, (pageNum - 1) * sizeNum);
  const records = rows.map((row) => mapRetrainTaskRow(db, row));
  return { records, total, current: pageNum, size: sizeNum };
}

/**
 * @description 复训任务详情（T-213 Fix-3 补齐 `GET /api/admin/training/retrain/:id`）。
 * @param {number} taskId 任务 ID。
 * @returns {object} 任务详情（含首测/复训答卷摘要）。
 * @throws {Error & {statusCode: 404}} 任务不存在。
 */
export function getRetrainTaskDetail(taskId) {
  const db = getDb();
  const task = db.prepare("SELECT * FROM training_retrain_tasks WHERE id = ?").get(Number(taskId));
  if (!task) {
    const error = new Error("Retrain task not found.");
    error.statusCode = 404;
    error.code = "TASK_NOT_FOUND";
    throw error;
  }
  const sheetBrief = (sheetId) => {
    const row = db
      .prepare(
        `SELECT s.id AS sheetId, s.card_code AS cardCode, s.state, s.trainee_id AS traineeId,
           (SELECT f.total FROM training_scores f WHERE f.sheet_id = s.id AND f.layer = 'final'
             ORDER BY f.id DESC LIMIT 1) AS finalTotal
         FROM training_sheets s WHERE s.id = ?`
      )
      .get(Number(sheetId));
    return row || null;
  };
  const parseIds = (json) => {
    try {
      return JSON.parse(json || "[]");
    } catch {
      return [];
    }
  };
  return {
    taskId: task.id,
    traineeId: task.trainee_id,
    status: task.status,
    focus: task.focus,
    errorCodes: JSON.parse(task.error_codes || "[]"),
    scenarioCodes: JSON.parse(task.scenario_codes || "[]"),
    assignedCardIds: JSON.parse(task.assigned_card_ids || "[]"),
    sourceSessionId: task.source_session_id,
    dueAt: task.due_at,
    createdAt: task.created_at,
    completedAt: task.completed_at,
    sourceSheets: parseIds(task.source_sheet_ids).map(sheetBrief).filter(Boolean),
    retrainSheets: parseIds(task.result_sheet_ids).map(sheetBrief).filter(Boolean)
  };
}

/**
 * @description 首测与复训对比（总分、均分、关键错误数、十项子项通过率；兼容两种 items_json 格式）。
 * @param {number} taskId 任务 ID。
 * @returns {object} 对比数据。
 */
export function getRetrainCompare(taskId) {
  const db = getDb();
  const task = db.prepare("SELECT * FROM training_retrain_tasks WHERE id = ?").get(Number(taskId));
  if (!task) {
    const error = new Error("Retrain task not found.");
    error.statusCode = 404;
    error.code = "TASK_NOT_FOUND";
    throw error;
  }
  const sourceSheetIds = JSON.parse(task.source_sheet_ids || "[]");
  const resultSheetIds = JSON.parse(task.result_sheet_ids || "[]");
  const getScoreSummary = (sheetIds) => {
    const summary = { sheets: 0, totalScore: 0, avgScore: 0, criticalCount: 0, items: {} };
    for (const key of ITEM_KEYS) summary.items[key] = { pass: 0, total: 0, rate: 0 };
    for (const sheetId of sheetIds) {
      const finalScore = db
        .prepare("SELECT * FROM training_scores WHERE sheet_id = ? AND layer = 'final' ORDER BY id DESC LIMIT 1")
        .get(Number(sheetId));
      if (!finalScore) continue;
      summary.sheets += 1;
      summary.totalScore += finalScore.total;
      summary.criticalCount += (finalScore.critical_codes || "").split("|").filter(Boolean).length;
      // T-213 Fix-3：统一解析（兼容模拟导入扁平 0/1 与嵌套 {pass:true} 两种格式）。
      const items = normalizeScoreItems(finalScore.items_json);
      for (const key of ITEM_KEYS) {
        summary.items[key].total += 1;
        if (items[key]?.pass === true) summary.items[key].pass += 1;
      }
    }
    summary.avgScore = summary.sheets > 0 ? Math.round((summary.totalScore / summary.sheets) * 100) / 100 : 0;
    for (const key of ITEM_KEYS) {
      summary.items[key].rate = summary.items[key].total > 0
        ? Math.round((summary.items[key].pass / summary.items[key].total) * 100) / 100
        : 0;
    }
    return summary;
  };
  return {
    taskId: task.id,
    status: task.status,
    pre: getScoreSummary(sourceSheetIds),
    retest: getScoreSummary(resultSheetIds),
    errorCodes: JSON.parse(task.error_codes || "[]"),
    scenarioCodes: JSON.parse(task.scenario_codes || "[]")
  };
}

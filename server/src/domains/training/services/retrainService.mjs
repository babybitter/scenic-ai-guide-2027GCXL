/**
 * @fileoverview 复训任务推荐、生成与首测/复训对比服务（T-217）。
 * @description
 * - `recommendRetrainCards(sourceSheetIds)`：读取终评的 critical_codes / process_codes
 *   与 retrain_json，从已发布题库中推荐同类场景且未重复的题卡；
 * - `createRetrainTask(...)`：写入 training_retrain_tasks（状态 pending）+ 审计日志；
 * - `startRetrainTask(taskId, traineePayload)`：校验归属 → 调 createSession（mode='retrain',
 *   purpose='retest', cardIds=指派题卡）→ 任务置 in_progress；
 * - `getRetrainCompare(taskId)`：汇总首测与复训的总分、关键错误数、十项子项通过率对比。
 */
import { getDb } from "../../../db/database.mjs";
import { createSession } from "./sessionService.mjs";
import { recordAdminAudit } from "../../../services/adminAudit.mjs";

/**
 * @description 读取终评的关键错误与流程缺陷代码，推荐同类场景题卡。
 * @param {number[]} sourceSheetIds 来源答卷 ID 列表。
 * @returns {{scenarioCodes: string[], errorCodes: string[], recommendedCardIds: number[],
 *   focus: string}} 推荐结果。
 */
export function recommendRetrainCards(sourceSheetIds) {
  const db = getDb();
  const errorCodes = new Set();
  const scenarioCodes = new Set();
  for (const sheetId of sourceSheetIds) {
    const finalScore = db
      .prepare("SELECT * FROM training_scores WHERE sheet_id = ? AND layer = 'final' ORDER BY id DESC LIMIT 1")
      .get(Number(sheetId));
    if (!finalScore) continue;
    for (const code of (finalScore.critical_codes || "").split("|").filter(Boolean)) errorCodes.add(code);
    for (const code of (finalScore.process_codes || "").split("|").filter(Boolean)) errorCodes.add(code);
    const sheet = db.prepare("SELECT card_snapshot_json FROM training_sheets WHERE id = ?").get(Number(sheetId));
    if (sheet) {
      const snapshot = JSON.parse(sheet.card_snapshot_json || "{}");
      if (snapshot.scenarioCode) scenarioCodes.add(snapshot.scenarioCode);
    }
  }
  // 从已发布题库推荐同类场景且未重复的题卡（排除来源卡）。
  const sourceCardCodes = new Set();
  for (const sheetId of sourceSheetIds) {
    const sheet = db.prepare("SELECT card_code FROM training_sheets WHERE id = ?").get(Number(sheetId));
    if (sheet) sourceCardCodes.add(sheet.card_code);
  }
  const recommended = db
    .prepare(
      `SELECT c.id, c.card_code, c.scenario_code, c.title
       FROM training_cards c
       JOIN training_banks b ON b.row_id = c.bank_row_id
       WHERE b.status = 'published'
         AND c.status != 'disabled'
         AND c.scenario_code IN (${[...scenarioCodes].map(() => "?").join(",") || "''"})
       ORDER BY c.card_code ASC`
    )
    .all(...scenarioCodes)
    .filter((card) => !sourceCardCodes.has(card.card_code));
  return {
    scenarioCodes: [...scenarioCodes],
    errorCodes: [...errorCodes],
    recommendedCardIds: recommended.map((card) => card.id),
    focus: errorCodes.size > 0 ? `针对 ${[...errorCodes].join("、")} 进行复训` : ""
  };
}

/**
 * @description 创建复训任务（写入 training_retrain_tasks + 审计日志）。
 * @param {object} input 创建输入。
 * @param {string} input.traineeId 学员 ID。
 * @param {number} input.sourceSessionId 来源场次 ID。
 * @param {number[]} input.sourceSheetIds 来源答卷 ID 列表。
 * @param {{uid?: string, role?: string}} input.actor 操作人。
 * @returns {{taskId: number, errorCodes: string[], assignedCardIds: number[]}} 创建结果。
 */
export function createRetrainTask(input = {}) {
  const db = getDb();
  const recommendation = recommendRetrainCards(input.sourceSheetIds || []);
  const now = Date.now();
  const taskIdHolder = { value: null };
  const apply = db.transaction(() => {
    const result = db.prepare(
      `INSERT INTO training_retrain_tasks (trainee_id, source_session_id, source_sheet_ids,
        error_codes, scenario_codes, assigned_card_ids, focus, status, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`
    ).run(
      String(input.traineeId || ""),
      Number(input.sourceSessionId || 0),
      JSON.stringify(input.sourceSheetIds || []),
      JSON.stringify(recommendation.errorCodes),
      JSON.stringify(recommendation.scenarioCodes),
      JSON.stringify(recommendation.recommendedCardIds),
      recommendation.focus,
      input.actor?.uid ? String(input.actor.uid) : "instructor",
      now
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
    details: { errorCodes: recommendation.errorCodes, cards: recommendation.recommendedCardIds.length }
  });
  return { taskId: taskIdHolder.value, ...recommendation };
}

/**
 * @description 学员启动复训任务（校验归属 → 创建复训场次 → 任务置 in_progress）。
 * @param {number} taskId 任务 ID。
 * @param {{uid?: string, role?: string}} authPayload 令牌载荷。
 * @returns {{sessionId: number, taskId: number, sheets: number}} 启动结果。
 * @throws {Error & {statusCode: 403|404}} 任务不存在或越权。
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
  db.prepare("UPDATE training_retrain_tasks SET status = 'in_progress' WHERE id = ?").run(task.id);
  return { sessionId: session.sessionId, taskId: task.id, sheets: session.sheets };
}

/**
 * @description 首测与复训对比（总分、关键错误数、十项子项通过率）。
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
    const summary = { totalScore: 0, criticalCount: 0, items: {} };
    for (const key of ["F1", "F2", "C1", "C2", "V1", "V2", "B1", "B2", "G1", "G2"]) summary.items[key] = { pass: 0, total: 0 };
    for (const sheetId of sheetIds) {
      const finalScore = db
        .prepare("SELECT * FROM training_scores WHERE sheet_id = ? AND layer = 'final' ORDER BY id DESC LIMIT 1")
        .get(Number(sheetId));
      if (!finalScore) continue;
      summary.totalScore += finalScore.total;
      summary.criticalCount += (finalScore.critical_codes || "").split("|").filter(Boolean).length;
      const items = JSON.parse(finalScore.items_json || "{}");
      for (const key of ["F1", "F2", "C1", "C2", "V1", "V2", "B1", "B2", "G1", "G2"]) {
        summary.items[key].total += 1;
        if (items[key]?.pass) summary.items[key].pass += 1;
      }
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

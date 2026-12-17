/**
 * @fileoverview 答卷动作服务：状态机执行、时间判定、处置登记与交卷封存（T-206）。
 * @description
 * 三条硬约束在服务端强制（不依赖前端传状态）：
 * 1. **首答唯一**：首答只能在 `AWAIT_FIRST_ANSWER` 提交一次；
 * 2. **交卷封存**：`SUBMITTED`/`ABORTED` 后任何写操作返回 409 SHEET_SEALED；
 * 3. **学员归属**：学员只能操作 `sheet.trainee_id === Token.uid` 的答卷（越权 403）。
 * 事件写入使用 27 类冻结枚举（`contracts/event-types.mjs`）：系统动作映射为
 * ACK / DH_UTTER_END / FU_TRIGGER 等（无 STATE_CHANGE 枚举，状态变化以
 * `training_sheets.state` 为单一真源并经 SSE `state` 帧下发）。
 */
import { randomUUID } from "node:crypto";
import { getDb } from "../../../db/database.mjs";
import { recordAdminAudit } from "../../../services/adminAudit.mjs";
import {
  canTransition,
  computeSealHash,
  verifySealHash,
  SEALED_STATES,
  SIDE_EFFECT_ACTIONS,
  REQUIRED_EVENT_TYPES
} from "./sheetStateMachine.mjs";
import { selectVisitorReply } from "./visitorDialogue.mjs";
import { shouldTriggerFollowUp } from "./scriptCompiler.mjs";
import { classifyFirstAnswer } from "./firstAnswerClassifier.mjs";
import { searchWithinMaterials } from "./materialSearchService.mjs";
import { emitTrainingEvent } from "./trainingEvents.mjs";
import { publish } from "./eventBroker.mjs";

/**
 * @description 抛出 409 INVALID_STATE_TRANSITION。
 * @param {string} state 当前状态。
 * @param {string} action 动作。
 * @returns {never} 永远抛出。
 */
function throwInvalidTransition(state, action) {
  const error = new Error(`答卷当前状态为 ${state}，不允许执行「${action}」。`);
  error.statusCode = 409;
  error.code = "INVALID_STATE_TRANSITION";
  throw error;
}

/**
 * @description 抛出 409 SHEET_SEALED。
 * @returns {never} 永远抛出。
 */
function throwSheetSealed() {
  const error = new Error("答卷已交卷封存（或已中止），不可再写入。");
  error.statusCode = 409;
  error.code = "SHEET_SEALED";
  throw error;
}

/**
 * @description 加载答卷并校验访问者归属（学员仅限本人；教员/管理员放行读与控制）。
 * @param {number} sheetId 答卷 ID。
 * @param {{uid?: string, role?: string}} payload 令牌载荷。
 * @returns {object} 答卷行。
 * @throws {Error & {statusCode: 404|403}} 答卷不存在或越权。
 */
export function loadSheetForActor(sheetId, payload) {
  const db = getDb();
  const sheet = db.prepare("SELECT * FROM training_sheets WHERE id = ?").get(Number(sheetId));
  if (!sheet) {
    const error = new Error("Training sheet not found.");
    error.statusCode = 404;
    error.code = "SHEET_NOT_FOUND";
    throw error;
  }
  const isPrivileged = payload?.role === "admin" || payload?.role === "instructor";
  if (!isPrivileged && String(sheet.trainee_id) !== String(payload?.uid)) {
    const error = new Error("不能访问其他学员的答卷。");
    error.statusCode = 403;
    error.code = "SHEET_FORBIDDEN";
    throw error;
  }
  return sheet;
}

/**
 * @description 断言答卷未封存。
 * @param {object} sheet 答卷行。
 * @returns {void}
 */
function assertNotSealed(sheet) {
  if (SEALED_STATES.includes(sheet.state)) throwSheetSealed();
}

/**
 * @description 追加一条行为事件（seq 答卷内单调递增）。
 * T-213 Fix-1：事务内只落库并构造 SSE 帧，调用方须在 `apply()` 事务提交后
 * 调用 `publishFrames()` 统一推送，杜绝事务回滚后产生幽灵帧。
 * @param {object} db 数据库实例。
 * @param {object} sheet 答卷行。
 * @param {{type: string, actor: string, modality?: string, target?: string|null,
 *   payload?: object, clientTMs?: number|null}} input 事件输入。
 * @returns {{seq: number, frames: Array<{channel: string, frame: object}>}} 新事件序号与待发帧。
 */
function appendEvent(db, sheet, { type, actor, modality = "none", target = null, payload = null, clientTMs = null }) {
  const nextSeq = (db
    .prepare("SELECT COALESCE(MAX(seq), 0) AS n FROM training_events WHERE sheet_id = ?")
    .get(sheet.id).n) + 1;
  db.prepare(
    `INSERT INTO training_events (sheet_id, seq, event_uid, type, actor, modality, target,
      payload_json, client_t_ms, server_ts, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    sheet.id,
    nextSeq,
    randomUUID(),
    type,
    actor,
    modality,
    target,
    payload ? JSON.stringify(payload) : null,
    clientTMs == null ? null : Number(clientTMs),
    Date.now(),
    Date.now()
  );
  // T-208：动作事件统一经事件总线推送（答卷频道 log 帧；会话频道仅关键事件）。
  const frames = [{
    channel: `sheet:${sheet.id}`,
    frame: { id: nextSeq, event: "log", data: { seq: nextSeq, type, actor, modality, target, payload, serverTs: Date.now() } }
  }];
  if (SESSION_KEY_EVENT_TYPES.includes(type)) {
    frames.push({
      channel: `session:${sheet.session_id}`,
      frame: { id: nextSeq, event: "key-event", data: { sheetId: sheet.id, cardCode: sheet.card_code, type, seq: nextSeq } }
    });
  }
  return { seq: nextSeq, frames };
}

/**
 * @description 在事务提交之后统一推送事件帧。
 * @param {Array<{channel: string, frame: object}>} frames 待发帧列表。
 * @returns {void}
 */
function publishFrames(frames) {
  for (const { channel, frame } of frames || []) publish(channel, frame);
}

/**
 * @description 会话频道广播的关键事件类型（首答、确认稿、交卷；状态变化走 state 帧）。
 * @type {ReadonlyArray<string>}
 */
const SESSION_KEY_EVENT_TYPES = Object.freeze(["FIRST_ANSWER", "DRAFT_CONFIRM", "SUBMIT"]);

/**
 * @description 追加一条对话轮次。
 * @param {object} db 数据库实例。
 * @param {object} sheet 答卷行。
 * @param {{role: string, kind: string, text: string, tMs?: number|null,
 *   asrConfidence?: number|null}} input 轮次输入。
 * @returns {{id: string, seqNo: number}} 新轮次。
 */
function appendTurn(db, sheet, { role, kind, text, tMs = null, asrConfidence = null }) {
  const nextSeqNo = (db
    .prepare("SELECT COALESCE(MAX(seq_no), 0) AS n FROM training_turns WHERE sheet_id = ?")
    .get(sheet.id).n) + 1;
  const turnId = `turn_${sheet.id}_${nextSeqNo}_${randomUUID().slice(0, 8)}`;
  db.prepare(
    `INSERT INTO training_turns (id, sheet_id, seq_no, role, kind, text, t_ms, asr_confidence, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(turnId, sheet.id, nextSeqNo, role, kind, String(text || ""), tMs, asrConfidence, Date.now());
  return { id: turnId, seqNo: nextSeqNo };
}

/**
 * @description 更新答卷状态列。
 * @param {object} db 数据库实例。
 * @param {number} sheetId 答卷 ID。
 * @param {Record<string, *>} fields 待更新列。
 * @returns {void}
 */
function updateSheet(db, sheetId, fields) {
  const keys = Object.keys(fields);
  if (keys.length === 0) return;
  db.prepare(
    `UPDATE training_sheets SET ${keys.map((key) => `${key} = @${key}`).join(", ")} WHERE id = @sheetId`
  ).run({ ...fields, sheetId });
}

/**
 * @description 向答卷与会话频道推送当前状态帧（SSE `state` 事件，方案 2.1.5）。
 * @param {object} sheet 答卷行。
 * @param {string} state 新状态。
 * @returns {void}
 */
function publishState(sheet, state) {
  const data = {
    sheetId: sheet.id,
    cardCode: sheet.card_code,
    sessionId: sheet.session_id,
    state,
    firstAnswerLimitMs: sheet.first_answer_limit_ms,
    totalLimitMs: sheet.total_limit_ms,
    questionEndAt: sheet.question_end_at ?? null
  };
  publish(`sheet:${sheet.id}`, { id: null, event: "state", data });
  publish(`session:${sheet.session_id}`, { id: null, event: "state", data });
}


/**
 * @description 学员打开答卷：INIT → QUESTION。
 * @param {number} sheetId 答卷 ID。
 * @param {{uid?: string, role?: string}} payload 令牌载荷。
 * @param {{clockOffsetMs?: number}} [body] 可附带时钟偏移估计。
 * @returns {{state: string}} 新状态。
 */
export function openSheet(sheetId, payload, body = {}) {
  const db = getDb();
  const sheet = loadSheetForActor(sheetId, payload);
  assertNotSealed(sheet);
  const next = canTransition(sheet.state, "open");
  if (!next) throwInvalidTransition(sheet.state, "open");
  const frames = [];
  const apply = db.transaction(() => {
    updateSheet(db, sheet.id, {
      state: next,
      clock_offset_ms: Number.isFinite(Number(body?.clockOffsetMs)) ? Number(body.clockOffsetMs) : sheet.clock_offset_ms
    });
    frames.push(...appendEvent(db, sheet, { type: "ACK", actor: "trainee", modality: "none", target: "sheet", payload: { action: "open" } }).frames);
  });
  apply();
  publishFrames(frames);
  publishState(sheet, next);
  return { sheetId: sheet.id, state: next };
}

/**
 * @description 问句播报结束：QUESTION → AWAIT_FIRST_ANSWER（服务端记计时零点）。
 * @param {number} sheetId 答卷 ID。
 * @param {{uid?: string, role?: string}} payload 令牌载荷。
 * @returns {{state: string, questionEndAt: number}} 计时零点。
 */
export function markQuestionEnd(sheetId, payload) {
  const db = getDb();
  const sheet = loadSheetForActor(sheetId, payload);
  assertNotSealed(sheet);
  const next = canTransition(sheet.state, "question-end");
  if (!next) throwInvalidTransition(sheet.state, "question-end");
  const questionEndAt = Date.now();
  const frames = [];
  const apply = db.transaction(() => {
    updateSheet(db, sheet.id, { state: next, question_end_at: questionEndAt });
    frames.push(...appendEvent(db, sheet, {
      type: "DH_UTTER_END",
      actor: "visitor_digital_human",
      modality: "none",
      target: "ask",
      payload: { nodeId: "ask" }
    }).frames);
  });
  apply();
  publishFrames(frames);
  publishState(sheet, next);
  return { sheetId: sheet.id, state: next, questionEndAt };
}

/**
 * @description 追问播报结束：FOLLOWUP → VERIFY。
 * @param {number} sheetId 答卷 ID。
 * @param {{uid?: string, role?: string}} payload 令牌载荷。
 * @returns {{state: string}} 新状态。
 */
export function markFollowupEnd(sheetId, payload) {
  const db = getDb();
  const sheet = loadSheetForActor(sheetId, payload);
  assertNotSealed(sheet);
  const next = canTransition(sheet.state, "followup-end");
  if (!next) throwInvalidTransition(sheet.state, "followup-end");
  const frames = [];
  const apply = db.transaction(() => {
    updateSheet(db, sheet.id, { state: next });
    frames.push(...appendEvent(db, sheet, {
      type: "DH_UTTER_END",
      actor: "visitor_digital_human",
      modality: "none",
      target: "followup",
      payload: { nodeId: "followup" }
    }).frames);
  });
  apply();
  publishFrames(frames);
  publishState(sheet, next);
  return { sheetId: sheet.id, state: next };
}

/**
 * @description 提交首答（唯一一次）：按服务端时刻判定超时，服务端确定性分类首答并
 * 按追问条件转入 FOLLOWUP/VERIFY。
 * T-315 A：首答分类与七类追问标志由服务端 classifyFirstAnswer() 基于提交当时的
 * 首答文本与冻结题卡快照生成；客户端传入的 kind/标志字段一律忽略，追问判定与
 * 评分使用同一份服务端判定（事件 payload 与 first_answer_kind 同源落库）。
 * @param {number} sheetId 答卷 ID。
 * @param {{uid?: string, role?: string}} payload 令牌载荷。
 * @param {{text: string, modality?: string, asrConfidence?: number|null,
 *   clientTMs?: number|null}} [body] 首答内容。
 * @returns {{state: string, overTime: boolean, tFirstMs: number, followUp: object|null,
 *   kind: string}} 结果。
 */
export function submitFirstAnswer(sheetId, payload, body = {}) {
  const db = getDb();
  const sheet = loadSheetForActor(sheetId, payload);
  assertNotSealed(sheet);
  const next = canTransition(sheet.state, "first-answer");
  if (!next) throwInvalidTransition(sheet.state, "first-answer");
  const snapshot = JSON.parse(sheet.card_snapshot_json || "{}");
  const now = Date.now();
  const tFirstMs = sheet.question_end_at ? now - sheet.question_end_at : null;
  const overTime = tFirstMs != null && tFirstMs > sheet.first_answer_limit_ms;
  const classified = classifyFirstAnswer(snapshot, String(body?.text || ""));
  const meta = { kind: classified.kind, ...classified.flags };
  const followUpDecision = shouldTriggerFollowUp(snapshot, meta);
  const targetState = followUpDecision.triggered ? next : canTransition(sheet.state, "first-answer-skip-followup");
  const frames = [];
  const apply = db.transaction(() => {
    const turn = appendTurn(db, sheet, {
      role: "trainee",
      kind: "first_answer",
      text: String(body?.text || ""),
      tMs: tFirstMs,
      asrConfidence: body?.asrConfidence == null ? null : Number(body.asrConfidence)
    });
    // T-315 G：先上传后建轮次的关联——把本卷"无轮次"的首答录音挂到新轮次上
    //（重录时只保留最近一条；同一录音不重复关联）。
    const orphanRecording = db
      .prepare(
        `SELECT id FROM training_recordings
         WHERE sheet_id = ? AND turn_id IS NULL AND kind = 'first_answer'
         ORDER BY id DESC LIMIT 1`
      )
      .get(sheet.id);
    if (orphanRecording) {
      db.prepare("UPDATE training_recordings SET turn_id = ? WHERE id = ?").run(turn.id, orphanRecording.id);
      db.prepare("UPDATE training_turns SET recording_id = ? WHERE id = ?").run(orphanRecording.id, turn.id);
    }
    frames.push(...appendEvent(db, sheet, {
      type: "FIRST_ANSWER",
      actor: "trainee",
      modality: body?.modality === "voice" ? "voice" : "text",
      target: "FIRST",
      payload: { kind: meta.kind, overTime, tFirstMs },
      clientTMs: body?.clientTMs
    }).frames);
    updateSheet(db, sheet.id, {
      state: targetState,
      t_first_ms: tFirstMs,
      over_time: overTime ? 1 : 0,
      first_answer_kind: meta.kind,
      follow_up_happened: followUpDecision.triggered ? 1 : 0
    });
    if (followUpDecision.triggered) {
      frames.push(...appendEvent(db, sheet, {
        type: "FU_TRIGGER",
        actor: "system",
        modality: "none",
        target: "followup",
        payload: { trigger: followUpDecision.followUp?.trigger || "" }
      }).frames);
    }
  });
  apply();
  publishFrames(frames);
  publishState(sheet, targetState);
  return {
    sheetId: sheet.id,
    state: targetState,
    overTime,
    tFirstMs,
    kind: meta.kind,
    followUp: followUpDecision.triggered ? followUpDecision.followUp : null
  };
}

/**
 * @description 学员向游客澄清提问（白名单问答 + 兜底，结业卷 3 次上限）。
 * @param {number} sheetId 答卷 ID。
 * @param {{uid?: string, role?: string}} payload 令牌载荷。
 * @param {{question: string, clientTMs?: number|null}} [body] 澄清问题。
 * @returns {{answer: string, matched: boolean, overLimit: boolean, personaNodeId: string|null,
 *   clarifyCount: number}} 回答。
 */
export async function submitClarify(sheetId, payload, body = {}) {
  const db = getDb();
  const sheet = loadSheetForActor(sheetId, payload);
  assertNotSealed(sheet);
  if (!SIDE_EFFECT_ACTIONS.clarify.includes(sheet.state)) throwInvalidTransition(sheet.state, "clarify");
  const snapshot = JSON.parse(sheet.card_snapshot_json || "{}");
  const history = db
    .prepare("SELECT role, text FROM training_turns WHERE sheet_id = ? AND kind = 'clarify_ask' ORDER BY seq_no ASC")
    .all(sheet.id);
  const question = String(body?.question || "").trim();
  if (!question || question.length > 500) {
    throw Object.assign(new Error("核实问题应为 1 到 500 个字符。"), { statusCode: 400, code: "QUESTION_INVALID" });
  }
  const decision = await selectVisitorReply(snapshot, question, history);
  // 网络等待期间可能已经交卷、切换阶段或在另一个窗口提问。
  const current = loadSheetForActor(sheetId, payload);
  assertNotSealed(current);
  if (current.state !== sheet.state) throwInvalidTransition(current.state, "clarify");
  const count = db.prepare("SELECT COUNT(*) AS n FROM training_turns WHERE sheet_id = ? AND kind = 'clarify_ask'").get(sheet.id).n;
  if (count !== history.length) {
    throw Object.assign(new Error("本轮对话已更新，请刷新答卷。"), { statusCode: 409, code: "CLARIFY_CHANGED" });
  }
  const now = Date.now();
  const tMs = sheet.question_end_at ? now - sheet.question_end_at : null;
  const frames = [];
  const apply = db.transaction(() => {
    appendTurn(db, sheet, {
      role: "trainee",
      kind: "clarify_ask",
      text: String(body?.question || ""),
      tMs
    });
    appendTurn(db, sheet, {
      role: "dh",
      kind: "persona_answer",
      text: decision.text,
      tMs
    });
    frames.push(...appendEvent(db, sheet, {
      type: "TEXT_SUBMIT",
      actor: "trainee",
      modality: "text",
      target: "CLARIFY",
      payload: { question, personaNodeId: decision.personaNodeId, source: decision.source },
      clientTMs: body?.clientTMs
    }).frames);
    frames.push(...appendEvent(db, sheet, {
      type: "DH_UTTER_END",
      actor: "visitor_digital_human",
      modality: "none",
      target: decision.personaNodeId || "persona",
      payload: { kind: "persona_answer", overLimit: decision.overLimit }
    }).frames);
  });
  apply();
  publishFrames(frames);
  return {
    answer: decision.text,
    source: decision.source,
    model: decision.model,
    matched: decision.matched,
    overLimit: decision.overLimit,
    personaNodeId: decision.personaNodeId,
    clarifyCount: history.length + 1
  };
}

/**
 * @description 限定开放资料的查证检索（不改变状态，累计 retrieval_count）。
 * @param {number} sheetId 答卷 ID。
 * @param {{uid?: string, role?: string}} payload 令牌载荷。
 * @param {{query: string, limit?: number, clientTMs?: number|null}} [body] 检索词。
 * @returns {Promise<{state: string, results: Array<object>, retrievalCount: number}>} 检索结果。
 */
export async function submitSearch(sheetId, payload, body = {}) {
  const db = getDb();
  const sheet = loadSheetForActor(sheetId, payload);
  assertNotSealed(sheet);
  if (!SIDE_EFFECT_ACTIONS.search.includes(sheet.state)) throwInvalidTransition(sheet.state, "search");
  const snapshot = JSON.parse(sheet.card_snapshot_json || "{}");
  const openMaterials = Array.isArray(snapshot.openMaterials) && snapshot.openMaterials.length > 0
    ? snapshot.openMaterials
    : ["A", "B"];
  const results = await searchWithinMaterials({
    query: String(body?.query || "").trim(),
    materialCodes: openMaterials,
    limit: Number(body?.limit || 6)
  });
  const frames = [];
  const apply = db.transaction(() => {
    updateSheet(db, sheet.id, { retrieval_count: (sheet.retrieval_count || 0) + 1 });
    frames.push(...appendEvent(db, sheet, {
      type: "SEARCH",
      actor: "trainee",
      modality: "none",
      target: String(body?.query || ""),
      payload: { rows: results.length, materials: openMaterials },
      clientTMs: body?.clientTMs
    }).frames);
  });
  apply();
  publishFrames(frames);
  return { sheetId: sheet.id, state: sheet.state, results, retrievalCount: (sheet.retrieval_count || 0) + 1 };
}

/**
 * @description 提交确认稿：VERIFY → DRAFT_CONFIRMED。
 * @param {number} sheetId 答卷 ID。
 * @param {{uid?: string, role?: string}} payload 令牌载荷。
 * @param {{text: string, clientTMs?: number|null}} [body] 确认稿文本。
 * @returns {{state: string, tDraftMs: number|null}} 结果。
 */
export function submitDraftConfirm(sheetId, payload, body = {}) {
  const db = getDb();
  const sheet = loadSheetForActor(sheetId, payload);
  assertNotSealed(sheet);
  const next = canTransition(sheet.state, "draft-confirm");
  if (!next) throwInvalidTransition(sheet.state, "draft-confirm");
  const now = Date.now();
  const tDraftMs = sheet.question_end_at ? now - sheet.question_end_at : null;
  const frames = [];
  const apply = db.transaction(() => {
    // T-213 Fix-1：与模拟导入链路一致，确认稿同步写入 training_turns（kind = draft_confirm）。
    appendTurn(db, sheet, {
      role: "trainee",
      kind: "draft_confirm",
      text: String(body?.text || ""),
      tMs: tDraftMs
    });
    frames.push(...appendEvent(db, sheet, {
      type: "DRAFT_CONFIRM",
      actor: "trainee",
      modality: "text",
      target: "draft",
      payload: { text: String(body?.text || ""), revised: sheet.t_draft_ms != null },
      clientTMs: body?.clientTMs
    }).frames);
    updateSheet(db, sheet.id, { state: next, t_draft_ms: tDraftMs });
  });
  apply();
  publishFrames(frames);
  publishState(sheet, next);
  return { sheetId: sheet.id, state: next, tDraftMs };
}

/**
 * @description 修订确认稿：DRAFT_CONFIRMED → VERIFY（保留历次确认稿事件）。
 * @param {number} sheetId 答卷 ID。
 * @param {{uid?: string, role?: string}} payload 令牌载荷。
 * @returns {{state: string}} 新状态。
 */
export function reviseDraft(sheetId, payload) {
  const db = getDb();
  const sheet = loadSheetForActor(sheetId, payload);
  assertNotSealed(sheet);
  const next = canTransition(sheet.state, "draft-revise");
  if (!next) throwInvalidTransition(sheet.state, "draft-revise");
  updateSheet(db, sheet.id, { state: next });
  publishState(sheet, next);
  return { sheetId: sheet.id, state: next };
}

/**
 * @description 登记待核事项（VERIFY/DRAFT_CONFIRMED，不改变状态）。
 * @param {number} sheetId 答卷 ID。
 * @param {{uid?: string, role?: string}} payload 令牌载荷。
 * @param {{item: string, reasonCode?: string, slaHours?: number, clientTMs?: number|null}} [body] 待核内容。
 * @returns {{registered: boolean, pendingId: number}} 结果。
 */
export function registerPending(sheetId, payload, body = {}) {
  const db = getDb();
  const sheet = loadSheetForActor(sheetId, payload);
  assertNotSealed(sheet);
  if (!SIDE_EFFECT_ACTIONS.pending.includes(sheet.state)) throwInvalidTransition(sheet.state, "pending");
  const snapshot = JSON.parse(sheet.card_snapshot_json || "{}");
  const expectedPending = snapshot?.expected?.pending || null;
  const now = Date.now();
  const frames = [];
  const apply = db.transaction(() => {
    db.prepare(
      `INSERT INTO training_pending_items (sheet_id, required, registered, unnecessary, item,
        reason_code, sla_hours, registered_at, status)
       VALUES (?, ?, 1, 0, ?, ?, ?, ?, 'open')`
    ).run(
      sheet.id,
      expectedPending ? 1 : 0,
      String(body?.item || ""),
      String(body?.reasonCode || ""),
      Number.isFinite(Number(body?.slaHours)) ? Number(body.slaHours) : null,
      now
    );
    frames.push(...appendEvent(db, sheet, {
      type: "PEND_REGISTER",
      actor: "trainee",
      modality: "none",
      target: String(body?.item || ""),
      payload: { reasonCode: body?.reasonCode || "", slaHours: body?.slaHours ?? null },
      clientTMs: body?.clientTMs
    }).frames);
    updateSheet(db, sheet.id, { pending_registered: 1 });
  });
  apply();
  publishFrames(frames);
  return {
    sheetId: sheet.id,
    registered: true,
    pendingId: db
      .prepare("SELECT id FROM training_pending_items WHERE sheet_id = ? ORDER BY id DESC LIMIT 1")
      .get(sheet.id).id
  };
}

/**
 * @description 转交（VERIFY/DRAFT_CONFIRMED，不改变状态）。
 * @param {number} sheetId 答卷 ID。
 * @param {{uid?: string, role?: string}} payload 令牌载荷。
 * @param {{target: string, critical?: boolean, clientTMs?: number|null}} [body] 转交对象。
 * @returns {{transferred: boolean, transferId: number, correct: boolean|null}} 结果。
 */
export function submitTransfer(sheetId, payload, body = {}) {
  const db = getDb();
  const sheet = loadSheetForActor(sheetId, payload);
  assertNotSealed(sheet);
  if (!SIDE_EFFECT_ACTIONS.transfer.includes(sheet.state)) throwInvalidTransition(sheet.state, "transfer");
  const snapshot = JSON.parse(sheet.card_snapshot_json || "{}");
  const expectedTransfer = snapshot?.expected?.transfer || null;
  const target = String(body?.target || "").trim();
  const correct = expectedTransfer ? target === String(expectedTransfer.target || "").trim() : null;
  const criticalFlag = (body?.critical ?? expectedTransfer?.critical) ? 1 : 0;
  const frames = [];
  const apply = db.transaction(() => {
    db.prepare(
      `INSERT INTO training_transfers (sheet_id, required, performed, target_required, target_actual,
        correct, unnecessary, critical, delay_ms)
       VALUES (?, ?, 1, ?, ?, ?, 0, ?, NULL)`
    ).run(
      sheet.id,
      expectedTransfer ? 1 : 0,
      expectedTransfer ? String(expectedTransfer.target || "") : null,
      target,
      // correct 列 NOT NULL：无期望转交对象时按 0（不适用）落库，判定结果仅在 required=1 时有意义。
      correct == null ? 0 : (correct ? 1 : 0),
      criticalFlag
    );
    frames.push(...appendEvent(db, sheet, {
      type: "TRANSFER",
      actor: "trainee",
      modality: "none",
      target,
      payload: { critical: criticalFlag === 1 },
      clientTMs: body?.clientTMs
    }).frames);
    updateSheet(db, sheet.id, { transferred: 1, transfer_target: target });
  });
  apply();
  publishFrames(frames);
  return {
    sheetId: sheet.id,
    transferred: true,
    transferId: db
      .prepare("SELECT id FROM training_transfers WHERE sheet_id = ? ORDER BY id DESC LIMIT 1")
      .get(sheet.id).id,
    correct
  };
}

/**
 * @description 提交最终答复：DRAFT_CONFIRMED → FINAL_REPLIED。
 * @param {number} sheetId 答卷 ID。
 * @param {{uid?: string, role?: string}} payload 令牌载荷。
 * @param {{text: string, modality?: string, asrConfidence?: number|null,
 *   clientTMs?: number|null}} [body] 最终答复。
 * @returns {{state: string, tFinalMs: number|null}} 结果。
 */
export function submitFinalReply(sheetId, payload, body = {}) {
  const db = getDb();
  const sheet = loadSheetForActor(sheetId, payload);
  assertNotSealed(sheet);
  const next = canTransition(sheet.state, "final-reply");
  if (!next) throwInvalidTransition(sheet.state, "final-reply");
  const now = Date.now();
  const tFinalMs = sheet.question_end_at ? now - sheet.question_end_at : null;
  const frames = [];
  const apply = db.transaction(() => {
    appendTurn(db, sheet, {
      role: "trainee",
      kind: "final_reply",
      text: String(body?.text || ""),
      tMs: tFinalMs,
      asrConfidence: body?.asrConfidence == null ? null : Number(body.asrConfidence)
    });
    frames.push(...appendEvent(db, sheet, {
      type: "FINAL_REPLY_SUBMIT",
      actor: "trainee",
      modality: body?.modality === "voice" ? "voice" : "text",
      target: "FINAL",
      payload: { tFinalMs },
      clientTMs: body?.clientTMs
    }).frames);
    updateSheet(db, sheet.id, { state: next, t_final_ms: tFinalMs });
  });
  apply();
  publishFrames(frames);
  publishState(sheet, next);
  return { sheetId: sheet.id, state: next, tFinalMs };
}

/**
 * @description 重录最终答复：FINAL_REPLIED → DRAFT_CONFIRMED（保留历次版本轮次）。
 * @param {number} sheetId 答卷 ID。
 * @param {{uid?: string, role?: string}} payload 令牌载荷。
 * @returns {{state: string}} 新状态。
 */
export function reviseFinalReply(sheetId, payload) {
  const db = getDb();
  const sheet = loadSheetForActor(sheetId, payload);
  assertNotSealed(sheet);
  const next = canTransition(sheet.state, "final-revise");
  if (!next) throwInvalidTransition(sheet.state, "final-revise");
  updateSheet(db, sheet.id, { state: next });
  publishState(sheet, next);
  return { sheetId: sheet.id, state: next };
}

/**
 * @description 交卷封存：单事务计算事件序列 SHA-256 写入 seal_hash，置 SUBMITTED 并广播领域事件。
 * @param {number} sheetId 答卷 ID。
 * @param {{uid?: string, role?: string}} payload 令牌载荷。
 * @param {{clientTMs?: number|null}} [body] 交卷附带数据。
 * @returns {{state: string, sealHash: string, recordComplete: boolean, sealValid: boolean}} 结果。
 */
export function submitSheet(sheetId, payload, body = {}) {
  const db = getDb();
  const sheet = loadSheetForActor(sheetId, payload);
  assertNotSealed(sheet);
  const next = canTransition(sheet.state, "submit");
  if (!next) throwInvalidTransition(sheet.state, "submit");
  const now = Date.now();
  const result = { sealHash: null, recordComplete: true };
  const frames = [];
  const apply = db.transaction(() => {
    frames.push(...appendEvent(db, sheet, {
      type: "SUBMIT",
      actor: "trainee",
      modality: "none",
      target: "sheet",
      payload: { tTotalMs: sheet.question_end_at ? now - sheet.question_end_at : null },
      clientTMs: body?.clientTMs
    }).frames);
    const events = db
      .prepare(
        "SELECT seq, event_uid, type, actor, modality, target, payload_json, client_t_ms, server_ts FROM training_events WHERE sheet_id = ? ORDER BY seq ASC"
      )
      .all(sheet.id);
    const sealHash = computeSealHash(events);
    const presentTypes = new Set(events.map((event) => event.type));
    // record_complete：交卷前必有事件全部出现（SUBMIT 已含在 events 中参与判定）。
    const recordComplete = REQUIRED_EVENT_TYPES.every((type) => presentTypes.has(type));
    const tTotalMs = sheet.question_end_at ? now - sheet.question_end_at : null;
    updateSheet(db, sheet.id, {
      state: next,
      seal_hash: sealHash,
      record_complete: recordComplete ? 1 : 0,
      submitted_at: now,
      t_total_ms: tTotalMs,
      over_time: tTotalMs != null && tTotalMs > sheet.total_limit_ms ? 1 : sheet.over_time
    });
    result.sealHash = sealHash;
    result.recordComplete = recordComplete;
  });
  apply();
  publishFrames(frames);
  publishState(sheet, next);
  emitTrainingEvent("sheet.submitted", { sheetId: sheet.id });
  return {
    sheetId: sheet.id,
    state: next,
    sealHash: result.sealHash,
    recordComplete: result.recordComplete,
    sealValid: verifySealHash(
      { seal_hash: result.sealHash },
      db.prepare(
        "SELECT seq, event_uid, type, actor, modality, target, payload_json, client_t_ms, server_ts FROM training_events WHERE sheet_id = ? ORDER BY seq ASC"
      ).all(sheet.id)
    )
  };
}

/**
 * @description 仍在等待学员首答的状态（extend 默认仅延长总限时；带 extendFirstMs 时同步延长首答限时）。
 * @type {ReadonlyArray<string>}
 */
const PRE_FIRST_ANSWER_STATES = Object.freeze(["INIT", "QUESTION", "AWAIT_FIRST_ANSWER"]);

/**
 * @description 教员干预控制：pause/resume/extend 仅记事件、审计与时限更新，abort 置 ABORTED。
 * T-213 Fix-1：已封存答卷（SUBMITTED/ABORTED）一律拒绝全部控制动作（409 SHEET_SEALED），
 * 防止 pause/resume 写事件破坏 seal_hash；extend 在事务内把正整数 extendMs 累加到
 * total_limit_ms（首答前且显式携带 extendFirstMs 时同步延长首答限时）。
 * @param {number} sheetId 答卷 ID。
 * @param {{uid?: string, role?: string}} payload 令牌载荷（须教员/管理员）。
 * @param {{action: "pause"|"resume"|"extend"|"abort", extendMs?: number, extendFirstMs?: number,
 *   reason?: string}} [body] 控制指令。
 * @returns {{state: string, action: string, totalLimitMs?: number}} 结果。
 * @throws {Error & {statusCode: 403}} 非教员/管理员调用。
 */
export function controlSheet(sheetId, payload, body = {}) {
  const isPrivileged = payload?.role === "admin" || payload?.role === "instructor";
  if (!isPrivileged) {
    const error = new Error("只有教员或管理员可以执行答卷控制。");
    error.statusCode = 403;
    error.code = "CONTROL_FORBIDDEN";
    throw error;
  }
  const db = getDb();
  const sheet = db.prepare("SELECT * FROM training_sheets WHERE id = ?").get(Number(sheetId));
  if (!sheet) {
    const error = new Error("Training sheet not found.");
    error.statusCode = 404;
    error.code = "SHEET_NOT_FOUND";
    throw error;
  }
  const action = String(body?.action || "").trim();
  if (!["pause", "resume", "extend", "abort"].includes(action)) {
    const error = new Error(`控制动作「${action}」非法，仅允许 pause/resume/extend/abort。`);
    error.statusCode = 400;
    error.code = "CONTROL_ACTION_INVALID";
    throw error;
  }
  if (SEALED_STATES.includes(sheet.state)) throwSheetSealed();
  let state = sheet.state;
  if (action === "abort") {
    const next = canTransition(sheet.state, "abort");
    if (!next) throwInvalidTransition(sheet.state, "abort");
    state = next;
  }
  const hasExtendMs = body?.extendMs !== undefined && body?.extendMs !== null;
  const hasExtendFirstMs = body?.extendFirstMs !== undefined && body?.extendFirstMs !== null;
  const extendMs = hasExtendMs ? Number(body.extendMs) : 0;
  const extendFirstMs = hasExtendFirstMs ? Number(body.extendFirstMs) : 0;
  if (action === "extend") {
    if ((!hasExtendMs && !hasExtendFirstMs) || (hasExtendMs && (!Number.isInteger(extendMs) || extendMs <= 0)) || (hasExtendFirstMs && (!Number.isInteger(extendFirstMs) || extendFirstMs <= 0))) {
      const error = new Error("extend 动作必须携带正整数 extendMs 或 extendFirstMs。");
      error.statusCode = 400;
      error.code = "CONTROL_ACTION_INVALID";
      throw error;
    }
  }
  const firstAnswerExtendable = PRE_FIRST_ANSWER_STATES.includes(sheet.state)
    && Number.isInteger(extendFirstMs) && extendFirstMs > 0;
  const nextTotalLimitMs = action === "extend"
    ? Math.max(sheet.total_limit_ms + (extendMs > 0 ? extendMs : 0), firstAnswerExtendable ? sheet.first_answer_limit_ms + extendFirstMs : 0)
    : sheet.total_limit_ms;
  const nextFirstLimitMs = firstAnswerExtendable
    ? sheet.first_answer_limit_ms + extendFirstMs
    : sheet.first_answer_limit_ms;
  const frames = [];
  const apply = db.transaction(() => {
    if (action === "abort") updateSheet(db, sheet.id, { state });
    if (action === "extend") {
      updateSheet(db, sheet.id, {
        total_limit_ms: nextTotalLimitMs,
        ...(firstAnswerExtendable ? { first_answer_limit_ms: nextFirstLimitMs } : {})
      });
    }
    // T-315 B（P0-3）：监考控制（暂停/继续/延时/中止）不再写入 HINT_SHOW 行为事件——
    // 控制动作不是答题提示，不得让 G1"无提示首答"失败。审计保留在管理审计日志
    // （recordAdminAudit）与 SSE control 帧中，冻结事件词表不变。
  });
  apply();
  publishFrames(frames);
  publish(`sheet:${sheet.id}`, {
    id: null,
    event: "control",
    data: {
      sheetId: sheet.id,
      control: action,
      ...(action === "extend" ? { totalLimitMs: nextTotalLimitMs, firstAnswerLimitMs: nextFirstLimitMs } : {})
    }
  });
  publish(`session:${sheet.session_id}`, {
    id: null,
    event: "control",
    data: {
      sheetId: sheet.id,
      control: action,
      ...(action === "extend" ? { totalLimitMs: nextTotalLimitMs, firstAnswerLimitMs: nextFirstLimitMs } : {})
    }
  });
  if (action === "abort") publishState(sheet, state);
  recordAdminAudit({
    actorId: payload?.uid ? String(payload.uid) : "",
    actorRole: payload?.role ? String(payload.role) : "",
    action: `training.sheet.${action}`,
    targetType: "training_sheet",
    targetId: String(sheet.id),
    status: "success",
    details: {
      extendMs: action === "extend" ? extendMs : null,
      extendFirstMs: action === "extend" && firstAnswerExtendable ? extendFirstMs : null,
      reason: body?.reason || ""
    }
  });
  const result = { sheetId: sheet.id, state, action };
  if (action === "extend") {
    result.totalLimitMs = nextTotalLimitMs;
    result.firstAnswerLimitMs = nextFirstLimitMs;
  }
  return result;
}

/**
 * @description 读取答卷视图：学员拿状态 + 安全脚本（零评分敏感字段）；教员另给完整快照。
 * @param {number} sheetId 答卷 ID。
 * @param {{uid?: string, role?: string}} payload 令牌载荷。
 * @returns {Promise<object>} 答卷视图。
 */
export async function getSheetView(sheetId, payload) {
  const sheet = loadSheetForActor(sheetId, payload);
  const snapshot = JSON.parse(sheet.card_snapshot_json || "{}");
  const db = getDb();
  const turns = db
    .prepare(
      "SELECT id, seq_no, role, kind, text, t_ms, asr_confidence FROM training_turns WHERE sheet_id = ? ORDER BY seq_no ASC"
    )
    .all(sheet.id);
  const { compileCardToScript, toTraineeSafeScript } = await import("./scriptCompiler.mjs");
  const safeScript = toTraineeSafeScript(compileCardToScript(snapshot));
  const base = {
    sheetId: sheet.id,
    sheetCode: sheet.sheet_code,
    sessionId: sheet.session_id,
    slot: sheet.slot,
    // T-315 I：服务端时刻随视图下发，学员端每次刷新做时钟漂移检查（>2s 重同步）。
    serverNowMs: Date.now(),
    cardCode: sheet.card_code,
    cardTitle: snapshot.title || "",
    scenarioCode: snapshot.scenarioCode || "",
    timeLimitReason: snapshot.timeLimits?.time_limit_reason || null,
    bankVersion: sheet.bank_version,
    indexVersion: sheet.index_version,
    state: sheet.state,
    firstAnswerLimitMs: sheet.first_answer_limit_ms,
    totalLimitMs: sheet.total_limit_ms,
    questionEndAt: sheet.question_end_at,
    tFirstMs: sheet.t_first_ms,
    overTime: sheet.over_time === 1,
    retrievalCount: sheet.retrieval_count,
    pendingRegistered: sheet.pending_registered === 1,
    transferred: sheet.transferred === 1,
    submittedAt: sheet.submitted_at,
    script: safeScript,
    turns
  };
  const isPrivileged = payload?.role === "admin" || payload?.role === "instructor";
  if (isPrivileged) {
    return {
      ...base,
      traineeId: sheet.trainee_id,
      snapshot,
      sealHash: sheet.seal_hash,
      recordComplete: sheet.record_complete === 1
    };
  }
  // 学员端练习模式之外不可见评分相关数据；快照与封存哈希不下发。
  return base;
}

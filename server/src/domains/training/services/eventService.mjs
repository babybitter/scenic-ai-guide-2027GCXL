/**
 * @fileoverview 行为事件批量接入、幂等去重与 NDJSON 镜像日志（T-207）。
 * @description
 * - `ingestEvents()`：单事务内按 `event_uid` 去重、分配答卷内单调 `seq`（MAX+1 起）后批量写入
 *   `training_events`；已封存答卷拒绝写入（409 SHEET_SEALED）。
 * - NDJSON 镜像日志按答卷切分（`{sheetId}.ndjson`），借鉴 `retrievalTrace.mjs` 的追加写法；
 *   内存库测试模式默认写系统临时目录（可用 `TRAINING_EVENT_LOG_DIR` 覆盖），
 *   严禁污染仓库目录；写日志失败只告警，绝不破坏主事务。
 * - `getTimeline()`：按 `seq` 增量返回事件、轮次与录音元数据；已交卷答卷附带 `sealValid`。
 */
import { appendFile, mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, resolve, join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { getDb } from "../../../db/database.mjs";
import {
  TRAINING_EVENT_TYPES,
  TRAINING_EVENT_ACTORS,
  TRAINING_EVENT_MODALITIES
} from "../contracts/event-types.mjs";
import { verifySealHash, SEALED_STATES } from "./sheetStateMachine.mjs";
import { publish } from "./eventBroker.mjs";

/**
 * @description 会话频道广播的关键事件类型（首答、确认稿、交卷；状态变化走 state 帧）。
 * @type {ReadonlyArray<string>}
 */
const SESSION_KEY_EVENT_TYPES = Object.freeze(["FIRST_ANSWER", "DRAFT_CONFIRM", "SUBMIT"]);

/**
 * @description 把已入库事件按频道推送（答卷频道逐条 log 帧；会话频道仅关键事件）。
 * @param {object} sheet 答卷行。
 * @param {Array<object>} rows 已入库事件行。
 * @returns {void}
 */
function publishIngestedEvents(sheet, rows) {
  if (rows.length === 0) return;
  for (const row of rows) {
    publish(`sheet:${sheet.id}`, {
      id: row.seq,
      event: "log",
      data: {
        seq: row.seq,
        eventUid: row.event_uid,
        type: row.type,
        actor: row.actor,
        modality: row.modality,
        target: row.target,
        payload: row.payload_json ? JSON.parse(row.payload_json) : null,
        clientTMs: row.client_t_ms,
        serverTs: row.server_ts
      }
    });
    if (SESSION_KEY_EVENT_TYPES.includes(row.type)) {
      publish(`session:${sheet.session_id}`, {
        id: row.seq,
        event: "key-event",
        data: { sheetId: sheet.id, cardCode: sheet.card_code, type: row.type, seq: row.seq }
      });
    }
  }
}

/**
 * @description 单次批量上报的事件条数上限。
 * @type {number}
 */
const MAX_BATCH_SIZE = 500;

/**
 * @description 是否运行在内存库模式（SQLITE_PATH 显式 :memory:）。
 * @returns {boolean} 内存库模式。
 */
function isMemoryMode() {
  return String(process.env.SQLITE_PATH || "") === ":memory:";
}

/**
 * @description 解析 NDJSON 镜像日志目录。
 * @returns {string|null} 日志目录；`TRAINING_EVENT_LOG_DIR = "off"` 时为 `null`（关闭镜像）。
 */
function resolveEventLogDir() {
  const configured = String(process.env.TRAINING_EVENT_LOG_DIR || "").trim();
  if (configured) {
    return configured === "off" ? null : resolve(configured);
  }
  if (isMemoryMode()) {
    // 内存库测试模式：绝不写入仓库目录。
    return join(tmpdir(), "training-events-mirror");
  }
  return resolve(dirname(fileURLToPath(import.meta.url)), "../../../../data/training/events");
}

/**
 * @description 校验单条事件信封，返回错误列表。
 * @param {object} raw 原始事件。
 * @param {number} index 批内序号。
 * @returns {string[]} 错误列表。
 */
function validateEventEnvelope(raw, index) {
  const errors = [];
  const label = `events[${index}]`;
  if (!raw || typeof raw !== "object") return [`${label} 必须为对象`];
  if (!String(raw.eventId || "").trim()) errors.push(`${label} 缺少 eventId（幂等键）`);
  if (!TRAINING_EVENT_TYPES.includes(raw.type)) errors.push(`${label} type「${raw.type}」不在 27 类事件枚举内`);
  if (!TRAINING_EVENT_ACTORS.includes(raw.actor)) errors.push(`${label} actor「${raw.actor}」非法`);
  if (!TRAINING_EVENT_MODALITIES.includes(raw.modality)) errors.push(`${label} modality「${raw.modality}」非法`);
  return errors;
}

/**
 * @description 把新事件追加到 NDJSON 镜像日志（失败仅告警，不抛出）。
 * @param {number} sheetId 答卷 ID。
 * @param {Array<object>} rows 已入库事件行。
 * @returns {Promise<void>}
 */
async function appendNdjsonMirror(sheetId, rows) {
  const logDir = resolveEventLogDir();
  if (!logDir || rows.length === 0) return;
  try {
    if (!existsSync(logDir)) await mkdir(logDir, { recursive: true });
    const lines = rows
      .map((row) => JSON.stringify({
        seq: row.seq,
        event_uid: row.event_uid,
        type: row.type,
        actor: row.actor,
        modality: row.modality,
        target: row.target,
        payload: row.payload_json ? JSON.parse(row.payload_json) : null,
        client_t_ms: row.client_t_ms,
        server_ts: row.server_ts
      }))
      .join("\n");
    await appendFile(join(logDir, `${sheetId}.ndjson`), `${lines}\n`, "utf8");
  } catch (error) {
    console.error(`[training-events] NDJSON mirror write failed for sheet ${sheetId}: ${error?.message || error}`);
  }
}

/**
 * @description 批量接入行为事件：校验 → 事务内去重 → 分配 seq → 入库 → NDJSON 镜像。
 * @param {number} sheetId 答卷 ID。
 * @param {{uid?: string, role?: string}} authPayload 令牌载荷。
 * @param {Array<object>} rawEvents 原始事件数组。
 * @returns {Promise<{inserted: number, deduplicated: number, firstSeq: number|null,
 *   lastSeq: number|null, sheetState: string}>} 入库结果。
 * @throws {Error & {statusCode: 404|403|409|400}} 答卷不存在/越权/封存/校验失败。
 */
export async function ingestEvents(sheetId, authPayload, rawEvents) {
  const db = getDb();
  const sheet = db.prepare("SELECT * FROM training_sheets WHERE id = ?").get(Number(sheetId));
  if (!sheet) {
    const error = new Error("Training sheet not found.");
    error.statusCode = 404;
    error.code = "SHEET_NOT_FOUND";
    throw error;
  }
  const isPrivileged = authPayload?.role === "admin" || authPayload?.role === "instructor";
  if (!isPrivileged && String(sheet.trainee_id) !== String(authPayload?.uid)) {
    const error = new Error("不能向其他学员的答卷上报事件。");
    error.statusCode = 403;
    error.code = "SHEET_FORBIDDEN";
    throw error;
  }
  if (SEALED_STATES.includes(sheet.state)) {
    const error = new Error("答卷已交卷封存（或已中止），不可再写入事件。");
    error.statusCode = 409;
    error.code = "SHEET_SEALED";
    throw error;
  }
  const events = Array.isArray(rawEvents) ? rawEvents : [];
  if (events.length === 0) {
    return { inserted: 0, deduplicated: 0, firstSeq: null, lastSeq: null, sheetState: sheet.state };
  }
  if (events.length > MAX_BATCH_SIZE) {
    const error = new Error(`单批事件数不得超过 ${MAX_BATCH_SIZE}。`);
    error.statusCode = 400;
    error.code = "EVENT_BATCH_TOO_LARGE";
    throw error;
  }
  const validationErrors = events.flatMap((raw, index) => validateEventEnvelope(raw, index));
  if (validationErrors.length > 0) {
    const error = new Error(`事件信封校验失败（${validationErrors.length} 项）：${validationErrors.slice(0, 3).join("；")}`);
    error.statusCode = 400;
    error.code = "EVENT_INVALID";
    error.details = validationErrors;
    throw error;
  }
  const now = Date.now();
  const insertedRows = [];
  let deduplicated = 0;
  const applyIngest = db.transaction(() => {
    const exists = db.prepare("SELECT 1 FROM training_events WHERE event_uid = ? LIMIT 1");
    const maxSeq = db.prepare("SELECT COALESCE(MAX(seq), 0) AS n FROM training_events WHERE sheet_id = ?");
    const insert = db.prepare(
      `INSERT INTO training_events (sheet_id, seq, event_uid, type, actor, modality, target,
        payload_json, client_t_ms, server_ts, client_seq, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const raw of events) {
      const eventUid = String(raw.eventId).trim();
      if (exists.get(eventUid)) {
        deduplicated += 1;
        continue;
      }
      const seq = maxSeq.get(sheet.id).n + 1;
      // 客户端仅上报所选切片，正确性由评分器与冻结题卡核对。
      const payload = raw.type === "EVID_SELECT"
        ? { chunkId: String(raw.target || ""), materialCode: String(raw.payload?.materialCode || ""), title: String(raw.payload?.title || "") }
        : raw.payload;
      const payloadJson = payload && typeof payload === "object" ? JSON.stringify(payload) : null;
      insert.run(
        sheet.id,
        seq,
        eventUid,
        String(raw.type),
        String(raw.actor),
        String(raw.modality),
        raw.target == null ? null : String(raw.target),
        payloadJson,
        raw.clientT?.tMs == null ? null : Number(raw.clientT.tMs),
        now,
        raw.clientSeq == null ? null : Number(raw.clientSeq),
        now
      );
      insertedRows.push({
        seq,
        event_uid: eventUid,
        type: String(raw.type),
        actor: String(raw.actor),
        modality: String(raw.modality),
        target: raw.target == null ? null : String(raw.target),
        payload_json: payloadJson,
        client_t_ms: raw.clientT?.tMs == null ? null : Number(raw.clientT.tMs),
        server_ts: now
      });
    }
  });
  applyIngest();
  // T-208：入库后经事件总线推送（答卷频道 log 帧 + 会话频道关键事件帧）。
  publishIngestedEvents(sheet, insertedRows);
  // NDJSON 镜像在主事务提交后追加：写失败不破坏入库结果。
  await appendNdjsonMirror(sheet.id, insertedRows);
  return {
    inserted: insertedRows.length,
    deduplicated,
    firstSeq: insertedRows.length > 0 ? insertedRows[0].seq : null,
    lastSeq: insertedRows.length > 0 ? insertedRows[insertedRows.length - 1].seq : null,
    sheetState: sheet.state
  };
}

/**
 * @description 读取服务端当前时刻（供前端时钟同步 5 次采样）。
 * @returns {{serverNowMs: number}} 服务端毫秒时刻。
 */
export function getServerTime() {
  return { serverNowMs: Date.now() };
}

/**
 * @description 增量读取答卷时间线：事件（seq > afterSeq）、轮次、录音元数据与封存校验。
 * @param {number} sheetId 答卷 ID。
 * @param {{uid?: string, role?: string}} authPayload 令牌载荷。
 * @param {{afterSeq?: number}} [query] 增量游标。
 * @returns {{sheet: object, events: Array<object>, turns: Array<object>, recordings: Array<object>,
 *   sealValid: boolean|null}} 时间线。
 * @throws {Error & {statusCode: 404|403}} 答卷不存在或越权。
 */
export function getTimeline(sheetId, authPayload, query = {}) {
  const db = getDb();
  const sheet = db.prepare("SELECT * FROM training_sheets WHERE id = ?").get(Number(sheetId));
  if (!sheet) {
    const error = new Error("Training sheet not found.");
    error.statusCode = 404;
    error.code = "SHEET_NOT_FOUND";
    throw error;
  }
  const isPrivileged = authPayload?.role === "admin" || authPayload?.role === "instructor";
  if (!isPrivileged && String(sheet.trainee_id) !== String(authPayload?.uid)) {
    const error = new Error("不能读取其他学员的答卷时间线。");
    error.statusCode = 403;
    error.code = "SHEET_FORBIDDEN";
    throw error;
  }
  const afterSeq = Number.isFinite(Number(query.afterSeq)) ? Number(query.afterSeq) : 0;
  const events = db
    .prepare(
      `SELECT seq, event_uid AS eventId, type, actor, modality, target, payload_json,
         client_t_ms AS clientTMs, server_ts AS serverTs, client_seq AS clientSeq
       FROM training_events WHERE sheet_id = ? AND seq > ? ORDER BY seq ASC`
    )
    .all(sheet.id, afterSeq)
    .map((row) => ({ ...row, payload: row.payload_json ? JSON.parse(row.payload_json) : null }));
  const turns = db
    .prepare(
      "SELECT id, seq_no AS seqNo, role, kind, text, t_ms AS tMs, asr_confidence AS asrConfidence, recording_id AS recordingId FROM training_turns WHERE sheet_id = ? ORDER BY seq_no ASC"
    )
    .all(sheet.id);
  const recordings = db
    .prepare(
      "SELECT id, kind, mime_type AS mimeType, byte_size AS byteSize, duration_ms AS durationMs, sha256 FROM training_recordings WHERE sheet_id = ? ORDER BY id ASC"
    )
    .all(sheet.id)
    .map((row) => ({
      ...row,
      url: `/api/training/sheets/${sheet.id}/audio/${row.id}`
    }));
  let sealValid = null;
  if (SEALED_STATES.includes(sheet.state) && sheet.seal_hash) {
    const rows = db
      .prepare(
        "SELECT seq, event_uid, type, actor, modality, target, payload_json, client_t_ms, server_ts FROM training_events WHERE sheet_id = ? ORDER BY seq ASC"
      )
      .all(sheet.id);
    sealValid = verifySealHash({ seal_hash: sheet.seal_hash }, rows);
  }
  return {
    sheet: {
      sheetId: sheet.id,
      sheetCode: sheet.sheet_code,
      state: sheet.state,
      cardCode: sheet.card_code,
      submittedAt: sheet.submitted_at,
      recordComplete: sheet.record_complete === 1
    },
    events,
    turns,
    recordings,
    sealValid
  };
}

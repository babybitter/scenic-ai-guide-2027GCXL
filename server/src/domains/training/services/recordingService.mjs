/**
 * @fileoverview 答题录音上传、SHA-256 登记、受控读取与转写复用（T-209）。
 * @description
 * `POST /api/training/sheets/:id/audio`（multipart）：
 * - 校验答卷归属与未封存状态；
 * - 限制 10 MB 与 audio MIME；
 * - 存盘到 `TRAINING_AUDIO_DIR`（缺省 `server/data/training/audio/{sheetId}/`，文件名
 *   只由服务端生成的 recordingId 决定，**绝不使用客户端 fileName 拼路径**，杜绝目录穿越）；
 * - 计算 SHA-256 写入 `training_recordings`；
 * - `transcribe=true` 时复用导览 `voice.mjs` 的 `transcribeAudio()`（离线 mock 可用），
 *   转写文本回填对应 `training_turns`（multipart 字段 `turnId`）。
 * `GET /api/training/sheets/:id/audio/:recordingId`：学员仅可读自己的录音、教员/管理员
 * 可读全部；鉴权先于任何字节返回；支持 `Range: bytes=start-end` 返回 206。
 */
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { getDb } from "../../../db/database.mjs";
import { SEALED_STATES } from "./sheetStateMachine.mjs";

/**
 * @description 允许上传的音频 MIME 类型。
 * @type {ReadonlyArray<string>}
 */
const ALLOWED_AUDIO_MIME = Object.freeze([
  "audio/webm",
  "audio/webm;codecs=opus",
  "audio/ogg",
  "audio/ogg;codecs=opus",
  "audio/mpeg",
  "audio/mp4",
  "audio/wav",
  "audio/x-wav"
]);

/**
 * @description 单个录音文件大小上限（字节）。
 * @type {number}
 */
const MAX_AUDIO_BYTES = 10 * 1024 * 1024;

/**
 * @description MIME → 存储扩展名映射（只允许白名单扩展名落盘）。
 * @type {Readonly<Record<string, string>>}
 */
const MIME_EXTENSION = Object.freeze({
  "audio/webm": ".webm",
  "audio/webm;codecs=opus": ".webm",
  "audio/ogg": ".ogg",
  "audio/ogg;codecs=opus": ".ogg",
  "audio/mpeg": ".mp3",
  "audio/mp4": ".mp4",
  "audio/wav": ".wav",
  "audio/x-wav": ".wav"
});

/**
 * @description 解析录音存储根目录（测试可用 TRAINING_AUDIO_DIR 覆盖到临时目录）。
 * @returns {string} 存储根目录。
 */
function resolveAudioRoot() {
  const configured = String(process.env.TRAINING_AUDIO_DIR || "").trim();
  if (configured) return resolve(configured);
  if (String(process.env.SQLITE_PATH || "") === ":memory:") {
    return join(tmpdir(), "training-audio-test");
  }
  return resolve(dirname(fileURLToPath(import.meta.url)), "../../../../data/training/audio");
}

/**
 * @description 校验答卷归属与未封存状态。
 * @param {number} sheetId 答卷 ID。
 * @param {{uid?: string, role?: string}} authPayload 令牌载荷。
 * @returns {object} 答卷行。
 * @throws {Error & {statusCode: 404|403|409}} 不存在/越权/封存。
 */
function loadSheetForAudio(sheetId, authPayload) {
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
    const error = new Error("不能访问其他学员的答卷录音。");
    error.statusCode = 403;
    error.code = "SHEET_FORBIDDEN";
    throw error;
  }
  if (SEALED_STATES.includes(sheet.state)) {
    const error = new Error("答卷已封存，不可再上传录音。");
    error.statusCode = 409;
    error.code = "SHEET_SEALED";
    throw error;
  }
  return sheet;
}

/**
 * @description 上传录音：校验 → 存盘（服务端命名）→ SHA-256 登记 → 可选转写回填轮次。
 * @param {object} input 上传输入。
 * @param {number} input.sheetId 答卷 ID。
 * @param {{uid?: string, role?: string}} input.authPayload 令牌载荷。
 * @param {object} input.file multipart 文件字段（{ mimeType, buffer }）。
 * @param {object} [input.fields] multipart 文本字段（turnId、kind、transcribe、transcript、durationMs）。
 * @returns {Promise<{recordingId: number, sha256: string, url: string, mimeType: string,
 *   byteSize: number, durationMs: number|null, turnId: string|null,
 *   transcription: {text: string, confidence: number}|null}>} 登记结果（不暴露磁盘路径）。
 * @throws {Error & {statusCode: 400|404|403|409|413}} 参数或状态非法。
 */
export async function uploadRecording({ sheetId, authPayload, file, fields = {} } = {}) {
  const sheet = loadSheetForAudio(sheetId, authPayload);
  const mimeType = String(file?.mimeType || "").toLowerCase();
  if (!ALLOWED_AUDIO_MIME.includes(mimeType)) {
    const error = new Error(`不支持的音频类型「${mimeType}」，仅允许 ${ALLOWED_AUDIO_MIME.join("/")}`);
    error.statusCode = 400;
    error.code = "AUDIO_MIME_INVALID";
    throw error;
  }
  const buffer = file?.buffer;
  if (!buffer || !Buffer.isBuffer(buffer) || buffer.length === 0) {
    const error = new Error("音频文件内容为空。");
    error.statusCode = 400;
    error.code = "AUDIO_EMPTY";
    throw error;
  }
  if (buffer.length > MAX_AUDIO_BYTES) {
    const error = new Error(`音频文件超过 10MB 上限（实际 ${buffer.length} 字节）。`);
    error.statusCode = 413;
    error.code = "AUDIO_TOO_LARGE";
    throw error;
  }
  const db = getDb();
  // 转写参数先校验（避免先落盘再失败）。
  const wantsTranscribe = String(fields?.transcribe || "") === "true";
  const turnId = String(fields?.turnId || "").trim() || null;
  let transcription = null;
  if (wantsTranscribe) {
    const { transcribeAudio } = await import("../../../services/voice.mjs");
    const result = await transcribeAudio({
      audioBase64: buffer.toString("base64"),
      mimeType,
      transcript: String(fields?.transcript || "")
    });
    transcription = {
      text: result.text,
      confidence: result.confidence ?? 0.9,
      provider: result.provider || "unknown"
    };
  }
  // 存盘：路径只由服务端生成的 recordingId 决定（扩展名取白名单映射，杜绝目录穿越）。
  const recordingIdHolder = { value: null };
  const sha256 = createHash("sha256").update(buffer).digest("hex");
  const extension = MIME_EXTENSION[mimeType] || ".webm";
  const storagePathHolder = { value: null };
  const apply = db.transaction(() => {
    const result = db.prepare(
      `INSERT INTO training_recordings (sheet_id, turn_id, kind, mime_type, byte_size,
        duration_ms, sha256, storage_path, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, '', ?)`
    ).run(
      sheet.id,
      turnId,
      String(fields?.kind || "answer"),
      mimeType,
      buffer.length,
      Number.isFinite(Number(fields?.durationMs)) ? Number(fields.durationMs) : null,
      sha256,
      Date.now()
    );
    recordingIdHolder.value = Number(result.lastInsertRowid);
    // storage_path 在拿到 id 后回填（相对根目录的规范相对路径）。
    storagePathHolder.value = `${sheet.id}/${recordingIdHolder.value}${extension}`;
    db.prepare("UPDATE training_recordings SET storage_path = ? WHERE id = ?")
      .run(storagePathHolder.value, recordingIdHolder.value);
    if (turnId) {
      // T-315 G：录音与轮次的关联不依赖转写是否成功——有 turnId 即回写
      // recording_id；转写成功时同时落 asr_confidence。
      if (transcription) {
        db.prepare(
          "UPDATE training_turns SET asr_confidence = ?, recording_id = ? WHERE id = ? AND sheet_id = ?"
        ).run(transcription.confidence, recordingIdHolder.value, turnId, sheet.id);
      } else {
        db.prepare(
          "UPDATE training_turns SET recording_id = ? WHERE id = ? AND sheet_id = ?"
        ).run(recordingIdHolder.value, turnId, sheet.id);
      }
    }
  });
  apply();
  // 写盘失败时回滚登记行（保证磁盘与登记一致）。
  const absolutePath = join(resolveAudioRoot(), storagePathHolder.value);
  try {
    await mkdir(dirname(absolutePath), { recursive: true });
    await writeFile(absolutePath, buffer);
  } catch (error) {
    db.prepare("DELETE FROM training_recordings WHERE id = ?").run(recordingIdHolder.value);
    const diskError = new Error(`录音存盘失败：${error?.message || error}`);
    diskError.statusCode = 500;
    diskError.code = "AUDIO_STORAGE_FAILED";
    throw diskError;
  }
  return {
    recordingId: recordingIdHolder.value,
    sha256,
    url: `/api/training/sheets/${sheet.id}/audio/${recordingIdHolder.value}`,
    mimeType,
    byteSize: buffer.length,
    durationMs: Number.isFinite(Number(fields?.durationMs)) ? Number(fields.durationMs) : null,
    turnId,
    transcription
  };
}

/**
 * @description 受控读取录音字节（鉴权先于任何字节返回；支持 Range 请求）。
 * @param {object} input 读取输入。
 * @param {number} input.sheetId 答卷 ID。
 * @param {number} input.recordingId 录音 ID。
 * @param {{uid?: string, role?: string}} input.authPayload 令牌载荷。
 * @param {string|null} [input.rangeHeader] HTTP `Range` 头（如 `bytes=0-15`）。
 * @returns {{status: 200|206, headers: Record<string, string>, body: Buffer}} HTTP 响应片段。
 * @throws {Error & {statusCode: 404|403}} 录音不存在或越权。
 */
export function readRecording({ sheetId, recordingId, authPayload, rangeHeader = null } = {}) {
  const loadSheetForAudioRead = (sid, payload) => {
    const db = getDb();
    const sheet = db.prepare("SELECT * FROM training_sheets WHERE id = ?").get(Number(sid));
    if (!sheet) {
      const error = new Error("Training sheet not found.");
      error.statusCode = 404;
      error.code = "SHEET_NOT_FOUND";
      throw error;
    }
    const isPrivileged = payload?.role === "admin" || payload?.role === "instructor";
    if (!isPrivileged && String(sheet.trainee_id) !== String(payload?.uid)) {
      const error = new Error("不能读取其他学员的答卷录音。");
      error.statusCode = 403;
      error.code = "SHEET_FORBIDDEN";
      throw error;
    }
    return sheet;
  };
  loadSheetForAudioRead(sheetId, authPayload);
  const db = getDb();
  const recording = db
    .prepare("SELECT * FROM training_recordings WHERE id = ? AND sheet_id = ?")
    .get(Number(recordingId), Number(sheetId));
  if (!recording) {
    const error = new Error("Recording not found.");
    error.statusCode = 404;
    error.code = "RECORDING_NOT_FOUND";
    throw error;
  }
  // 相对路径只由服务端登记产生；二次校验防穿越（使用 path.relative 严格验证根目录 containment）。
  const relativePath = String(recording.storage_path || "");
  const root = resolveAudioRoot();
  const target = resolve(root, relativePath);
  const rel = relative(root, target);
  if (!relativePath || isAbsolute(relativePath) || !rel || rel.startsWith("..") || isAbsolute(rel)) {
    const error = new Error("录音存储路径非法。");
    error.statusCode = 500;
    error.code = "RECORDING_PATH_INVALID";
    throw error;
  }
  const absolutePath = target;
  if (!existsSync(absolutePath)) {
    const error = new Error("录音文件已丢失。");
    error.statusCode = 404;
    error.code = "RECORDING_FILE_MISSING";
    throw error;
  }
  return { absolutePath, recording, relativePath };
}

/**
 * @description 读取录音文件内容并按 Range 裁剪（readRecording 的异步部分）。
 * @param {object} input 读取输入（同 readRecording）。
 * @returns {Promise<{status: 200|206, headers: Record<string, string>, body: Buffer}>} 响应片段。
 */
export async function readRecordingBytes(input = {}) {
  const { absolutePath, recording } = readRecording(input);
  const content = await readFile(absolutePath);
  const total = content.length;
  const headers = {
    "content-type": recording.mime_type || "audio/webm",
    "accept-ranges": "bytes",
    "cache-control": "private, max-age=3600"
  };
  const rangeHeader = String(input.rangeHeader || "").trim();
  const rangeMatch = rangeHeader.match(/^bytes=(\d*)-(\d*)$/u);
  if (rangeMatch) {
    let start = rangeMatch[1] === "" ? null : Number(rangeMatch[1]);
    let end = rangeMatch[2] === "" ? null : Number(rangeMatch[2]);
    if (start == null && end != null) {
      // 后缀范围：最后 N 字节。
      start = Math.max(total - Number(end), 0);
      end = total - 1;
    } else {
      start = start ?? 0;
      end = end == null || end >= total ? total - 1 : Number(end);
    }
    if (Number.isNaN(start) || Number.isNaN(end) || start > end || start >= total) {
      const error = new Error("请求的 Range 超出文件范围。");
      error.statusCode = 416;
      error.code = "RANGE_NOT_SATISFIABLE";
      error.details = { "content-range": `bytes */${total}` };
      throw error;
    }
    return {
      status: 206,
      headers: {
        ...headers,
        "content-range": `bytes ${start}-${end}/${total}`,
        "content-length": String(end - start + 1)
      },
      body: content.subarray(start, end + 1)
    };
  }
  return {
    status: 200,
    headers: { ...headers, "content-length": String(total) },
    body: content
  };
}

/**
 * @description 生成一次性的录音读取上下文（供路由直接透传 Range 头）。
 * @param {number} sheetId 答卷 ID。
 * @param {number} recordingId 录音 ID。
 * @param {{uid?: string, role?: string}} authPayload 令牌载荷。
 * @returns {{recording: object}} 录音登记行。
 */
export function getRecordingMeta(sheetId, recordingId, authPayload) {
  const { recording } = readRecording({ sheetId, recordingId, authPayload });
  return { recording };
}

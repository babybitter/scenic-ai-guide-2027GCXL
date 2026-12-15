/**
 * @fileoverview 场次台词预合成与按内容哈希的音频缓存复用（T-210）。
 * @description
 * 建场次后（或首次请求时）对题卡 `ask`/`followup` 节点台词按 `sha256(text + voice + speed)`
 * 去重，复用导览 `voice.mjs` 的 `synthesizeSpeech()`（离线 mock 生成有效 WAV，链路不中断），
 * 把音频字节持久化到 `TRAINING_TTS_CACHE_DIR`（缺省内存库测试写系统临时目录）。
 * 同一句台词重复预合成/请求直接命中缓存文件，不再调用底层合成。
 * 只读复用 `voice.mjs`，绝不修改导览语音服务。
 */
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { getDb } from "../../../db/database.mjs";
import { compileCardToScript } from "./scriptCompiler.mjs";

/**
 * @description 预合成默认音色与语速（与导览配置一致）。
 * @type {Readonly<{voice: string, speed: number}>}
 */
const DEFAULT_TTS_PARAMS = Object.freeze({ voice: "guide_female", speed: 1 });

/**
 * @description 进行中的合成任务表：`hash → Promise`（并发去重）。
 * @type {Map<string, Promise<{mimeType: string, bytes: number}>>}
 */
const inflight = new Map();

/**
 * @description 解析 TTS 缓存目录。
 * @returns {string} 缓存目录。
 */
function resolveTtsCacheDir() {
  const configured = String(process.env.TRAINING_TTS_CACHE_DIR || "").trim();
  if (configured) return resolve(configured);
  if (String(process.env.SQLITE_PATH || "") === ":memory:") {
    return join(tmpdir(), "training-tts-cache-test");
  }
  return resolve(dirname(fileURLToPath(import.meta.url)), "../../../../data/training/tts-cache");
}

/**
 * @description 计算台词缓存键。
 * @param {string} text 台词。
 * @param {string} voice 音色。
 * @param {number} speed 语速。
 * @returns {string} 64 位小写 hex 缓存键。
 */
function ttsCacheKey(text, voice, speed) {
  return createHash("sha256").update(`${text}|${voice}|${speed}`).digest("hex");
}

/**
 * @description 从答卷快照编译节点台词集合（ask / followup / personaAnswers / closing）。
 * @param {object} snapshot 答卷冻结快照。
 * @returns {Array<{nodeId: string, text: string}>} 节点台词。
 */
function extractScriptNodes(snapshot) {
  const script = compileCardToScript(snapshot);
  const nodes = [{ nodeId: script.ask.nodeId, text: script.ask.text }];
  if (script.followup) nodes.push({ nodeId: script.followup.nodeId, text: script.followup.text });
  for (const persona of script.personaAnswers || []) {
    nodes.push({ nodeId: persona.nodeId, text: persona.text });
  }
  nodes.push({ nodeId: script.closing.nodeId, text: script.closing.text });
  return nodes.filter((node) => node.text);
}

/**
 * @description 合成一句台词并持久化到缓存文件（同 hash 并发/重复只合成一次）。
 * @param {string} text 台词。
 * @param {string} voice 音色。
 * @param {number} speed 语速。
 * @returns {Promise<{hash: string, mimeType: string, body: Buffer, bytes: number, synthesized: boolean}>} 结果。
 */
async function synthesizeToCache(text, voice = DEFAULT_TTS_PARAMS.voice, speed = DEFAULT_TTS_PARAMS.speed) {
  const hash = ttsCacheKey(text, voice, speed);
  const cacheDir = resolveTtsCacheDir();
  const cachedPath = join(cacheDir, `${hash}.audio`);
  if (existsSync(cachedPath)) {
    const raw = await readFile(cachedPath);
    const mimeType = readMimeHeader(raw);
    const body = raw.subarray(1 + raw[0]);
    return { hash, mimeType, body, bytes: body.length, synthesized: false };
  }
  const existing = inflight.get(hash);
  if (existing) {
    const result = await existing;
    return { ...result, synthesized: false };
  }
  const task = (async () => {
    const { synthesizeSpeech } = await import("../../../services/voice.mjs");
    const result = await synthesizeSpeech({ text, voice, speed });
    const segments = result.segments || [];
    if (segments.length === 0) {
      const error = new Error("TTS 合成返回空片段。");
      error.statusCode = 502;
      error.code = "TTS_EMPTY_RESULT";
      throw error;
    }
    const mimeType = segments[0].mimeType || "audio/wav";
    // 各分段原样顺序拼接为单个缓存文件（mock 为整段 WAV，讯飞为整段 MP3，均可连续播放）。
    const buffers = await Promise.all(segments.map(async (segment) => {
      const { getAudioClip } = await import("../../../services/voice.mjs");
      const clip = getAudioClip(segment.id);
      if (!clip?.buffer) {
        const error = new Error("TTS 音频片段已过期。");
        error.statusCode = 502;
        error.code = "TTS_SEGMENT_EXPIRED";
        throw error;
      }
      return clip.buffer;
    }));
    const audio = Buffer.concat(buffers);
    await mkdir(cacheDir, { recursive: true });
    const header = Buffer.concat([Buffer.from([mimeType.length]), Buffer.from(mimeType, "utf8")]);
    await writeFile(cachedPath, Buffer.concat([header, audio]));
    return { hash, mimeType, body: audio, bytes: audio.length, synthesized: true };
  })();
  inflight.set(hash, task);
  try {
    return await task;
  } finally {
    inflight.delete(hash);
  }
}

/**
 * @description 从缓存文件头读取 MIME 类型。
 * @param {Buffer} stat 缓存文件内容。
 * @returns {string} MIME 类型。
 */
function readMimeHeader(stat) {
  const mimeLength = stat[0];
  return stat.subarray(1, 1 + mimeLength).toString("utf8");
}

/**
 * @description 预合成场次全部题卡台词（按 hash 去重；离线/无密钥模式不阻断）。
 * @param {number} sessionId 场次 ID。
 * @param {{voice?: string, speed?: number}} [options] 音色与语速覆盖。
 * @returns {Promise<{synthesized: number, cached: number, entries: Array<object>}>} 预合成摘要。
 */
export async function preSynthesizeSession(sessionId, options = {}) {
  const db = getDb();
  const session = db.prepare("SELECT id FROM training_sessions WHERE id = ?").get(Number(sessionId));
  if (!session) {
    const error = new Error("Training session not found.");
    error.statusCode = 404;
    error.code = "SESSION_NOT_FOUND";
    throw error;
  }
  const sheets = db
    .prepare("SELECT card_snapshot_json FROM training_sheets WHERE session_id = ? ORDER BY slot ASC")
    .all(session.id);
  const voice = String(options.voice || DEFAULT_TTS_PARAMS.voice);
  const speed = Number.isFinite(Number(options.speed)) ? Number(options.speed) : DEFAULT_TTS_PARAMS.speed;
  const seen = new Set();
  const entries = [];
  let synthesized = 0;
  let cached = 0;
  for (const sheet of sheets) {
    const snapshot = JSON.parse(sheet.card_snapshot_json || "{}");
    for (const node of extractScriptNodes(snapshot)) {
      const hash = ttsCacheKey(node.text, voice, speed);
      if (seen.has(hash)) continue;
      seen.add(hash);
      try {
        const result = await synthesizeToCache(node.text, voice, speed);
        if (result.synthesized) synthesized += 1;
        else cached += 1;
        entries.push({ nodeId: node.nodeId, hash, text: node.text, synthesized: result.synthesized });
      } catch (error) {
        // 预合成失败不阻断建场次与演练链路（离线降级由前端直接播文本）。
        console.error(`[tts-cache] pre-synthesize failed for ${node.nodeId}: ${error?.message || error}`);
        entries.push({ nodeId: node.nodeId, hash, text: node.text, failed: true, reason: error?.code || "TTS_FAILED" });
      }
    }
  }
  return { synthesized, cached, entries };
}

/**
 * @description 读取脚本节点音频缓存（未命中时惰性合成一次再返回）。
 * @param {object} input 读取输入。
 * @param {number} input.sheetId 答卷 ID（用于解析快照台词）。
 * @param {string} input.nodeId 节点 ID（如 `FC-01:ask`）。
 * @param {{uid?: string, role?: string}} input.authPayload 令牌载荷。
 * @param {{voice?: string, speed?: number}} [input.options] 音色语速覆盖。
 * @returns {Promise<{mimeType: string, body: Buffer, hash: string, synthesized: boolean}>} 音频字节。
 * @throws {Error & {statusCode: 404|403}} 答卷不存在/越权/节点不存在。
 */
export async function getScriptNodeAudio({ sheetId, nodeId, authPayload, options = {} } = {}) {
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
    const error = new Error("不能读取其他学员的脚本音频。");
    error.statusCode = 403;
    error.code = "SHEET_FORBIDDEN";
    throw error;
  }
  const snapshot = JSON.parse(sheet.card_snapshot_json || "{}");
  const node = extractScriptNodes(snapshot).find((item) => item.nodeId === String(nodeId || "").trim());
  if (!node) {
    const error = new Error(`脚本节点「${nodeId}」不存在。`);
    error.statusCode = 404;
    error.code = "SCRIPT_NODE_NOT_FOUND";
    throw error;
  }
  const voice = String(options.voice || DEFAULT_TTS_PARAMS.voice);
  const speed = Number.isFinite(Number(options.speed)) ? Number(options.speed) : DEFAULT_TTS_PARAMS.speed;
  const result = await synthesizeToCache(node.text, voice, speed);
  return {
    mimeType: result.mimeType,
    body: result.body,
    hash: result.hash,
    synthesized: result.synthesized
  };
}

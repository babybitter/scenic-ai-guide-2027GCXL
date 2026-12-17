/**
 * @fileoverview 实训考核域 HTTP 路由入口。
 * @description 仅处理 `/api/training/*` 与 `/api/admin/training/*` 两个命名空间；
 * 由 `app.mjs` 的 `route()` 在 `serveStatic` 之前以一次调用接入。
 * 各业务子模块（题库、场次、评分、复核、复训）按任务清单逐步挂载到本文件。
 */

import { fail, ok, created } from "../../http/response.mjs";
import { getDb } from "../../db/database.mjs";
import { getBearerToken, readJson, readMultipartForm } from "../../http/request.mjs";
import { initSseResponse, writeSseFrame } from "../../http/sse.mjs";
import { TRAINING_PERMISSIONS, requireTrainingPermission } from "./permissions.mjs";
import { listMaterialSources, registerMaterialSource } from "./services/materialService.mjs";
import {
  importBankJson,
  listBanks,
  getBankDetail,
  exportBankJson,
  validateBankVersion,
  publishBankVersion,
  archiveBankVersion,
  cloneBankToNewVersion,
  diffBankVersions
} from "./services/bankService.mjs";
import {
  listCards,
  getCard,
  createCard,
  updateCard,
  setCardStatus,
  compareObjectFacts
} from "./services/cardService.mjs";
import {
  createSession,
  listSessions,
  getSessionDetail,
  listTraineeSessions,
  listTraineeSheets
} from "./services/sessionService.mjs";
import {
  getSheetView,
  openSheet,
  markQuestionEnd,
  markFollowupEnd,
  submitFirstAnswer,
  submitClarify,
  submitSearch,
  submitDraftConfirm,
  reviseDraft,
  registerPending,
  submitTransfer,
  submitFinalReply,
  reviseFinalReply,
  submitSheet,
  controlSheet
} from "./services/sheetActionService.mjs";
import { ingestEvents, getServerTime, getTimeline } from "./services/eventService.mjs";
import { loadSheetForActor } from "./services/sheetActionService.mjs";
import { subscribe, unsubscribe, getRingBufferAfter } from "./services/eventBroker.mjs";
import { uploadRecording, readRecordingBytes } from "./services/recordingService.mjs";
import { getScriptNodeAudio } from "./services/ttsCacheService.mjs";
import { listRules } from "./services/scoring/registry.mjs";
import { scoreSheet, getMachineScore, previewScore } from "./services/scoring/scoreService.mjs";
import { listScoringProfiles, previewProfileImpact, getScoringProfile, createScoringProfile, updateScoringProfile } from "./services/scoring/profileService.mjs";
import { getReviewPack, submitRaterScore, finalizeSheetScore, listPendingReviews } from "./services/reviewService.mjs";
import { createRetrainTask, startRetrainTask, getRetrainCompare, listRetrainTasks, listTraineeRetrainTasks, getRetrainTaskDetail } from "./services/retrainService.mjs";
import { getKpiOverview, getKpiTrend, getKpiGroupCompare, listKpiDrillSheets } from "./services/kpiService.mjs";
import { issueDemoTicket, redeemDemoTicket } from "./services/demoTicketService.mjs";
import { trainingEvents } from "./services/trainingEvents.mjs";

// 交卷自动触发机器评分（T-214）：进程内事件总线，失败不阻断交卷流程。
trainingEvents.on("sheet.submitted", (payload) => {
  scoreSheet(payload?.sheetId).catch((error) => {
    console.error(`[training] auto score failed for sheet ${payload?.sheetId}: ${error?.message || error}`);
  });
});

/**
 * @description 实训域接口版本号。
 * @type {string}
 */
const TRAINING_API_VERSION = "0.1.0";

/**
 * @description 分派实训域请求。
 * @param {import("node:http").IncomingMessage} req HTTP 请求。
 * @param {import("node:http").ServerResponse} res HTTP 响应。
 * @param {URL} url 已解析的请求 URL。
 * @param {{authPayload?: Record<string, unknown>|null}} [ctx] 可选的调用上下文（预留）。
 * @returns {Promise<boolean>} 请求已由本域处理（含 404 兜底）时为 `true`，否则 `false`。
 */
/**
 * @description 建立 SSE 订阅：初始 state 帧 → Last-Event-ID/afterSeq 缓冲补发（超出缓冲范围发 resync）
 * → 15s 心跳；客户端断开时配对清理心跳定时器与订阅句柄（防内存泄漏）。
 * @param {import("node:http").ServerResponse} res HTTP 响应。
 * @param {import("node:http").IncomingMessage} req HTTP 请求。
 * @param {URL} url 已解析 URL。
 * @param {{channel: string, initialState: object|null}} setup 频道与初始状态。
 * @returns {void} 函数返回后连接保持存活，直到客户端断开。
 */
function openSseSubscription(req, res, url, { channel, initialState }) {
  initSseResponse(res);
  let closed = false;
  if (initialState) {
    writeSseFrame(res, { id: null, event: "state", data: initialState });
  }
  const afterSeq = Number(url.searchParams.get("afterSeq") || req.headers["last-event-id"] || 0);
  if (afterSeq > 0) {
    const { frames, bufferStartSeq, hasBuffer } = getRingBufferAfter(channel, afterSeq);
    if (hasBuffer && bufferStartSeq != null && afterSeq < bufferStartSeq - 1) {
      // 客户端游标早于缓冲起点：缓冲已裁剪，通知客户端走 REST 全量对齐。
      writeSseFrame(res, { event: "resync", data: { reason: "buffer_exceeded", afterSeq, bufferStartSeq } });
    } else {
      for (const frame of frames) writeSseFrame(res, frame);
    }
  }
  const { subscriberId } = subscribe(channel, {
    onFrame: (frame) => {
      if (!closed) writeSseFrame(res, frame);
    }
  });
  // 心跳间隔可由环境变量覆盖（测试用 300ms），默认按方案 15 秒。
  const heartbeatMs = Number(process.env.TRAINING_SSE_HEARTBEAT_MS || 15000);
  const heartbeat = setInterval(() => {
    if (!closed) writeSseFrame(res, { event: "ping", data: { t: Date.now() } });
  }, heartbeatMs);
  const cleanup = () => {
    if (closed) return;
    closed = true;
    clearInterval(heartbeat);
    unsubscribe(subscriberId);
  };
  req.on("close", cleanup);
  res.on("close", cleanup);
  res.on("error", cleanup);
}

export async function handleTrainingRoute(req, res, url, ctx = {}) {
  if (url.pathname === "/api/training/health" && req.method === "GET") {
    ok(res, { domain: "training", status: "ok", version: TRAINING_API_VERSION });
    return true;
  }

  // ---- 资料来源登记（T-107）：查询与登记来源甲/乙，要求题库维护权限 ----
  if (url.pathname === "/api/admin/training/materials") {
    if (req.method === "GET") {
      if (!requireTrainingPermission(req, res, TRAINING_PERMISSIONS.BANK)) return true;
      ok(res, { materials: listMaterialSources() });
      return true;
    }
    if (req.method === "POST") {
      if (!requireTrainingPermission(req, res, TRAINING_PERMISSIONS.BANK)) return true;
      try {
        // readJson 的异常（畸形 JSON → 400 INVALID_JSON）必须纳入统一错误处理（T-112 Fix-8）。
        const body = await readJson(req);
        const result = registerMaterialSource({
          code: body?.code,
          title: body?.title,
          documentId: body?.documentId,
          remark: body?.remark
        });
        ok(res, result);
      } catch (error) {
        fail(res, error.statusCode || 500, error.code || "MATERIAL_REGISTER_FAILED", error.message);
      }
      return true;
    }
    fail(res, 405, "METHOD_NOT_ALLOWED", "Only GET and POST are allowed for training materials.");
    return true;
  }

  // ---- 题库版本流转（T-202）：校验/发布/归档/克隆/差异对比，要求题库维护权限 ----
  const bankVersionAction = url.pathname.match(/^\/api\/admin\/training\/banks\/(\d+)\/(validate|publish|archive|clone)$/u);
  if (bankVersionAction && req.method === "POST") {
    const authPayload = requireTrainingPermission(req, res, TRAINING_PERMISSIONS.BANK);
    if (!authPayload) return true;
    const rowId = Number(bankVersionAction[1]);
    const action = bankVersionAction[2];
    try {
      const body = action === "clone" ? await readJson(req) : {};
      let result;
      if (action === "validate") result = validateBankVersion(rowId, authPayload);
      else if (action === "publish") result = publishBankVersion(rowId, authPayload);
      else if (action === "archive") result = archiveBankVersion(rowId, authPayload);
      else result = cloneBankToNewVersion(rowId, body?.nextVersion, body?.changelog, authPayload);
      ok(res, result);
    } catch (error) {
      fail(res, error.statusCode || 500, error.code || "BANK_ACTION_FAILED", error.message, error.details || null);
    }
    return true;
  }
  if (url.pathname === "/api/admin/training/banks/diff" && req.method === "GET") {
    if (!requireTrainingPermission(req, res, TRAINING_PERMISSIONS.BANK)) return true;
    const from = Number(url.searchParams.get("from"));
    const to = Number(url.searchParams.get("to"));
    if (!from || !to) {
      fail(res, 400, "BANK_DIFF_PARAMS_REQUIRED", "Query params `from` and `to` are required.");
      return true;
    }
    try {
      ok(res, diffBankVersions(from, to));
    } catch (error) {
      fail(res, error.statusCode || 500, error.code || "BANK_DIFF_FAILED", error.message);
    }
    return true;
  }

  // ---- 题库管理（T-201）：列表 / JSON 导入 / 详情 / 导出，要求题库维护权限 ----
  if (url.pathname === "/api/admin/training/banks" && req.method === "GET") {
    if (!requireTrainingPermission(req, res, TRAINING_PERMISSIONS.BANK)) return true;
    const current = Number(url.searchParams.get("current") || 1);
    const size = Number(url.searchParams.get("size") || 20);
    ok(res, listBanks({ current, size, status: url.searchParams.get("status") || "" }));
    return true;
  }
  if (url.pathname === "/api/admin/training/banks/import" && req.method === "POST") {
    const authPayload = requireTrainingPermission(req, res, TRAINING_PERMISSIONS.BANK);
    if (!authPayload) return true;
    try {
      const body = await readJson(req);
      const bank = body?.bank && typeof body.bank === "object" ? body.bank : body;
      const result = importBankJson({ bank, actor: authPayload });
      ok(res, result);
    } catch (error) {
      fail(res, error.statusCode || 500, error.code || "BANK_IMPORT_FAILED", error.message, error.details || null);
    }
    return true;
  }
  const bankDetailMatch = url.pathname.match(/^\/api\/admin\/training\/banks\/(\d+)(\/export)?$/u);
  if (bankDetailMatch) {
    if (!requireTrainingPermission(req, res, TRAINING_PERMISSIONS.BANK)) return true;
    const rowId = Number(bankDetailMatch[1]);
    if (req.method === "GET" && bankDetailMatch[2] === "/export") {
      const exported = exportBankJson(rowId);
      if (!exported) {
        fail(res, 404, "BANK_NOT_FOUND", "Training bank not found.");
        return true;
      }
      ok(res, exported);
      return true;
    }
    if (req.method === "GET") {
      const detail = getBankDetail(rowId);
      if (!detail) {
        fail(res, 404, "BANK_NOT_FOUND", "Training bank not found.");
        return true;
      }
      ok(res, detail);
      return true;
    }
    fail(res, 405, "METHOD_NOT_ALLOWED", "Only GET is allowed for bank detail/export.");
    return true;
  }

  // ---- 题卡 CRUD 与事实并排比较（T-203），要求题库维护权限 ----
  if (url.pathname === "/api/admin/training/cards" && req.method === "GET") {
    if (!requireTrainingPermission(req, res, TRAINING_PERMISSIONS.BANK)) return true;
    ok(res, listCards({
      bankRowId: url.searchParams.get("bankRowId") || "",
      paper: url.searchParams.get("paper") || "",
      scenarioCode: url.searchParams.get("scenarioCode") || "",
      status: url.searchParams.get("status") || "",
      keyword: url.searchParams.get("keyword") || "",
      current: Number(url.searchParams.get("current") || 1),
      size: Number(url.searchParams.get("size") || 20)
    }));
    return true;
  }
  if (url.pathname === "/api/admin/training/cards" && req.method === "POST") {
    const authPayload = requireTrainingPermission(req, res, TRAINING_PERMISSIONS.BANK);
    if (!authPayload) return true;
    try {
      const body = await readJson(req);
      created(res, createCard({ bankRowId: body?.bankRowId, card: body?.card, actor: authPayload }));
    } catch (error) {
      fail(res, error.statusCode || 500, error.code || "CARD_CREATE_FAILED", error.message, error.details || null);
    }
    return true;
  }
  if (url.pathname === "/api/admin/training/facts/compare" && req.method === "GET") {
    if (!requireTrainingPermission(req, res, TRAINING_PERMISSIONS.BANK)) return true;
    try {
      const result = await compareObjectFacts({
        object: url.searchParams.get("object"),
        materials: url.searchParams.get("materials") || "A,B",
        limit: Number(url.searchParams.get("limit") || 8)
      });
      ok(res, result);
    } catch (error) {
      fail(res, error.statusCode || 500, error.code || "FACTS_COMPARE_FAILED", error.message);
    }
    return true;
  }
  const cardItemMatch = url.pathname.match(/^\/api\/admin\/training\/cards\/(\d+)(\/status)?$/u);
  if (cardItemMatch) {
    const authPayload = requireTrainingPermission(req, res, TRAINING_PERMISSIONS.BANK);
    if (!authPayload) return true;
    const cardId = Number(cardItemMatch[1]);
    try {
      if (req.method === "GET" && !cardItemMatch[2]) {
        const detail = getCard(cardId);
        if (!detail) {
          fail(res, 404, "CARD_NOT_FOUND", "Training card not found.");
          return true;
        }
        ok(res, detail);
        return true;
      }
      if (req.method === "PUT" && !cardItemMatch[2]) {
        const body = await readJson(req);
        ok(res, updateCard(cardId, body?.card || body, authPayload));
        return true;
      }
      if (req.method === "PATCH" && cardItemMatch[2] === "/status") {
        const body = await readJson(req);
        ok(res, setCardStatus(cardId, body?.status, authPayload));
        return true;
      }
      fail(res, 405, "METHOD_NOT_ALLOWED", "Only GET/PUT/PATCH are allowed for card items.");
    } catch (error) {
      fail(res, error.statusCode || 500, error.code || "CARD_UPDATE_FAILED", error.message, error.details || null);
    }
    return true;
  }

  // ---- 实训场次（T-205）：管理端列表/创建/详情 + 学员端 my-sessions / my-sheets ----
  if (url.pathname === "/api/admin/training/sessions" && req.method === "GET") {
    if (!requireTrainingPermission(req, res, TRAINING_PERMISSIONS.SESSION)) return true;
    ok(res, listSessions({
      mode: url.searchParams.get("mode") || "",
      status: url.searchParams.get("status") || "",
      current: Number(url.searchParams.get("current") || 1),
      size: Number(url.searchParams.get("size") || 20)
    }));
    return true;
  }
  if (url.pathname === "/api/admin/training/sessions" && req.method === "POST") {
    const authPayload = requireTrainingPermission(req, res, TRAINING_PERMISSIONS.SESSION);
    if (!authPayload) return true;
    try {
      const body = await readJson(req);
      created(res, createSession({
        title: body?.title,
        mode: body?.mode,
        purpose: body?.purpose,
        groupLabel: body?.groupLabel,
        bankRowId: body?.bankRowId,
        paper: body?.paper,
        traineeIds: body?.traineeIds,
        cardIds: body?.cardIds,
        settings: body?.settings,
        actor: authPayload
      }));
    } catch (error) {
      fail(res, error.statusCode || 500, error.code || "SESSION_CREATE_FAILED", error.message, error.details || null);
    }
    return true;
  }
  const sessionDetailMatch = url.pathname.match(/^\/api\/admin\/training\/sessions\/(\d+)$/u);
  if (sessionDetailMatch && req.method === "GET") {
    if (!requireTrainingPermission(req, res, TRAINING_PERMISSIONS.SESSION)) return true;
    const detail = getSessionDetail(Number(sessionDetailMatch[1]));
    if (!detail) {
      fail(res, 404, "SESSION_NOT_FOUND", "Training session not found.");
      return true;
    }
    ok(res, detail);
    return true;
  }
  if (url.pathname === "/api/training/my-sessions" && req.method === "GET") {
    const authPayload = requireTrainingPermission(req, res, TRAINING_PERMISSIONS.PRACTICE);
    if (!authPayload) return true;
    ok(res, listTraineeSessions(authPayload.uid, {
      current: Number(url.searchParams.get("current") || 1),
      size: Number(url.searchParams.get("size") || 20)
    }));
    return true;
  }
  if (url.pathname === "/api/training/my-sheets" && req.method === "GET") {
    const authPayload = requireTrainingPermission(req, res, TRAINING_PERMISSIONS.PRACTICE);
    if (!authPayload) return true;
    ok(res, listTraineeSheets(authPayload.uid, {
      sessionId: url.searchParams.get("sessionId") || "",
      current: Number(url.searchParams.get("current") || 1),
      size: Number(url.searchParams.get("size") || 50)
    }));
    return true;
  }
  if (url.pathname === "/api/training/my-retrain" && req.method === "GET") {
    const authPayload = requireTrainingPermission(req, res, TRAINING_PERMISSIONS.PRACTICE);
    if (!authPayload) return true;
    ok(res, listTraineeRetrainTasks(authPayload.uid, {
      status: url.searchParams.get("status") || "",
      current: Number(url.searchParams.get("current") || 1),
      size: Number(url.searchParams.get("size") || 20)
    }));
    return true;
  }

  // ---- 双人评分提交与终评签发（T-216 / T-213 Fix-2）：从 sheetRoute 剥离，
  // 统一走 SCORE 评分权限与 readJson 统一错误处理，严禁落入学员 PRACTICE 分支。 ----
  const reviewActionMatch = url.pathname.match(/^\/api\/training\/sheets\/(\d+)(\/reviews|\/finalize)$/u);
  if (reviewActionMatch && req.method === "POST") {
    const authPayload = requireTrainingPermission(req, res, TRAINING_PERMISSIONS.SCORE);
    if (!authPayload) return true;
    const sheetId = Number(reviewActionMatch[1]);
    const action = reviewActionMatch[2];
    try {
      const body = await readJson(req);
      if (action === "/reviews") ok(res, submitRaterScore(sheetId, authPayload, body));
      else ok(res, finalizeSheetScore(sheetId, authPayload, body));
    } catch (error) {
      fail(
        res,
        error.statusCode || 500,
        error.code || (action === "/reviews" ? "RATER_SUBMIT_FAILED" : "FINALIZE_FAILED"),
        error.message,
        error.details || null
      );
    }
    return true;
  }

  // ---- 待复核/已签发答卷分页列表（T-213 Fix-2 补齐 `GET /api/admin/training/reviews`）----
  if (url.pathname === "/api/admin/training/reviews" && req.method === "GET") {
    if (!requireTrainingPermission(req, res, TRAINING_PERMISSIONS.SCORE)) return true;
    ok(res, listPendingReviews({
      sessionId: url.searchParams.get("sessionId") || "",
      status: url.searchParams.get("status") || "",
      current: Number(url.searchParams.get("current") || 1),
      size: Number(url.searchParams.get("size") || 20)
    }));
    return true;
  }

  // ---- 答卷动作与状态机（T-206）：学员演练动作 + 教员控制 ----
  const sheetRoute = url.pathname.match(/^\/api\/training\/sheets\/(\d+)((\/[A-Za-z0-9_:\-]+)+)?$/u);
  if (sheetRoute) {
    const sheetId = Number(sheetRoute[1]);
    const subPath = sheetRoute[2] || "";
    // SSE 订阅（T-208）：学员仅可订阅自己的答卷；支持 Last-Event-ID / afterSeq 补发。
    if (subPath === "/stream" && req.method === "GET") {
      const authPayload = requireTrainingPermission(req, res, TRAINING_PERMISSIONS.PRACTICE);
      if (!authPayload) return true;
      let sheet;
      try {
        sheet = loadSheetForActor(sheetId, authPayload);
      } catch (error) {
        fail(res, error.statusCode || 500, error.code || "SHEET_STREAM_FAILED", error.message);
        return true;
      }
      const channel = `sheet:${sheet.id}`;
      openSseSubscription(req, res, url, {
        channel,
        initialState: {
          sheetId: sheet.id,
          cardCode: sheet.card_code,
          state: sheet.state,
          firstAnswerLimitMs: sheet.first_answer_limit_ms,
          totalLimitMs: sheet.total_limit_ms,
          questionEndAt: sheet.question_end_at
        }
      });
      return true;
    }
    // 录音上传/受控读取（T-209）与脚本音频（T-210）。
    if (subPath === "/audio" && req.method === "POST") {
      const authPayload = requireTrainingPermission(req, res, TRAINING_PERMISSIONS.PRACTICE);
      if (!authPayload) return true;
      try {
        const form = await readMultipartForm(req, 12 * 1024 * 1024);
        const audioFile = form.files?.audio || form.files?.file || Object.values(form.files || {})[0];
        const result = await uploadRecording({
          sheetId,
          authPayload,
          file: audioFile,
          fields: form.fields
        });
        created(res, result);
      } catch (error) {
        fail(res, error.statusCode || 500, error.code || "AUDIO_UPLOAD_FAILED", error.message, error.details || null);
      }
      return true;
    }
    const audioReadMatch = subPath.match(/^\/audio\/(\d+)$/u);
    if (audioReadMatch && req.method === "GET") {
      const authPayload = requireTrainingPermission(req, res, TRAINING_PERMISSIONS.PRACTICE);
      if (!authPayload) return true;
      try {
        const result = await readRecordingBytes({
          sheetId,
          recordingId: Number(audioReadMatch[1]),
          authPayload,
          rangeHeader: req.headers.range || null
        });
        res.writeHead(result.status, result.headers);
        res.end(result.body);
      } catch (error) {
        if (error.statusCode === 416 && error.details?.["content-range"]) {
          res.writeHead(416, { "content-range": error.details["content-range"] });
          res.end();
          return true;
        }
        fail(res, error.statusCode || 500, error.code || "AUDIO_READ_FAILED", error.message);
      }
      return true;
    }
    // 评分端点（T-214）：学员不可主动评分；查分走权限与泄分防护。
    if (subPath === "/score" && req.method === "POST") {
      const authPayload = requireTrainingPermission(req, res, TRAINING_PERMISSIONS.SCORE);
      if (!authPayload) return true;
      try {
        const body = await readJson(req);
        created(res, await scoreSheet(sheetId, { recompute: body?.recompute === true }));
      } catch (error) {
        fail(res, error.statusCode || 500, error.code || "SCORE_FAILED", error.message);
      }
      return true;
    }
    if (subPath === "/score" && req.method === "GET") {
      const authPayload = requireTrainingPermission(req, res, TRAINING_PERMISSIONS.PRACTICE);
      if (!authPayload) return true;
      try {
        ok(res, getMachineScore(sheetId, authPayload));
      } catch (error) {
        fail(res, error.statusCode || 500, error.code || "SCORE_READ_FAILED", error.message);
      }
      return true;
    }
    const scriptAudioMatch = subPath.match(/^\/script-audio\/([A-Za-z0-9_:-]+)$/u);
    if (scriptAudioMatch && req.method === "GET") {
      const authPayload = requireTrainingPermission(req, res, TRAINING_PERMISSIONS.PRACTICE);
      if (!authPayload) return true;
      try {
        const audio = await getScriptNodeAudio({
          sheetId,
          nodeId: scriptAudioMatch[1],
          authPayload,
          options: {
            voice: url.searchParams.get("voice") || "",
            speed: Number(url.searchParams.get("speed") || 1)
          }
        });
        res.writeHead(200, {
          "content-type": audio.mimeType,
          "content-length": String(audio.body.length),
          "x-tts-hash": audio.hash,
          "x-audio-source": audio.provider || "mock",
          "x-audio-is-speech": audio.isRealSpeech ? "true" : "false",
          "cache-control": "private, max-age=86400"
        });
        res.end(audio.body);
      } catch (error) {
        fail(res, error.statusCode || 500, error.code || "SCRIPT_AUDIO_FAILED", error.message);
      }
      return true;
    }
    if (req.method === "GET" && !subPath) {
      const authPayload = requireTrainingPermission(req, res, TRAINING_PERMISSIONS.PRACTICE);
      if (!authPayload) return true;
      try {
        ok(res, await getSheetView(sheetId, authPayload));
      } catch (error) {
        fail(res, error.statusCode || 500, error.code || "SHEET_VIEW_FAILED", error.message);
      }
      return true;
    }
    // 学员动作统一走 PRACTICE 权限；控制动作走 SESSION 权限（教员）。
    const isControl = subPath === "/control";
    const authPayload = requireTrainingPermission(
      req,
      res,
      isControl ? TRAINING_PERMISSIONS.SESSION : TRAINING_PERMISSIONS.PRACTICE
    );
    if (!authPayload) return true;
    if (req.method !== "POST" && !(req.method === "GET" && subPath === "/timeline")) {
      fail(res, 405, "METHOD_NOT_ALLOWED", "Only POST is allowed for sheet actions; only GET is allowed for timeline.");
      return true;
    }
    try {
      if (subPath === "/timeline" && req.method === "GET") {
        ok(res, getTimeline(sheetId, authPayload, { afterSeq: url.searchParams.get("afterSeq") }));
        return true;
      }
      const body = await readJson(req);
      const actionHandlers = {
        "/open": () => openSheet(sheetId, authPayload, body),
        "/question-end": () => markQuestionEnd(sheetId, authPayload),
        "/followup-end": () => markFollowupEnd(sheetId, authPayload),
        "/first-answer": () => submitFirstAnswer(sheetId, authPayload, body),
        "/clarify": () => submitClarify(sheetId, authPayload, body),
        "/search": () => submitSearch(sheetId, authPayload, body),
        "/draft-confirm": () => submitDraftConfirm(sheetId, authPayload, body),
        "/draft-revise": () => reviseDraft(sheetId, authPayload),
        "/pending": () => registerPending(sheetId, authPayload, body),
        "/transfer": () => submitTransfer(sheetId, authPayload, body),
        "/final-reply": () => submitFinalReply(sheetId, authPayload, body),
        "/final-revise": () => reviseFinalReply(sheetId, authPayload),
        "/submit": () => submitSheet(sheetId, authPayload, body),
        "/control": () => controlSheet(sheetId, authPayload, body)
      };
      let handler = actionHandlers[subPath];
      if (!handler && subPath === "/events" && req.method === "POST") {
        // 行为事件批量上报：body 可为 { events: [...] } 或直接是事件数组。
        const rawEvents = Array.isArray(body?.events) ? body.events : body;
        handler = () => ingestEvents(sheetId, authPayload, rawEvents);
      }
      if (!handler) {
        fail(res, 404, "TRAINING_ROUTE_NOT_FOUND", "Training resource not found.");
        return true;
      }
      const result = await handler();
      ok(res, result);
    } catch (error) {
      fail(res, error.statusCode || 500, error.code || "SHEET_ACTION_FAILED", error.message, error.details || null);
    }
    return true;
  }

  // ---- 评分规则清单与评分方案（T-213 / T-213 Fix-7：统一走 SCORE 权限）----
  if (url.pathname === "/api/admin/training/rules" && req.method === "GET") {
    if (!requireTrainingPermission(req, res, TRAINING_PERMISSIONS.SCORE)) return true;
    ok(res, { rules: listRules() });
    return true;
  }
  // T-315 E（P0-6）：实训域只读参训学员列表——普通教员建场与演示候选的学员下拉
  // 数据源，替代系统用户管理接口（admin 专用）；只返回业务所需最小字段。
  if (url.pathname === "/api/admin/training/trainees" && req.method === "GET") {
    if (!requireTrainingPermission(req, res, TRAINING_PERMISSIONS.SESSION)) return true;
    const keyword = String(url.searchParams.get("keyword") || "").trim().toLowerCase();
    const limit = Math.min(Math.max(Number(url.searchParams.get("size") || 500), 1), 2000);
    const rows = getDb()
      .prepare(
        "SELECT id, username, display_name AS displayName FROM admin_users WHERE role = 'trainee' AND status = 'active' ORDER BY id ASC LIMIT ?"
      )
      .all(limit);
    const records = keyword
      ? rows.filter((row) => `${row.username} ${row.displayName || ""}`.toLowerCase().includes(keyword))
      : rows;
    ok(res, { records, total: records.length });
    return true;
  }
  if (url.pathname === "/api/admin/training/scoring-profiles" && req.method === "GET") {
    if (!requireTrainingPermission(req, res, TRAINING_PERMISSIONS.SCORE)) return true;
    const profileId = url.searchParams.get("profileId") || "";
    ok(res, { profiles: profileId ? listScoringProfiles({ profileId }) : listScoringProfiles({ latestOnly: true }) });
    return true;
  }
  // T-315 D：方案影响试算（最近至多 20 份已交卷答卷，区分无样本/部分失败/全部失败/全部通过）。
  if (url.pathname === "/api/admin/training/scoring-profiles/preview" && req.method === "POST") {
    const authPayload = requireTrainingPermission(req, res, TRAINING_PERMISSIONS.SCORE);
    if (!authPayload) return true;
    try {
      const body = await readJson(req);
      ok(res, await previewProfileImpact(body?.profile || body, { limit: Number(body?.limit || 20) }));
    } catch (error) {
      fail(res, error.statusCode || 500, error.code || "PROFILE_PREVIEW_FAILED", error.message, error.details || null);
    }
    return true;
  }
  if (url.pathname === "/api/admin/training/scoring-profiles" && req.method === "POST") {
    const authPayload = requireTrainingPermission(req, res, TRAINING_PERMISSIONS.SCORE);
    if (!authPayload) return true;
    try {
      const body = await readJson(req);
      created(res, createScoringProfile({ ...body, actor: authPayload }));
    } catch (error) {
      fail(res, error.statusCode || 500, error.code || "PROFILE_CREATE_FAILED", error.message, error.details || null);
    }
    return true;
  }
  const profileItemMatch = url.pathname.match(/^\/api\/admin\/training\/scoring-profiles\/([A-Za-z0-9_-]+)$/u);
  if (profileItemMatch && req.method === "GET") {
    if (!requireTrainingPermission(req, res, TRAINING_PERMISSIONS.SCORE)) return true;
    const version = Number(url.searchParams.get("version")) || undefined;
    ok(res, getScoringProfile(profileItemMatch[1], version));
    return true;
  }
  if (profileItemMatch && req.method === "PUT") {
    const authPayload = requireTrainingPermission(req, res, TRAINING_PERMISSIONS.SCORE);
    if (!authPayload) return true;
    try {
      const body = await readJson(req);
      ok(res, updateScoringProfile(profileItemMatch[1], { ...body, actor: authPayload }));
    } catch (error) {
      fail(res, error.statusCode || 500, error.code || "PROFILE_UPDATE_FAILED", error.message, error.details || null);
    }
    return true;
  }

  // ---- 复核与签发（T-216）----
  const sheetReviewMatch = url.pathname.match(/^\/api\/admin\/training\/sheets\/(\d+)(\/review-pack|\/finalize)$/u);
  if (sheetReviewMatch && req.method === "GET" && sheetReviewMatch[2] === "/review-pack") {
    const authPayload = requireTrainingPermission(req, res, TRAINING_PERMISSIONS.SESSION);
    if (!authPayload) return true;
    try {
      ok(res, getReviewPack(Number(sheetReviewMatch[1]), authPayload, {
        includeAllRaters: url.searchParams.get("includeAllRaters") === "true"
      }));
    } catch (error) {
      fail(res, error.statusCode || 500, error.code || "REVIEW_PACK_FAILED", error.message);
    }
    return true;
  }
  if (sheetReviewMatch && req.method === "POST" && sheetReviewMatch[2] === "/finalize") {
    const authPayload = requireTrainingPermission(req, res, TRAINING_PERMISSIONS.SESSION);
    if (!authPayload) return true;
    try {
      const body = await readJson(req);
      created(res, finalizeSheetScore(Number(sheetReviewMatch[1]), authPayload, body));
    } catch (error) {
      fail(res, error.statusCode || 500, error.code || "FINALIZE_FAILED", error.message);
    }
    return true;
  }
  // （T-213 Fix-2）评分人提交评分已剥离至上方专用处理器（SCORE 权限），此处不再重复挂载。

  // ---- 复训任务（T-217 / T-213 Fix-3）：列表与详情查询（RETRAIN 权限）----
  if (url.pathname === "/api/admin/training/retrain" && req.method === "GET") {
    if (!requireTrainingPermission(req, res, TRAINING_PERMISSIONS.RETRAIN)) return true;
    ok(res, listRetrainTasks({
      status: url.searchParams.get("status") || "",
      traineeId: url.searchParams.get("traineeId") || "",
      current: Number(url.searchParams.get("current") || 1),
      size: Number(url.searchParams.get("size") || 20)
    }));
    return true;
  }
  const retrainDetailMatch = url.pathname.match(/^\/api\/admin\/training\/retrain\/(\d+)$/u);
  if (retrainDetailMatch && req.method === "GET") {
    if (!requireTrainingPermission(req, res, TRAINING_PERMISSIONS.RETRAIN)) return true;
    try {
      ok(res, getRetrainTaskDetail(Number(retrainDetailMatch[1])));
    } catch (error) {
      fail(res, error.statusCode || 500, error.code || "RETRAIN_DETAIL_FAILED", error.message);
    }
    return true;
  }

  // ---- 复训任务（T-217）：创建 / 启动 / 首复对比 ----
  if (url.pathname === "/api/admin/training/retrain" && req.method === "POST") {
    const authPayload = requireTrainingPermission(req, res, TRAINING_PERMISSIONS.RETRAIN);
    if (!authPayload) return true;
    try {
      const body = await readJson(req);
      created(res, createRetrainTask({ ...body, actor: authPayload }));
    } catch (error) {
      fail(res, error.statusCode || 500, error.code || "RETRAIN_CREATE_FAILED", error.message);
    }
    return true;
  }
  const retrainItemMatch = url.pathname.match(/^\/api\/training\/retrain\/(\d+)\/start$/u);
  if (retrainItemMatch && req.method === "POST") {
    const authPayload = requireTrainingPermission(req, res, TRAINING_PERMISSIONS.PRACTICE);
    if (!authPayload) return true;
    try {
      ok(res, startRetrainTask(Number(retrainItemMatch[1]), authPayload));
    } catch (error) {
      fail(res, error.statusCode || 500, error.code || "RETRAIN_START_FAILED", error.message);
    }
    return true;
  }
  const retrainCompareMatch = url.pathname.match(/^\/api\/admin\/training\/retrain\/(\d+)\/compare$/u);
  if (retrainCompareMatch && req.method === "GET") {
    if (!requireTrainingPermission(req, res, TRAINING_PERMISSIONS.RETRAIN)) return true;
    try {
      ok(res, getRetrainCompare(Number(retrainCompareMatch[1])));
    } catch (error) {
      fail(res, error.statusCode || 500, error.code || "RETRAIN_COMPARE_FAILED", error.message);
    }
    return true;
  }

  // ---- KPI 归集（T-218 / T-213 Fix-4）----
  if (url.pathname === "/api/admin/training/kpi/overview" && req.method === "GET") {
    if (!requireTrainingPermission(req, res, TRAINING_PERMISSIONS.REPORT)) return true;
    ok(res, getKpiOverview({
      sessionId: url.searchParams.get("sessionId") || "",
      groupLabel: url.searchParams.get("groupLabel") || "",
      scenarioCode: url.searchParams.get("scenarioCode") || "",
      bankVersion: url.searchParams.get("bankVersion") || "",
      purpose: url.searchParams.get("purpose") || ""
    }));
    return true;
  }
  if (url.pathname === "/api/admin/training/kpi/trend" && req.method === "GET") {
    if (!requireTrainingPermission(req, res, TRAINING_PERMISSIONS.REPORT)) return true;
    ok(res, {
      trend: getKpiTrend({
        groupLabel: url.searchParams.get("groupLabel") || "",
        bankVersion: url.searchParams.get("bankVersion") || "",
        purpose: url.searchParams.get("purpose") || ""
      })
    });
    return true;
  }
  if (url.pathname === "/api/admin/training/kpi/compare" && req.method === "GET") {
    if (!requireTrainingPermission(req, res, TRAINING_PERMISSIONS.REPORT)) return true;
    ok(res, getKpiGroupCompare({
      sessionId: url.searchParams.get("sessionId") || "",
      scenarioCode: url.searchParams.get("scenarioCode") || "",
      bankVersion: url.searchParams.get("bankVersion") || ""
    }));
    return true;
  }
  if (url.pathname === "/api/admin/training/kpi/drill" && req.method === "GET") {
    if (!requireTrainingPermission(req, res, TRAINING_PERMISSIONS.REPORT)) return true;
    ok(res, listKpiDrillSheets({
      sessionId: url.searchParams.get("sessionId") || "",
      scenarioCode: url.searchParams.get("scenarioCode") || "",
      groupLabel: url.searchParams.get("groupLabel") || "",
      bankVersion: url.searchParams.get("bankVersion") || "",
      purpose: url.searchParams.get("purpose") || "",
      metric: url.searchParams.get("metric") || "",
      passed: url.searchParams.has("passed") ? url.searchParams.get("passed") === "true" : undefined,
      current: Number(url.searchParams.get("current") || 1),
      size: Number(url.searchParams.get("size") || 20)
    }));
    return true;
  }

  // ---- 评分试算预览（T-214）：纯内存不落库 ----
  if (url.pathname === "/api/training/score/preview" && req.method === "POST") {
    const authPayload = requireTrainingPermission(req, res, TRAINING_PERMISSIONS.SCORE);
    if (!authPayload) return true;
    try {
      const body = await readJson(req);
      ok(res, await previewScore(body?.input || body, body?.profileOverride));
    } catch (error) {
      fail(res, error.statusCode || 500, error.code || "SCORE_PREVIEW_FAILED", error.message, error.details || null);
    }
    return true;
  }

  // ---- 行为事件与时钟（T-207）----
  if (url.pathname === "/api/training/time" && req.method === "GET") {
    ok(res, getServerTime());
    return true;
  }
  if (url.pathname === "/api/training/time" && req.method !== "GET") {
    fail(res, 405, "METHOD_NOT_ALLOWED", "Only GET is allowed for training time.");
    return true;
  }

  // 会话频道 SSE（T-208）：教员端监控页；只广播 state/score/review/control/关键事件。
  const sessionStreamMatch = url.pathname.match(/^\/api\/admin\/training\/sessions\/(\d+)\/stream$/u);
  if (sessionStreamMatch && req.method === "GET") {
    const authPayload = requireTrainingPermission(req, res, TRAINING_PERMISSIONS.SESSION);
    if (!authPayload) return true;
    const detail = getSessionDetail(Number(sessionStreamMatch[1]));
    if (!detail) {
      fail(res, 404, "SESSION_NOT_FOUND", "Training session not found.");
      return true;
    }
    openSseSubscription(req, res, url, {
      channel: `session:${detail.id}`,
      initialState: {
        sessionId: detail.id,
        state: detail.status,
        sheetCount: detail.sheets.length,
        submittedCount: detail.sheets.filter((sheet) => sheet.state === "SUBMITTED").length
      }
    });
    return true;
  }

  // ---- 一次性演示票据（T-313）：教员签发 60 秒一次性票据，新标签页换取仅限该学员的短期令牌 ----
  if (url.pathname === "/api/admin/training/demo-ticket" && req.method === "POST") {
    const authPayload = requireTrainingPermission(req, res, TRAINING_PERMISSIONS.SESSION);
    if (!authPayload) return true;
    try {
      const body = await readJson(req);
      created(res, issueDemoTicket({
        traineeId: body?.traineeId,
        sessionId: body?.sessionId ?? null,
        actor: authPayload
      }));
    } catch (error) {
      fail(res, error.statusCode || 500, error.code || "DEMO_TICKET_ISSUE_FAILED", error.message);
    }
    return true;
  }
  if (url.pathname === "/api/training/demo-ticket/redeem" && req.method === "POST") {
    try {
      const body = await readJson(req);
      ok(res, redeemDemoTicket({ ticket: body?.ticket }));
    } catch (error) {
      fail(res, error.statusCode || 500, error.code || "DEMO_TICKET_REDEEM_FAILED", error.message);
    }
    return true;
  }

  // 命名空间内未匹配的路径统一返回 404，避免落入 serveStatic 返回 SPA 的 index.html。
  fail(res, 404, "TRAINING_ROUTE_NOT_FOUND", "Training resource not found.");
  return true;
}

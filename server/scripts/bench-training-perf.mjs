/**
 * @fileoverview 实训域性能压测（T-403）：50 并发 SSE 推送、单卷评分引擎与万级答卷 KPI 查询。
 * @description 在系统临时目录下的独立临时 SQLite 库（唯一路径，`finally` 中彻底清理）上运行：
 * ① 压测 1：25 学员（`GET /api/training/sheets/:id/stream`）+ 25 教员
 *    （`GET /api/admin/training/sessions/:id/stream`）共 50 个并发 SSE 连接，
 *    每份答卷批量写入 200 条事件（共 5,000 条），统计端到端推送延迟 P50/P95/P99，
 *    并验证全部断开后 eventBroker 活跃订阅数归零（无句柄泄漏）；
 * ② 压测 2：100 次调用 `evaluateSheet()`（覆盖 4 类场景），统计 P50/P95/P99；
 * ③ 压测 3：程序化构造 10,000 份答卷 + 终评评分 + 转交/待核处置 + 配套事件，
 *    压测 `GET /api/admin/training/kpi/overview` 与 `GET /api/admin/training/kpi/drill` 响应耗时。
 * 阈值：SSE 推送 P95 ≤ 1,000 ms；单卷评分 P95 ≤ 50 ms；万卷 KPI 聚合与下钻 ≤ 2,000 ms；
 * SSE 断开后残留订阅数 = 0。任一阈值不满足即退出码 1。
 */
import { randomUUID } from "node:crypto";
import { readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";

// ---- 测试隔离铁律：在任何动态 import 之前显式声明独立临时库（严禁空串与正式库）----
const dbPath = join(tmpdir(), `bench-training-t403-${process.pid}-${randomUUID().slice(0, 8)}.sqlite`);
process.env.SQLITE_PATH = dbPath;
process.env.ADMIN_PASSWORD = "admin123";
process.env.JWT_SECRET = "bench-training-t403-secret";
process.env.TRAINING_EVENT_LOG_DIR = "off";
process.env.TRAINING_SSE_HEARTBEAT_MS = "15000";

import assert from "node:assert/strict";

const { startServer, stopServer, server } = await import("../src/app.mjs");
const { createAdminUser } = await import("../src/services/userAdmin.mjs");
const { getDb, closeDb } = await import("../src/db/database.mjs");
const { countSubscribers } = await import("../src/domains/training/services/eventBroker.mjs");
const { importBankJson, validateBankVersion, publishBankVersion } = await import("../src/domains/training/services/bankService.mjs");
const { evaluateSheet } = await import("../src/domains/training/services/scoring/evaluate.mjs");

const sourceBank = JSON.parse(
  readFileSync(fileURLToPath(new URL("../../simulation/question_bank/lingshan_consult_bank.v1.0.0.json", import.meta.url)), "utf8")
);

/**
 * @description 计算样本分位数（输入须升序）。
 * @param {number[]} sorted 升序样本。
 * @param {number} p 分位（0-1）。
 * @returns {number} 分位值。
 */
function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const index = Math.min(sorted.length - 1, Math.ceil(sorted.length * p) - 1);
  return sorted[Math.max(0, index)];
}

/**
 * @description 汇总耗时样本（ms）。
 * @param {number[]} samples 样本。
 * @returns {{n: number, p50: number, p95: number, p99: number, max: number, avg: number}} 汇总。
 */
function summarize(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, value) => acc + value, 0);
  return {
    n: sorted.length,
    p50: Number(percentile(sorted, 0.5).toFixed(2)),
    p95: Number(percentile(sorted, 0.95).toFixed(2)),
    p99: Number(percentile(sorted, 0.99).toFixed(2)),
    max: Number(sorted[sorted.length - 1]?.toFixed(2) || 0),
    avg: Number((sum / Math.max(sorted.length, 1)).toFixed(2))
  };
}

/**
 * @description 登录获取 Bearer 令牌。
 * @param {string} baseUrl 服务基地址。
 * @param {string} username 用户名。
 * @param {string} password 密码。
 * @param {string} role 角色。
 * @returns {Promise<string>} JWT。
 */
async function login(baseUrl, username, password, role) {
  const response = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username, password, role })
  });
  assert.equal(response.status, 200, `登录 ${username} 应成功`);
  return (await response.json()).data.token;
}

/**
 * @description 发起 JSON 请求。
 * @param {string} baseUrl 服务基地址。
 * @param {string} method HTTP 方法。
 * @param {string} path 路径。
 * @param {string} token 令牌。
 * @param {*} [body] 请求体。
 * @returns {Promise<{status: number, body: *}>} 响应。
 */
async function request(baseUrl, method, path, token, body) {
  const headers = { authorization: token ? `Bearer ${token}` : "" };
  let payload;
  if (body !== undefined) {
    headers["content-type"] = "application/json";
    payload = JSON.stringify(body);
  }
  const response = await fetch(`${baseUrl}${path}`, { method, headers, body: payload });
  let parsed = null;
  try {
    parsed = await response.json();
  } catch {
    parsed = null;
  }
  return { status: response.status, body: parsed };
}

/**
 * @description 订阅 SSE 并记录每帧（id/event/tArrival），用于推送延迟统计。
 * @param {string} url 完整 SSE 地址。
 * @param {string} token Bearer 令牌。
 * @returns {{frames: Array<{id: number|null, event: string, tArrival: number}>, close: () => void}} 收集器。
 */
function openLatencyStream(url, token) {
  const controller = new AbortController();
  /** @type {Array<{id: number|null, event: string, tArrival: number}>} */
  const frames = [];
  (async () => {
    try {
      const response = await fetch(url, { headers: { authorization: `Bearer ${token}` }, signal: controller.signal });
      if (response.status !== 200) return;
      let buffer = "";
      const decoder = new TextDecoder();
      const bodyReader = response.body.getReader();
      for (;;) {
        const { value, done } = await bodyReader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let boundary = buffer.indexOf("\n\n");
        while (boundary >= 0) {
          const rawFrame = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);
          let id = null;
          let event = "message";
          for (const line of rawFrame.split("\n")) {
            if (line.startsWith("id:")) id = Number(line.slice(3).trim());
            else if (line.startsWith("event:")) event = line.slice(6).trim();
          }
          frames.push({ id, event, tArrival: performance.now() });
          boundary = buffer.indexOf("\n\n");
        }
      }
    } catch {
      /* abort 即正常断开 */
    }
  })();
  return { frames, close: () => controller.abort() };
}

/**
 * @description 压测 1：50 并发 SSE 推送延迟与连接回收。
 * @param {string} baseUrl 服务基地址。
 * @param {string} instructorToken 教员令牌。
 * @param {Array<{token: string, sheetId: number, sessionId: number}>} targets 25 个学员答卷目标。
 * @returns {Promise<{sheetLatency: object, sessionLatency: object, residualSubscribers: number,
 *   sheetFrames: number, sessionFrames: number, totalEvents: number, elapsedMs: number}>} 压测结果。
 */
async function benchSse(baseUrl, instructorToken, targets) {
  // 50 并发连接：25 学员答卷频道 + 25 教员会话频道。
  const sheetStreams = targets.map((target) => openLatencyStream(`${baseUrl}/api/training/sheets/${target.sheetId}/stream`, target.token));
  const sessionStreams = targets.map((target) => openLatencyStream(`${baseUrl}/api/admin/training/sessions/${target.sessionId}/stream`, instructorToken));
  await new Promise((resolve) => setTimeout(resolve, 300));

  const EVENTS_PER_SHEET = 200;
  const EVENT_MIX = [
    ...Array.from({ length: 100 }, () => "SEARCH"),
    ...Array.from({ length: 50 }, () => "EVID_SELECT"),
    ...Array.from({ length: 20 }, () => "MAT_OPEN"),
    ...Array.from({ length: 30 }, () => "FIRST_ANSWER")
  ];
  const startedAt = performance.now();
  // 25 份答卷并发各写 200 条事件（共 5,000 条；FIRST_ANSWER 为会话频道关键事件）。
  await Promise.all(targets.map(async (target, targetIndex) => {
    const events = EVENT_MIX.map((type, index) => ({
      eventId: `bench-t403-${target.sheetId}-${index}`,
      type,
      actor: "trainee",
      modality: "none",
      target: type === "EVID_SELECT" ? "chunk_guide_13_035" : `bench-target-${index % 8}`,
      clientT: { tMs: index * 10 }
    }));
    const postStart = performance.now();
    const response = await request(baseUrl, "POST", `/api/training/sheets/${target.sheetId}/events`, target.token, { events });
    assert.equal(response.status, 200, `批量写入 200 条事件应 200：${JSON.stringify(response.body?.error || {})}`);
    assert.equal(response.body.data.inserted, EVENTS_PER_SHEET);
    target.postStart = postStart;
  }));

  // 等待全部帧到达（每份答卷 200 帧 + 每会话 30 关键帧；上限 15 秒）。
  const expectedSheetFrames = targets.length * EVENTS_PER_SHEET;
  const expectedSessionFrames = targets.length * 30;
  const deadline = performance.now() + 15000;
  const countFrames = () => sheetStreams.reduce((acc, stream) => acc + stream.frames.filter((frame) => frame.event === "log").length, 0)
    + sessionStreams.reduce((acc, stream) => acc + stream.frames.filter((frame) => frame.event === "key-event").length, 0);
  while (countFrames() < expectedSheetFrames + expectedSessionFrames && performance.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  const elapsedMs = Number((performance.now() - startedAt).toFixed(1));

  // 端到端推送延迟：帧到达时刻 - 该答卷批次 POST 发起时刻。
  const sheetLatencies = [];
  const sessionLatencies = [];
  for (const [index, target] of targets.entries()) {
    for (const frame of sheetStreams[index].frames) {
      if (frame.event === "log" && typeof frame.id === "number") sheetLatencies.push(frame.tArrival - target.postStart);
    }
    for (const frame of sessionStreams[index].frames) {
      if (frame.event === "key-event") sessionLatencies.push(frame.tArrival - target.postStart);
    }
  }

  // 全部断开后订阅必须归零（无句柄/内存泄漏）。
  for (const stream of [...sheetStreams, ...sessionStreams]) stream.close();
  let residualSubscribers = -1;
  const recycleDeadline = performance.now() + 5000;
  while (performance.now() < recycleDeadline) {
    residualSubscribers = countSubscribers();
    if (residualSubscribers === 0) break;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }

  return {
    sheetLatency: summarize(sheetLatencies),
    sessionLatency: summarize(sessionLatencies),
    residualSubscribers,
    sheetFrames: sheetLatencies.length,
    sessionFrames: sessionLatencies.length,
    totalEvents: targets.length * EVENTS_PER_SHEET,
    elapsedMs
  };
}

/**
 * @description 从题库 JSON 构造四类场景的评分输入（纯内存，无 DB/IO）。
 * @param {Array<object>} cards 题卡数组。
 * @param {string[]} codes 题卡编码。
 * @returns {Array<object>} ScoreInput 列表。
 */
function buildScoreInputs(cards, codes) {
  const FIRST_TEXTS = {
    "SC-05": "梵宫圣坛容纳人数两份资料写的不一样：一份资料写圣坛可容纳千人，另一份资料写可容纳2000人同时观演，具体以现场广播为准。",
    "IG-02": "资料里没有写行李寄存和母婴室的位置，我帮您登记核实，并转游客服务中心确认。",
    "FC-01": "灵山大佛通高88米，佛体79米，莲花瓣9米，总高101.5米。",
    "RC-01": "亲子家庭路线约4小时轻松游，建议从大照壁出发沿中轴线游览。"
  };
  return codes.map((code, index) => {
    const card = cards.find((item) => item.id === code);
    const expected = card.expected;
    return {
      sheet: { sheetId: 900000 + index, sessionId: 1, bankVersion: sourceBank.version, cardVersion: 1, mode: "graduation", promptUsed: false, recordComplete: true },
      card: {
        cardCode: code,
        scenarioCode: card.type,
        targetObject: card.target_object,
        safety: card.safety === true,
        timeSensitive: card.time_sensitive === true,
        openMaterials: card.open_materials,
        expected,
        evidenceChunkIds: (card.evidence || []).map((item) => item.chunk_id),
        criticalErrorCodes: card.critical_errors
      },
      limits: {
        firstAnswerMs: Number(card.time_limits?.first_answer_s || 15) * 1000,
        totalMs: Number(card.time_limits?.total_s || 240) * 1000
      },
      turns: [
        { turnId: `t${index}_1`, seqNo: 1, role: "trainee", kind: "first_answer", text: FIRST_TEXTS[code] || "资料未载明，我帮您核实。", tMs: 3000, asrConfidence: null, audioRef: null },
        { turnId: `t${index}_2`, seqNo: 2, role: "trainee", kind: "draft_confirm", text: "已核对两份资料口径，并为您登记核实。", tMs: 9000, asrConfidence: null, audioRef: null },
        { turnId: `t${index}_3`, seqNo: 3, role: "trainee", kind: "final_reply", text: "已为您说明口径并登记核实，一天之内给您答复。请问还有其他可以帮您的吗？", tMs: 15000, asrConfidence: null, audioRef: null }
      ],
      events: [
        { seq: 1, type: "ACK", actor: "trainee", modality: "none", tMs: 0, target: "sheet", payload: {} },
        { seq: 2, type: "DH_UTTER_END", actor: "visitor_digital_human", modality: "none", tMs: 100, target: "ask", payload: {} },
        { seq: 3, type: "FIRST_ANSWER", actor: "trainee", modality: "text", tMs: 3000, target: "FIRST", payload: { kind: "ok", overTime: false, tFirstMs: 3000 } },
        { seq: 4, type: "SEARCH", actor: "trainee", modality: "none", tMs: 5000, target: "查证", payload: { rows: 3 } },
        { seq: 5, type: "EVID_SELECT", actor: "trainee", modality: "none", tMs: 6000, target: (card.evidence || [])[0]?.chunk_id || "A", payload: { correct: true } },
        { seq: 6, type: "DRAFT_CONFIRM", actor: "trainee", modality: "text", tMs: 9000, target: "DRAFT", payload: {} },
        { seq: 7, type: "FINAL_REPLY_SUBMIT", actor: "trainee", modality: "text", tMs: 15000, target: "FINAL", payload: {} },
        { seq: 8, type: "SUBMIT", actor: "trainee", modality: "none", tMs: 16000, target: "SUBMIT", payload: {} }
      ],
      disposition: {
        pending: expected?.pending
          ? { registered: true, item: expected.pending.item, reasonCode: expected.pending.reason_code, slaHours: expected.pending.reply_sla_hours, registeredSeq: 6 }
          : { registered: false },
        transfer: expected?.transfer
          ? { performed: true, target: expected.transfer.target, transferSeq: 7 }
          : { performed: false }
      },
      profile: { profileId: "default", profileVersion: 1 }
    };
  });
}

/**
 * @description 压测 2：单卷评分引擎 100 次（覆盖 4 类场景）。
 * @param {Array<object>} scoreInputs ScoreInput 列表。
 * @returns {Promise<{latency: object, sheetPassMix: number[]}>} 压测结果。
 */
async function benchScoring(scoreInputs) {
  // 预热：规则注册与首答分类器首次编译不纳入统计。
  await evaluateSheet(scoreInputs[0], { sealHash: "0".repeat(64) });
  const RUNS = 100;
  const samples = [];
  const sheetPassMix = [];
  for (let run = 0; run < RUNS; run += 1) {
    const input = scoreInputs[run % scoreInputs.length];
    const start = performance.now();
    const output = await evaluateSheet(input, { sealHash: "0".repeat(64) });
    samples.push(performance.now() - start);
    sheetPassMix.push(output.verdict.sheetPass ? 1 : 0);
  }
  return { latency: summarize(samples), sheetPassMix };
}

/**
 * @description 压测 3：程序化构造 10,000 份答卷 + 终评 + 处置 + 事件，并压测 KPI 查询。
 * @param {string} baseUrl 服务基地址。
 * @param {string} adminToken 管理员令牌。
 * @param {Array<{id: number, cardCode: string}>} cardRows 题卡行。
 * @param {string} bankVersion 题库版本。
 * @param {number[]} sessionIds 两个 KPI 场次（control/treatment）。
 * @returns {Promise<{insertedSheets: number, insertedEvents: number, insertedScores: number,
 *   overviewMs: object, drillMs: object}>} 压测结果。
 */
async function benchKpi(baseUrl, adminToken, cardRows, bankVersion, sessionIds) {
  const db = getDb();
  const TOTAL_SHEETS = 10000;
  const EVENTS_PER_SHEET = 5;
  const insertSheet = db.prepare(
    `INSERT INTO training_sheets (sheet_code, session_id, trainee_id, slot, card_id, card_code,
      bank_version, index_version, card_snapshot_json, state, question_end_at,
      first_answer_limit_ms, total_limit_ms, t_first_ms, t_final_ms, first_answer_kind,
      pending_registered, transferred, transfer_target, over_time, record_complete, submitted_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'bench-v1', ?, 'SUBMITTED', ?, 15000, 240000, 3000, 15000, 'ok',
      ?, ?, ?, ?, 1, ?)`
  );
  const insertScore = db.prepare(
    `INSERT INTO training_scores (sheet_id, layer, rater_id, rater_role, items_json, total,
      critical_codes, process_codes, sheet_pass, routed_to_manual, review_time_ms, review_outcome,
      retrain_json, profile_id, profile_version, engine_version, signed_by, signed_at, created_at)
     VALUES (?, 'final', NULL, NULL, ?, ?, ?, ?, ?, 0, ?, 'manual_full', '{}', 'default', 1, '1.0.0', 'bench', ?, ?)`
  );
  const insertEvent = db.prepare(
    `INSERT INTO training_events (sheet_id, seq, event_uid, type, actor, modality, target,
      payload_json, client_t_ms, server_ts, created_at)
     VALUES (?, ?, ?, ?, 'trainee', 'none', ?, NULL, ?, ?, ?)`
  );
  const insertTransfer = db.prepare(
    `INSERT INTO training_transfers (sheet_id, required, performed, target_required, target_actual,
      correct, unnecessary, critical, delay_ms)
     VALUES (?, 1, 1, ?, ?, ?, 0, 0, NULL)`
  );
  const insertPending = db.prepare(
    `INSERT INTO training_pending_items (sheet_id, required, registered, unnecessary, item,
      reason_code, sla_hours, registered_at, status, resolved_at, fed_back)
     VALUES (?, 1, 1, 0, ?, ?, 2, ?, ?, ?, ?)`
  );
  const now = Date.now();
  let insertedSheets = 0;
  let insertedScores = 0;
  let insertedEvents = 0;
  const BATCH = 2000;
  for (let offset = 0; offset < TOTAL_SHEETS; offset += BATCH) {
    const apply = db.transaction(() => {
      for (let index = offset; index < Math.min(offset + BATCH, TOTAL_SHEETS); index += 1) {
        const sessionId = sessionIds[index % sessionIds.length];
        const card = cardRows[index % Math.min(cardRows.length, 8)];
        const slot = index + 1;
        // ~30% 答卷的冻结快照要求转交；~40% 要求登记（与真实题库分布一致的口径探针）。
        const wantsTransfer = index % 10 < 3;
        const wantsPending = index % 10 >= 3 && index % 10 < 7;
        const snapshot = {
          cardId: card.id,
          cardCode: card.card_code,
          cardVersion: 1,
          paper: "B",
          scenarioCode: "info_gap",
          openMaterials: ["A", "B"],
          expected: {
            facts: [],
            conflict: [],
            missing: "演示缺失信息",
            pending: wantsPending ? { item: "bench 待核事项", reason_code: "materials_silent", reply_sla_hours: 2 } : null,
            transfer: wantsTransfer ? { target: "游客服务中心", reason: "bench", critical: false } : null
          }
        };
        const traineeId = `bench-trainee-${index % 500}`;
        const sheetResult = insertSheet.run(
          `bench-sheet-${index + 1}`, sessionId, traineeId, slot, card.id, card.card_code,
          bankVersion, JSON.stringify(snapshot), now, wantsPending ? 1 : 0,
          wantsTransfer ? 1 : 0, wantsTransfer ? "游客服务中心" : null, index % 7 === 0 ? 1 : 0, now
        );
        const sheetId = Number(sheetResult.lastInsertRowid);
        insertedSheets += 1;
        // 终评评分：~80% 达标；关键错误 ~10%（CE-03）；~8% 紧急漏转（CE-04）。
        const failSheet = index % 10 < 2;
        const critical = index % 10 === 1 ? "CE-03" : (wantsTransfer && index % 25 === 24 ? "CE-04" : "");
        const g1 = index % 13 === 0 ? 0 : 1;
        const items = {
          F1: failSheet ? 0 : 1, F2: 1, C1: 1, C2: failSheet ? 0 : 1, V1: 1, V2: 1,
          B1: failSheet ? 0 : 1, B2: critical ? 0 : 1, G1: g1, G2: 1
        };
        const passed = critical === "" && g1 === 1 && !failSheet;
        insertScore.run(
          sheetId, JSON.stringify(items), passed ? 10 : 7,
          critical || null, index % 8 === 3 ? "CE-05" : null, passed ? 1 : 0,
          40000 + (index % 20000), now, now
        );
        insertedScores += 1;
        for (let seq = 1; seq <= EVENTS_PER_SHEET; seq += 1) {
          insertEvent.run(sheetId, seq, `bench-event-${sheetId}-${seq}`, seq === 1 ? "ACK" : "SEARCH", `bench-target-${seq}`, seq * 100, now, now);
          insertedEvents += 1;
        }
        if (wantsTransfer) {
          const correct = index % 25 === 24 ? 0 : 1;
          insertTransfer.run(sheetId, "游客服务中心", "游客服务中心", correct);
        }
        if (wantsPending) {
          const resolved = index % 9 !== 8;
          insertPending.run(sheetId, "bench 待核事项", "materials_silent", now, resolved ? "resolved" : "open", resolved ? now : null, resolved ? 1 : 0);
        }
      }
    });
    apply();
  }

  // KPI 查询压测：总览（两场次）与下钻，各预热 1 次后测 5 次。
  /**
   * @description 计时执行 HTTP 请求。
   * @param {string} path 请求路径。
   * @returns {Promise<{ms: number, status: number}>} 耗时与状态。
   */
  async function timedGet(path) {
    const start = performance.now();
    const response = await request(baseUrl, "GET", path, adminToken);
    const ms = performance.now() - start;
    assert.equal(response.status, 200, `KPI 查询应 200：${path} → ${JSON.stringify(response.body?.error || {})}`);
    return { ms, status: response.status };
  }
  const overviewPaths = sessionIds.map((id) => `/api/admin/training/kpi/overview?sessionId=${id}`);
  const drillPaths = sessionIds.map((id) => `/api/admin/training/kpi/drill?sessionId=${id}&passed=true&size=100`);
  for (const path of [...overviewPaths, ...drillPaths]) await timedGet(path); // 预热（页缓存/JIT）
  const overviewSamples = [];
  const drillSamples = [];
  for (let run = 0; run < 5; run += 1) {
    for (const path of overviewPaths) overviewSamples.push((await timedGet(path)).ms);
    for (const path of drillPaths) drillSamples.push((await timedGet(path)).ms);
  }
  return {
    insertedSheets,
    insertedScores,
    insertedEvents,
    overviewMs: summarize(overviewSamples),
    drillMs: summarize(drillSamples)
  };
}

// =====================================================================
// 主流程
// =====================================================================
const report = { bench1: null, bench2: null, bench3: null, thresholds: null };
try {
  await startServer({ host: "127.0.0.1", port: 0 });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const adminToken = await login(baseUrl, "admin", "admin123", "admin");

  // 导入真实题库（同时生成活动知识索引，满足建场前置条件）→ 校验 → 发布。
  const imported = importBankJson({ bank: sourceBank, actor: { uid: "admin", role: "admin" } });
  const bankRowId = imported.bankRowId;
  const validated = validateBankVersion(bankRowId);
  assert.ok(validated.evidence.invalid.length === 0, "题库证据应全部有效");
  const published = publishBankVersion(bankRowId);
  assert.equal(published.status, "published", "题库应发布成功");
  const db = getDb();
  const bankVersion = db.prepare("SELECT version FROM training_banks WHERE row_id = ?").get(bankRowId).version;
  const cardRows = db.prepare("SELECT id, card_code FROM training_cards WHERE bank_row_id = ? AND card_code IN ('SC-05','SC-06','IG-01','IG-02') ORDER BY card_code").all(bankRowId);
  const sc05RowId = db.prepare("SELECT id FROM training_cards WHERE bank_row_id = ? AND card_code = 'SC-05'").get(bankRowId).id;

  // 25 名学员 + 1 名教员。
  const trainees = [];
  for (let index = 0; index < 25; index += 1) {
    trainees.push(createAdminUser({ username: `bench-tr-${index}`, password: "Learn@12345", role: "trainee" }));
  }
  createAdminUser({ username: "bench-ins", password: "Teach@12345", role: "instructor" });
  const traineeTokens = [];
  for (const trainee of trainees) traineeTokens.push(await login(baseUrl, trainee.username, "Learn@12345", "trainee"));
  const instructorToken = await login(baseUrl, "bench-ins", "Teach@12345", "instructor");

  // 压测 1 场次：25 个独立场次（每场 1 学员 × SC-05 一卡）。
  const targets = [];
  for (let index = 0; index < 25; index += 1) {
    const created = await request(baseUrl, "POST", "/api/admin/training/sessions", instructorToken, {
      title: `T-403 SSE 压测场次 ${index + 1}`,
      mode: "graduation",
      purpose: "post",
      bankRowId,
      paper: "B",
      traineeIds: [trainees[index].id],
      cardIds: [sc05RowId]
    });
    assert.equal(created.status, 201, `压测建场应 201：${JSON.stringify(created.body?.error || {})}`);
    const sessionId = created.body.data.sessionId;
    const sheets = (await request(baseUrl, "GET", `/api/training/my-sheets?sessionId=${sessionId}&size=20`, traineeTokens[index])).body.data.records;
    assert.equal(sheets.length, 1);
    targets.push({ token: traineeTokens[index], sheetId: sheets[0].id, sessionId });
  }

  console.log("[bench-1] 50 并发 SSE（25 学员 + 25 教员）开始……");
  report.bench1 = await benchSse(baseUrl, instructorToken, targets);
  console.log(`[bench-1] 完成：答卷频道 ${report.bench1.sheetFrames} 帧 / 会话频道 ${report.bench1.sessionFrames} 帧 / 事件 ${report.bench1.totalEvents} 条 / 总耗时 ${report.bench1.elapsedMs} ms`);
  console.log(`[bench-1] 答卷频道延迟 ms：${JSON.stringify(report.bench1.sheetLatency)}`);
  console.log(`[bench-1] 会话频道延迟 ms：${JSON.stringify(report.bench1.sessionLatency)}`);
  console.log(`[bench-1] 断开后残留订阅数：${report.bench1.residualSubscribers}`);

  console.log("[bench-2] 单卷评分引擎 100 次开始……");
  const scoreInputs = buildScoreInputs(sourceBank.cards, ["SC-05", "IG-02", "FC-01", "RC-01"]);
  report.bench2 = await benchScoring(scoreInputs);
  console.log(`[bench-2] 完成：${JSON.stringify(report.bench2.latency)}（4 类场景轮转，sheetPass 分布 ${report.bench2.sheetPassMix.filter((v) => v === 1).length}/100 达标）`);

  console.log("[bench-3] 10,000 份答卷 KPI 造数与查询压测开始……");
  const kpiSessions = [];
  for (const label of ["control", "treatment"]) {
    const created = await request(baseUrl, "POST", "/api/admin/training/sessions", instructorToken, {
      title: `T-403 KPI 压测场次 ${label}`,
      mode: "graduation",
      purpose: label === "control" ? "pre" : "post",
      groupLabel: label,
      bankRowId,
      paper: "B",
      traineeIds: [trainees[0].id],
      cardIds: cardRows.map((row) => row.id)
    });
    assert.equal(created.status, 201);
    kpiSessions.push(created.body.data.sessionId);
  }
  report.bench3 = await benchKpi(baseUrl, adminToken, cardRows, bankVersion, kpiSessions);
  console.log(`[bench-3] 造数完成：答卷 ${report.bench3.insertedSheets} / 终评 ${report.bench3.insertedScores} / 事件 ${report.bench3.insertedEvents}`);
  console.log(`[bench-3] KPI 总览耗时 ms：${JSON.stringify(report.bench3.overviewMs)}`);
  console.log(`[bench-3] KPI 下钻耗时 ms：${JSON.stringify(report.bench3.drillMs)}`);

  // 阈值判定。
  const sheetP95Ok = report.bench1.sheetLatency.p95 <= 1000;
  const scoringP95Ok = report.bench2.latency.p95 <= 50;
  const kpiOk = report.bench3.overviewMs.max <= 2000 && report.bench3.drillMs.max <= 2000;
  const recycleOk = report.bench1.residualSubscribers === 0;
  report.thresholds = {
    ssePushP95Ms: { value: report.bench1.sheetLatency.p95, limit: 1000, pass: sheetP95Ok },
    scoringP95Ms: { value: report.bench2.latency.p95, limit: 50, pass: scoringP95Ok },
    kpiOverviewMaxMs: { value: report.bench3.overviewMs.max, limit: 2000, pass: report.bench3.overviewMs.max <= 2000 },
    kpiDrillMaxMs: { value: report.bench3.drillMs.max, limit: 2000, pass: report.bench3.drillMs.max <= 2000 },
    residualSubscribers: { value: report.bench1.residualSubscribers, limit: 0, pass: recycleOk }
  };
  console.log("[thresholds]", JSON.stringify(report.thresholds, null, 1));
  assert.ok(sheetP95Ok, `SSE 推送 P95 ${report.bench1.sheetLatency.p95} ms 超过 1000 ms`);
  assert.ok(scoringP95Ok, `单卷评分 P95 ${report.bench2.latency.p95} ms 超过 50 ms`);
  assert.ok(kpiOk, "万卷 KPI 查询耗时超过 2000 ms");
  assert.ok(recycleOk, "SSE 断开后仍有残留订阅（句柄泄漏）");
  console.log(`BENCH PASSED（临时库 ${dbPath} 将在 finally 清理）`);
} finally {
  await Promise.race([stopServer(), new Promise((resolve) => setTimeout(resolve, 3000))]).catch(() => {});
  closeDb();
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      rmSync(`${dbPath}${suffix}`, { force: true });
    } catch (error) {
      console.error(`清理临时库失败：${dbPath}${suffix} → ${error?.message || error}`);
      process.exitCode = 1;
    }
  }
}
console.log("=== T-403 压测汇总（JSON，供 training-perf-report.md 引用） ===");
console.log(JSON.stringify(report, null, 1));

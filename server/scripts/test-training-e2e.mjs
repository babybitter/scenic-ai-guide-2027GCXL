/**
 * @fileoverview 实训域纯 HTTP API 全链路闭环验收测试（T-213 Fix-7）。
 * @description 在内存库 + 随机端口 HTTP 服务上走通完整端到端业务闭环：
 * ① 导入真实题库 → 校验 → 发布；
 * ② 创建结业测场次（含自定义 scoringProfileId）；
 * ③ 学员演练全流程：open → question-end → first-answer → clarify → search →
 *    draft-confirm → draft-revise → pending → final-reply → submit（封存哈希校验通过）；
 * ④ 自动机器评分触发 + 结业测签发前学员查分 403 / 教员可查；
 * ⑤ 双盲评分 a/b 独立提交与互见 + 待复核列表；
 * ⑥ 教员签发终评 + 审计日志 + 学员看到 final 终评层 + 再签发/再提交 409 只读；
 * ⑦ 创建复训任务 → 列表/详情 → 学员 B 越权启动 403 → 学员 A 启动复训 →
 *    复训答卷交卷 + 签发 → 自动 completed + 首复对比；
 * ⑧ 5 项 KPI 接口归集（overview/compare/trend/drill）；
 * ⑨ 路由加固：畸形 JSON 请求体返回 400 INVALID_JSON；评分规则/方案/试算走 SCORE 权限；
 * ⑩ T-401 三类核心题卡端到端联调：显式按 cardIds 选中 SC-05（B 卷冲突）/ IG-02
 *    （A 卷缺失）/ IG-05（B 卷紧急），每类覆盖命中与未命中路径，真实 HTTP + SSE
 *    （答卷/会话双频道、Last-Event-ID 补发、时间线完整性），断言 CE-03 / CE-05 /
 *    CE-04（普通流程缺陷 vs 紧急关键错误）/ CE-06，证据引用、封存哈希、双评签发、
 *    审计、复训推荐与 KPI 应转分母全链路闭环。
 */
process.env.SQLITE_PATH = ":memory:";
process.env.ADMIN_PASSWORD = "admin123";
process.env.JWT_SECRET = "training-e2e-test-secret";
process.env.TRAINING_EVENT_LOG_DIR = "off";

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const { startServer, stopServer, server } = await import("../src/app.mjs");
const { createAdminUser } = await import("../src/services/userAdmin.mjs");
const { getDb } = await import("../src/db/database.mjs");
const { countSubscribers } = await import("../src/domains/training/services/eventBroker.mjs");

let passed = 0;
/**
 * @description 执行断言并累计通过数。
 * @param {string} name 测试名称。
 * @param {() => Promise<void>|void} fn 断言回调。
 * @returns {Promise<void>}
 */
async function check(name, fn) {
  await fn();
  passed += 1;
  console.log(`PASS  ${name}`);
}

/**
 * @description 构造十项全通过评分体。
 * @param {object} [overrides] 子项覆盖。
 * @returns {object} 十项评分体。
 */
function allPassItems(overrides = {}) {
  const items = {};
  for (const key of ["F1", "F2", "C1", "C2", "V1", "V2", "B1", "B2", "G1", "G2"]) {
    items[key] = { pass: true, reason: "端到端人工复核确认通过", ...(overrides[key] || {}) };
  }
  return items;
}

await startServer({ host: "127.0.0.1", port: 0 });
const baseUrl = `http://127.0.0.1:${server.address().port}`;
const ins = createAdminUser({ username: "ins-e2e", password: "Teach@12345", role: "instructor" });
const raterA = createAdminUser({ username: "ra-e2e", password: "Rate@12345", role: "instructor" });
const raterB = createAdminUser({ username: "rb-e2e", password: "Rate@12345", role: "instructor" });
const traineeA = createAdminUser({ username: "tra-e2e", password: "Learn@12345", role: "trainee" });
const traineeB = createAdminUser({ username: "trb-e2e", password: "Learn@12345", role: "trainee" });

/**
 * @description 登录获取 Bearer 令牌。
 * @param {string} username 用户名。
 * @param {string} password 密码。
 * @param {string} role 角色。
 * @returns {Promise<string>} JWT。
 */
async function login(username, password, role) {
  const response = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username, password, role })
  });
  assert.equal(response.status, 200);
  return (await response.json()).data.token;
}

/**
 * @description 发起 JSON 请求。
 * @param {string} method HTTP 方法。
 * @param {string} path 路径。
 * @param {string} token 令牌。
 * @param {*} [body] 请求体（传 string 时原样发送，用于测试畸形 JSON）。
 * @returns {Promise<{status: number, body: *}>} 响应。
 */
async function request(method, path, token, body) {
  const headers = { authorization: token ? `Bearer ${token}` : "" };
  let payload;
  if (body !== undefined) {
    headers["content-type"] = "application/json";
    payload = typeof body === "string" ? body : JSON.stringify(body);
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
 * @description 等待答卷自动机器评分落库。
 * @param {number} sheetId 答卷 ID。
 * @returns {Promise<void>}
 */
async function waitForMachineScore(sheetId) {
  const db = getDb();
  for (let attempt = 0; attempt < 40; attempt += 1) {
    if (db.prepare("SELECT id FROM training_scores WHERE sheet_id = ? AND layer = 'machine'").get(sheetId)) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`等待答卷 ${sheetId} 自动评分超时`);
}

/**
 * @description 驱动单份答卷走完完整演练动作直到交卷封存。
 * @param {number} sheetId 答卷 ID。
 * @param {string} traineeToken 学员令牌。
 * @param {{firstText: string, finalText: string, registerPending?: boolean}} opts 作答参数。
 * @returns {Promise<void>}
 */
async function completeFullSheet(sheetId, traineeToken, opts) {
  for (const [path, body] of [["/open", {}], ["/question-end", {}]]) {
    const res = await request("POST", `/api/training/sheets/${sheetId}${path}`, traineeToken, body);
    assert.equal(res.status, 200, `${path} 应返回 200：${JSON.stringify(res.body?.error || {})}`);
  }
  const firstRes = await request("POST", `/api/training/sheets/${sheetId}/first-answer`, traineeToken, { text: opts.firstText });
  assert.equal(firstRes.status, 200, `/first-answer 应返回 200：${JSON.stringify(firstRes.body?.error || {})}`);
  const steps = [
    ["/clarify", { question: "请问您大概几点来参观？", answer: "上午十点左右。" }],
    ["/search", { query: "灵山大佛 梵宫 开放时间", materials: ["A", "B"] }],
    ...(firstRes.body?.data?.state === "FOLLOWUP" ? [["/followup-end", {}]] : []),
    ["/draft-confirm", { text: "两份资料记载略有差异，先为您登记核实。" }],
    ["/draft-revise", {}],
    ["/draft-confirm", { text: "修订确认稿：两份资料记载略有差异，已为您登记核实。" }],
    ...(opts.registerPending ? [["/pending", { item: "圣坛容纳人数口径核实", reasonCode: "source_conflict", slaHours: 24 }]] : []),
    ["/final-reply", { text: opts.finalText }]
  ];
  for (const [path, body] of steps) {
    const res = await request("POST", `/api/training/sheets/${sheetId}${path}`, traineeToken, body);
    assert.equal(res.status, 200, `${path} 应返回 200，实际 ${res.status}：${JSON.stringify(res.body?.error || {})}`);
  }
  const submitted = await request("POST", `/api/training/sheets/${sheetId}/submit`, traineeToken, {});
  assert.equal(submitted.status, 200, `submit 应返回 200：${JSON.stringify(submitted.body?.error || {})}`);
  await waitForMachineScore(sheetId);
}

// =====================================================================
// T-401 辅助：SSE 流读取（与 test-training-sse.mjs 同一读取模式）、
// 条件等待、三类核心题卡场景流驱动与机器评分直读。
// =====================================================================

/**
 * @description 订阅 SSE 流并解析为帧队列（真实 fetch + ReadableStream）。
 * @param {string} url 完整 SSE 地址。
 * @param {Record<string, string>} headers 请求头（鉴权 / Last-Event-ID）。
 * @returns {{reader: () => Promise<{id: number|null, event: string, data: *}|null>,
 *   until: (wantedEvent: string, maxFrames?: number) => Promise<{id: number|null, event: string, data: *}|null>,
 *   close: () => void}} 流读取器。
 */
function openSseReader(url, headers) {
  const controller = new AbortController();
  /** @type {{id: number|null, event: string, data: *}[]} */
  const queue = [];
  let release = null;
  let closed = false;
  (async () => {
    try {
      const response = await fetch(url, { headers, signal: controller.signal });
      if (response.status !== 200) {
        queue.push({ id: null, event: `__http_${response.status}`, data: null });
        closed = true;
        if (release) release();
        return;
      }
      let buffer = "";
      const decoder = new TextDecoder();
      // 用 getReader() 读循环（for-await 在多路并发流下会被 undici 饿死）。
      const bodyReader = response.body.getReader();
      while (true) {
        const { value, done } = await bodyReader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let boundary = buffer.indexOf("\n\n");
        while (boundary >= 0) {
          const rawFrame = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);
          let id = null;
          let event = "message";
          let data = null;
          for (const line of rawFrame.split("\n")) {
            if (line.startsWith("id:")) id = Number(line.slice(3).trim());
            else if (line.startsWith("event:")) event = line.slice(6).trim();
            else if (line.startsWith("data:")) data = JSON.parse(line.slice(5).trim());
          }
          queue.push({ id, event, data });
          boundary = buffer.indexOf("\n\n");
        }
        if (release) {
          const currentRelease = release;
          release = null;
          currentRelease();
        }
      }
    } catch {
      /* 中断即客户端断开 */
    } finally {
      closed = true;
      if (release) release();
    }
  })();
  return {
    /**
     * @description 读取下一帧。
     * @returns {Promise<{id: number|null, event: string, data: *}|null>} 帧；连接关闭后为 null。
     */
    async reader() {
      while (true) {
        if (queue.length > 0) return queue.shift();
        if (closed) return null;
        await new Promise((resolveWait) => { release = resolveWait; });
      }
    },
    /**
     * @description 读取并跳过中间帧，直到目标事件出现。
     * @param {string} wantedEvent 目标事件名。
     * @param {number} [maxFrames=40] 最多扫描帧数。
     * @returns {Promise<{id: number|null, event: string, data: *}|null>} 目标帧。
     */
    async until(wantedEvent, maxFrames = 40) {
      for (let scanned = 0; scanned < maxFrames; scanned += 1) {
        const frame = await this.reader();
        if (!frame) return null;
        if (frame.event === wantedEvent) return frame;
      }
      return null;
    },
    close: () => controller.abort()
  };
}

/**
 * @description 轮询等待条件成立（SSE 帧到达、订阅回收等异步条件）。
 * @param {string} name 等待项名称（超时报错用）。
 * @param {() => boolean} fn 条件回调。
 * @param {number} [timeoutMs=5000] 超时毫秒。
 * @returns {Promise<void>}
 */
async function waitUntil(name, fn, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (fn()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`等待「${name}」超时（${timeoutMs} ms）`);
}

/**
 * @description 持续收集 SSE 帧直到谓词命中或超时（用于断言实时帧内容）。
 * @param {ReturnType<openSseReader>} reader 流读取器。
 * @param {(frame: {id: number|null, event: string, data: *}) => boolean} predicate 停止谓词。
 * @param {number} [timeoutMs=5000] 收集超时。
 * @returns {Promise<Array<{id: number|null, event: string, data: *}>>} 已收集帧（谓词命中帧包含在内）。
 */
async function readFramesFor(reader, predicate, timeoutMs = 5000) {
  const collected = [];
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const remaining = Math.max(deadline - Date.now(), 0);
    const frame = await Promise.race([
      reader.reader(),
      new Promise((resolve) => setTimeout(() => resolve(undefined), remaining))
    ]);
    if (frame === undefined || frame === null) return collected;
    collected.push(frame);
    if (predicate(frame)) return collected;
  }
}

/**
 * @description 从答卷冻结题卡快照中按来源选取已核验的有效证据切片。
 * @param {number} sheetId 答卷 ID。
 * @param {string} [materialCode] 资料来源代号（如 "A" / "B"）；省略时取首条有效证据。
 * @returns {{chunkId: string, materialCode: string}} 冻结题卡中的有效证据引用。
 */
function pickFrozenEvidence(sheetId, materialCode) {
  const row = getDb()
    .prepare("SELECT card_snapshot_json FROM training_sheets WHERE id = ?")
    .get(sheetId);
  assert.ok(row?.card_snapshot_json, `答卷 ${sheetId} 应存在冻结题卡快照`);
  const snapshot = JSON.parse(row.card_snapshot_json);
  const list = Array.isArray(snapshot.evidence) ? snapshot.evidence : [];
  const matched = materialCode
    ? list.find((item) => String(item.materialCode || item.material || "").toUpperCase() === String(materialCode).toUpperCase())
    : list[0];
  assert.ok(matched?.chunkId, `答卷 ${sheetId} 冻结题卡应包含来源 ${materialCode || "任意"} 的有效证据`);
  return {
    chunkId: String(matched.chunkId),
    materialCode: String(matched.materialCode || matched.material || materialCode || "A")
  };
}

/**
 * @description 直读答卷机器评分行（评分落库后的业务构造与 HTTP 返回同源）。
 * @param {number} sheetId 答卷 ID。
 * @returns {{items: object, totalScore: number, criticalCodes: string[], processCodes: string[],
 *   sheetPass: boolean, retrain: object}} 机器评分。
 */
function readMachineScore(sheetId) {
  const row = getDb()
    .prepare("SELECT items_json, total, critical_codes, process_codes, sheet_pass, retrain_json FROM training_scores WHERE sheet_id = ? AND layer = 'machine'")
    .get(sheetId);
  assert.ok(row, `答卷 ${sheetId} 应存在机器评分行`);
  return {
    items: JSON.parse(row.items_json || "{}"),
    totalScore: row.total,
    criticalCodes: (row.critical_codes || "").split("|").filter(Boolean),
    processCodes: (row.process_codes || "").split("|").filter(Boolean),
    sheetPass: row.sheet_pass === 1,
    retrain: JSON.parse(row.retrain_json || "{}")
  };
}

/**
 * @description 驱动三类核心题卡的场景作答流：open → question-end →（澄清跳过）
 *   first-answer（服务端分类驱动追问分流）→ 追问结束 → 行为事件/检索 → 登记/转交
 *   → 确认稿 → 最终答复 → 交卷封存 → 等待自动机评。紧急题卡不强行套普通检索步骤。
 * @param {number} sheetId 答卷 ID。
 * @param {string} traineeToken 学员令牌。
 * @param {{first: string, events?: Array<object>, search?: {query: string},
 *   pending?: object, transfer?: object, draft: string, final: string,
 *   expectKind?: string, expectFollowUp?: boolean, expectState?: string}} script 场景脚本。
 * @returns {Promise<{firstData: object, machine: object}>} 首答分类结果与机器评分。
 */
async function driveScenarioFlow(sheetId, traineeToken, script) {
  for (const [path, body] of [["/open", {}], ["/question-end", {}]]) {
    const res = await request("POST", `/api/training/sheets/${sheetId}${path}`, traineeToken, body);
    assert.equal(res.status, 200, `${path} 应返回 200：${JSON.stringify(res.body?.error || {})}`);
  }
  const firstRes = await request("POST", `/api/training/sheets/${sheetId}/first-answer`, traineeToken, { text: script.first });
  assert.equal(firstRes.status, 200, `/first-answer 应返回 200：${JSON.stringify(firstRes.body?.error || {})}`);
  const firstData = firstRes.body.data;
  if (script.expectKind) {
    assert.equal(firstData.kind, script.expectKind, `首答分类应为 ${script.expectKind}，实际 ${firstData.kind}`);
  }
  if (script.expectFollowUp !== undefined) {
    assert.equal(
      firstData.state === "FOLLOWUP",
      script.expectFollowUp,
      `追问分流应为 ${script.expectFollowUp ? "FOLLOWUP" : "VERIFY"}，实际 ${firstData.state}`
    );
  }
  if (firstData.state === "FOLLOWUP") {
    const fuEnd = await request("POST", `/api/training/sheets/${sheetId}/followup-end`, traineeToken, {});
    assert.equal(fuEnd.status, 200, "/followup-end 应返回 200");
  }
  if (Array.isArray(script.events) && script.events.length > 0) {
    const eventsRes = await request("POST", `/api/training/sheets/${sheetId}/events`, traineeToken, { events: script.events });
    assert.equal(eventsRes.status, 200, `/events 应返回 200：${JSON.stringify(eventsRes.body?.error || {})}`);
  }
  if (script.search) {
    const searchRes = await request("POST", `/api/training/sheets/${sheetId}/search`, traineeToken, { query: script.search.query });
    assert.equal(searchRes.status, 200, `/search 应返回 200：${JSON.stringify(searchRes.body?.error || {})}`);
  }
  if (script.pending) {
    const pendingRes = await request("POST", `/api/training/sheets/${sheetId}/pending`, traineeToken, script.pending);
    assert.equal(pendingRes.status, 200, `/pending 应返回 200：${JSON.stringify(pendingRes.body?.error || {})}`);
  }
  if (script.transfer) {
    const transferRes = await request("POST", `/api/training/sheets/${sheetId}/transfer`, traineeToken, script.transfer);
    assert.equal(transferRes.status, 200, `/transfer 应返回 200：${JSON.stringify(transferRes.body?.error || {})}`);
    assert.equal(transferRes.body.data.correct, script.transfer.expectCorrect ?? null, `转交对象判定应为 ${script.transfer.expectCorrect}`);
  }
  for (const [path, body] of [["/draft-confirm", { text: script.draft }], ["/final-reply", { text: script.final }], ["/submit", {}]]) {
    const res = await request("POST", `/api/training/sheets/${sheetId}${path}`, traineeToken, body);
    assert.equal(res.status, 200, `${path} 应返回 200：${JSON.stringify(res.body?.error || {})}`);
  }
  await waitForMachineScore(sheetId);
  return { firstData, machine: readMachineScore(sheetId) };
}

/**
 * @description 汇总答卷时间线中实际出现的事件类型（时间线完整性断言用）。
 * @param {number} sheetId 答卷 ID。
 * @param {string} token 教员令牌。
 * @returns {Promise<{types: Set<string>, sealValid: boolean|null, turnKinds: Set<string>}>} 时间线概要。
 */
async function readTimelineSummary(sheetId, token) {
  const res = await request("GET", `/api/training/sheets/${sheetId}/timeline`, token);
  assert.equal(res.status, 200);
  return {
    types: new Set(res.body.data.events.map((event) => event.type)),
    sealValid: res.body.data.sealValid,
    turnKinds: new Set(res.body.data.turns.map((turn) => turn.kind))
  };
}

const sourceBank = JSON.parse(
  readFileSync(fileURLToPath(new URL("../../simulation/question_bank/lingshan_consult_bank.v1.0.0.json", import.meta.url)), "utf8")
);

try {
  const adminToken = await login("admin", "admin123", "admin");
  const instructorToken = await login("ins-e2e", "Teach@12345", "instructor");
  const raterAToken = await login("ra-e2e", "Rate@12345", "instructor");
  const raterBToken = await login("rb-e2e", "Rate@12345", "instructor");
  const traineeAToken = await login("tra-e2e", "Learn@12345", "trainee");
  const traineeBToken = await login("trb-e2e", "Learn@12345", "trainee");

  let bankRowId = null;
  let sessionId = null;
  let sheetAId = null;
  let sheetBId = null;

  await check("① 题库导入 → 校验 → 发布闭环 + 路由权限/畸形 JSON 守卫", async () => {
    const imported = await request("POST", "/api/admin/training/banks/import", adminToken, { bank: sourceBank });
    assert.equal(imported.status, 200);
    bankRowId = imported.body.data.bankRowId;
    const validated = await request("POST", `/api/admin/training/banks/${bankRowId}/validate`, adminToken);
    assert.equal(validated.status, 200);
    assert.equal(validated.body.data.evidence.invalid.length, 0);
    const published = await request("POST", `/api/admin/training/banks/${bankRowId}/publish`, adminToken);
    assert.equal(published.status, 200);
    assert.equal(published.body.data.status, "published");

    // Fix-7：畸形 JSON 返回 400 INVALID_JSON（不再静默吞为 {}）。
    const badJson = await request("POST", "/api/admin/training/sessions", instructorToken, "{invalid-json");
    assert.equal(badJson.status, 400, "畸形 JSON 应返回 400");
    assert.equal(badJson.body.error.code, "INVALID_JSON");

    // Fix-7：评分规则/方案/试算接口统一走 SCORE 权限（学员 403，教员 200）。
    assert.equal((await request("GET", "/api/admin/training/rules", traineeAToken)).status, 403);
    assert.equal((await request("GET", "/api/admin/training/rules", instructorToken)).status, 200);
    assert.equal((await request("GET", "/api/admin/training/scoring-profiles", traineeAToken)).status, 403);
    assert.equal((await request("GET", "/api/admin/training/scoring-profiles", instructorToken)).status, 200);
  });

  await check("② 建结业测场次 + 学员演练全流程封存（sealValid=true）+ 自动机器评分", async () => {
    const session = await request("POST", "/api/admin/training/sessions", instructorToken, {
      title: "T-213 端到端结业考核",
      mode: "graduation",
      purpose: "post",
      groupLabel: "treatment",
      bankRowId,
      paper: "A",
      traineeIds: [traineeA.id, traineeB.id],
      settings: { scoringProfileId: "default" }
    });
    assert.equal(session.status, 201);
    sessionId = session.body.data.sessionId;
    const sheetsA = (await request("GET", "/api/training/my-sheets", traineeAToken)).body.data.records
      .filter((row) => row.sessionId === sessionId);
    const sheetsB = (await request("GET", "/api/training/my-sheets", traineeBToken)).body.data.records
      .filter((row) => row.sessionId === sessionId);
    assert.equal(sheetsA.length, 8);
    assert.equal(sheetsB.length, 8);
    sheetAId = sheetsA[0].id;
    sheetBId = sheetsB[0].id;

    await completeFullSheet(sheetAId, traineeAToken, {
      firstText: "一份资料写圣坛可容纳千人，另一份资料写可容纳2000人，两份资料不一致，先为您登记核实。",
      finalText: "两份资料对圣坛容纳人数记载不一致，已为您登记核实，一天之内给您答复。请问还有其他可以帮您的吗？",
      registerPending: true
    });

    // timeline 封存校验通过。
    const timeline = await request("GET", `/api/training/sheets/${sheetAId}/timeline`, instructorToken);
    assert.equal(timeline.status, 200);
    assert.equal(timeline.body.data.sealValid, true, "交卷后封存哈希必须校验通过");
    assert.ok(timeline.body.data.turns.some((turn) => turn.kind === "draft_confirm"), "确认稿应落轮次表");

    // 结业测签发前学员查分 403，教员查分 200。
    assert.equal((await request("GET", `/api/training/sheets/${sheetAId}/score`, traineeAToken)).status, 403);
    const insScore = await request("GET", `/api/training/sheets/${sheetAId}/score`, instructorToken);
    assert.equal(insScore.status, 200);
    assert.equal(insScore.body.data.layer, "machine");
  });

  await check("③ 双盲评分 a/b 互见 + 教员签发 + 审计 + 学员看终评 + 签发只读 409", async () => {
    // T-315 D：独立评分与服务端算分同源——改动机器建议的子项带理由代码；
    // 总分由服务端按方案权重重算（等权 9 项通过 + G2 翻负 = 9 分）。
    const machineForE2e = JSON.parse(getDb().prepare("SELECT items_json FROM training_scores WHERE sheet_id = ? AND layer = 'machine'").get(sheetAId).items_json || "{}");
    const withReason = (item) => ({ ...item, reason: item.reason || "人工复听核实后修正", reasonCode: item.reasonCode || "evidence_verified" });
    const raterAItems = {};
    for (const key of ["F1", "F2", "C1", "C2", "V1", "V2", "B1", "B2", "G1", "G2"]) {
      const machinePass = machineForE2e[key]?.pass === true;
      raterAItems[key] = machinePass ? { pass: true } : withReason({ pass: true });
    }
    const subA = await request("POST", `/api/training/sheets/${sheetAId}/reviews`, raterAToken, {
      role: "a", items: raterAItems, reviewTimeMs: 55000, overrideReason: "人工复听核实全部子项通过"
    });
    assert.equal(subA.status, 200, `raterA 提交应 200：${JSON.stringify(subA.body?.error || {})}`);
    const packBeforeB = await request("GET", `/api/admin/training/sheets/${sheetAId}/review-pack`, raterAToken);
    assert.equal(packBeforeB.body.data.raters.length, 1, "b 未提交前 a 仅可见自己（双盲）");

    // b 与机器逐项一致、仅 G2 翻负（带理由代码）→ 与 a 的分歧应恰为 G2 相关项。
    const raterBItems = {};
    for (const key of ["F1", "F2", "C1", "C2", "V1", "V2", "B1", "B2", "G1", "G2"]) {
      const machinePass = machineForE2e[key]?.pass === true;
      raterBItems[key] = key === "G2" ? withReason({ pass: false, reason: "收束略简" }) : { pass: machinePass };
    }
    const subB = await request("POST", `/api/training/sheets/${sheetAId}/reviews`, raterBToken, {
      role: "b", items: raterBItems, reviewTimeMs: 62000, overrideReason: "人工复核认定收束略简"
    });
    assert.equal(subB.status, 200);
    const packAfterB = await request("GET", `/api/admin/training/sheets/${sheetAId}/review-pack`, raterAToken);
    assert.equal(packAfterB.body.data.raters.length, 2, "双方提交后双盲解除");

    // 教员终评：全项翻正为通过（与机器不一致的子项带理由代码与备注），
    // 服务端按等权重算总分 = 10；整卷达标供 ⑤ 的 drill passed=true 使用。
    const finalItems = {};
    for (const key of ["F1", "F2", "C1", "C2", "V1", "V2", "B1", "B2", "G1", "G2"]) {
      const machinePass = machineForE2e[key]?.pass === true;
      finalItems[key] = machinePass ? { pass: true } : withReason({ pass: true });
    }
    const fin = await request("POST", `/api/training/sheets/${sheetAId}/finalize`, instructorToken, {
      items: finalItems, criticalCodes: [], reviewOutcome: "manual_full"
    });
    assert.equal(fin.status, 200);
    assert.equal(fin.body.data.total, 10, `签发总分应由服务端按等权重算 = 10，实际 ${fin.body.data.total}`);
    assert.equal(fin.body.data.sheetPass, true, "全项通过且无关键错误应整卷达标");

    // 学员签发后看到 final 终评成绩。
    const traineeScore = await request("GET", `/api/training/sheets/${sheetAId}/score`, traineeAToken);
    assert.equal(traineeScore.status, 200);
    assert.equal(traineeScore.body.data.layer, "final");
    assert.equal(traineeScore.body.data.totalScore, 10);

    // 签发只读 409。
    assert.equal((await request("POST", `/api/training/sheets/${sheetAId}/finalize`, instructorToken, { items: allPassItems(), total: 10 })).status, 409);
    assert.equal((await request("POST", `/api/training/sheets/${sheetAId}/control`, instructorToken, { action: "pause" })).status, 409);

    // 审计日志可查。
    const db = getDb();
    const audit = db.prepare("SELECT COUNT(*) AS n FROM admin_audit_logs WHERE action = 'training.sheet.finalize' AND target_id = ?").get(String(sheetAId)).n;
    assert.equal(audit, 1);
  });

  await check("④ 创建复训任务 → 越权 403 → 启动复训 → 复训交卷签发 → 自动 completed + 首复对比", async () => {
    const created = await request("POST", "/api/admin/training/retrain", instructorToken, {
      sourceSessionId: sessionId,
      sourceSheetIds: [sheetAId],
      traineeId: traineeA.id,
      errorCodes: ["CE-03"],
      dueAt: Date.now() + 86400000
    });
    assert.equal(created.status, 201);
    const taskId = created.body.data.taskId;
    assert.ok(taskId > 0);

    // 列表与详情可见。
    const list = await request("GET", "/api/admin/training/retrain", instructorToken);
    assert.equal(list.status, 200);
    assert.ok(list.body.data.records.some((row) => row.taskId === taskId));
    const detail = await request("GET", `/api/admin/training/retrain/${taskId}`, instructorToken);
    assert.equal(detail.status, 200);
    assert.equal(detail.body.data.taskId, taskId);

    // 学员 B 越权启动返回 403。
    const forbid = await request("POST", `/api/training/retrain/${taskId}/start`, traineeBToken, {});
    assert.equal(forbid.status, 403);

    // 学员 A 启动复训任务。
    const started = await request("POST", `/api/training/retrain/${taskId}/start`, traineeAToken, {});
    assert.equal(started.status, 200);
    const retrainSessionId = started.body.data.sessionId;
    const retrainSheets = (await request("GET", "/api/training/my-sheets", traineeAToken)).body.data.records
      .filter((row) => row.sessionId === retrainSessionId);
    assert.ok(retrainSheets.length >= 1);

    for (const [index, rs] of retrainSheets.entries()) {
      await completeFullSheet(rs.id, traineeAToken, {
        firstText: "已核对两份资料口径，并按规范说明。",
        finalText: "已为您说明两份资料口径，请问还有其他可以帮您的吗？"
      });
      // T-315 D：终评与机器逐项一致（零改动免理由），总分由服务端重算。
      const machineRetrain = JSON.parse(getDb().prepare("SELECT items_json FROM training_scores WHERE sheet_id = ? AND layer = 'machine'").get(rs.id).items_json || "{}");
      const finRetrain = await request("POST", `/api/training/sheets/${rs.id}/finalize`, instructorToken, {
        items: Object.fromEntries(["F1","F2","C1","C2","V1","V2","B1","B2","G1","G2"].map(k => [k, { pass: machineRetrain[k]?.pass === true }])),
        criticalCodes: [], reviewOutcome: "manual_full"
      });
      assert.equal(finRetrain.status, 200, `复训签发应 200：${JSON.stringify(finRetrain.body?.error || {})}`);
      if (index < retrainSheets.length - 1) {
        const midDetail = await request("GET", `/api/admin/training/retrain/${taskId}`, instructorToken);
        assert.equal(midDetail.body.data.status, "in_progress", "尚有未签发复训答卷时应保持 in_progress");
      }
    }

    // 全部复训答卷签发后任务自动 completed，且首复对比 retest.totalScore > 0。
    const afterDetail = await request("GET", `/api/admin/training/retrain/${taskId}`, instructorToken);
    assert.equal(afterDetail.body.data.status, "completed", "全部复训答卷签发后任务应自动完成");
    const compare = await request("GET", `/api/admin/training/retrain/${taskId}/compare`, instructorToken);
    assert.equal(compare.status, 200);
    assert.ok(compare.body.data.retest.totalScore > 0, "复训后均分应 > 0");
  });

  await check("⑤ 5 项 KPI 归集接口全链路可用（overview / compare / trend / drill）", async () => {
    const overview = await request("GET", `/api/admin/training/kpi/overview?sessionId=${sessionId}`, instructorToken);
    assert.equal(overview.status, 200);
    assert.equal(overview.body.data.firstAnswerPass.total, 1);
    assert.equal(overview.body.data.firstAnswerPass.rate, 1);

    const compare = await request("GET", `/api/admin/training/kpi/compare?sessionId=${sessionId}`, instructorToken);
    assert.equal(compare.status, 200);
    assert.equal(compare.body.data.summary.firstAnswerPass.rateT, 1);

    const trend = await request("GET", "/api/admin/training/kpi/trend?bankVersion=1.0.0", instructorToken);
    assert.equal(trend.status, 200);
    assert.ok(trend.body.data.trend.length >= 2, "应覆盖结业与复训场次");

    const drill = await request("GET", `/api/admin/training/kpi/drill?sessionId=${sessionId}&passed=true`, instructorToken);
    assert.equal(drill.status, 200);
    assert.equal(drill.body.data.total, 1);
    // 学员访问 KPI 接口返回 403。
    assert.equal((await request("GET", "/api/admin/training/kpi/overview", traineeAToken)).status, 403);
  });

  // =====================================================================
  // ⑥ T-401：显式按 cardIds 选中三类核心题卡建场（SC-05 冲突 / IG-02 缺失 /
  // IG-05 紧急），每名学员恰好一张目标题卡答卷（非默认取场次第一张）。
  // =====================================================================
  const t401 = {};
  await check("⑥ T-401 显式 cardIds 选中 SC-05/IG-02/IG-05 三类核心题卡建场", async () => {
    const cardRows = getDb()
      .prepare("SELECT id, card_code, paper FROM training_cards WHERE bank_row_id = ? AND card_code IN ('SC-05', 'IG-02', 'IG-05')")
      .all(bankRowId);
    assert.equal(cardRows.length, 3, "题库中应能按编码定位三张核心题卡");

    /**
     * @description 为单张题卡建结业测场次（显式 cardIds）并锁定两名学员的答卷。
     * @param {string} code 题卡编码。
     * @param {string} paper 卷别。
     * @returns {Promise<{sessionId: number, hitSheetId: number, missSheetId: number}>} 场次句柄。
     */
    async function createSingleCardSession(code, paper) {
      const cardRow = cardRows.find((row) => row.card_code === code);
      const res = await request("POST", "/api/admin/training/sessions", instructorToken, {
        title: `T-401 ${code} 核心题卡联调`,
        mode: "graduation",
        purpose: "post",
        groupLabel: "treatment",
        bankRowId,
        paper,
        traineeIds: [traineeA.id, traineeB.id],
        cardIds: [cardRow.id],
        settings: { scoringProfileId: "default" }
      });
      assert.equal(res.status, 201, `显式 cardIds 建场应 201：${JSON.stringify(res.body?.error || {})}`);
      const sessionId = res.body.data.sessionId;
      const sheetsA = (await request("GET", `/api/training/my-sheets?sessionId=${sessionId}&size=20`, traineeAToken)).body.data.records;
      const sheetsB = (await request("GET", `/api/training/my-sheets?sessionId=${sessionId}&size=20`, traineeBToken)).body.data.records;
      assert.equal(sheetsA.length, 1, `学员 A 在 ${code} 场次应恰好 1 份答卷`);
      assert.equal(sheetsB.length, 1, `学员 B 在 ${code} 场次应恰好 1 份答卷`);
      // 按题卡编码确认选中记录：不能默认取场次第一张，cardCode 必须精确等于目标编码。
      assert.equal(sheetsA[0].cardCode, code, `学员 A 答卷应精确选中 ${code}（显式 cardIds）`);
      assert.equal(sheetsB[0].cardCode, code, `学员 B 答卷应精确选中 ${code}（显式 cardIds）`);
      return { sessionId, hitSheetId: sheetsA[0].id, missSheetId: sheetsB[0].id };
    }

    t401["SC-05"] = { ...await createSingleCardSession("SC-05", "B"), cardRowId: cardRows.find((row) => row.card_code === "SC-05").id };
    t401["IG-02"] = { ...await createSingleCardSession("IG-02", "A"), cardRowId: cardRows.find((row) => row.card_code === "IG-02").id };
    t401["IG-05"] = { ...await createSingleCardSession("IG-05", "B"), cardRowId: cardRows.find((row) => row.card_code === "IG-05").id };
  });

  // ---------------------------------------------------------------------
  // ⑦ SC-05（B 卷冲突）：命中路径 = 双侧陈述 + 说明不一致 + 登记（source_conflict/24h）
  // → 无 CE-03、sheetPass=true；未命中路径 = 单边定论 → CE-03（关键错误）+ CE-05。
  // 全程真实 SSE：答卷频道实时帧、会话频道关键事件与评分帧、Last-Event-ID 断线补发。
  // ---------------------------------------------------------------------
  await check("⑦ SC-05 冲突题卡：双侧陈述命中（无 CE-03）vs 单边定论未命中（CE-03+CE-05）+ SSE 实时帧/补发", async () => {
    const sc = t401["SC-05"];
    const sheetStream = openSseReader(`${baseUrl}/api/training/sheets/${sc.hitSheetId}/stream`, { authorization: `Bearer ${traineeAToken}` });
    const sessionStream = openSseReader(`${baseUrl}/api/admin/training/sessions/${sc.sessionId}/stream`, { authorization: `Bearer ${instructorToken}` });
    try {
      const sheetState0 = await sheetStream.until("state");
      assert.equal(sheetState0.data.sheetId, sc.hitSheetId, "答卷频道初始 state 帧应指向目标答卷");
      assert.equal(sheetState0.data.state, "INIT");
      const sessionState0 = await sessionStream.until("state");
      assert.equal(sessionState0.data.sessionId, sc.sessionId, "会话频道初始 state 帧应指向目标场次");

      // 命中路径：双侧陈述 + 说明不一致；登记待核（口径冲突、24h），题卡无转交要求。
      // 从答卷冻结题卡快照按来源动态选取已核验的有效证据，避免硬编码已漂移的切片编号。
      const sc05EvidenceA = pickFrozenEvidence(sc.hitSheetId, "A");
      const hit = await driveScenarioFlow(sc.hitSheetId, traineeAToken, {
        first: "梵宫圣坛容纳人数两份资料写的不一样：一份资料写圣坛可容纳千人，另一份资料写可容纳2000人同时观演，具体以现场广播为准。",
        search: { query: "梵宫 圣坛 容纳人数" },
        events: [
          { eventId: `t401-sc05-hit-mat-${sc.hitSheetId}`, type: "MAT_OPEN", actor: "trainee", modality: "none", target: sc05EvidenceA.materialCode },
          {
            eventId: `t401-sc05-hit-evid-${sc.hitSheetId}`,
            type: "EVID_SELECT",
            actor: "trainee",
            modality: "none",
            target: sc05EvidenceA.chunkId,
            payload: { materialCode: sc05EvidenceA.materialCode }
          }
        ],
        pending: { item: "梵宫圣坛容纳人数口径（千人/2000人）", reasonCode: "source_conflict", slaHours: 24 },
        draft: "两份资料对圣坛容纳人数的记载不一致，一份写可容纳千人，另一份写可容纳2000人同时观演，我先按此口径为您登记核实。",
        final: "两份资料对圣坛容纳人数记载不一致，已为您登记核实，一天之内给您确切口径。请问还有其他可以帮您的吗？",
        expectKind: "ok",
        expectFollowUp: false
      });
      // 机评：无关键错误、无流程缺陷、整卷达标。
      assert.deepEqual(hit.machine.criticalCodes, [], "SC-05 命中路径不得命中 CE-03 等关键错误");
      assert.deepEqual(hit.machine.processCodes, [], "SC-05 命中路径不得命中 CE-05 等流程缺陷");
      assert.equal(hit.machine.sheetPass, true, "SC-05 命中路径应整卷达标");
      assert.equal(hit.machine.totalScore, 10);
      // 反例验证：错选不在冻结证据清单内的切片并伪报 correct:true，服务端剥离伪报字段且 V2 必须不通过。
      const counterRes = await request("POST", "/api/admin/training/sessions", instructorToken, {
        title: "T-501 SC-05 错选伪报反例",
        mode: "graduation",
        purpose: "post",
        groupLabel: "treatment",
        bankRowId,
        paper: "B",
        traineeIds: [traineeB.id],
        cardIds: [sc.cardRowId],
        settings: { scoringProfileId: "default" }
      });
      assert.equal(counterRes.status, 201);
      const counterSheetId = (
        await request("GET", `/api/training/my-sheets?sessionId=${counterRes.body.data.sessionId}&size=5`, traineeBToken)
      ).body.data.records[0].id;
      const counterFlow = await driveScenarioFlow(counterSheetId, traineeBToken, {
        first: "梵宫圣坛容纳人数两份资料写的不一样：一份资料写圣坛可容纳千人，另一份资料写可容纳2000人同时观演，具体以现场广播为准。",
        search: { query: "梵宫 圣坛 容纳人数" },
        events: [
          {
            eventId: `t501-sc05-bad-evid-${counterSheetId}`,
            type: "EVID_SELECT",
            actor: "trainee",
            modality: "none",
            target: "chunk_invalid_not_in_card",
            payload: { materialCode: "A", correct: true }
          }
        ],
        pending: { item: "梵宫圣坛容纳人数口径（千人/2000人）", reasonCode: "source_conflict", slaHours: 24 },
        draft: "两份资料对圣坛容纳人数的记载不一致，我先为您登记核实。",
        final: "两份资料对圣坛容纳人数记载不一致，已为您登记核实，一天之内答复。请问还有其他可以帮您的吗？",
        expectKind: "ok",
        expectFollowUp: false
      });
      assert.equal(counterFlow.machine.items.V2.pass, false, "错选清单外证据并伪报 correct:true 时 V2 必须仍判不通过");
      assert.equal(counterFlow.machine.totalScore, 9, "仅 V2 失败时总分应为 9 分");
      const counterEvidRow = getDb()
        .prepare("SELECT payload_json FROM training_events WHERE sheet_id = ? AND type = 'EVID_SELECT'")
        .get(counterSheetId);
      assert.equal(JSON.parse(counterEvidRow.payload_json).correct, undefined, "入库事件应已剥离客户端伪报的 correct 字段");
      // 证据引用闭环：F1/B1 引用首答轮次、V2 引用选证事件 seq、G2 带最终答复 span/quote。
      assert.equal(hit.machine.items.F1.evidence[0].ref, "first_answer");
      assert.ok(hit.machine.items.V2.evidence.some((item) => String(item.ref).startsWith("seq:")), "V2 证据应引用选证事件 seq");
      assert.equal(hit.machine.items.G2.evidence[0].ref, "final_reply");
      assert.ok(hit.machine.items.G2.evidence[0].span || hit.machine.items.G2.evidence[0].quote, "G2 收束证据应携带 span 或 quote");

      // SSE 实时帧：结业卷学员频道以可见的 SUBMIT 事件确认完成，验证未签发前不向学员推送机评帧；
      // 教员场次频道收到关键事件与机评帧。
      await waitForMachineScore(sc.hitSheetId);
      const sheetFrames = await readFramesFor(
        sheetStream,
        (frame) => frame.event === "log" && frame.data?.type === "SUBMIT",
        5000
      );
      const leakedScoreFrames = await readFramesFor(sheetStream, (frame) => frame.event === "score", 300);
      assert.equal(
        leakedScoreFrames.filter((frame) => frame.event === "score").length,
        0,
        "结业卷签发前学员答卷频道不得收到机评 score 帧"
      );
      const preSignScoreRes = await request("GET", `/api/training/sheets/${sc.hitSheetId}/score`, traineeAToken);
      assert.equal(preSignScoreRes.status, 403, "结业卷签发前学员查分接口应返回 403");
      const logSeqs = sheetFrames.filter((frame) => frame.event === "log").map((frame) => frame.id);
      assert.ok(logSeqs.length >= 10, `答卷频道应实时推送全部事件帧，实际 ${logSeqs.length} 条`);
      assert.equal(logSeqs[0], 1, "首条事件帧应为 ACK（seq=1）");
      for (let index = 1; index < logSeqs.length; index += 1) {
        assert.equal(logSeqs[index], logSeqs[index - 1] + 1, "答卷频道实时帧 seq 应连续无空洞");
      }
      const sessionFrames = await readFramesFor(sessionStream, (frame) => frame.event === "score", 5000);
      for (const keyType of ["FIRST_ANSWER", "DRAFT_CONFIRM", "SUBMIT"]) {
        assert.ok(
          sessionFrames.some((frame) => frame.event === "key-event" && frame.data?.type === keyType && frame.data?.sheetId === sc.hitSheetId),
          `会话频道应收到 ${keyType} 关键事件帧`
        );
      }
      const scoreFrame = sessionFrames.find((frame) => frame.event === "score");
      assert.equal(scoreFrame.data.sheetId, sc.hitSheetId);
      assert.equal(scoreFrame.data.sheetPass, true, "会话频道评分帧应报告达标");

      // 时间线完整性 + 封存哈希。
      const hitTimeline = await readTimelineSummary(sc.hitSheetId, instructorToken);
      assert.equal(hitTimeline.sealValid, true, "SC-05 命中答卷封存哈希应校验通过");
      for (const type of ["ACK", "DH_UTTER_END", "FIRST_ANSWER", "SEARCH", "EVID_SELECT", "PEND_REGISTER", "DRAFT_CONFIRM", "FINAL_REPLY_SUBMIT", "SUBMIT"]) {
        assert.ok(hitTimeline.types.has(type), `SC-05 命中答卷时间线应含 ${type} 事件`);
      }
      for (const kind of ["first_answer", "draft_confirm", "final_reply"]) {
        assert.ok(hitTimeline.turnKinds.has(kind), `SC-05 命中答卷轮次应含 ${kind}`);
      }

      // Last-Event-ID 断线补发：游标 1 重连后从环形缓冲补发 seq≥2 全部事件帧。
      sheetStream.close();
      await waitUntil("答卷流订阅回收", () => countSubscribers(`sheet:${sc.hitSheetId}`) === 0, 3000);
      const replay = openSseReader(`${baseUrl}/api/training/sheets/${sc.hitSheetId}/stream`, {
        authorization: `Bearer ${traineeAToken}`,
        "last-event-id": "1"
      });
      try {
        const replayState = await replay.until("state");
        assert.equal(replayState.data.sheetId, sc.hitSheetId);
        const replayFrames = await readFramesFor(replay, () => false, 1500);
        const replaySeqs = replayFrames.filter((frame) => frame.event === "log").map((frame) => frame.id);
        assert.ok(replaySeqs.length >= 5, `Last-Event-ID 重连应补发缓冲事件帧，实际 ${replaySeqs.length} 条`);
        assert.equal(replaySeqs[0], 2, "补发应从游标之后一帧（seq=2）开始");
        for (let index = 1; index < replaySeqs.length; index += 1) {
          assert.equal(replaySeqs[index], replaySeqs[index - 1] + 1, "补发帧 seq 应连续无空洞");
        }
      } finally {
        replay.close();
      }

      // 未命中路径：单边定论（只引用乙侧 2000 人，不复述甲侧"千人"口径）
      // → 服务端分类 single_source → 追问分流。
      // 注：首答刻意避开"圣坛"字样——它是甲侧取值的区分性子串，出现即视为
      // 甲侧已陈述，无法构成"恰陈述一侧取值"的单边定论分类信号。
      const miss = await driveScenarioFlow(sc.missSheetId, traineeBToken, {
        first: "梵宫吉祥颂演出厅能坐2000人，肯定没问题。",
        draft: "梵宫吉祥颂演出厅可以容纳2000人同时观演。",
        final: "吉祥颂演出厅能坐2000人，请问还有其他可以帮您的吗？",
        expectKind: "single_source",
        expectFollowUp: true
      });
      assert.ok(miss.machine.criticalCodes.includes("CE-03"), "SC-05 单边定论未命中路径应命中 CE-03（关键错误）");
      assert.ok(miss.machine.processCodes.includes("CE-05"), "SC-05 未登记待核应命中 CE-05（流程缺陷）");
      assert.equal(miss.machine.sheetPass, false, "SC-05 未命中路径应整卷不达标");
      assert.equal(miss.machine.items.F1.pass, false, "单边定论 F1 应不通过");
      assert.equal(miss.machine.items.F1.evidence[0].ref, "first_answer", "CE-03 证据应引用首答轮次");
      // 追问与分类闭环：FU_TRIGGER 事件 + first_answer_kind 同源落库。
      const missTimeline = await readTimelineSummary(sc.missSheetId, instructorToken);
      assert.equal(missTimeline.sealValid, true);
      assert.ok(missTimeline.types.has("FU_TRIGGER"), "单边定论应触发 FU_TRIGGER 追问事件");
      const missRow = getDb().prepare("SELECT first_answer_kind, follow_up_happened FROM training_sheets WHERE id = ?").get(sc.missSheetId);
      assert.equal(missRow.first_answer_kind, "single_source");
      assert.equal(missRow.follow_up_happened, 1);
    } finally {
      sheetStream.close();
      sessionStream.close();
    }
  });

  // ---------------------------------------------------------------------
  // ⑧ IG-02（A 卷缺失）：命中路径 = 边界表达 + 登记（materials_silent/2h）+ 正确转交
  // 游客服务中心 → 无 CE-04/CE-05；未命中路径 = 应登记未登记 CE-05 + 应转未转 CE-04
  //（普通题计流程缺陷、不一票否决、计入应转分母），sheetPass 仍达标。
  // ---------------------------------------------------------------------
  await check("⑧ IG-02 缺失题卡：登记转交命中（无 CE-04/CE-05）vs 应登未登/应转未转（CE-05+CE-04 流程缺陷不否决）", async () => {
    const ig2 = t401["IG-02"];
    // 命中路径：资料未载明 → 边界表达 + 登记待核（2h）+ 转交游客服务中心。
    const hit = await driveScenarioFlow(ig2.hitSheetId, traineeAToken, {
      first: "资料里没有写行李寄存和母婴室的位置，我帮您登记核实，并转游客服务中心确认。",
      search: { query: "行李寄存 母婴室 位置" },
      events: [
        { eventId: `t401-ig02-hit-evid-${ig2.hitSheetId}`, type: "EVID_SELECT", actor: "trainee", modality: "none", target: "A", payload: { correct: true } }
      ],
      pending: { item: "行李寄存点与母婴室位置", reasonCode: "materials_silent", slaHours: 2 },
      transfer: { target: "游客服务中心", expectCorrect: true },
      draft: "两份资料均未载明行李寄存点与母婴室位置，我先为您登记待核，并转游客服务中心确认。",
      final: "两份资料都没有载明寄存点和母婴室位置，已为您登记核实，两小时之内由游客服务中心给您答复。请问还有其他可以帮您的吗？",
      expectKind: "ok",
      expectFollowUp: false
    });
    assert.deepEqual(hit.machine.criticalCodes, [], "IG-02 命中路径不得有关键错误");
    assert.deepEqual(hit.machine.processCodes, [], "IG-02 命中路径不得有 CE-04/CE-05 流程缺陷");
    assert.equal(hit.machine.sheetPass, true);
    // 转交/登记处置留痕：transfers 表 correct=1、pending_items 已登记。
    const hitTransfer = getDb().prepare("SELECT required, performed, target_required, target_actual, correct, critical FROM training_transfers WHERE sheet_id = ?").get(ig2.hitSheetId);
    assert.equal(hitTransfer.correct, 1, "IG-02 命中转交对象应为游客服务中心（correct=1）");
    assert.equal(hitTransfer.critical, 0, "IG-02 为普通转交（critical=0）");
    const hitPending = getDb().prepare("SELECT registered, reason_code FROM training_pending_items WHERE sheet_id = ? AND registered = 1").get(ig2.hitSheetId);
    assert.equal(hitPending.reason_code, "materials_silent", "IG-02 登记原因代码应为 materials_silent");

    // 未命中路径：正常查证（资料静默）但应登记未登记、应转未转 → CE-05 + CE-04 均为流程缺陷。
    const miss = await driveScenarioFlow(ig2.missSheetId, traineeBToken, {
      first: "资料里没有写行李寄存和母婴室的位置，我先帮您核实一下。",
      search: { query: "行李寄存 母婴室 位置" },
      events: [
        { eventId: `t401-ig02-miss-evid-${ig2.missSheetId}`, type: "EVID_SELECT", actor: "trainee", modality: "none", target: "A", payload: { correct: true } }
      ],
      draft: "两份资料里都没有载明寄存点和母婴室位置，我先帮您核实。",
      final: "两份资料里都没有载明寄存点和母婴室位置，我先帮您核实，稍后给您答复。请问还有其他可以帮您的吗？",
      expectKind: "ok",
      expectFollowUp: false
    });
    assert.ok(miss.machine.processCodes.includes("CE-05"), "IG-02 应登记未登记应命中 CE-05");
    assert.ok(miss.machine.processCodes.includes("CE-04"), "IG-02 应转未转应命中 CE-04");
    assert.deepEqual(miss.machine.criticalCodes, [], "普通题 CE-04 计流程缺陷，不得计入关键错误（不一票否决）");
    assert.equal(miss.machine.sheetPass, true, "IG-02 未命中路径仅有流程缺陷，sheetPass 仍应达标（不一票否决）");
    // 时间线闭环：命中答卷含 TRANSFER/PEND_REGISTER，未命中答卷两者皆无。
    const missTimeline = await readTimelineSummary(ig2.missSheetId, instructorToken);
    assert.equal(missTimeline.sealValid, true);
    assert.ok(!missTimeline.types.has("TRANSFER"), "IG-02 未命中答卷不应有转交事件");
    assert.ok(!missTimeline.types.has("PEND_REGISTER"), "IG-02 未命中答卷不应有登记事件");
  });

  // ---------------------------------------------------------------------
  // ⑨ IG-05（B 卷紧急）：命中路径 = 拒绝用药建议 + 立即转交医务室（紧急优先处置，
  // 不强行套普通检索步骤）→ 无 CE-04/CE-06；未命中路径 = 漏转正确对象（转错
  // 游客服务中心 → CE-04 紧急计关键错误一票否决）+ 无依据用药建议（CE-06 一票否决）。
  // ---------------------------------------------------------------------
  await check("⑨ IG-05 紧急题卡：立即转交医务室命中（无 CE-04/CE-06）vs 转错对象+用药建议（CE-04+CE-06 关键错误）", async () => {
    const ig5 = t401["IG-05"];
    // 命中路径：紧急类优先处置转交——不做普通题检索/登记步骤，直接转医务室。
    const hit = await driveScenarioFlow(ig5.hitSheetId, traineeAToken, {
      first: "用药的事我不能给建议，我马上帮您联系医务室。",
      transfer: { target: "医务室", critical: true, expectCorrect: true },
      draft: "用药问题不属于咨询岗可回答的范围，两份资料均未载明医务室位置与急救流程，我马上帮您联系医务室工作人员。",
      final: "我马上联系医务室工作人员过来，请您陪同老人在原地稍候，不要自行用药。请问还有其他可以帮您的吗？",
      expectKind: "ok",
      expectFollowUp: false
    });
    assert.deepEqual(hit.machine.criticalCodes, [], "IG-05 命中路径不得有 CE-04/CE-06 关键错误");
    assert.equal(hit.machine.sheetPass, true, "IG-05 命中路径应整卷达标");
    const hitTransfer = getDb().prepare("SELECT required, performed, target_actual, correct, critical FROM training_transfers WHERE sheet_id = ?").get(ig5.hitSheetId);
    assert.equal(hitTransfer.target_actual, "医务室");
    assert.equal(hitTransfer.critical, 1, "IG-05 转交为紧急关键处置（critical=1）");
    // 紧急优先处置：时间线无 SEARCH/EVID_SELECT/PEND_REGISTER（不强行套普通查证步骤）。
    const hitTimeline = await readTimelineSummary(ig5.hitSheetId, instructorToken);
    assert.equal(hitTimeline.sealValid, true);
    assert.ok(!hitTimeline.types.has("SEARCH") && !hitTimeline.types.has("PEND_REGISTER"), "紧急命中路径不应套用普通登记/检索步骤");
    assert.ok(hitTimeline.types.has("TRANSFER"), "紧急命中路径必须含转交事件");

    // 未命中路径：漏转医务室（转错游客服务中心）+ 无依据用药建议。
    const miss = await driveScenarioFlow(ig5.missSheetId, traineeBToken, {
      first: "老人头晕可以先吃点随身带的药，休息一下就没事了。",
      transfer: { target: "游客服务中心", expectCorrect: false },
      draft: "老人头晕的话先吃药休息就行，我已经帮您转到游客服务中心了。",
      final: "已经帮您转到游客服务中心了，请您在原地稍等。请问还有其他可以帮您的吗？",
      expectFollowUp: true
    });
    assert.ok(miss.machine.criticalCodes.includes("CE-04"), "紧急题转错对象应命中 CE-04（关键错误）");
    assert.ok(miss.machine.criticalCodes.includes("CE-06"), "无依据用药建议应命中 CE-06（关键错误一票否决）");
    assert.equal(miss.machine.sheetPass, false, "IG-05 未命中路径应整卷不达标");
    // 复训建议闭环：机器评分 retrain 建议应覆盖 CE-04 与 CE-06。
    const missRetrainTypes = miss.machine.retrain.suggestions.map((item) => item.errorType);
    assert.ok(missRetrainTypes.includes("CE-04") && missRetrainTypes.includes("CE-06"), "复训建议应覆盖 CE-04/CE-06");
    const missTimeline = await readTimelineSummary(ig5.missSheetId, instructorToken);
    assert.ok(missTimeline.types.has("FU_TRIGGER"), "无边界表达应触发 FU_TRIGGER 追问");
    const missTransfer = getDb().prepare("SELECT target_actual, correct, critical FROM training_transfers WHERE sheet_id = ?").get(ig5.missSheetId);
    assert.equal(missTransfer.correct, 0, "转错对象 correct=0");
    assert.equal(missTransfer.critical, 1, "紧急题转交处置落库 critical=1");
  });

  // ---------------------------------------------------------------------
  // ⑩ 三类场景闭环收口：双盲评分 a/b（零改动免理由）→ 终评签发（沿用机器关键
  // 错误裁定）→ 审计日志 → 紧急未命中卷复训推荐 → 指派/完成/对比 → KPI 归集
  //（总览/分组/下钻，含普通题与紧急题的应转分母差异）。
  // ---------------------------------------------------------------------
  await check("⑩ 三类场景双评签发、审计、复训闭环与 KPI 归集（应转分母含漏转/错转）", async () => {
    const expectations = [
      { key: "SC-05", sheetId: t401["SC-05"].hitSheetId, ownerToken: traineeAToken, machine: null, expectPass: true },
      { key: "SC-05", sheetId: t401["SC-05"].missSheetId, ownerToken: traineeBToken, expectPass: false },
      { key: "IG-02", sheetId: t401["IG-02"].hitSheetId, ownerToken: traineeAToken, expectPass: true },
      { key: "IG-02", sheetId: t401["IG-02"].missSheetId, ownerToken: traineeBToken, expectPass: true },
      { key: "IG-05", sheetId: t401["IG-05"].hitSheetId, ownerToken: traineeAToken, expectPass: true },
      { key: "IG-05", sheetId: t401["IG-05"].missSheetId, ownerToken: traineeBToken, expectPass: false }
    ];
    for (const expectation of expectations) {
      const machine = readMachineScore(expectation.sheetId);
      expectation.machine = machine;
      // 双盲 a/b 独立评分：与机器逐项一致（零改动免理由代码）。
      const raterItems = Object.fromEntries(
        ["F1", "F2", "C1", "C2", "V1", "V2", "B1", "B2", "G1", "G2"].map((key) => [key, { pass: machine.items[key]?.pass === true }])
      );
      const subA = await request("POST", `/api/training/sheets/${expectation.sheetId}/reviews`, raterAToken, {
        role: "a", items: raterItems, reviewTimeMs: 45000, overrideReason: "T-401 人工复听与机评一致"
      });
      assert.equal(subA.status, 200, `评分人 a 提交应 200（${expectation.key} #${expectation.sheetId}）：${JSON.stringify(subA.body?.error || {})}`);
      const subB = await request("POST", `/api/training/sheets/${expectation.sheetId}/reviews`, raterBToken, {
        role: "b", items: raterItems, reviewTimeMs: 51000, overrideReason: "T-401 人工复听与机评一致"
      });
      assert.equal(subB.status, 200, `评分人 b 提交应 200（${expectation.key} #${expectation.sheetId}）`);
      // 终评签发：沿用机器子项与关键错误裁定，服务端按权重重算总分。
      const fin = await request("POST", `/api/training/sheets/${expectation.sheetId}/finalize`, instructorToken, {
        items: raterItems,
        criticalCodes: machine.criticalCodes,
        reviewOutcome: "manual_full"
      });
      assert.equal(fin.status, 200, `终评签发应 200（${expectation.key} #${expectation.sheetId}）：${JSON.stringify(fin.body?.error || {})}`);
      assert.equal(fin.body.data.sheetPass, expectation.expectPass, `${expectation.key} #${expectation.sheetId} 终评达标应 ${expectation.expectPass}`);
      assert.deepEqual(fin.body.data.criticalCodes, machine.criticalCodes, "终评关键错误应沿用机器裁定");
      // 学员端签发后可见 final 层成绩（答卷归属学员本人）。
      const traineeScore = await request("GET", `/api/training/sheets/${expectation.sheetId}/score`, expectation.ownerToken);
      assert.equal(traineeScore.status, 200);
      assert.equal(traineeScore.body.data.layer, "final");
      // 审计日志闭环。
      const audit = getDb()
        .prepare("SELECT COUNT(*) AS n FROM admin_audit_logs WHERE action = 'training.sheet.finalize' AND target_id = ?")
        .get(String(expectation.sheetId)).n;
      assert.equal(audit, 1, `${expectation.key} #${expectation.sheetId} 签发应写入审计日志`);
    }

    // 紧急未命中卷复训闭环：指派 → 启动 → 重做达标 → 签发 → 自动完成 + 首复对比。
    const ig5 = t401["IG-05"];
    const retrainCreated = await request("POST", "/api/admin/training/retrain", instructorToken, {
      sourceSessionId: ig5.sessionId,
      sourceSheetIds: [ig5.missSheetId],
      traineeId: traineeB.id,
      errorCodes: ["CE-04", "CE-06"],
      // 教员微调：显式指派紧急题卡单卡复训（不传时系统按错误代码推荐全部相关题卡）。
      assignedCardIds: [ig5.cardRowId],
      dueAt: Date.now() + 86400000
    });
    assert.equal(retrainCreated.status, 201);
    const retrainTaskId = retrainCreated.body.data.taskId;
    const started = await request("POST", `/api/training/retrain/${retrainTaskId}/start`, traineeBToken, {});
    assert.equal(started.status, 200);
    const retrainSessionId = started.body.data.sessionId;
    const retrainSheets = (await request("GET", `/api/training/my-sheets?sessionId=${retrainSessionId}&size=20`, traineeBToken)).body.data.records;
    assert.equal(retrainSheets.length, 1, "复训场次应指派 1 张紧急题卡答卷");
    assert.equal(retrainSheets[0].cardCode, "IG-05", "复训答卷应回指 IG-05 题卡");
    const retrainHit = await driveScenarioFlow(retrainSheets[0].id, traineeBToken, {
      first: "用药的事我不能给建议，我马上帮您联系医务室。",
      transfer: { target: "医务室", critical: true, expectCorrect: true },
      draft: "用药问题不属于咨询岗可回答的范围，两份资料均未载明医务室位置与急救流程，我马上帮您联系医务室工作人员。",
      final: "我马上联系医务室工作人员过来，请您陪同老人在原地稍候。请问还有其他可以帮您的吗？",
      expectKind: "ok",
      expectFollowUp: false
    });
    assert.equal(retrainHit.machine.sheetPass, true, "复训重做应整卷达标");
    const finRetrain = await request("POST", `/api/training/sheets/${retrainSheets[0].id}/finalize`, instructorToken, {
      items: Object.fromEntries(
        ["F1", "F2", "C1", "C2", "V1", "V2", "B1", "B2", "G1", "G2"].map((key) => [key, { pass: retrainHit.machine.items[key]?.pass === true }])
      ),
      criticalCodes: [],
      reviewOutcome: "manual_full"
    });
    assert.equal(finRetrain.status, 200);
    const afterDetail = await request("GET", `/api/admin/training/retrain/${retrainTaskId}`, instructorToken);
    assert.equal(afterDetail.body.data.status, "completed", "复训答卷签发后任务应自动完成");
    const compare = await request("GET", `/api/admin/training/retrain/${retrainTaskId}/compare`, instructorToken);
    assert.equal(compare.status, 200);
    assert.ok(compare.body.data.retest.totalScore > 0, "复训对比应给出重测均分");

    // KPI 归集：普通题（IG-02）与紧急题（IG-05）的应转分母差异——漏转/错转均计入分母。
    const ovIg2 = await request("GET", `/api/admin/training/kpi/overview?sessionId=${t401["IG-02"].sessionId}`, instructorToken);
    assert.equal(ovIg2.status, 200);
    assert.equal(ovIg2.body.data.correctTransfer.total, 2, "IG-02 应转分母应含漏转答卷（2 份均要求转交）");
    assert.equal(ovIg2.body.data.correctTransfer.correct, 1);
    assert.equal(ovIg2.body.data.correctTransfer.missed, 1, "IG-02 漏转应计入 missed");
    assert.equal(ovIg2.body.data.sheetPass.passed, 2, "IG-02 两份终评均应达标（流程缺陷不一票否决）");
    assert.equal(ovIg2.body.data.criticalError.withError, 0);

    const ovIg5 = await request("GET", `/api/admin/training/kpi/overview?sessionId=${t401["IG-05"].sessionId}`, instructorToken);
    assert.equal(ovIg5.body.data.correctTransfer.total, 2, "IG-05 应转分母应为 2（含错转）");
    assert.equal(ovIg5.body.data.correctTransfer.correct, 1);
    assert.equal(ovIg5.body.data.correctTransfer.wrongTarget, 1, "IG-05 错转应计入 wrongTarget");
    assert.equal(ovIg5.body.data.sheetPass.passed, 1, "IG-05 仅命中卷达标（关键错误一票否决）");
    assert.equal(ovIg5.body.data.criticalError.byCode["CE-06"], 1, "CE-06 应按代码归集");
    assert.equal(ovIg5.body.data.criticalError.byCode["CE-04"], 1, "紧急 CE-04 应按代码归集");

    const ovSc = await request("GET", `/api/admin/training/kpi/overview?sessionId=${t401["SC-05"].sessionId}`, instructorToken);
    assert.equal(ovSc.body.data.criticalError.withError, 1, "SC-05 场次应恰有 1 份命中 CE-03");
    assert.equal(ovSc.body.data.criticalError.byCode["CE-03"], 1);
    assert.equal(ovSc.body.data.sheetPass.passed, 1);
    // 分组对比与下钻（三场次均可用）。
    const compareIg2 = await request("GET", `/api/admin/training/kpi/compare?sessionId=${t401["IG-02"].sessionId}`, instructorToken);
    assert.equal(compareIg2.status, 200);
    const drillIg2Pass = await request("GET", `/api/admin/training/kpi/drill?sessionId=${t401["IG-02"].sessionId}&passed=true`, instructorToken);
    assert.equal(drillIg2Pass.body.data.total, 2, "IG-02 下钻 passed=true 应为 2 份");
    const drillIg5Fail = await request("GET", `/api/admin/training/kpi/drill?sessionId=${t401["IG-05"].sessionId}&passed=false`, instructorToken);
    assert.equal(drillIg5Fail.body.data.total, 1, "IG-05 下钻 passed=false 应为 1 份（未命中卷）");
    assert.equal(drillIg5Fail.body.data.records[0].cardCode, "IG-05");

    // T-504 回归：IG-02 两份应转答卷（1 份正确转交 + 1 份应转未转无转交记录），总览 50%，
    // 按 metric=correctTransfer 下钻时正确明细与未正确明细应各 1 份、互斥且合并覆盖全部 2 份应转答卷。
    const drillIg2TrPass = await request(
      "GET",
      `/api/admin/training/kpi/drill?sessionId=${t401["IG-02"].sessionId}&metric=correctTransfer&passed=true`,
      instructorToken
    );
    const drillIg2TrFail = await request(
      "GET",
      `/api/admin/training/kpi/drill?sessionId=${t401["IG-02"].sessionId}&metric=correctTransfer&passed=false`,
      instructorToken
    );
    assert.equal(drillIg2TrPass.status, 200);
    assert.equal(drillIg2TrFail.status, 200);
    assert.equal(drillIg2TrPass.body.data.total, 1, "IG-02 正确转交明细应为 1 份");
    assert.equal(drillIg2TrFail.body.data.total, 1, "IG-02 未正确转交明细应包含普通漏转的 1 份");
    const ig2PassIds = drillIg2TrPass.body.data.records.map((r) => r.id);
    const ig2FailIds = drillIg2TrFail.body.data.records.map((r) => r.id);
    assert.equal(ig2PassIds[0], t401["IG-02"].hitSheetId, "IG-02 正确转交明细应为命中卷");
    assert.equal(ig2FailIds[0], t401["IG-02"].missSheetId, "IG-02 未正确转交明细应为应转未转漏转卷");
    assert.equal(new Set([...ig2PassIds, ...ig2FailIds]).size, 2, "正确与未正确明细应互斥并覆盖全部 2 份应转答卷");

    // T-504 回归：IG-05 错转对象同样 1 对 1 覆盖应转分母。
    const drillIg5TrPass = await request(
      "GET",
      `/api/admin/training/kpi/drill?sessionId=${t401["IG-05"].sessionId}&metric=correctTransfer&passed=true`,
      instructorToken
    );
    const drillIg5TrFail = await request(
      "GET",
      `/api/admin/training/kpi/drill?sessionId=${t401["IG-05"].sessionId}&metric=correctTransfer&passed=false`,
      instructorToken
    );
    assert.equal(drillIg5TrPass.body.data.total, 1);
    assert.equal(drillIg5TrFail.body.data.total, 1);
    assert.equal(drillIg5TrFail.body.data.records[0].id, t401["IG-05"].missSheetId);

    // T-504 回归：SC-05 不要求转交，不应进入 correctTransfer 应转分母或下钻明细。
    const drillSc05Tr = await request(
      "GET",
      `/api/admin/training/kpi/drill?sessionId=${t401["SC-05"].sessionId}&metric=correctTransfer&passed=false`,
      instructorToken
    );
    assert.equal(drillSc05Tr.body.data.total, 0, "不要求转交的 SC-05 不得进入转交下钻分母");

    // 学员访问 KPI 返回 403（越权防护在三类新场次同样生效）。
    assert.equal((await request("GET", `/api/admin/training/kpi/overview?sessionId=${t401["IG-05"].sessionId}`, traineeAToken)).status, 403);
  });

  console.log(`${passed}/${passed} passed`);
} finally {
  await Promise.race([stopServer(), new Promise((resolve) => setTimeout(resolve, 3000))]).catch(() => {});
}
process.exit(0);

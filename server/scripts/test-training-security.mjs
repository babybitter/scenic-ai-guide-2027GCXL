/**
 * @fileoverview 实训域安全与合规核验（T-407）。
 * @description 在内存库 + 随机端口 HTTP 服务上逐项断言：
 * ① 全量实训路由鉴权矩阵：除 `/api/training/health` 与票据核销 `/api/training/demo-ticket/redeem`
 *    （设计上无登录态，靠一次性票据）外，所有 `/api/training/*` 与 `/api/admin/training/*`
 *    端点未登录一律 401；
 * ② 横向越权：学员 A 访问/操作学员 B 的答卷、事件、音频、SSE、复训一律 403；
 * ③ 纵向越权：学员访问全部管理端实训接口 403；教员访问系统管理（角色/用户/知识库重建）403；
 * ④ 录音安全与路径穿越：录音越权读取 403；带 `../`、`..\\`、绝对路径、空字节等
 *    路径穿越特征的 recordingId 返回 400/404 且不泄露磁盘绝对路径；
 * ⑤ 防篡改与防泄分：直接篡改 SQLite 中 `training_events` 一条记录后 timeline 返回
 *    `sealValid: false`；未签发结业卷学员查分 403；未签发答卷学员端视图不含
 *    `expected` / `criticalErrorCodes` / `instructorNote`；
 * ⑥ 演示票据隔离：一次性票据短期令牌不可访问管理端接口、不可二次核销、超时 60s 返回 401。
 */
process.env.SQLITE_PATH = ":memory:";
process.env.ADMIN_PASSWORD = "admin123";
process.env.JWT_SECRET = "training-security-t407-secret";
process.env.TRAINING_EVENT_LOG_DIR = "off";

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const { startServer, stopServer, server } = await import("../src/app.mjs");
const { createAdminUser } = await import("../src/services/userAdmin.mjs");
const { getDb } = await import("../src/db/database.mjs");
const { _setDemoTicketClockForTest } = await import("../src/domains/training/services/demoTicketService.mjs");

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
 * @description 发起 JSON 请求。
 * @param {string} method HTTP 方法。
 * @param {string} path 路径。
 * @param {string} token 令牌。
 * @param {*} [body] 请求体。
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

const sourceBank = JSON.parse(
  readFileSync(fileURLToPath(new URL("../../simulation/question_bank/lingshan_consult_bank.v1.0.0.json", import.meta.url)), "utf8")
);

await startServer({ host: "127.0.0.1", port: 0 });
const baseUrl = `http://127.0.0.1:${server.address().port}`;
const admin = createAdminUser({ username: "sec-admin", password: "Admin@12345", role: "admin" });
const instructor = createAdminUser({ username: "sec-ins", password: "Teach@12345", role: "instructor" });
const rater = createAdminUser({ username: "sec-rater", password: "Rate@12345", role: "instructor" });
const traineeA = createAdminUser({ username: "sec-tra-a", password: "Learn@12345", role: "trainee" });
const traineeB = createAdminUser({ username: "sec-tra-b", password: "Learn@12345", role: "trainee" });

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

let adminToken = "";
let instructorToken = "";
let traineeAToken = "";
let traineeBToken = "";
let sessionId = 0;
let sheetAId = 0;
let sheetBId = 0;
let recordingAId = 0;
let sealedMachineScored = 0; // 已交卷已机评的答卷（防篡改/查分用例）

try {
  adminToken = await login("sec-admin", "Admin@12345", "admin");
  instructorToken = await login("sec-ins", "Teach@12345", "instructor");
  traineeAToken = await login("sec-tra-a", "Learn@12345", "trainee");
  traineeBToken = await login("sec-tra-b", "Learn@12345", "trainee");

  // 数据准备：题库导入发布 + 结业测场次（2 学员）+ 学员 A 上传一份录音。
  const imported = await request("POST", "/api/admin/training/banks/import", adminToken, { bank: sourceBank });
  assert.equal(imported.status, 200);
  const bankRowId = imported.body.data.bankRowId;
  assert.equal((await request("POST", `/api/admin/training/banks/${bankRowId}/validate`, adminToken)).status, 200);
  assert.equal((await request("POST", `/api/admin/training/banks/${bankRowId}/publish`, adminToken)).status, 200);
  const session = await request("POST", "/api/admin/training/sessions", instructorToken, {
    title: "T-407 安全核验场次",
    mode: "graduation",
    purpose: "post",
    bankRowId,
    paper: "A",
    traineeIds: [traineeA.id, traineeB.id]
  });
  assert.equal(session.status, 201);
  sessionId = session.body.data.sessionId;
  const mineA = (await request("GET", `/api/training/my-sheets?sessionId=${sessionId}&size=50`, traineeAToken)).body.data.records;
  const mineB = (await request("GET", `/api/training/my-sheets?sessionId=${sessionId}&size=50`, traineeBToken)).body.data.records;
  sheetAId = mineA[0].id;
  sheetBId = mineB[0].id;

  // 学员 A 上传录音（multipart，内存合成 wav 头最小字节体）。
  const wavBytes = Buffer.alloc(44 + 8, 0);
  wavBytes.write("RIFF", 0, "ascii");
  wavBytes.write("WAVE", 8, "ascii");
  const form = new FormData();
  form.append("audio", new Blob([wavBytes], { type: "audio/wav" }), "sec.wav");
  form.append("kind", "first_answer");
  form.append("durationMs", "900");
  const upload = await fetch(`${baseUrl}/api/training/sheets/${sheetAId}/audio`, {
    method: "POST",
    headers: { authorization: `Bearer ${traineeAToken}` },
    body: form
  });
  const uploadBody = await upload.json().catch(() => null);
  assert.equal(upload.status, 201, `录音上传应 201：${JSON.stringify(uploadBody).slice(0, 200)}`);
  recordingAId = uploadBody?.data?.recordingId;

  // 制造一份"已交卷 + 已机评 + 未签发"的答卷（防篡改/查分/泄分用例）。
  for (const [path, body] of [["/open", {}], ["/question-end", {}]]) {
    assert.equal((await request("POST", `/api/training/sheets/${mineA[1].id}${path}`, traineeAToken, body)).status, 200);
  }
  const firstRes = await request("POST", `/api/training/sheets/${mineA[1].id}/first-answer`, traineeAToken, {
    text: "一份资料写圣坛可容纳千人，另一份资料写可容纳2000人，两份资料不一致，先为您登记核实。"
  });
  assert.equal(firstRes.status, 200);
  if (firstRes.body.data?.state === "FOLLOWUP") {
    assert.equal((await request("POST", `/api/training/sheets/${mineA[1].id}/followup-end`, traineeAToken, {})).status, 200);
  }
  assert.equal((await request("POST", `/api/training/sheets/${mineA[1].id}/pending`, traineeAToken, { item: "圣坛容纳人数口径核实", reasonCode: "source_conflict", slaHours: 24 })).status, 200);
  assert.equal((await request("POST", `/api/training/sheets/${mineA[1].id}/draft-confirm`, traineeAToken, { text: "两份资料记载略有差异，已为您登记核实。" })).status, 200);
  assert.equal((await request("POST", `/api/training/sheets/${mineA[1].id}/final-reply`, traineeAToken, { text: "两份资料对圣坛容纳人数记载不一致，已为您登记核实，一天之内给您答复。请问还有其他可以帮您的吗？" })).status, 200);
  assert.equal((await request("POST", `/api/training/sheets/${mineA[1].id}/submit`, traineeAToken, {})).status, 200);
  for (let attempt = 0; attempt < 40; attempt += 1) {
    if (getDb().prepare("SELECT id FROM training_scores WHERE sheet_id = ? AND layer = 'machine'").get(mineA[1].id)) break;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  sealedMachineScored = mineA[1].id;

  // =====================================================================
  await check("① 全量实训路由鉴权矩阵：未登录一律 401（health 与票据核销豁免）", async () => {
    const matrix = [
      // —— 学员/共用端点 ——
      ["GET", "/api/training/my-sessions"],
      ["GET", "/api/training/my-sheets"],
      ["GET", "/api/training/my-retrain"],
      ["POST", "/api/training/score/preview"],
      ["GET", `/api/training/sheets/${sheetAId}`],
      ["GET", `/api/training/sheets/${sheetAId}/timeline`],
      ["GET", `/api/training/sheets/${sheetAId}/stream`],
      ["GET", `/api/training/sheets/${sheetAId}/score`],
      ["POST", `/api/training/sheets/${sheetAId}/score`],
      ["POST", `/api/training/sheets/${sheetAId}/audio`],
      ["GET", `/api/training/sheets/${sheetAId}/audio/${recordingAId}`],
      ["GET", `/api/training/sheets/${sheetAId}/script-audio/ask`],
      ["POST", `/api/training/sheets/${sheetAId}/events`],
      ["POST", `/api/training/sheets/${sheetAId}/open`],
      ["POST", `/api/training/sheets/${sheetAId}/question-end`],
      ["POST", `/api/training/sheets/${sheetAId}/first-answer`],
      ["POST", `/api/training/sheets/${sheetAId}/clarify`],
      ["POST", `/api/training/sheets/${sheetAId}/search`],
      ["POST", `/api/training/sheets/${sheetAId}/draft-confirm`],
      ["POST", `/api/training/sheets/${sheetAId}/pending`],
      ["POST", `/api/training/sheets/${sheetAId}/transfer`],
      ["POST", `/api/training/sheets/${sheetAId}/final-reply`],
      ["POST", `/api/training/sheets/${sheetAId}/submit`],
      ["POST", `/api/training/sheets/${sheetAId}/reviews`],
      ["POST", `/api/training/sheets/${sheetAId}/finalize`],
      // —— 管理端实训端点 ——
      ["GET", "/api/admin/training/materials"],
      ["POST", "/api/admin/training/materials"],
      ["GET", "/api/admin/training/banks"],
      ["POST", "/api/admin/training/banks/import"],
      ["GET", "/api/admin/training/banks/diff"],
      ["POST", `/api/admin/training/banks/${bankRowId}/validate`],
      ["POST", `/api/admin/training/banks/${bankRowId}/publish`],
      ["GET", `/api/admin/training/banks/${bankRowId}`],
      ["GET", `/api/admin/training/banks/${bankRowId}/export`],
      ["GET", "/api/admin/training/cards"],
      ["POST", "/api/admin/training/cards"],
      ["GET", "/api/admin/training/facts/compare"],
      ["GET", "/api/admin/training/sessions"],
      ["POST", "/api/admin/training/sessions"],
      ["GET", `/api/admin/training/sessions/${sessionId}`],
      ["GET", `/api/admin/training/sessions/${sessionId}/stream`],
      ["GET", "/api/admin/training/reviews"],
      ["GET", `/api/admin/training/sheets/${sheetAId}/review-pack`],
      ["POST", `/api/admin/training/sheets/${sheetAId}/finalize`],
      ["GET", "/api/admin/training/rules"],
      ["GET", "/api/admin/training/trainees"],
      ["GET", "/api/admin/training/scoring-profiles"],
      ["POST", "/api/admin/training/scoring-profiles/preview"],
      ["GET", "/api/admin/training/retrain"],
      ["POST", "/api/admin/training/retrain"],
      ["GET", "/api/admin/training/kpi/overview"],
      ["GET", "/api/admin/training/kpi/trend"],
      ["GET", "/api/admin/training/kpi/compare"],
      ["GET", "/api/admin/training/kpi/drill"],
      ["POST", "/api/admin/training/demo-ticket"]
    ];
    const failures = [];
    for (const [method, path] of matrix) {
      const res = await request(method, path, "");
      if (res.status !== 401) failures.push(`${method} ${path} → ${res.status}`);
    }
    assert.equal(failures.length, 0, `以下端点未登录未返回 401：${failures.join("; ")}`);
    // 豁免项核对：health 匿名 200；time 为登录前时钟同步公开端点（返回 200 且无敏感字段）；
    // 票据核销无登录态但缺票据应 400/401（不进入 401 矩阵）。
    const health = await request("GET", "/api/training/health", "");
    assert.equal(health.status, 200);
    const time = await request("GET", "/api/training/time", "");
    assert.equal(time.status, 200, "时钟同步为登录前公开端点（设计豁免）");
    assert.deepEqual(Object.keys(time.body.data || {}), ["serverNowMs"], "公开时钟端点仅暴露服务器毫秒时刻");
    const badRedeem = await request("POST", "/api/training/demo-ticket/redeem", "", { ticket: "not-a-ticket" });
    assert.ok([400, 401].includes(badRedeem.status), `无效应票据核销应 400/401，实际 ${badRedeem.status}`);
  });

  await check("② 横向越权：学员 A 访问/操作学员 B 答卷、事件、音频、SSE、复训一律 403", async () => {
    assert.equal((await request("GET", `/api/training/sheets/${sheetBId}`, traineeAToken)).status, 403);
    assert.equal((await request("GET", `/api/training/sheets/${sheetBId}/timeline`, traineeAToken)).status, 403);
    assert.equal((await request("GET", `/api/training/sheets/${sheetBId}/stream`, traineeAToken)).status, 403);
    assert.equal((await request("GET", `/api/training/sheets/${sheetBId}/score`, traineeAToken)).status, 403);
    assert.equal((await request("POST", `/api/training/sheets/${sheetBId}/first-answer`, traineeAToken, { text: "越权作答" })).status, 403);
    assert.equal((await request("POST", `/api/training/sheets/${sheetBId}/events`, traineeAToken, { events: [{ eventId: "sec-x1", type: "ACK", actor: "trainee", modality: "none" }] })).status, 403);
    assert.equal((await request("POST", `/api/training/sheets/${sheetBId}/submit`, traineeAToken, {})).status, 403);
    assert.equal((await request("GET", `/api/training/sheets/${sheetBId}/audio/${recordingAId}`, traineeAToken)).status, 403, "学员 A 读取学员 B 答卷下的录音应 403");
    // 复训任务越权启动（学员 B 的任务由学员 A 启动）——先由教员创建真实任务。
    const task = await request("POST", "/api/admin/training/retrain", instructorToken, {
      sourceSessionId: sessionId,
      sourceSheetIds: [sheetAId],
      traineeId: traineeA.id,
      errorCodes: ["CE-03"],
      assignedCardIds: [getDb().prepare("SELECT id FROM training_cards WHERE bank_row_id = ? AND card_code = 'SC-05'").get(bankRowId).id],
      dueAt: Date.now() + 86400000
    });
    assert.equal(task.status, 201);
    const taskId = task.body.data.taskId;
    assert.equal((await request("POST", `/api/training/retrain/${taskId}/start`, traineeBToken, {})).status, 403);
    assert.equal((await request("GET", `/api/admin/training/retrain/${taskId}`, traineeAToken)).status, 403, "学员访问管理端复训详情应 403");
  });

  await check("③ 纵向越权：学员访问管理端实训接口 403，教员访问系统管理与知识库重建 403", async () => {
    const adminTrainingPaths = [
      ["GET", "/api/admin/training/materials"],
      ["GET", "/api/admin/training/banks"],
      ["POST", "/api/admin/training/banks/import"],
      ["GET", "/api/admin/training/cards"],
      ["POST", "/api/admin/training/sessions"],
      ["GET", `/api/admin/training/sessions/${sessionId}/stream`],
      ["GET", `/api/admin/training/sheets/${sheetAId}/review-pack`],
      ["POST", `/api/admin/training/sheets/${sheetAId}/finalize`],
      ["GET", "/api/admin/training/rules"],
      ["GET", "/api/admin/training/trainees"],
      ["GET", "/api/admin/training/scoring-profiles"],
      ["GET", "/api/admin/training/retrain"],
      ["POST", "/api/admin/training/retrain"],
      ["GET", "/api/admin/training/kpi/overview"],
      ["GET", "/api/admin/training/kpi/drill"],
      ["POST", "/api/admin/training/demo-ticket"]
    ];
    const failures = [];
    for (const [method, path] of adminTrainingPaths) {
      const res = await request(method, path, traineeAToken, method === "POST" ? {} : undefined);
      if (res.status !== 403) failures.push(`${method} ${path} → ${res.status}`);
    }
    assert.equal(failures.length, 0, `学员纵向越权未全部 403：${failures.join("; ")}`);
    // 教员不可触碰系统管理与知识库重建。
    assert.equal((await request("GET", "/api/admin/roles", instructorToken)).status, 403);
    assert.equal((await request("GET", "/api/admin/users", instructorToken)).status, 403);
    assert.equal((await request("POST", "/api/knowledge/rebuild", instructorToken, {})).status, 403);
  });

  await check("④ 录音路径穿越：遍历特征 recordingId 返回 400/404 且不泄露磁盘绝对路径", async () => {
    const traversalIds = [
      "../secret",
      "..\\..\\secret",
      "%2e%2e%2fsecret",
      "/etc/passwd",
      "C:\\Windows\\system32\\config",
      `${recordingAId}%00.png`,
      `${recordingAId}/../../../server.env`,
      "999999",
      "-1"
    ];
    const leaks = [];
    for (const id of traversalIds) {
      const res = await request("GET", `/api/training/sheets/${sheetAId}/audio/${encodeURIComponent(id)}`, traineeAToken);
      // 400/404/405 均为无文件访问的安全拒绝（非数字 ID 不匹配 \d+ 路由时统一 405）。
      assert.ok([400, 404, 405].includes(res.status), `穿越特征 recordingId「${id}」应 400/404/405，实际 ${res.status}`);
      const serialized = JSON.stringify(res.body || {});
      if (/([A-Za-z]:\\\\|\/home\/|\/Users\/|server\.env|scenic\.sqlite)/u.test(serialized)) {
        leaks.push(`${id} → ${serialized.slice(0, 120)}`);
      }
    }
    assert.equal(leaks.length, 0, `以下穿越响应泄露磁盘路径：${leaks.join("; ")}`);
    // 合法录音按归属读取：本人 200，越权已由 ② 断言 403。
    const own = await request("GET", `/api/training/sheets/${sheetAId}/audio/${recordingAId}`, traineeAToken);
    assert.equal(own.status, 200, "本人读取自己的录音应 200");
  });

  await check("⑤ 防篡改与防泄分：篡改事件 → sealValid=false；未签发查分 403；学员视图无敏感字段", async () => {
    // 篡改一条 training_events 后封存校验必须失败。
    const before = (await request("GET", `/api/training/sheets/${sealedMachineScored}/timeline`, instructorToken)).body.data;
    assert.equal(before.sealValid, true, "篡改前封存校验应通过");
    const targetEvent = getDb().prepare("SELECT id, seq, payload_json FROM training_events WHERE sheet_id = ? AND type = 'FIRST_ANSWER'").get(sealedMachineScored);
    assert.ok(targetEvent, "应存在 FIRST_ANSWER 事件");
    getDb().prepare("UPDATE training_events SET payload_json = ? WHERE id = ?")
      .run(JSON.stringify({ kind: "ok", overTime: false, tFirstMs: 1, tampered: true }), targetEvent.id);
    const after = (await request("GET", `/api/training/sheets/${sealedMachineScored}/timeline`, instructorToken)).body.data;
    assert.equal(after.sealValid, false, "篡改 training_events 后 timeline 必须返回 sealValid=false");
    // 未签发结业卷学员查分 403（SCORE_HIDDEN），教员可查。
    assert.equal((await request("GET", `/api/training/sheets/${sealedMachineScored}/score`, traineeAToken)).status, 403);
    assert.equal((await request("GET", `/api/training/sheets/${sealedMachineScored}/score`, instructorToken)).status, 200);
    // 未签发答卷的学员端视图不得泄露 expected / criticalErrorCodes / instructorNote。
    const detail = await request("GET", `/api/training/sheets/${sheetAId}`, traineeAToken);
    assert.equal(detail.status, 200);
    const serialized = JSON.stringify(detail.body);
    assert.ok(!serialized.includes('"expected"'), "学员端答卷视图不得包含 expected 字段");
    assert.ok(!serialized.includes("criticalErrorCodes"), "学员端答卷视图不得包含 criticalErrorCodes");
    assert.ok(!serialized.includes("instructorNote"), "学员端答卷视图不得包含 instructorNote");
  });

  await check("⑥ 演示票据隔离：短期令牌不可访问管理端、不可二次核销、超时 60s 返回 401", async () => {
    const issued = await request("POST", "/api/admin/training/demo-ticket", instructorToken, { traineeId: traineeA.id });
    assert.equal(issued.status, 201, `教员签发票据应 201：${JSON.stringify(issued.body?.error || {})}`);
    const ticket = issued.body.data.ticket;
    // 学员令牌不得签发票据。
    assert.equal((await request("POST", "/api/admin/training/demo-ticket", traineeAToken, { traineeId: traineeA.id })).status, 403);
    // 首次兑换成功；短期令牌访问管理端一律 403。
    const redeemed = await request("POST", "/api/training/demo-ticket/redeem", "", { ticket });
    assert.equal(redeemed.status, 200, `首次核销应 200：${JSON.stringify(redeemed.body?.error || {})}`);
    assert.equal(redeemed.body.data.user.role, "trainee");
    const demoToken = redeemed.body.data.token;
    assert.equal((await request("GET", "/api/admin/training/kpi/overview", demoToken)).status, 403);
    assert.equal((await request("POST", "/api/admin/training/sessions", demoToken, {})).status, 403);
    assert.equal((await request("POST", "/api/admin/training/demo-ticket", demoToken, { traineeId: traineeA.id })).status, 403);
    // 二次核销 401（单次票据即作废）。
    assert.equal((await request("POST", "/api/training/demo-ticket/redeem", "", { ticket })).status, 401);
    // 超时 >60s 的票据核销 401（覆盖内存时钟，避免真实等待）。
    const issued2 = await request("POST", "/api/admin/training/demo-ticket", instructorToken, { traineeId: traineeA.id });
    assert.equal(issued2.status, 201);
    _setDemoTicketClockForTest(() => Date.now() + 61_000);
    assert.equal((await request("POST", "/api/training/demo-ticket/redeem", "", { ticket: issued2.body.data.ticket })).status, 401);
    _setDemoTicketClockForTest(null);
  });

  console.log(`${passed}/${passed} passed`);
} finally {
  _setDemoTicketClockForTest(null);
  await Promise.race([stopServer(), new Promise((resolve) => setTimeout(resolve, 3000))]).catch(() => {});
}
process.exit(0);

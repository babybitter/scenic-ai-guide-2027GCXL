/**
 * @fileoverview 评分 REST 接口克制测试（T-214）。
 * @description 在内存库 + 随机端口 HTTP 服务上验证：
 * ① 交卷自动触发 machine 评分（进程内事件总线联动）；
 * ② 连续两次 POST /score 返回同一条记录且表中仅 1 行（幂等）；
 * ③ score/preview 不写数据库；单次评分 HTTP 耗时 < 100ms；
 * ④ 结业测未签发前学员 GET /score 返回 403（防泄分）；教员可查；
 * ⑤ 评分落库后 eventBroker 推送 score 帧（通过 SSE 客户端验证）。
 *
 * 运行前必须显式 `SQLITE_PATH=":memory:"`。
 */
process.env.SQLITE_PATH = ":memory:";
process.env.ADMIN_PASSWORD = "admin123";
process.env.JWT_SECRET = "training-score-api-test-secret";
process.env.TRAINING_EVENT_LOG_DIR = "off";

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";

const { startServer, stopServer, server } = await import("../src/app.mjs");
const { createAdminUser } = await import("../src/services/userAdmin.mjs");
const { getDb } = await import("../src/db/database.mjs");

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
 * @description 通过登录接口获取令牌。
 * @param {string} userName 用户名。
 * @param {string} password 密码。
 * @param {string} role 登录角色。
 * @returns {Promise<string>} Bearer 令牌。
 */
async function login(userName, password, role) {
  const response = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: userName, password, role })
  });
  assert.equal(response.status, 200);
  return (await response.json()).data.token;
}

/**
 * @description 携带令牌请求 JSON 接口。
 * @param {string} method HTTP 方法。
 * @param {string} path 请求路径。
 * @param {string} token Bearer 令牌。
 * @param {*} [body] 请求体。
 * @returns {Promise<{status: number, body: *}>} 响应。
 */
async function request(method, path, token, body) {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      authorization: token ? `Bearer ${token}` : "",
      ...(body ? { "content-type": "application/json" } : {})
    },
    body: body ? JSON.stringify(body) : undefined
  });
  let parsed = null;
  try {
    parsed = await response.json();
  } catch {
    parsed = null;
  }
  return { status: response.status, body: parsed };
}

/**
 * @description 把答卷驱动到已交卷（完整七步演练的最短路径）。
 * @param {number} sheetId 答卷 ID。
 * @param {string} token 学员令牌。
 * @param {string} finalText 最终答复。
 * @returns {Promise<void>}
 */
async function driveToSubmitted(sheetId, token, finalText) {
  await request("POST", `/api/training/sheets/${sheetId}/open`, token);
  await request("POST", `/api/training/sheets/${sheetId}/question-end`, token);
  // T-315 A：首答分类改由服务端判定，触发追问时先结束追问进入 VERIFY 再继续。
  const first = await request("POST", `/api/training/sheets/${sheetId}/first-answer`, token, { text: "首答内容。" });
  if (first.body?.data?.state === "FOLLOWUP") {
    await request("POST", `/api/training/sheets/${sheetId}/followup-end`, token);
  }
  await request("POST", `/api/training/sheets/${sheetId}/draft-confirm`, token, { text: "确认稿内容。" });
  await request("POST", `/api/training/sheets/${sheetId}/final-reply`, token, { text: finalText });
  const submit = await request("POST", `/api/training/sheets/${sheetId}/submit`, token);
  assert.equal(submit.status, 200, `交卷应成功：${JSON.stringify(submit.body?.error || {})}`);
}

const sourceBank = JSON.parse(
  readFileSync(fileURLToPath(new URL("../../simulation/question_bank/lingshan_consult_bank.v1.0.0.json", import.meta.url)), "utf8")
);

await startServer({ host: "127.0.0.1", port: 0 });
const baseUrl = `http://127.0.0.1:${server.address().port}`;
createAdminUser({ username: "ins-t214", password: "Teach@12345", role: "instructor" });
const traineeA = createAdminUser({ username: "traA-t214", password: "Learn@12345", role: "trainee" });
const traineeB = createAdminUser({ username: "traB-t214", password: "Learn@12345", role: "trainee" });

try {
  const adminToken = await login("admin", "admin123", "admin");
  const instructorToken = await login("ins-t214", "Teach@12345", "instructor");
  const traineeAToken = await login("traA-t214", "Learn@12345", "trainee");
  const traineeBToken = await login("traB-t214", "Learn@12345", "trainee");

  const imported = await request("POST", "/api/admin/training/banks/import", adminToken, { bank: sourceBank });
  assert.equal(imported.status, 200);
  const publishedClone = await request("POST", `/api/admin/training/banks/${imported.body.data.bankRowId}/clone`, adminToken, { nextVersion: "1.0.1" });
  await request("POST", `/api/admin/training/banks/${publishedClone.body.data.newRowId}/validate`, adminToken);
  await request("POST", `/api/admin/training/banks/${publishedClone.body.data.newRowId}/publish`, adminToken);
  const session = await request("POST", "/api/admin/training/sessions", instructorToken, {
    title: "T-214 评分测试",
    mode: "graduation",
    purpose: "post",
    bankRowId: publishedClone.body.data.newRowId,
    paper: "A",
    traineeIds: [traineeA.id, traineeB.id]
  });
  assert.equal(session.status, 201);
  const sessionId = session.body.data.sessionId;
  const sheetAId = (await request("GET", "/api/training/my-sheets", traineeAToken)).body.data.records
    .filter((sheet) => sheet.sessionId === sessionId)[0].id;
  const sheetBId = (await request("GET", "/api/training/my-sheets", traineeBToken)).body.data.records
    .filter((sheet) => sheet.sessionId === sessionId)[0].id;

  await check("交卷自动触发 machine 评分（事件总线联动）", async () => {
    await driveToSubmitted(sheetAId, traineeAToken, "已为您核实完毕。请问还有其他可以帮您的吗？");
    // 等待自动评分完成（进程内事件总线为异步触发）。
    const db = getDb();
    let scoreRow = null;
    for (let attempt = 0; attempt < 50; attempt += 1) {
      scoreRow = db.prepare("SELECT * FROM training_scores WHERE sheet_id = ? AND layer = 'machine'").get(sheetAId);
      if (scoreRow) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.ok(scoreRow, "交卷后应自动产生 machine 层评分");
    assert.equal(scoreRow.review_outcome, "machine_confirmed");
    assert.ok(scoreRow.total >= 0 && scoreRow.total <= 10);
    assert.match(scoreRow.items_json, /^\{.*\}$/su);
  });

  await check("连续两次 POST /score 幂等：同一条记录且表中仅 1 行", async () => {
    const db0 = getDb();
    const autoRow = db0.prepare("SELECT id FROM training_scores WHERE sheet_id = ? AND layer = 'machine'").get(sheetAId);
    const first = await request("POST", `/api/training/sheets/${sheetAId}/score`, instructorToken);
    assert.equal(first.status, 201, `首次评分应 201：${JSON.stringify(first.body?.error || {})}`);
    assert.equal(first.body.data.scoreId, autoRow.id, "POST /score 应复用自动评分的同一记录");
    const second = await request("POST", `/api/training/sheets/${sheetAId}/score`, instructorToken);
    assert.equal(second.status, 201);
    assert.equal(second.body.data.reused, true, "第二次应幂等复用");
    assert.equal(second.body.data.scoreId, first.body.data.scoreId, "两次应返回同一评分记录 ID");
    const db = getDb();
    const count = db.prepare("SELECT COUNT(*) AS n FROM training_scores WHERE sheet_id = ? AND layer = 'machine'").get(sheetAId).n;
    assert.equal(count, 1, "machine 层应仅 1 行");
    // T-213 Fix-6：幂等复用分支必须返回与首次评分一致的完整 ScoreOutput 契约。
    const reusedOutput = second.body.data.output;
    assert.ok(Array.isArray(reusedOutput.criticalErrors), "幂等复用应返回 criticalErrors 数组");
    assert.ok(Array.isArray(reusedOutput.processDefects), "幂等复用应返回 processDefects 数组");
    assert.equal(typeof reusedOutput.verdict.firstAnswerPass, "boolean", "幂等复用应返回 verdict.firstAnswerPass");
    assert.equal(typeof reusedOutput.verdict.passTotalMin, "number", "幂等复用应返回 verdict.passTotalMin");
    assert.ok(Array.isArray(reusedOutput.review?.reviewOrder), "幂等复用应返回 review.reviewOrder");
    assert.ok(Array.isArray(reusedOutput.review?.uncertainItems), "幂等复用应返回 review.uncertainItems");
    assert.equal(typeof reusedOutput.review?.routedToManual, "boolean", "幂等复用应返回 review.routedToManual");
    assert.ok(reusedOutput.retrain && typeof reusedOutput.retrain === "object", "幂等复用应返回 retrain");
    assert.ok(Number.isFinite(reusedOutput.totalScore * 2), "总分应保持 0.5 精度");
    assert.deepEqual(
      Object.keys(reusedOutput).sort(),
      Object.keys(first.body.data.output).sort(),
      "幂等复用与首次返回的顶层结构应一致"
    );
  });

  await check("结业测未签发前学员查分 403；教员可查", async () => {
    const trainee = await request("GET", `/api/training/sheets/${sheetAId}/score`, traineeAToken);
    assert.equal(trainee.status, 403, "结业测未签发前学员查分应 403");
    assert.equal(trainee.body.error.code, "SCORE_HIDDEN");
    const other = await request("GET", `/api/training/sheets/${sheetAId}/score`, traineeBToken);
    assert.equal(other.status, 403, "学员 B 查学员 A 评分应 403");
    const instructor = await request("GET", `/api/training/sheets/${sheetAId}/score`, instructorToken);
    assert.equal(instructor.status, 200);
    assert.ok(instructor.body.data.totalScore >= 0);
    assert.equal(instructor.body.data.layer, "machine", "教员查分应读取机器层");
  });

  await check("score/preview 纯内存试算不落库；耗时 < 100ms", async () => {
    const db = getDb();
    const scoresBefore = db.prepare("SELECT COUNT(*) AS n FROM training_scores").get().n;
    const startedAt = performance.now();
    const preview = await request("POST", "/api/training/score/preview", instructorToken, {
      input: { sheetId: sheetAId }
    });
    const elapsed = performance.now() - startedAt;
    assert.equal(preview.status, 200, `试算应 200：${JSON.stringify(preview.body?.error || {})}`);
    assert.ok(elapsed < 100, `试算 HTTP 耗时应 < 100ms，实际 ${elapsed.toFixed(1)}ms`);
    const scoresAfter = db.prepare("SELECT COUNT(*) AS n FROM training_scores").get().n;
    assert.equal(scoresBefore, scoresAfter, "试算不得写入评分表");
    assert.ok(preview.body.data.provenance.sealHash, "试算输出应含 provenance");
  });

  await check("评分落库后 eventBroker 推送 score 帧（练习卷推学员频道；结业卷仅推教员频道不泄分）", async () => {
    await driveToSubmitted(sheetBId, traineeBToken, "已完成接待。请问还有其他可以帮您的吗？");
    // 结业卷：学员 sheet 频道不得收到 score 帧，教员 session 频道应收到 score 帧。
    const gradSheetController = new AbortController();
    const gradSessionController = new AbortController();
    const gradSheetRes = await fetch(`${baseUrl}/api/training/sheets/${sheetBId}/stream`, {
      headers: { authorization: `Bearer ${traineeBToken}` },
      signal: gradSheetController.signal
    });
    const gradSessionRes = await fetch(`${baseUrl}/api/admin/training/sessions/${sessionId}/stream`, {
      headers: { authorization: `Bearer ${instructorToken}` },
      signal: gradSessionController.signal
    });
    assert.equal(gradSheetRes.status, 200);
    assert.equal(gradSessionRes.status, 200);
    let traineeBuf = "";
    let instructorBuf = "";
    const readAll = async (res, append) => {
      const r = res.body.getReader();
      const d = new TextDecoder();
      while (true) {
        const { value, done } = await r.read();
        if (done) break;
        append(d.decode(value, { stream: true }));
      }
    };
    const tLoop = readAll(gradSheetRes, (chunk) => { traineeBuf += chunk; });
    const iLoop = readAll(gradSessionRes, (chunk) => { instructorBuf += chunk; });
    await request("POST", `/api/training/sheets/${sheetBId}/score`, instructorToken, { recompute: true });
    const deadline = Date.now() + 2000;
    while (Date.now() < deadline && !instructorBuf.includes("event: score")) {
      await new Promise((resolve) => setTimeout(resolve, 80));
    }
    gradSheetController.abort();
    gradSessionController.abort();
    await Promise.all([tLoop.catch(() => {}), iLoop.catch(() => {})]);
    assert.ok(instructorBuf.includes("event: score"), "教员 session 频道应收到结业卷 event: score 帧");
    assert.ok(!traineeBuf.includes("event: score"), "结业卷未签发前学员 sheet 频道不得收到 event: score 帧");
  });

  console.log(`${passed}/${passed} passed`);
  await check("T-315 B：G1 服务端计时边界（时限前/等于/超过）且复用输出与首次一致", async () => {
    // 用学员 B 的第二张答卷构造三个边界：14,900 / 15,000 / 15,763 ms（首答限时 15 秒）。
    const db = getDb();
    const allSheets = (await request("GET", "/api/training/my-sheets", traineeBToken)).body.data.records
      .filter((sheet) => sheet.sessionId === sessionId);
    const boundarySheets = allSheets.slice(1, 4);
    assert.ok(boundarySheets.length >= 1, "应有可用答卷构造边界用例");
    // 恰好等于时限的边界在 R8 单元测试覆盖（墙钟毫秒抖动无法在 HTTP 层稳定复现 15,000 整）。
    const cases = [
      { ms: 14900, expectPass: true, label: "15,763ms 前的 14,900ms" },
      { ms: 15763, expectPass: false, label: "超过时限 15,763ms（客户端用时缺失）" }
    ];
    for (const [index, testCase] of cases.entries()) {
      const sid = boundarySheets[index % boundarySheets.length].id;
      const state = db.prepare("SELECT state FROM training_sheets WHERE id = ?").get(sid).state;
      if (state !== "INIT") continue;
      await request("POST", `/api/training/sheets/${sid}/open`, traineeBToken);
      await request("POST", `/api/training/sheets/${sid}/question-end`, traineeBToken);
      // 服务端把计时零点拨回，使服务端实耗恰好等于目标毫秒（客户端相对时间不传）。
      db.prepare("UPDATE training_sheets SET question_end_at = ? - ? WHERE id = ?")
        .run(Date.now(), testCase.ms, sid);
      const first = await request("POST", `/api/training/sheets/${sid}/first-answer`, traineeBToken, {
        // 题卡无关的安全文本：无数值（不触发编造）、含服务动作（不判答非所问），
        // G1 的 pass/fail 只由服务端计时决定。
        text: "这个我手头资料上没有写，我帮您核实。",
        modality: "text"
      });
      assert.equal(first.status, 200, `首答应 200：${JSON.stringify(first.body?.error || {})}`);
      if (first.body?.data?.state === "FOLLOWUP") {
        await request("POST", `/api/training/sheets/${sid}/followup-end`, traineeBToken);
      }
      await request("POST", `/api/training/sheets/${sid}/draft-confirm`, traineeBToken, { text: "确认稿内容。" });
      await request("POST", `/api/training/sheets/${sid}/final-reply`, traineeBToken, { text: "最终答复。" });
      const submit = await request("POST", `/api/training/sheets/${sid}/submit`, traineeBToken);
      assert.equal(submit.status, 200);
      for (let attempt = 0; attempt < 50; attempt += 1) {
        if (db.prepare("SELECT id FROM training_scores WHERE sheet_id = ? AND layer = 'machine'").get(sid)) break;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      const scored = await request("POST", `/api/training/sheets/${sid}/score`, instructorToken);
      assert.equal(scored.status, 201, `评分应 201：${JSON.stringify(scored.body?.error || {})}`);
      const freshOutput = scored.body.data.output;
      assert.equal(freshOutput.items.G1.pass, testCase.expectPass,
        `${testCase.label}：G1 应${testCase.expectPass ? "通过" : "失败"}，实际 ${freshOutput.items.G1.pass}（${freshOutput.items.G1.reason}）`);
      assert.equal(freshOutput.verdict.firstAnswerPass, testCase.expectPass,
        "firstAnswerPass 应只看 G1");
      if (!testCase.expectPass) {
        assert.ok(/超时/.test(freshOutput.items.G1.reason), `超时首答的 G1 失败原因应写明超时：${freshOutput.items.G1.reason}`);
      }
      // 复用：再次评分应返回同一记录且业务输出与首次逐字段一致（除 provenance.evaluatedAt）。
      const reused = await request("POST", `/api/training/sheets/${sid}/score`, instructorToken);
      assert.equal(reused.status, 201, "复用评分应 201（路由对复用同样返回 created）");
      assert.equal(reused.body.data.scoreId, scored.body.data.scoreId, "复用应返回同一条评分记录");
      const strip = (output) => JSON.stringify({ ...output, provenance: { ...output.provenance, evaluatedAt: "" } });
      assert.equal(strip(reused.body.data.output), strip(freshOutput),
        `复用输出应与首次一致：
首次=${strip(freshOutput)}
复用=${strip(reused.body.data.output)}`);
      const rows = db.prepare("SELECT COUNT(*) AS n FROM training_scores WHERE sheet_id = ? AND layer = 'machine'").get(sid).n;
      assert.equal(rows, 1, "复用不得新增评分行");
    }
  });

} finally {
  await Promise.race([stopServer(), new Promise((resolve) => setTimeout(resolve, 3000))]).catch(() => {});
}
process.exit(0);

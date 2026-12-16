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
 * ⑨ 路由加固：畸形 JSON 请求体返回 400 INVALID_JSON；评分规则/方案/试算走 SCORE 权限。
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

  console.log(`${passed}/${passed} passed`);
} finally {
  await Promise.race([stopServer(), new Promise((resolve) => setTimeout(resolve, 3000))]).catch(() => {});
}
process.exit(0);

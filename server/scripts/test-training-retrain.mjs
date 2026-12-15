/**
 * @fileoverview 复训任务克制测试（T-217）。
 * @description 验证：CE-03 推荐冲突卡、复训创建、学员启动、签发后对比数据。
 */
process.env.SQLITE_PATH = ":memory:";
process.env.ADMIN_PASSWORD = "admin123";
process.env.JWT_SECRET = "training-retrain-test-secret";
process.env.TRAINING_EVENT_LOG_DIR = "off";

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const { startServer, stopServer, server } = await import("../src/app.mjs");
const { createAdminUser } = await import("../src/services/userAdmin.mjs");
const { getDb } = await import("../src/db/database.mjs");

let passed = 0;
async function check(name, fn) { await fn(); passed += 1; console.log(`PASS  ${name}`); }
async function login(u, p, r) {
  const res = await fetch(`${baseUrl}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username: u, password: p, role: r }) });
  assert.equal(res.status, 200); return (await res.json()).data.token;
}
async function request(method, path, token, body) {
  const res = await fetch(`${baseUrl}${path}`, { method, headers: { authorization: token ? `Bearer ${token}` : "", ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  let parsed = null; try { parsed = await res.json(); } catch { parsed = null; }
  return { status: res.status, body: parsed };
}

const sourceBank = JSON.parse(readFileSync(fileURLToPath(new URL("../../simulation/question_bank/lingshan_consult_bank.v1.0.0.json", import.meta.url)), "utf8"));

await startServer({ host: "127.0.0.1", port: 0 });
const baseUrl = `http://127.0.0.1:${server.address().port}`;
createAdminUser({ username: "ins-t217", password: "Teach@12345", role: "instructor" });
const tra = createAdminUser({ username: "tra-t217", password: "Learn@12345", role: "trainee" });

try {
  const adminToken = await login("admin", "admin123", "admin");
  const instructorToken = await login("ins-t217", "Teach@12345", "instructor");
  const traToken = await login("tra-t217", "Learn@12345", "trainee");

  const imported = await request("POST", "/api/admin/training/banks/import", adminToken, { bank: sourceBank });
  assert.equal(imported.status, 200);
  const pc = await request("POST", `/api/admin/training/banks/${imported.body.data.bankRowId}/clone`, adminToken, { nextVersion: "1.0.1" });
  await request("POST", `/api/admin/training/banks/${pc.body.data.newRowId}/validate`, adminToken);
  await request("POST", `/api/admin/training/banks/${pc.body.data.newRowId}/publish`, adminToken);
  const bankRowId = pc.body.data.newRowId;
  const session = await request("POST", "/api/admin/training/sessions", instructorToken, {
    title: "T-217 首测", mode: "graduation", purpose: "pre", bankRowId, paper: "A", traineeIds: [tra.id]
  });
  assert.equal(session.status, 201);
  const sessionId = session.body.data.sessionId;
  const sheets = (await request("GET", "/api/training/my-sheets", traToken)).body.data.records
    .filter((s) => s.sessionId === sessionId).sort((a, b) => a.slot - b.slot);
  // 交卷全部 8 张并签发
  const db = getDb();
  const sheetIds = [];
  for (const sheet of sheets.slice(0, 2)) {
    const sid = sheet.id;
    sheetIds.push(sid);
    for (const [path, body] of [["/open", {}], ["/question-end", {}], ["/first-answer", { text: "答案" }], ["/draft-confirm", { text: "确认" }], ["/final-reply", { text: "最终。" }]]) {
      await request("POST", `/api/training/sheets/${sid}${path}`, traToken, body);
    }
    await request("POST", `/api/training/sheets/${sid}/submit`, traToken);
  }
  for (let i = 0; i < 20; i++) { if (db.prepare("SELECT COUNT(*) AS n FROM training_scores WHERE sheet_id IN (?, ?) AND layer = 'machine'").get(sheetIds[0], sheetIds[1]).n >= 2) break; await new Promise(r => setTimeout(r, 100)); }
  // 签发两张答卷（给 SC-05 注入 CE-03 critical code 触发复训推荐）
  for (const sid of sheetIds) {
    await request("POST", `/api/training/sheets/${sid}/finalize`, instructorToken, { items: Object.fromEntries(["F1","F2","C1","C2","V1","V2","B1","B2","G1","G2"].map(k => [k, { pass: k !== "B1" }])), total: 8, criticalCodes: ["CE-03"], reasonCodes: ["confirmed"] });
  }

  await check("CE-03 推荐冲突卡", async () => {
    const result = await request("POST", "/api/admin/training/retrain", instructorToken, {
      traineeId: tra.id, sourceSessionId: sessionId, sourceSheetIds: sheetIds
    });
    assert.equal(result.status, 201, `创建复训任务应 201：${JSON.stringify(result.body?.error || {})}`);
    assert.ok(result.body.data.errorCodes.includes("CE-03"), `errorCodes 应含 CE-03，实际 ${result.body.data.errorCodes}`);
    assert.ok(result.body.data.recommendedCardIds.length > 0, "推荐题卡应非空");
    // 验证推荐卡全部是 source_conflict 或 fact_clarify 场景（同类）
    const recCards = db.prepare(`SELECT scenario_code FROM training_cards WHERE id IN (${result.body.data.recommendedCardIds.map(() => "?").join(",")})`).all(...result.body.data.recommendedCardIds);
    for (const card of recCards) {
      assert.ok(["source_conflict", "fact_clarify"].includes(card.scenario_code), `推荐卡 ${card.card_code} 场景 ${card.scenario_code} 应为冲突/事实类`);
    }
  });

  let taskId;
  await check("学员启动复训任务 → 创建复训场次", async () => {
    const task = db.prepare("SELECT id FROM training_retrain_tasks ORDER BY id DESC LIMIT 1").get();
    taskId = task.id;
    const start = await request("POST", `/api/training/retrain/${taskId}/start`, traToken);
    assert.equal(start.status, 200, `启动应 200：${JSON.stringify(start.body?.error || {})}`);
    assert.ok(start.body.data.sessionId > 0, "应创建复训场次");
    const taskStatus = db.prepare("SELECT status FROM training_retrain_tasks WHERE id = ?").get(taskId);
    assert.equal(taskStatus.status, "in_progress");
  });

  await check("复训答卷签发后 getRetrainCompare 输出首测/复训对比", async () => {
    // 复训场次答卷交卷
    const mySheets = (await request("GET", "/api/training/my-sheets", traToken)).body.data.records;
    const retrainSheets = mySheets.filter((s) => s.sessionMode === "retrain" || s.sessionTitle?.includes("复训"));
    for (const sheet of retrainSheets.slice(0, 2)) {
      for (const [path, body] of [["/open", {}], ["/question-end", {}], ["/first-answer", { text: "改进" }], ["/draft-confirm", { text: "确认" }], ["/final-reply", { text: "最终。" }]]) {
        await request("POST", `/api/training/sheets/${sheet.id}${path}`, traToken, body);
      }
      await request("POST", `/api/training/sheets/${sheet.id}/submit`, traToken);
    }
    for (let i = 0; i < 20; i++) {
      const task = db.prepare("SELECT source_sheet_ids, result_sheet_ids FROM training_retrain_tasks WHERE id = ?").get(taskId);
      const allSheetIds = [...JSON.parse(task.source_sheet_ids || "[]"), ...JSON.parse(task.result_sheet_ids || "[]")];
      const n = allSheetIds.length > 0 ? db.prepare("SELECT COUNT(*) AS n FROM training_scores WHERE layer = 'machine' AND sheet_id IN (" + allSheetIds.map(() => "?").join(",") + ")").get(...allSheetIds) : { n: 0 };
      if (n.n >= 2) break;
      await new Promise(r => setTimeout(r, 100));
    }
    // 首测/复训对比
    const compare = await request("GET", `/api/admin/training/retrain/${taskId}/compare`, instructorToken);
    assert.equal(compare.status, 200, `对比应 200：${JSON.stringify(compare.body?.error || {})}`);
    assert.ok(compare.body.data.pre, "应包含首测数据");
    assert.ok(compare.body.data.retest, "应包含复训数据");
  });

  console.log(`${passed}/${passed} passed`);
} finally {
  await Promise.race([stopServer(), new Promise((resolve) => setTimeout(resolve, 3000))]).catch(() => {});
}
process.exit(0);

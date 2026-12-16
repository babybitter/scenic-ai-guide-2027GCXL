/**
 * @fileoverview 复训任务克制测试（T-217 + T-213 Fix-3）。
 * @description 验证：CE-03 推荐冲突卡且推荐集非空、复训创建、学员启动（学员 B 越权 403、
 * 重复启动 409）、管理端列表/详情接口、复训答卷 /submit + /finalize 后任务自动
 * `completed` 且 compare.retest.totalScore > 0。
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
const traB = createAdminUser({ username: "trab-t217", password: "Learn@12345", role: "trainee" });

try {
  const adminToken = await login("admin", "admin123", "admin");
  const instructorToken = await login("ins-t217", "Teach@12345", "instructor");
  const traToken = await login("tra-t217", "Learn@12345", "trainee");
  const traBToken = await login("trab-t217", "Learn@12345", "trainee");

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

/**
 * @description 顺序驱动答卷步骤；首答触发追问时自动插入 followup-end（T-315 A）。
 * @param {Function} request HTTP 请求函数。
 * @param {number} sheetId 答卷 ID。
 * @param {string} token 学员令牌。
 * @param {Array<[string, object]>} steps 步骤列表。
 */
async function driveSteps(request, sheetId, token, steps) {
  for (const [path, body] of steps) {
    const res = await request("POST", `/api/training/sheets/${sheetId}${path}`, token, body);
    if (path === "/first-answer" && res.body?.data?.state === "FOLLOWUP") {
      await request("POST", `/api/training/sheets/${sheetId}/followup-end`, token);
    }
  }
}

  const db = getDb();
  const sheetIds = [];
  for (const sheet of sheets.slice(0, 2)) {
    const sid = sheet.id;
    sheetIds.push(sid);
    await driveSteps(request, sid, traToken, [["/open", {}], ["/question-end", {}], ["/first-answer", { text: "答案" }], ["/draft-confirm", { text: "确认" }], ["/final-reply", { text: "最终。" }]]);
    await request("POST", `/api/training/sheets/${sid}/submit`, traToken);
  }
  for (let i = 0; i < 20; i++) { if (db.prepare("SELECT COUNT(*) AS n FROM training_scores WHERE sheet_id IN (?, ?) AND layer = 'machine'").get(sheetIds[0], sheetIds[1]).n >= 2) break; await new Promise(r => setTimeout(r, 100)); }
  // 签发两张答卷（给 SC-05 注入 CE-03 critical code 触发复训推荐）。
  // T-315 D：终评项与机器逐项一致（零改动免理由），关键错误由 criticalCodes 注入。
  for (const sid of sheetIds) {
    const machineRow = db.prepare("SELECT items_json FROM training_scores WHERE sheet_id = ? AND layer = 'machine'").get(sid);
    const machineItems = JSON.parse(machineRow.items_json || "{}");
    await request("POST", `/api/training/sheets/${sid}/finalize`, instructorToken, {
      items: Object.fromEntries(["F1","F2","C1","C2","V1","V2","B1","B2","G1","G2"].map(k => [k, { pass: machineItems[k]?.pass === true }])),
      criticalCodes: ["CE-03"], reasonCodes: ["confirmed"]
    });
  }

  await check("CE-03 推荐冲突卡", async () => {
    const result = await request("POST", "/api/admin/training/retrain", instructorToken, {
      traineeId: tra.id, sourceSessionId: sessionId, sourceSheetIds: sheetIds
    });
    assert.equal(result.status, 201, `创建复训任务应 201：${JSON.stringify(result.body?.error || {})}`);
    assert.ok(result.body.data.errorCodes.includes("CE-03"), `errorCodes 应含 CE-03，实际 ${result.body.data.errorCodes}`);
    assert.ok(result.body.data.recommendedCardIds.length > 0, "推荐题卡应非空");
    // 验证推荐卡全部是 source_conflict 或 fact_clarify 场景（同类）
    const recCards = db.prepare(`SELECT scenario_code, bank_row_id FROM training_cards WHERE id IN (${result.body.data.recommendedCardIds.map(() => "?").join(",")})`).all(...result.body.data.recommendedCardIds);
    for (const card of recCards) {
      assert.ok(["source_conflict", "fact_clarify"].includes(card.scenario_code), `推荐卡 ${card.card_code} 场景 ${card.scenario_code} 应为冲突/事实类`);
    }
    // T-315 E（P0-6）：1.0.0 与 1.0.1 双版本并存时，推荐必须全部限定来源场次题库版本。
    const foreignCards = recCards.filter((card) => Number(card.bank_row_id) !== Number(bankRowId));
    assert.equal(foreignCards.length, 0, `推荐混入了其他题库版本的题卡：${JSON.stringify(foreignCards)}`);
  });

  let taskId;
  await check("教员微调 assignedCardIds / focus / dueAt 生效；跨库题卡 400；学员 my-retrain 仅见自己", async () => {
    const allBankCards = db
      .prepare("SELECT id FROM training_cards WHERE bank_row_id = ? AND status != 'disabled' ORDER BY id ASC LIMIT 2")
      .all(bankRowId)
      .map((r) => Number(r.id));
    assert.equal(allBankCards.length, 2, "来源题库应至少有 2 张可用题卡");
    const dueAt = Date.now() + 72 * 3600 * 1000;
    const custom = await request("POST", "/api/admin/training/retrain", instructorToken, {
      traineeId: tra.id,
      sourceSessionId: sessionId,
      sourceSheetIds: [sheetIds[0]],
      assignedCardIds: allBankCards,
      focus: "重点强化信源核对",
      dueAt
    });
    assert.equal(custom.status, 201, `微调创建应 201：${JSON.stringify(custom.body?.error || {})}`);
    taskId = custom.body.data.taskId;
    assert.deepEqual(custom.body.data.recommendedCardIds, allBankCards, "应采纳教员微调的题卡");
    assert.equal(custom.body.data.focus, "重点强化信源核对");
    assert.equal(custom.body.data.dueAt, dueAt);
    // 非法题卡 ID（不存在/跨库）应 400
    const badCard = await request("POST", "/api/admin/training/retrain", instructorToken, {
      traineeId: tra.id,
      sourceSessionId: sessionId,
      sourceSheetIds: [sheetIds[0]],
      assignedCardIds: [999999]
    });
    assert.equal(badCard.status, 400, "跨库/不存在题卡应 400");
    assert.equal(badCard.body.error.code, "RETRAIN_CARD_INVALID");
    // T-315 E：真实异库题卡（1.0.0 原版卡）指派到 1.0.1 来源场次应 400。
    const foreignCardId = db
      .prepare("SELECT id FROM training_cards WHERE bank_row_id = ? AND card_code = 'SC-03' LIMIT 1")
      .get(imported.body.data.bankRowId)?.id;
    if (foreignCardId) {
      const foreignCard = await request("POST", "/api/admin/training/retrain", instructorToken, {
        traineeId: tra.id,
        sourceSessionId: sessionId,
        sourceSheetIds: [sheetIds[0]],
        assignedCardIds: [Number(foreignCardId)]
      });
      assert.equal(foreignCard.status, 400, "真实异库题卡应 400");
      assert.equal(foreignCard.body.error.code, "RETRAIN_CARD_INVALID");
    }
    // 管理端列表可见 dueAt 与 assignedCardCount
    const list = await request("GET", "/api/admin/training/retrain?status=pending", instructorToken);
    assert.equal(list.status, 200, `列表应 200：${JSON.stringify(list.body?.error || {})}`);
    const listed = list.body.data.records.find((row) => row.taskId === taskId);
    assert.ok(listed, "列表应包含刚创建的任务");
    assert.equal(listed.status, "pending");
    assert.equal(listed.dueAt, dueAt, "列表应返回 dueAt");
    assert.equal(listed.assignedCardCount, 2);
    // 学员端 my-retrain 隔离：学员 A 可见、学员 B 不可见
    const myA = await request("GET", "/api/training/my-retrain", traToken);
    assert.equal(myA.status, 200);
    assert.ok(myA.body.data.records.some((r) => r.taskId === taskId && r.dueAt === dueAt), "学员 A 应看到自己的复训任务");
    const myB = await request("GET", "/api/training/my-retrain", traBToken);
    assert.equal(myB.status, 200);
    assert.equal(myB.body.data.records.some((r) => r.taskId === taskId), false, "学员 B 不应看到学员 A 的复训任务");
  });

  await check("管理端列表/详情接口可见任务；学员 B 启动学员 A 任务返回 403", async () => {
    // 列表（T-213 Fix-3）：分页结构 + 本任务可见。
    const list = await request("GET", "/api/admin/training/retrain?status=pending", instructorToken);
    assert.equal(list.status, 200, `列表应 200：${JSON.stringify(list.body?.error || {})}`);
    assert.equal(list.body.data.size, 20);
    assert.ok(list.body.data.total >= 1, "待处理任务应至少 1 条");
    const listed = list.body.data.records.find((row) => row.taskId === taskId);
    assert.ok(listed, "列表应包含刚创建的任务");
    assert.equal(listed.status, "pending");
    // 详情（T-213 Fix-3）。
    const detail = await request("GET", `/api/admin/training/retrain/${taskId}`, instructorToken);
    assert.equal(detail.status, 200, `详情应 200：${JSON.stringify(detail.body?.error || {})}`);
    assert.equal(detail.body.data.taskId, taskId);
    assert.equal(detail.body.data.traineeId, String(tra.id));
    assert.ok(Array.isArray(detail.body.data.assignedCardIds) && detail.body.data.assignedCardIds.length > 0);
    // 学员 B 启动学员 A 的任务 → 403。
    const forbidden = await request("POST", `/api/training/retrain/${taskId}/start`, traBToken);
    assert.equal(forbidden.status, 403, `学员 B 启动应 403：${JSON.stringify(forbidden.body?.error || {})}`);
    assert.equal(forbidden.body.error.code, "TASK_FORBIDDEN");
  });

  await check("学员启动复训任务 → 创建复训场次并回写 result_sheet_ids；重复启动 409", async () => {
    const start = await request("POST", `/api/training/retrain/${taskId}/start`, traToken);
    assert.equal(start.status, 200, `启动应 200：${JSON.stringify(start.body?.error || {})}`);
    assert.ok(start.body.data.sessionId > 0, "应创建复训场次");
    assert.ok(Array.isArray(start.body.data.retrainSheetIds) && start.body.data.retrainSheetIds.length > 0, "启动应回写复训答卷 ID");
    const taskRow = db.prepare("SELECT status, result_sheet_ids FROM training_retrain_tasks WHERE id = ?").get(taskId);
    assert.equal(taskRow.status, "in_progress");
    assert.deepEqual(JSON.parse(taskRow.result_sheet_ids || "[]"), start.body.data.retrainSheetIds, "result_sheet_ids 应与启动回写一致");
    const repeat = await request("POST", `/api/training/retrain/${taskId}/start`, traToken);
    assert.equal(repeat.status, 409, "重复启动应 409");
    assert.equal(repeat.body.error.code, "TASK_ALREADY_STARTED");
  });

  await check("复训答卷 /submit + /finalize 后任务自动 completed 且 compare.retest.totalScore > 0", async () => {
    // 复训场次答卷全部交卷。
    const mySheets = (await request("GET", "/api/training/my-sheets", traToken)).body.data.records;
    const retrainSheets = mySheets.filter((s) => s.sessionMode === "retrain" || s.sessionTitle?.includes("复训"));
    assert.ok(retrainSheets.length > 0, "应存在复训答卷");
    for (const sheet of retrainSheets) {
      await driveSteps(request, sheet.id, traToken, [["/open", {}], ["/question-end", {}], ["/first-answer", { text: "改进" }], ["/draft-confirm", { text: "确认" }], ["/final-reply", { text: "最终。" }]]);
      await request("POST", `/api/training/sheets/${sheet.id}/submit`, traToken);
    }
    // 等机器评分全部完成。
    for (let i = 0; i < 30; i++) {
      const task = db.prepare("SELECT result_sheet_ids FROM training_retrain_tasks WHERE id = ?").get(taskId);
      const ids = JSON.parse(task.result_sheet_ids || "[]");
      const n = ids.length > 0 ? db.prepare(`SELECT COUNT(*) AS n FROM training_scores WHERE layer = 'machine' AND sheet_id IN (${ids.map(() => "?").join(",")})`).get(...ids) : { n: 0 };
      if (n.n >= ids.length) break;
      await new Promise(r => setTimeout(r, 100));
    }
    // 逐张签发（触发 review.signed → 任务自动 completed）。
    // T-315 D：终评与机器逐项一致（零改动免理由）；总分由服务端按权重重算。
    for (const sheet of retrainSheets) {
      const machineRow = db.prepare("SELECT items_json FROM training_scores WHERE sheet_id = ? AND layer = 'machine'").get(sheet.id);
      const machineItems = JSON.parse(machineRow.items_json || "{}");
      const fin = await request("POST", `/api/training/sheets/${sheet.id}/finalize`, instructorToken, {
        items: Object.fromEntries(["F1","F2","C1","C2","V1","V2","B1","B2","G1","G2"].map(k => [k, { pass: machineItems[k]?.pass === true }])),
        criticalCodes: [], reasonCodes: []
      });
      assert.equal(fin.status, 200, `复训答卷签发应 200：${JSON.stringify(fin.body?.error || {})}`);
    }
    const taskRow = db.prepare("SELECT status, completed_at FROM training_retrain_tasks WHERE id = ?").get(taskId);
    assert.equal(taskRow.status, "completed", "全部复训答卷签发后任务应自动 completed");
    assert.ok(taskRow.completed_at > 0, "completed_at 应回写");
    // 首测/复训对比：retest.totalScore > 0。
    const compare = await request("GET", `/api/admin/training/retrain/${taskId}/compare`, instructorToken);
    assert.equal(compare.status, 200, `对比应 200：${JSON.stringify(compare.body?.error || {})}`);
    assert.ok(compare.body.data.pre, "应包含首测数据");
    assert.ok(compare.body.data.retest, "应包含复训数据");
    assert.ok(compare.body.data.retest.totalScore > 0, `复测总分应 > 0，实际 ${compare.body.data.retest.totalScore}`);
    assert.ok(compare.body.data.retest.sheets > 0, "复测已签发答卷数应 > 0");
    assert.ok(compare.body.data.retest.avgScore > 0, "复测均分应 > 0");
  });

  console.log(`${passed}/${passed} passed`);
} finally {
  await Promise.race([stopServer(), new Promise((resolve) => setTimeout(resolve, 3000))]).catch(() => {});
}
process.exit(0);

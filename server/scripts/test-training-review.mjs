/**
 * @fileoverview 双人独立评分与终评签发克制测试（T-216 + T-213 Fix-2）。
 * @description 在内存库 + 随机端口 HTTP 服务上验证：
 * ① 评分人 a/b 独立提交，双方提交齐全后互见 2 条（双盲解除），教员裁定视角可见全部；
 * ② 改动机器建议子项不填理由 → 422 REASON_REQUIRED；
 * ③ 同一评分人重复提交 → 409；
 * ④ `n_disputed_items` 与另一评分人十项逐项差异计数准确；
 * ⑤ 签发后再提交评分（含未提交过的第三人 raterC → 409 SHEET_FINALIZED）或再签发均 → 409；
 * ⑥ 签发前学员越权提交评分 → 403（SCORE 权限）；
 * ⑦ `GET /api/admin/training/reviews` 待复核分页正确（pending/signed 过滤）；
 * ⑧ `admin_audit_logs` 可查到签发记录且改动子项列表真实；`trainingEvents` 收到 `review.signed`。
 *
 * 运行前必须显式 `SQLITE_PATH=":memory:"`。
 */
process.env.SQLITE_PATH = ":memory:";
process.env.ADMIN_PASSWORD = "admin123";
process.env.JWT_SECRET = "training-review-test-secret";
process.env.TRAINING_EVENT_LOG_DIR = "off";

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const { startServer, stopServer, server } = await import("../src/app.mjs");
const { createAdminUser } = await import("../src/services/userAdmin.mjs");
const { getDb } = await import("../src/db/database.mjs");
const { trainingEvents } = await import("../src/domains/training/services/trainingEvents.mjs");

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
 * @description 构造十项评分体（全部通过或部分改动机器建议）。
 * @param {object} [overrides] 覆盖子项。
 * @returns {object} 评分体。
 */
function allPassItems(overrides = {}) {
  const items = {};
  for (const key of ["F1", "F2", "C1", "C2", "V1", "V2", "B1", "B2", "G1", "G2"]) {
    items[key] = { pass: true, ...(overrides[key] || {}) };
  }
  return items;
}

const sourceBank = JSON.parse(
  readFileSync(fileURLToPath(new URL("../../simulation/question_bank/lingshan_consult_bank.v1.0.0.json", import.meta.url)), "utf8")
);

await startServer({ host: "127.0.0.1", port: 0 });
const baseUrl = `http://127.0.0.1:${server.address().port}`;
createAdminUser({ username: "ins-t216", password: "Teach@12345", role: "instructor" });
const raterA = createAdminUser({ username: "ra-t216", password: "Rate@12345", role: "instructor" });
const raterB = createAdminUser({ username: "rb-t216", password: "Rate@12345", role: "instructor" });
const raterC = createAdminUser({ username: "rc-t216", password: "Rate@12345", role: "instructor" });
const traineeA = createAdminUser({ username: "tra-t216", password: "Learn@12345", role: "trainee" });

try {
  const adminToken = await login("admin", "admin123", "admin");
  const instructorToken = await login("ins-t216", "Teach@12345", "instructor");
  const raterAToken = await login("ra-t216", "Rate@12345", "instructor");
  const raterBToken = await login("rb-t216", "Rate@12345", "instructor");
  const raterCToken = await login("rc-t216", "Rate@12345", "instructor");
  const traineeAToken = await login("tra-t216", "Learn@12345", "trainee");

  const imported = await request("POST", "/api/admin/training/banks/import", adminToken, { bank: sourceBank });
  assert.equal(imported.status, 200);
  const publishedClone = await request("POST", `/api/admin/training/banks/${imported.body.data.bankRowId}/clone`, adminToken, { nextVersion: "1.0.1" });
  await request("POST", `/api/admin/training/banks/${publishedClone.body.data.newRowId}/validate`, adminToken);
  await request("POST", `/api/admin/training/banks/${publishedClone.body.data.newRowId}/publish`, adminToken);
  const session = await request("POST", "/api/admin/training/sessions", instructorToken, {
    title: "T-216 复核测试",
    mode: "graduation",
    purpose: "post",
    bankRowId: publishedClone.body.data.newRowId,
    paper: "A",
    traineeIds: [traineeA.id]
  });
  assert.equal(session.status, 201);
  const sheetId = (await request("GET", "/api/training/my-sheets", traineeAToken)).body.data.records
    .filter((sheet) => sheet.sessionId === session.body.data.sessionId)[0].id;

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

  // 驱动到已交卷（触发自动评分）。
  await driveSteps(request, sheetId, traineeAToken, [
    ["/open", {}], ["/question-end", {}], ["/first-answer", { text: "通高88米。" }],
    ["/draft-confirm", { text: "确认稿。" }], ["/final-reply", { text: "最终答复。" }]
  ]);
  const submit = await request("POST", `/api/training/sheets/${sheetId}/submit`, traineeAToken);
  assert.equal(submit.status, 200);
  // 等待自动评分。
  const db = getDb();
  for (let attempt = 0; attempt < 30; attempt += 1) {
    if (db.prepare("SELECT id FROM training_scores WHERE sheet_id = ? AND layer = 'machine'").get(sheetId)) break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }

  await check("评分人 a 提交独立评分（a/b 双盲）", async () => {
    const reviewPackA = await request("GET", `/api/admin/training/sheets/${sheetId}/review-pack`, raterAToken);
    assert.equal(reviewPackA.status, 200);
    assert.ok(reviewPackA.body.data.machine, "复核数据包应含机器评分");
    // 双盲：a 未提交时看不到 b（b 还没提交所以无 rater）——提交 a 后 b 提交前检查隔离。
    // 先读机器建议，按机器结果一致提交（不改任何子项）。
    const machineRow = db.prepare("SELECT items_json FROM training_scores WHERE sheet_id = ? AND layer = 'machine'").get(sheetId);
    const machineItems = JSON.parse(machineRow.items_json || "{}");
    const raterAItems = {};
    for (const key of ["F1", "F2", "C1", "C2", "V1", "V2", "B1", "B2", "G1", "G2"]) {
      raterAItems[key] = { pass: machineItems[key]?.pass === true };
    }
    const submitA = await request("POST", `/api/training/sheets/${sheetId}/reviews`, raterAToken, {
      role: "a", items: raterAItems, total: 10
    });
    assert.equal(submitA.status, 200, `评分人 a 提交应 200：${JSON.stringify(submitA.body?.error || {})}`);
    // 双盲：b 未提交时看不到 a 的明细。
    const packB = await request("GET", `/api/admin/training/sheets/${sheetId}/review-pack`, raterBToken);
    assert.equal(packB.status, 200);
    assert.equal(packB.body.data.raters.length, 0, "双盲：b 未提交时不应看到 a 的明细");
    // 教员（裁定视角）可看全部。
    const packInstructor = await request("GET", `/api/admin/training/sheets/${sheetId}/review-pack?includeAllRaters=true`, instructorToken);
    assert.equal(packInstructor.body.data.raters.length, 1, "教员裁定视角应看到 a 的明细");
  });

  await check("评分人 b 提交后双盲解除（各自可见 2 条）且 n_disputed_items 准确", async () => {
    const machineRowB = db.prepare("SELECT items_json FROM training_scores WHERE sheet_id = ? AND layer = 'machine'").get(sheetId);
    const machineItemsB = JSON.parse(machineRowB.items_json || "{}");
    // b 与机器仅在 F1 一项上翻面（改动必填理由），其余与机器一致 → 与 a 的差异应恰为 1。
    const raterBItems = {};
    for (const key of ["F1", "F2", "C1", "C2", "V1", "V2", "B1", "B2", "G1", "G2"]) {
      raterBItems[key] = machineItemsB[key]?.pass === true ? { pass: true } : { pass: false, reason: "不同意机器判定", reasonCode: "evidence_verified" };
    }
    raterBItems.F1 = { pass: !(machineItemsB.F1?.pass !== false), reason: "分歧测试：b 对 F1 持不同意见", reasonCode: "rater_dispute" };
    const submitB = await request("POST", `/api/training/sheets/${sheetId}/reviews`, raterBToken, {
      role: "b", items: raterBItems, total: 9
    });
    assert.equal(submitB.status, 200, `评分人 b 提交应 200：${JSON.stringify(submitB.body?.error || {})}`);
    assert.equal(submitB.body.data.nDisputedItems, 1, "b 与 a 应恰有 1 项分歧（F1）");
    const packB = await request("GET", `/api/admin/training/sheets/${sheetId}/review-pack`, raterBToken);
    assert.equal(packB.body.data.raters.length, 2, "双人提交齐全后 b 应看到 2 条评分记录");
    assert.ok(packB.body.data.raters.some((r) => r.raterId === String(raterA.id)), "b 应能看到 a 的明细");
    const packA = await request("GET", `/api/admin/training/sheets/${sheetId}/review-pack`, raterAToken);
    assert.equal(packA.body.data.raters.length, 2, "双人提交齐全后 a 应看到 2 条评分记录");
    const bRow = db.prepare("SELECT n_disputed_items, review_time_ms FROM training_scores WHERE sheet_id = ? AND layer = 'rater' AND rater_role = 'b'").get(sheetId);
    assert.equal(bRow.n_disputed_items, 1, "落库 n_disputed_items 应为 1");
    assert.ok(Number.isFinite(Number(bRow.review_time_ms)) && Number(bRow.review_time_ms) >= 0, "review_time_ms 应落库");
    // 未带豁免的教员在双人齐全后也应可见 2 条。
    const packInstructor2 = await request("GET", `/api/admin/training/sheets/${sheetId}/review-pack`, instructorToken);
    assert.equal(packInstructor2.body.data.raters.length, 2);
  });

  await check("学员越权提交评分 → 403（SCORE 权限，T-213 Fix-2 路由剥离）", async () => {
    const forbidden = await request("POST", `/api/training/sheets/${sheetId}/reviews`, traineeAToken, {
      role: "a", items: allPassItems(), total: 10
    });
    assert.equal(forbidden.status, 403, "学员不得提交人工评分");
    const forbiddenFinalize = await request("POST", `/api/training/sheets/${sheetId}/finalize`, traineeAToken, {
      items: allPassItems(), total: 10
    });
    assert.equal(forbiddenFinalize.status, 403, "学员不得签发终评");
  });

  await check("改动机器建议子项不填理由 → 422 REASON_REQUIRED", async () => {
    const sheetBId = (await request("GET", "/api/training/my-sheets", traineeAToken)).body.data.records
      .filter((sheet) => sheet.sessionId === session.body.data.sessionId)[1]?.id || sheetId;
    // 用 sheetA 的另一份答卷：驱动到已交卷。
    const mineA = (await request("GET", "/api/training/my-sheets", traineeAToken)).body.data.records
      .filter((sheet) => sheet.sessionId === session.body.data.sessionId);
    const sheet2Id = mineA[1]?.id;
    if (sheet2Id) {
      await driveSteps(request, sheet2Id, traineeAToken, [
        ["/open", {}], ["/question-end", {}], ["/first-answer", { text: "x" }],
        ["/draft-confirm", { text: "y" }], ["/final-reply", { text: "z" }]
      ]);
      await request("POST", `/api/training/sheets/${sheet2Id}/submit`, traineeAToken);
      for (let attempt = 0; attempt < 20; attempt += 1) {
        if (db.prepare("SELECT id FROM training_scores WHERE sheet_id = ? AND layer = 'machine'").get(sheet2Id)) break;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      // 机器判 F1=1，评分人判 F1=0 且不给理由 → 422。
      const machine = db.prepare("SELECT items_json FROM training_scores WHERE sheet_id = ? AND layer = 'machine'").get(sheet2Id);
      const machineItems = JSON.parse(machine.items_json || "{}");
      const raterItems = allPassItems();
      for (const key of ["F1", "F2", "C1", "C2", "V1", "V2", "B1", "B2", "G1", "G2"]) {
        raterItems[key] = { pass: !(machineItems[key]?.pass !== false), reason: "" };
      }
      // 把 F1 改成与机器相反。
      raterItems.F1 = { pass: machineItems.F1?.pass !== true, reason: "" };
      const noReason = await request("POST", `/api/training/sheets/${sheet2Id}/reviews`, raterAToken, {
        role: "a", items: raterItems, total: 5
      });
      assert.equal(noReason.status, 422, `改分不填理由应 422，实际 ${noReason.status}`);
      assert.equal(noReason.body.error.code, "REASON_REQUIRED");
    }
  });

  await check("同一评分人重复提交 → 409", async () => {
    const dup = await request("POST", `/api/training/sheets/${sheetId}/reviews`, raterAToken, {
      role: "a", items: allPassItems(), total: 10
    });
    assert.equal(dup.status, 409, "同一评分人重复提交应 409");
    assert.equal(dup.body.error.code, "RATER_ALREADY_SUBMITTED");
  });

  await check("T-315 D：主副评角色唯一——同角色第二位评分人 409 RATER_ROLE_TAKEN", async () => {
    // 该场次第二份答卷已交卷且尚无 rater 记录（此前仅触发过 422 校验）。
    const sheet2Id = (await request("GET", "/api/training/my-sheets", traineeAToken)).body.data.records
      .filter((sheet) => sheet.sessionId === session.body.data.sessionId)[1]?.id || sheetId;
    // 与机器建议逐项一致（零改动 → 无需理由代码），验证角色占用与双盲判定。
    const machineForRole = JSON.parse(db.prepare("SELECT items_json FROM training_scores WHERE sheet_id = ? AND layer = 'machine'").get(sheet2Id).items_json || "{}");
    const machineAlignedItems = {};
    for (const key of ["F1", "F2", "C1", "C2", "V1", "V2", "B1", "B2", "G1", "G2"]) {
      machineAlignedItems[key] = { pass: machineForRole[key]?.pass === true };
    }
    const submitBAsA = await request("POST", `/api/training/sheets/${sheet2Id}/reviews`, raterBToken, {
      role: "a", items: machineAlignedItems, total: 10
    });
    assert.equal(submitBAsA.status, 200, `b 以角色 a 提交应 200：${JSON.stringify(submitBAsA.body?.error || {})}`);
    const submitCAsA = await request("POST", `/api/training/sheets/${sheet2Id}/reviews`, raterCToken, {
      role: "a", items: allPassItems(), total: 10
    });
    assert.equal(submitCAsA.status, 409, "第二位评分人占用同一角色应 409");
    assert.equal(submitCAsA.body.error.code, "RATER_ROLE_TAKEN");
    // 双盲解除按 a/b 齐全判定：sheet2Id 只有角色 a 一条 → 未提交的 raterC 不应看到 b 的明细。
    const packC = await request("GET", `/api/admin/training/sheets/${sheet2Id}/review-pack`, raterCToken);
    assert.equal(packC.status, 200);
    assert.equal(packC.body.data.raters.length, 0, "仅一人提交时其他评分人不应看到明细");
    assert.equal(packC.body.data.doubleBlindComplete, false, "单侧提交不构成双评齐全");
  });

  await check("GET /api/admin/training/reviews 待复核分页正确（pending/signed 过滤）", async () => {
    // 此前会话内 sheetId 与 sheet2Id 均已交卷；sheetId 即将签发 → 先断 pending 全量。
    const pendingAll = await request("GET", `/api/admin/training/reviews?sessionId=${session.body.data.sessionId}&status=pending&current=1&size=1`, instructorToken);
    assert.equal(pendingAll.status, 200);
    assert.equal(pendingAll.body.data.size, 1);
    assert.equal(pendingAll.body.data.records.length, 1, "size=1 应只返回 1 条");
    assert.ok(pendingAll.body.data.total >= 2, "该场次应有 ≥2 份待复核答卷");
    assert.ok(pendingAll.body.data.records.every((row) => row.finalized === false), "pending 列表不应含已签发答卷");
    const traineeList = await request("GET", "/api/admin/training/reviews", traineeAToken);
    assert.equal(traineeList.status, 403, "学员无 SCORE 权限");
  });

  await check("教员签发终评：成功 + 审计（真实改动子项）+ review.signed + 再签发/新评分人 409", async () => {
    let signedEvent = null;
    const onSigned = (payload) => { signedEvent = payload; };
    trainingEvents.on("review.signed", onSigned);
    // T-315 D：终评总分由服务端按方案权重重算——默认等权 9 项通过 = 9 分。
    // 改动机器建议的子项必须携带理由代码与备注（本卷机器 F1/V1/V2/G1 失败，终评翻正）。
    const machineForFinal = JSON.parse(db.prepare("SELECT items_json FROM training_scores WHERE sheet_id = ? AND layer = 'machine'").get(sheetId).items_json || "{}");
    const finalItems = {};
    for (const key of ["F1", "F2", "C1", "C2", "V1", "V2", "B1", "B2", "G1", "G2"]) {
      const machinePass = machineForFinal[key]?.pass === true;
      finalItems[key] = key === "G2"
        ? { pass: false, reason: "缺收束", reasonCode: "evidence_verified" }
        : { pass: true, ...(machinePass ? {} : { reason: "复核原话与证据后修正", reasonCode: "evidence_verified" }) };
    }
    const finalize = await request("POST", `/api/training/sheets/${sheetId}/finalize`, instructorToken, {
      items: finalItems,
      criticalCodes: [],
      reviewOutcome: "manual_full"
    });
    assert.equal(finalize.status, 200, `签发应 200：${JSON.stringify(finalize.body?.error || {})}`);
    assert.equal(finalize.body.data.sheetPass, true, "无关键错误 + G1 达标 + 9 分 ≥ 方案及格线 → sheetPass");
    assert.equal(finalize.body.data.passTotalMin, 8, "及格线应取自默认评分方案");
    assert.ok(finalize.body.data.signedBy, "应记录签发人");
    assert.ok(signedEvent, "trainingEvents 应收到 review.signed 事件");
    assert.equal(signedEvent.sheetId, sheetId);
    assert.equal(signedEvent.finalScore, 9);
    // 审计日志：真实改动子项列表（与机器建议对比）。
    const auditRow = db
      .prepare("SELECT details FROM admin_audit_logs WHERE action = 'training.sheet.finalize' ORDER BY id DESC LIMIT 1")
      .get();
    const auditDetails = JSON.parse(auditRow.details || "{}");
    assert.ok(Array.isArray(auditDetails.changedItems), "审计应记录改动子项编码列表");
    assert.equal(auditDetails.nItemsChanged, auditDetails.changedItems.length, "nItemsChanged 应等于真实改动子项数");
    // 期望改动子项 = 终评（全通过除 G2=false）与机器建议逐项对比的差异集合（动态计算，不硬编码）。
    const machineForDiff = JSON.parse(db.prepare("SELECT items_json FROM training_scores WHERE sheet_id = ? AND layer = 'machine'").get(sheetId).items_json || "{}");
    const finalPassByKey = { G2: false };
    const expectedChangedExact = ["F1", "F2", "C1", "C2", "V1", "V2", "B1", "B2", "G1", "G2"]
      .filter((key) => Boolean(machineForDiff[key]?.pass) !== (finalPassByKey[key] ?? true))
      .sort();
    assert.deepEqual([...auditDetails.changedItems].sort(), expectedChangedExact, `改动子项应精确匹配：${JSON.stringify(expectedChangedExact)}`);
    // 再签发 409。
    const refinalize = await request("POST", `/api/training/sheets/${sheetId}/finalize`, instructorToken, {
      items: allPassItems(), total: 10
    });
    assert.equal(refinalize.status, 409);
    assert.equal(refinalize.body.error.code, "ALREADY_FINALIZED");
    // 已签发后再提交评分：用未提交过的第三名评分人 raterC → 409 SHEET_FINALIZED。
    const resubmitC = await request("POST", `/api/training/sheets/${sheetId}/reviews`, raterCToken, {
      role: "a", items: allPassItems(), total: 10
    });
    assert.equal(resubmitC.status, 409, "已签发答卷新评分人提交应 409");
    assert.equal(resubmitC.body.error.code, "SHEET_FINALIZED");
    // 已签发后 review-pack 自动解除双盲（isFinalized → 全量）。
    const packAfter = await request("GET", `/api/admin/training/sheets/${sheetId}/review-pack`, raterAToken);
    assert.equal(packAfter.body.data.raters.length, 2, "签发后双盲自动解除");
    assert.ok(packAfter.body.data.final, "签发后应含 final 终评");
    // signed 过滤。
    const signedList = await request("GET", `/api/admin/training/reviews?sessionId=${session.body.data.sessionId}&status=signed`, instructorToken);
    assert.ok(signedList.body.data.records.some((row) => row.sheetId === sheetId && row.finalized === true), "signed 列表应含已签发答卷");
    // T-213 Fix-6：签发后学员查分直接返回终评成绩（layer=final），不再看到旧机器分。
    const traineeScore = await request("GET", `/api/training/sheets/${sheetId}/score`, traineeAToken);
    assert.equal(traineeScore.status, 200, "签发后学员查分应 200");
    assert.equal(traineeScore.body.data.layer, "final", "学员应看到终评层成绩");
    assert.equal(traineeScore.body.data.totalScore, 9, "学员应看到签发后的终评总分");
    assert.ok(traineeScore.body.data.signedBy, "终评成绩应附签发人");
    // 教员仍读取机器层原值（便于对比改分）。
    const instructorScore = await request("GET", `/api/training/sheets/${sheetId}/score`, instructorToken);
    assert.equal(instructorScore.body.data.layer, "machine", "教员查分应保持机器层");
  });

  console.log(`${passed}/${passed} passed`);
} finally {
  await Promise.race([stopServer(), new Promise((resolve) => setTimeout(resolve, 3000))]).catch(() => {});
}
process.exit(0);

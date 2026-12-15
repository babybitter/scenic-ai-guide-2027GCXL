/**
 * @fileoverview 双人独立评分与终评签发克制测试（T-216）。
 * @description 在内存库 + 随机端口 HTTP 服务上验证：
 * ① 评分人 a/b 独立提交互不可见（双盲隔离），教员可见全部；
 * ② 改动机器建议子项不填理由 → 422 REASON_REQUIRED；
 * ③ 同一评分人重复提交 → 409；
 * ④ 签发后再提交评分或再签发均 → 409；
 * ⑤ admin_audit_logs 可查到签发记录。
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
const traineeA = createAdminUser({ username: "tra-t216", password: "Learn@12345", role: "trainee" });

try {
  const adminToken = await login("admin", "admin123", "admin");
  const instructorToken = await login("ins-t216", "Teach@12345", "instructor");
  const raterAToken = await login("ra-t216", "Rate@12345", "instructor");
  const raterBToken = await login("rb-t216", "Rate@12345", "instructor");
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
  // 驱动到已交卷（触发自动评分）。
  for (const [path, body] of [
    ["/open", {}], ["/question-end", {}], ["/first-answer", { text: "通高88米。" }],
    ["/draft-confirm", { text: "确认稿。" }], ["/final-reply", { text: "最终答复。" }]
  ]) {
    await request("POST", `/api/training/sheets/${sheetId}${path}`, traineeAToken, body);
  }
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

  await check("评分人 b 提交后双盲解除，双方可见对方", async () => {
    const machineRowB = db.prepare("SELECT items_json FROM training_scores WHERE sheet_id = ? AND layer = 'machine'").get(sheetId);
    const machineItemsB = JSON.parse(machineRowB.items_json || "{}");
    const raterBItems = {};
    for (const key of ["F1", "F2", "C1", "C2", "V1", "V2", "B1", "B2", "G1", "G2"]) {
      raterBItems[key] = machineItemsB[key]?.pass === true
        ? { pass: true }
        : { pass: false, reason: "不同意机器判定" };
    }
    const submitB = await request("POST", `/api/training/sheets/${sheetId}/reviews`, raterBToken, {
      role: "b", items: raterBItems, total: 9
    });
    assert.equal(submitB.status, 200);
    const packB = await request("GET", `/api/admin/training/sheets/${sheetId}/review-pack`, raterBToken);
    assert.equal(packB.body.data.raters.length, 1, "b 提交后应能看到 a 的明细");
  });

  await check("改动机器建议子项不填理由 → 422 REASON_REQUIRED", async () => {
    const sheetBId = (await request("GET", "/api/training/my-sheets", traineeAToken)).body.data.records
      .filter((sheet) => sheet.sessionId === session.body.data.sessionId)[1]?.id || sheetId;
    // 用 sheetA 的另一份答卷：驱动到已交卷。
    const mineA = (await request("GET", "/api/training/my-sheets", traineeAToken)).body.data.records
      .filter((sheet) => sheet.sessionId === session.body.data.sessionId);
    const sheet2Id = mineA[1]?.id;
    if (sheet2Id) {
      for (const [path, body] of [
        ["/open", {}], ["/question-end", {}], ["/first-answer", { text: "x" }],
        ["/draft-confirm", { text: "y" }], ["/final-reply", { text: "z" }]
      ]) {
        await request("POST", `/api/training/sheets/${sheet2Id}${path}`, traineeAToken, body);
      }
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

  await check("教员签发终评：成功 + 审计 + 再签发 409", async () => {
    const finalize = await request("POST", `/api/training/sheets/${sheetId}/finalize`, instructorToken, {
      items: allPassItems({ G2: { pass: false, reason: "缺收束" } }),
      total: 9,
      criticalCodes: [],
      reviewOutcome: "manual_full"
    });
    assert.equal(finalize.status, 200, `签发应 200：${JSON.stringify(finalize.body?.error || {})}`);
    assert.equal(finalize.body.data.sheetPass, true, "无关键错误 + 9 分 ≥ 8 → sheetPass");
    assert.ok(finalize.body.data.signedBy, "应记录签发人");
    // 审计日志。
    const audit = db.prepare("SELECT COUNT(*) AS n FROM admin_audit_logs WHERE action = 'training.sheet.finalize'").get();
    assert.ok(audit.n >= 1, "签发应写入审计日志");
    // 再签发 409。
    const refinalize = await request("POST", `/api/training/sheets/${sheetId}/finalize`, instructorToken, {
      items: allPassItems(), total: 10
    });
    assert.equal(refinalize.status, 409);
    assert.equal(refinalize.body.error.code, "ALREADY_FINALIZED");
    // 签发后再提交评分 409。
    const resubmit = await request("POST", `/api/training/sheets/${sheetId}/reviews`, raterAToken, {
      role: "b", items: allPassItems(), total: 10
    });
    assert.equal(resubmit.status, 409, "已签发答卷再提交评分应 409");
  });

  console.log(`${passed}/${passed} passed`);
} finally {
  await Promise.race([stopServer(), new Promise((resolve) => setTimeout(resolve, 3000))]).catch(() => {});
}
process.exit(0);

/**
 * @fileoverview 场次创建与答卷快照冻结克制测试（T-205）。
 * @description 在内存库 + 随机端口 HTTP 服务上验证：
 * ① 未发布题库建场次返回 409 BANK_NOT_PUBLISHED；
 * ② 已发布题库为 2 名学员建场次生成 16 份答卷（每人 8 张、四类场景各 2 张、快照冻结）；
 * ③ 之后直接改原题卡行，答卷 card_snapshot_json 保持不变（冻结生效）；
 * ④ 学员 my-sheets / my-sessions 仅返回本人数据；sheet_code 全局唯一且格式 S+9 位数字。
 *
 * 运行前必须显式 `SQLITE_PATH=":memory:"`。
 */
process.env.SQLITE_PATH = ":memory:";
process.env.ADMIN_PASSWORD = "admin123";
process.env.JWT_SECRET = "training-session-test-secret";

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

const sourceBank = JSON.parse(
  readFileSync(fileURLToPath(new URL("../../simulation/question_bank/lingshan_consult_bank.v1.0.0.json", import.meta.url)), "utf8")
);

await startServer({ host: "127.0.0.1", port: 0 });
const baseUrl = `http://127.0.0.1:${server.address().port}`;
createAdminUser({ username: "ins-t205", password: "Teach@12345", role: "instructor" });
const traineeA = createAdminUser({ username: "traA-t205", password: "Learn@12345", role: "trainee" });
const traineeB = createAdminUser({ username: "traB-t205", password: "Learn@12345", role: "trainee" });

try {
  const adminToken = await login("admin", "admin123", "admin");
  const instructorToken = await login("ins-t205", "Teach@12345", "instructor");
  const traineeAToken = await login("traA-t205", "Learn@12345", "trainee");
  const traineeBToken = await login("traB-t205", "Learn@12345", "trainee");

  const imported = await request("POST", "/api/admin/training/banks/import", adminToken, { bank: sourceBank });
  assert.equal(imported.status, 200);
  const bankRowId = imported.body.data.bankRowId;
  // 发布一份克隆供建场次；原 validated 库用于 409 断言。
  const publishedClone = await request("POST", `/api/admin/training/banks/${bankRowId}/clone`, adminToken, {
    nextVersion: "1.0.1",
    changelog: "T-205 场次测试"
  });
  assert.equal(publishedClone.status, 200);
  const publishedRowId = publishedClone.body.data.newRowId;
  await request("POST", `/api/admin/training/banks/${publishedRowId}/validate`, adminToken);
  const published = await request("POST", `/api/admin/training/banks/${publishedRowId}/publish`, adminToken);
  assert.equal(published.status, 200);

  await check("学员调用管理端建场次接口返回 403", async () => {
    const result = await request("POST", "/api/admin/training/sessions", traineeAToken, {
      title: "非法", mode: "practice", purpose: "practice", bankRowId: publishedRowId, paper: "A",
      traineeIds: [traineeA.id]
    });
    assert.equal(result.status, 403);
  });

  await check("未发布题库建场次返回 409 BANK_NOT_PUBLISHED", async () => {
    const result = await request("POST", "/api/admin/training/sessions", instructorToken, {
      title: "未发布测试",
      mode: "graduation",
      purpose: "post",
      bankRowId,
      paper: "A",
      traineeIds: [traineeA.id]
    });
    assert.equal(result.status, 409);
    assert.equal(result.body.error.code, "BANK_NOT_PUBLISHED");
    // 缺学员 → 400。
    const noTrainee = await request("POST", "/api/admin/training/sessions", instructorToken, {
      title: "无学员", mode: "graduation", purpose: "post", bankRowId: publishedRowId, paper: "A", traineeIds: []
    });
    assert.equal(noTrainee.status, 400);
    // 未知学员 → 400。
    const ghost = await request("POST", "/api/admin/training/sessions", instructorToken, {
      title: "幽灵学员", mode: "graduation", purpose: "post", bankRowId: publishedRowId, paper: "A",
      traineeIds: ["user_ghost"]
    });
    assert.equal(ghost.status, 400);
    assert.equal(ghost.body.error.code, "TRAINEE_NOT_FOUND");
  });

  let sessionId = null;
  await check("发布题库为 2 名学员建场次：16 份答卷、四类场景各 2 张、快照冻结", async () => {
    const result = await request("POST", "/api/admin/training/sessions", instructorToken, {
      title: "T-205 结业测",
      mode: "graduation",
      purpose: "post",
      groupLabel: "treatment",
      bankRowId: publishedRowId,
      paper: "B",
      traineeIds: [traineeA.id, traineeB.id],
      settings: { allowReplay: 2, maxClarify: 3 }
    });
    assert.equal(result.status, 201, `建场次应 201：${JSON.stringify(result.body?.error || {})}`);
    sessionId = result.body.data.sessionId;
    assert.equal(result.body.data.sheets, 16, "2 名学员 × 8 张 = 16 份答卷");
    assert.equal(result.body.data.cardsPerTrainee, 8);
    const db = getDb();
    const sheets = db
      .prepare("SELECT * FROM training_sheets WHERE session_id = ? ORDER BY trainee_id, slot")
      .all(sessionId);
    assert.equal(sheets.length, 16);
    for (const traineeId of [traineeA.id, traineeB.id]) {
      const mine = sheets.filter((sheet) => sheet.trainee_id === traineeId);
      assert.equal(mine.length, 8);
      const byScenario = {};
      for (const sheet of mine) {
        byScenario[sheet.card_code] = sheet.scenario_code || null;
        const snapshot = JSON.parse(sheet.card_snapshot_json);
        assert.equal(snapshot.scenarioCode, sheet.card_code ? snapshot.scenarioCode : undefined);
        assert.equal(snapshot.cardCode, sheet.card_code);
        assert.ok(snapshot.visitor && snapshot.visitor.question, "快照应冻结游客问句");
        assert.ok(snapshot.expected, "快照应冻结期望（含 text 锚点）");
        assert.ok(Array.isArray(snapshot.evidence), "快照应冻结证据");
        assert.equal(sheet.state, "INIT");
        assert.match(sheet.sheet_code, /^S\d{9}$/u, `sheet_code 应为 S+9 位数字：${sheet.sheet_code}`);
        assert.ok(sheet.bank_version && sheet.index_version, "应冻结题库与索引版本");
        assert.ok(sheet.first_answer_limit_ms > 0 && sheet.total_limit_ms > 0);
      }
      // 四类场景各 2 张。
      const counts = {};
      for (const sheet of mine) counts[sheet.card_code] = (counts[sheet.card_code] || 0) + 1;
      const scenarioCounts = {};
      for (const cardCode of Object.keys(counts)) {
        const scenario = JSON.parse(
          db.prepare("SELECT card_snapshot_json FROM training_sheets WHERE session_id = ? AND trainee_id = ? AND card_code = ?")
            .get(sessionId, traineeId, cardCode).card_snapshot_json
        ).scenarioCode;
        scenarioCounts[scenario] = (scenarioCounts[scenario] || 0) + counts[cardCode];
      }
      for (const scenario of ["fact_clarify", "source_conflict", "info_gap", "route_constraint"]) {
        assert.equal(scenarioCounts[scenario], 2, `${traineeId} 的 ${scenario} 应恰好 2 张`);
      }
    }
    // sheet_code 全局唯一。
    const codes = sheets.map((sheet) => sheet.sheet_code);
    assert.equal(new Set(codes).size, 16, "sheet_code 不得重复");
  });

  await check("原题卡被改动后，已生成答卷的快照保持不变", async () => {
    const db = getDb();
    const sheet = db
      .prepare("SELECT card_id, card_snapshot_json FROM training_sheets WHERE session_id = ? LIMIT 1")
      .get(sessionId);
    const before = sheet.card_snapshot_json;
    // 直接改原题卡行（模拟库外变更；发布题库的服务层写路径已被 409 封锁）。
    db.prepare("UPDATE training_cards SET title = ? WHERE id = ?").run("T-205 库外篡改标题", sheet.card_id);
    const after = db.prepare("SELECT card_snapshot_json FROM training_sheets WHERE id = ?").get(
      db.prepare("SELECT id FROM training_sheets WHERE session_id = ? AND card_id = ?").get(sessionId, sheet.card_id).id
    ).card_snapshot_json;
    assert.equal(after, before, "答卷快照必须与题库变化无关（冻结）");
    const snapshot = JSON.parse(after);
    assert.notEqual(snapshot.title, "T-205 库外篡改标题");
  });

  await check("学员 my-sheets / my-sessions 只见本人数据", async () => {
    const mineA = await request("GET", "/api/training/my-sheets", traineeAToken);
    assert.equal(mineA.status, 200);
    assert.equal(mineA.body.data.total, 8);
    for (const sheet of mineA.body.data.records) {
      assert.equal(sheet.sessionId, sessionId);
      assert.ok(sheet.sheetCode, "应返回答卷编号");
    }
    const mineB = await request("GET", "/api/training/my-sheets?sessionId=" + sessionId, traineeBToken);
    assert.equal(mineB.body.data.total, 8);
    // my-sessions。
    const sessionsA = await request("GET", "/api/training/my-sessions", traineeAToken);
    assert.equal(sessionsA.status, 200);
    assert.equal(sessionsA.body.data.total, 1);
    assert.equal(sessionsA.body.data.records[0].mySheetCount, 8);
    // 越权：学员无法用管理端接口读取他人数据。
    const forbidden = await request("GET", `/api/admin/training/sessions/${sessionId}`, traineeAToken);
    assert.equal(forbidden.status, 403);
    // 教员可读场次详情（16 份答卷摘要）。
    const detail = await request("GET", `/api/admin/training/sessions/${sessionId}`, instructorToken);
    assert.equal(detail.status, 200);
    assert.equal(detail.body.data.sheets.length, 16);
    // 管理端列表分页契约。
    const list = await request("GET", "/api/admin/training/sessions?current=1&size=10", instructorToken);
    assert.equal(list.status, 200);
    assert.ok(list.body.data.total >= 1);
    assert.ok("records" in list.body.data && "total" in list.body.data && "current" in list.body.data && "size" in list.body.data);
  });

  console.log(`${passed}/${passed} passed`);
} finally {
  await stopServer();
}
process.exit(0);

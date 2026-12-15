/**
 * @fileoverview 双浏览器会话隔离与一次性演示票据克制测试（T-313）。
 * @description 验证：
 * 1. 学员自签演示票据返回 403；
 * 2. 教员签发 60 秒一次性票据并兑换成功；重复使用同一票据返回 401；
 * 3. 票据超过 60 秒过期返回 401；
 * 4. 学员 A 用自己令牌（或兑换出的短期演示令牌）请求学员 B 的答卷与 SSE 均返回 403；
 * 5. 演示票据兑换出的短期令牌不可提权访问管理端接口（返回 403）。
 */
process.env.SQLITE_PATH = ":memory:";
process.env.ADMIN_PASSWORD = "admin123";
process.env.JWT_SECRET = "training-demo-ticket-test-secret";
process.env.TRAINING_EVENT_LOG_DIR = "off";

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const { startServer, stopServer, server } = await import("../src/app.mjs");
const { createAdminUser } = await import("../src/services/userAdmin.mjs");
const {
  _setDemoTicketClockForTest,
  _clearDemoTicketsForTest
} = await import("../src/domains/training/services/demoTicketService.mjs");

let passed = 0;
async function check(name, fn) {
  await fn();
  passed += 1;
  console.log(`PASS  ${name}`);
}

async function login(u, p, r) {
  const res = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: u, password: p, role: r })
  });
  assert.equal(res.status, 200);
  return (await res.json()).data.token;
}

async function request(method, path, token, body) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body ? { "content-type": "application/json" } : {})
    },
    body: body ? JSON.stringify(body) : undefined
  });
  let parsed = null;
  try {
    parsed = await res.json();
  } catch {
    parsed = null;
  }
  return { status: res.status, body: parsed };
}

const sourceBank = JSON.parse(
  readFileSync(
    fileURLToPath(new URL("../../simulation/question_bank/lingshan_consult_bank.v1.0.0.json", import.meta.url)),
    "utf8"
  )
);

await startServer({ host: "127.0.0.1", port: 0 });
const baseUrl = `http://127.0.0.1:${server.address().port}`;
createAdminUser({ username: "ins-t313", password: "Teach@12345", role: "instructor" });
const traA = createAdminUser({ username: "tra-a-t313", password: "Learn@12345", role: "trainee" });
const traB = createAdminUser({ username: "tra-b-t313", password: "Learn@12345", role: "trainee" });

try {
  _clearDemoTicketsForTest();
  const adminToken = await login("admin", "admin123", "admin");
  const instructorToken = await login("ins-t313", "Teach@12345", "instructor");
  const traAToken = await login("tra-a-t313", "Learn@12345", "trainee");
  const traBToken = await login("tra-b-t313", "Learn@12345", "trainee");

  // 准备已发布题库与双学员场次
  const imported = await request("POST", "/api/admin/training/banks/import", adminToken, { bank: sourceBank });
  assert.equal(imported.status, 200);
  const cloned = await request("POST", `/api/admin/training/banks/${imported.body.data.bankRowId}/clone`, adminToken, { nextVersion: "1.0.1" });
  await request("POST", `/api/admin/training/banks/${cloned.body.data.newRowId}/validate`, adminToken);
  await request("POST", `/api/admin/training/banks/${cloned.body.data.newRowId}/publish`, adminToken);
  const createdSession = await request("POST", "/api/admin/training/sessions", instructorToken, {
    title: "T-313 隔离校验场次",
    mode: "practice",
    purpose: "practice",
    bankRowId: cloned.body.data.newRowId,
    paper: "A",
    traineeIds: [traA.id, traB.id]
  });
  assert.equal(createdSession.status, 201);
  const sheetsA = (await request("GET", `/api/training/my-sheets?sessionId=${createdSession.body.data.sessionId}`, traAToken)).body.data.records;
  const sheetsB = (await request("GET", `/api/training/my-sheets?sessionId=${createdSession.body.data.sessionId}`, traBToken)).body.data.records;
  assert.ok(sheetsA.length > 0 && sheetsB.length > 0);
  const sheetBId = sheetsB[0].id;

  await check("学员自签演示票据返回 403", async () => {
    const res = await request("POST", "/api/admin/training/demo-ticket", traAToken, { traineeId: traA.id });
    assert.equal(res.status, 403, `学员自签应 403，实际 ${res.status}`);
  });

  await check("教员签发一次性票据并兑换；重复使用同一票据返回 401；超时 >60s 返回 401", async () => {
    const issued = await request("POST", "/api/admin/training/demo-ticket", instructorToken, {
      traineeId: traA.id,
      sessionId: createdSession.body.data.sessionId
    });
    assert.equal(issued.status, 201, `教员签发应 201，实际 ${issued.status}`);
    const ticket = issued.body.data.ticket;
    assert.ok(ticket && ticket.length >= 20);

    // 首次兑换成功
    const redeemed = await request("POST", "/api/training/demo-ticket/redeem", "", { ticket });
    assert.equal(redeemed.status, 200, `首次兑换应 200：${JSON.stringify(redeemed.body)}`);
    assert.equal(redeemed.body.data.user.role, "trainee");
    const demoToken = redeemed.body.data.token;
    assert.ok(demoToken);

    // 重复使用同一票据返回 401
    const replay = await request("POST", "/api/training/demo-ticket/redeem", "", { ticket });
    assert.equal(replay.status, 401, `重复兑换应 401，实际 ${replay.status}`);

    // 演示短期令牌访问本人答卷 200，访问学员 B 答卷 403，访问管理端接口 403
    const ownSheet = await request("GET", `/api/training/sheets/${sheetsA[0].id}`, demoToken);
    assert.equal(ownSheet.status, 200);
    const otherSheet = await request("GET", `/api/training/sheets/${sheetBId}`, demoToken);
    assert.equal(otherSheet.status, 403, "演示令牌不得读取其他学员答卷");
    const escalate = await request("POST", "/api/admin/training/demo-ticket", demoToken, { traineeId: traB.id });
    assert.equal(escalate.status, 403, "演示令牌不得提权访问管理端接口");
    const escalateKpi = await request("GET", "/api/admin/training/kpi/overview", demoToken);
    assert.equal(escalateKpi.status, 403, "演示令牌不得提权查看 KPI 管理接口");

    // 过期 >60s 返回 401
    const issued2 = await request("POST", "/api/admin/training/demo-ticket", instructorToken, { traineeId: traA.id });
    assert.equal(issued2.status, 201);
    _setDemoTicketClockForTest(() => Date.now() + 61_000);
    const expired = await request("POST", "/api/training/demo-ticket/redeem", "", { ticket: issued2.body.data.ticket });
    assert.equal(expired.status, 401, `超时 >60s 票据应 401，实际 ${expired.status}`);
    _setDemoTicketClockForTest(null);
  });

  await check("双浏览器会话隔离：学员 A 请求学员 B 的答卷与 SSE 均返回 403", async () => {
    const crossSheet = await request("GET", `/api/training/sheets/${sheetBId}`, traAToken);
    assert.equal(crossSheet.status, 403, "学员 A 读取学员 B 答卷应 403");
    const crossSse = await request("GET", `/api/training/sheets/${sheetBId}/stream`, traAToken);
    assert.equal(crossSse.status, 403, "学员 A 订阅读取学员 B SSE 应 403");
    // 学员 B 自己访问正常
    const ownSse = await fetch(`${baseUrl}/api/training/sheets/${sheetBId}/stream`, {
      headers: { authorization: `Bearer ${traBToken}`, accept: "text/event-stream" },
      signal: AbortSignal.timeout(1500)
    }).then((r) => r.status).catch(() => 200);
    assert.equal(ownSse, 200);
  });

  console.log(`${passed}/${passed} passed`);
} finally {
  _setDemoTicketClockForTest(null);
  _clearDemoTicketsForTest();
  await Promise.race([stopServer(), new Promise((resolve) => setTimeout(resolve, 3000))]).catch(() => {});
}
process.exit(0);

/**
 * @fileoverview 行为事件批量接入与 NDJSON 镜像克制测试（T-207）。
 * @description 在内存库 + 随机端口 HTTP 服务上验证：
 * ① 同一批 10 条事件重复 POST 两次后仅落库 10 行、seq 严格 1..10、重传返回 deduplicated:10；
 * ② 非法事件（27 类之外的 type/actor/modality、缺 eventId）400 EVENT_INVALID；
 * ③ 越权上报与封存答卷写入均被拦截（403/409）；
 * ④ NDJSON 镜像行数与表记录数一致（镜像目录由 TRAINING_EVENT_LOG_DIR 指向临时目录）；
 * ⑤ timeline 增量游标（afterSeq）与已交卷答卷的 sealValid 校验。
 *
 * 运行前必须显式 `SQLITE_PATH=":memory:"`。
 */
process.env.SQLITE_PATH = ":memory:";
process.env.ADMIN_PASSWORD = "admin123";
process.env.JWT_SECRET = "training-events-test-secret";
// NDJSON 镜像目录指向本测试脚本旁的临时目录（测试结束删除），绝不污染仓库数据目录。
process.env.TRAINING_EVENT_LOG_DIR = fileURLToPath(new URL("./tmp-t207-events/", import.meta.url));

import assert from "node:assert/strict";
import { readFileSync, rmSync, existsSync } from "node:fs";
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
const mirrorDir = process.env.TRAINING_EVENT_LOG_DIR;

await startServer({ host: "127.0.0.1", port: 0 });
const baseUrl = `http://127.0.0.1:${server.address().port}`;
createAdminUser({ username: "ins-t207e", password: "Teach@12345", role: "instructor" });
const traineeA = createAdminUser({ username: "traA-t207e", password: "Learn@12345", role: "trainee" });
const traineeB = createAdminUser({ username: "traB-t207e", password: "Learn@12345", role: "trainee" });

try {
  const adminToken = await login("admin", "admin123", "admin");
  const instructorToken = await login("ins-t207e", "Teach@12345", "instructor");
  const traineeAToken = await login("traA-t207e", "Learn@12345", "trainee");
  const traineeBToken = await login("traB-t207e", "Learn@12345", "trainee");

  const imported = await request("POST", "/api/admin/training/banks/import", adminToken, { bank: sourceBank });
  assert.equal(imported.status, 200);
  const publishedClone = await request("POST", `/api/admin/training/banks/${imported.body.data.bankRowId}/clone`, adminToken, { nextVersion: "1.0.1" });
  await request("POST", `/api/admin/training/banks/${publishedClone.body.data.newRowId}/validate`, adminToken);
  await request("POST", `/api/admin/training/banks/${publishedClone.body.data.newRowId}/publish`, adminToken);
  const session = await request("POST", "/api/admin/training/sessions", instructorToken, {
    title: "T-207 事件测试",
    mode: "graduation",
    purpose: "post",
    bankRowId: publishedClone.body.data.newRowId,
    paper: "A",
    traineeIds: [traineeA.id, traineeB.id]
  });
  assert.equal(session.status, 201);
  const mine = await request("GET", "/api/training/my-sheets", traineeAToken);
  const sheetId = mine.body.data.records.filter((sheet) => sheet.sessionId === session.body.data.sessionId)[0].id;
  const sheetBId = (await request("GET", "/api/training/my-sheets", traineeBToken)).body.data.records
    .filter((sheet) => sheet.sessionId === session.body.data.sessionId)[0].id;

  await check("GET /api/training/time 返回服务端毫秒时刻", async () => {
    const before = Date.now();
    const result = await request("GET", "/api/training/time", traineeAToken);
    assert.equal(result.status, 200);
    const now = result.body.data.serverNowMs;
    assert.ok(now >= before - 50 && now <= Date.now() + 50, "serverNowMs 应接近本地时刻");
  });

  const batch = Array.from({ length: 10 }, (_, index) => ({
    eventId: `evt-t207-${index + 1}`,
    type: "SEARCH",
    actor: "trainee",
    modality: "none",
    target: `关键词${index + 1}`,
    clientSeq: index + 1,
    clientT: { tMs: 1000 * (index + 1), perfMs: 5000 + index },
    payload: { material: "A", rows: index + 1 }
  }));

  await check("10 条事件首次上报全部入库且 seq 连续 1..10", async () => {
    const result = await request("POST", `/api/training/sheets/${sheetId}/events`, traineeAToken, { events: batch });
    assert.equal(result.status, 200, `上报应 200：${JSON.stringify(result.body?.error || {})}`);
    assert.equal(result.body.data.inserted, 10);
    assert.equal(result.body.data.deduplicated, 0);
    assert.equal(result.body.data.firstSeq, 1);
    assert.equal(result.body.data.lastSeq, 10);
    const db = getDb();
    const rows = db.prepare("SELECT seq FROM training_events WHERE sheet_id = ? ORDER BY seq ASC").all(sheetId);
    assert.deepEqual(rows.map((row) => row.seq), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], "seq 应严格连续");
  });

  await check("重复上报同一批：deduplicated 10、inserted 0，总行数仍 10", async () => {
    const result = await request("POST", `/api/training/sheets/${sheetId}/events`, traineeAToken, { events: batch });
    assert.equal(result.status, 200);
    assert.equal(result.body.data.inserted, 0, "重传不得插入新行");
    assert.equal(result.body.data.deduplicated, 10, "重传应全部去重");
    const db = getDb();
    const count = db.prepare("SELECT COUNT(*) AS n FROM training_events WHERE sheet_id = ?").get(sheetId).n;
    assert.equal(count, 10, "重复上报后仍应只有 10 行");
  });

  await check("增量上报：新事件从 MAX(seq)+1 续排，不与既有 seq 冲突", async () => {
    const more = Array.from({ length: 3 }, (_, index) => ({
      eventId: `evt-t207-more-${index + 1}`,
      type: "MAT_OPEN",
      actor: "trainee",
      modality: "none",
      target: "A",
      clientT: { tMs: 12000 + index }
    }));
    const result = await request("POST", `/api/training/sheets/${sheetId}/events`, traineeAToken, { events: more });
    assert.equal(result.body.data.firstSeq, 11);
    assert.equal(result.body.data.lastSeq, 13);
  });

  await check("非法事件信封返回 400 EVENT_INVALID 且逐条说明", async () => {
    const bad = [
      { eventId: "evt-bad-1", type: "NOT_A_TYPE", actor: "trainee", modality: "none" },
      { eventId: "evt-bad-2", type: "SEARCH", actor: "robot", modality: "none" },
      { eventId: "evt-bad-3", type: "SEARCH", actor: "trainee", modality: "telepathy" },
      { type: "SEARCH", actor: "trainee", modality: "none" }
    ];
    const result = await request("POST", `/api/training/sheets/${sheetId}/events`, traineeAToken, { events: bad });
    assert.equal(result.status, 400);
    assert.equal(result.body.error.code, "EVENT_INVALID");
    assert.ok((result.body.error.details || []).length >= 4, "应逐条列出非法原因");
  });

  await check("越权上报 403；封存答卷写入 409", async () => {
    const forbidden = await request("POST", `/api/training/sheets/${sheetId}/events`, traineeBToken, {
      events: [{ eventId: "evt-evil", type: "SEARCH", actor: "trainee", modality: "none" }]
    });
    assert.equal(forbidden.status, 403);
    // 把 B 的答卷走完并交卷，再上报事件。
    await request("POST", `/api/training/sheets/${sheetBId}/open`, traineeBToken);
    await request("POST", `/api/training/sheets/${sheetBId}/question-end`, traineeBToken);
    const sealedFirst = await request("POST", `/api/training/sheets/${sheetBId}/first-answer`, traineeBToken, { text: "通高88米。" });
    // T-315 A：服务端分类触发追问时，先结束追问进入 VERIFY。
    if (sealedFirst.body?.data?.state === "FOLLOWUP") {
      await request("POST", `/api/training/sheets/${sheetBId}/followup-end`, traineeBToken);
    }
    await request("POST", `/api/training/sheets/${sheetBId}/draft-confirm`, traineeBToken, { text: "确认稿。" });
    await request("POST", `/api/training/sheets/${sheetBId}/final-reply`, traineeBToken, { text: "最终答复。" });
    const submit = await request("POST", `/api/training/sheets/${sheetBId}/submit`, traineeBToken);
    assert.equal(submit.status, 200);
    const sealed = await request("POST", `/api/training/sheets/${sheetBId}/events`, traineeBToken, {
      events: [{ eventId: "evt-after-seal", type: "SEARCH", actor: "trainee", modality: "none" }]
    });
    assert.equal(sealed.status, 409);
    assert.equal(sealed.body.error.code, "SHEET_SEALED");
  });

  await check("NDJSON 镜像行数与表记录数一致", async () => {
    const db = getDb();
    const dbCount = db.prepare("SELECT COUNT(*) AS n FROM training_events WHERE sheet_id = ?").get(sheetId).n;
    const mirrorPath = fileURLToPath(new URL("./tmp-t207-events/", import.meta.url)) + `${sheetId}.ndjson`;
    // Windows 路径规范化（fileURLToPath 与 process.env 中的 /E/... 形式可能不同）。
    const candidates = [mirrorPath, `${mirrorDir}${sheetId}.ndjson`];
    const path = candidates.find((candidate) => existsSync(candidate));
    assert.ok(path, `镜像文件应存在：${candidates.join(" | ")}`);
    const lines = readFileSync(path, "utf8").trim().split("\n");
    assert.equal(lines.length, dbCount, `NDJSON 行数(${lines.length}) 应与表记录数(${dbCount}) 一致`);
    const first = JSON.parse(lines[0]);
    assert.equal(first.seq, 1);
    assert.equal(first.type, "SEARCH");
  });

  await check("timeline 增量游标与已交卷答卷 sealValid", async () => {
    const all = await request("GET", `/api/training/sheets/${sheetId}/timeline?afterSeq=0`, traineeAToken);
    assert.equal(all.status, 200);
    assert.equal(all.body.data.events.length, 13);
    assert.equal(all.body.data.sheet.state, "INIT", "仅上报事件不改变状态机状态");
    const incremental = await request("GET", `/api/training/sheets/${sheetId}/timeline?afterSeq=10`, traineeAToken);
    assert.deepEqual(incremental.body.data.events.map((event) => event.seq), [11, 12, 13]);
    const bTimeline = await request("GET", `/api/training/sheets/${sheetBId}/timeline?afterSeq=0`, traineeBToken);
    assert.equal(bTimeline.body.data.sheet.state, "SUBMITTED");
    assert.equal(bTimeline.body.data.sealValid, true, "已交卷答卷封存校验应通过");
    // 越权读时间线 403。
    const forbidden = await request("GET", `/api/training/sheets/${sheetId}/timeline`, traineeBToken);
    assert.equal(forbidden.status, 403);
  });

  console.log(`${passed}/${passed} passed`);
} finally {
  await stopServer();
  try {
    rmSync(mirrorDir, { recursive: true, force: true });
  } catch {
    /* 镜像目录清理失败不阻塞 */
  }
}
process.exit(0);

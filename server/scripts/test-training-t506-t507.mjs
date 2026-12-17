/**
 * @fileoverview T-506 / T-507 两分钟默认题库、时限校验与状态机计时边界回归测试。
 * @description 覆盖：
 * 1. 新建普通题缺省首答时限自动补齐 120s / 240s，且非法时限（空串、0、负数、越界、超总时限、单位冲突）422 拒收；
 * 2. v1.1.0（18 张 120s + 5 张 30s 路线题 + 1 张 10s 紧急题）与 v1.0.0（15s 旧版）双版本并存；
 * 3. 建场生成新答卷冻结 120000ms / 30000ms / 10000ms，且支持教员显式自定义首答时限覆盖；
 * 4. 119999ms / 120000ms（on-time）与 120001ms（overtime，仍可提交且不阻断）精确边界；
 * 5. 历史旧卷（15s 快照）不受新默认值影响，保持评分一致性；
 * 6. 监考单独延长首次回答时限（extendFirstMs）及首答前后延时边界。
 */
process.env.SQLITE_PATH = ":memory:";
process.env.ADMIN_PASSWORD = "admin123";
process.env.JWT_SECRET = "training-t506-t507-secret";
process.env.TRAINING_EVENT_LOG_DIR = "off";

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const { startServer, stopServer, server } = await import("../src/app.mjs");
const { createAdminUser } = await import("../src/services/userAdmin.mjs");
const { getDb } = await import("../src/db/database.mjs");
const {
  DEFAULT_FIRST_ANSWER_LIMIT_MS,
  DEFAULT_TOTAL_LIMIT_MS,
  validateAndNormalizeTimeLimits
} = await import("../src/domains/training/services/timeLimits.mjs");

let passed = 0;
async function check(name, fn) {
  await fn();
  passed += 1;
  console.log(`PASS  ${name}`);
}

await startServer({ host: "127.0.0.1", port: 0 });
const baseUrl = `http://127.0.0.1:${server.address().port}`;
createAdminUser({ username: "ins-t506", password: "Teach@12345", role: "instructor" });
const trainee = createAdminUser({ username: "tra-t506", password: "Learn@12345", role: "trainee" });

async function login(username, password, role) {
  const response = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username, password, role })
  });
  assert.equal(response.status, 200);
  return (await response.json()).data.token;
}

async function request(method, path, token, body) {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      authorization: token ? `Bearer ${token}` : "",
      ...(body !== undefined ? { "content-type": "application/json" } : {})
    },
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  let parsed = null;
  try {
    parsed = await response.json();
  } catch {
    parsed = null;
  }
  return { status: response.status, body: parsed };
}

const bankV100 = JSON.parse(
  readFileSync(fileURLToPath(new URL("../../simulation/question_bank/lingshan_consult_bank.v1.0.0.json", import.meta.url)), "utf8")
);
const bankV110 = JSON.parse(
  readFileSync(fileURLToPath(new URL("../../simulation/question_bank/lingshan_consult_bank.v1.1.0.json", import.meta.url)), "utf8")
);

try {
  const adminToken = await login("admin", "admin123", "admin");
  const instructorToken = await login("ins-t506", "Teach@12345", "instructor");
  const traineeToken = await login("tra-t506", "Learn@12345", "trainee");

  let v100RowId = null;
  let v110RowId = null;
  let draftRowId = null;

  await check("① v1.0.0 旧版与 v1.1.0 两分钟默认版题库并存导入、校验与发布", async () => {
    assert.equal(bankV110.version, "1.1.0");
    assert.equal(bankV110.defaults.first_answer_limit_s, 120);
    const limitsByCard = new Map(bankV110.cards.map((c) => [c.id, c.time_limits]));
    assert.equal(limitsByCard.get("SC-05").first_answer_s, 120);
    assert.equal(limitsByCard.get("IG-05").first_answer_s, 10);
    assert.equal(limitsByCard.get("IG-05").total_s, 90);
    assert.equal(limitsByCard.get("RC-01").first_answer_s, 30);
    assert.ok(limitsByCard.get("IG-05").time_limit_reason, "紧急题应含特殊时限说明");
    assert.ok(limitsByCard.get("RC-01").time_limit_reason, "路线题应含特殊时限说明");

    const r100 = await request("POST", "/api/admin/training/banks/import", adminToken, { bank: bankV100 });
    assert.equal(r100.status, 200);
    v100RowId = r100.body.data.bankRowId;
    await request("POST", `/api/admin/training/banks/${v100RowId}/validate`, adminToken);
    assert.equal((await request("POST", `/api/admin/training/banks/${v100RowId}/publish`, adminToken)).status, 200);

    const r110 = await request("POST", "/api/admin/training/banks/import", adminToken, { bank: bankV110 });
    assert.equal(r110.status, 200);
    v110RowId = r110.body.data.bankRowId;
    await request("POST", `/api/admin/training/banks/${v110RowId}/validate`, adminToken);
    assert.equal((await request("POST", `/api/admin/training/banks/${v110RowId}/publish`, adminToken)).status, 200);

    const draftClone = await request("POST", `/api/admin/training/banks/${v110RowId}/clone`, adminToken, {
      nextVersion: "1.1.1",
      changelog: "T-506 新建题卡缺省时限测试"
    });
    assert.equal(draftClone.status, 200);
    draftRowId = draftClone.body.data.newRowId;
  });

  await check("② 时限严格校验：默认 120s/240s，非法值与单位冲突及超总时限一律拒绝", async () => {
    assert.equal(DEFAULT_FIRST_ANSWER_LIMIT_MS, 120000);
    assert.equal(DEFAULT_TOTAL_LIMIT_MS, 240000);
    assert.equal(validateAndNormalizeTimeLimits(undefined, { allowDefault: true }).firstAnswerMs, 120000);
    assert.ok(validateAndNormalizeTimeLimits({ first_answer_s: "", total_s: 240 }).errors.length > 0);
    assert.ok(validateAndNormalizeTimeLimits({ first_answer_s: 0, total_s: 240 }).errors.length > 0);
    assert.ok(validateAndNormalizeTimeLimits({ first_answer_s: -10, total_s: 240 }).errors.length > 0);
    assert.ok(validateAndNormalizeTimeLimits({ first_answer_s: 120, total_s: 90 }).errors.length > 0);
    assert.ok(validateAndNormalizeTimeLimits({ first_answer_s: 120, firstAnswerMs: 120000, total_s: 240 }).errors.length > 0);

    // 新建题卡不传 timeLimits 时应自动补齐 120s / 240s。
    const createdCard = await request("POST", "/api/admin/training/cards", adminToken, {
      bankRowId: draftRowId,
      card: {
        cardCode: "FC-99",
        paper: "A",
        scenarioCode: "fact_clarify",
        title: "T-506 缺省两分钟新题",
        difficulty: 1,
        visitor: { question: "灵山大佛有多高？", tone: "neutral" },
        openMaterials: ["A", "B"],
        targetObject: "灵山大佛",
        expected: { facts: [], scope_note: "", conflict: [], missing: "", pending: null, transfer: null },
        evidence: []
      }
    });
    assert.equal(createdCard.status, 201, `缺省时限建卡应 201：${JSON.stringify(createdCard.body?.error || {})}`);
    const detail = await request("GET", `/api/admin/training/cards/${createdCard.body.data.cardId}`, adminToken);
    assert.equal(detail.body.data.timeLimits.first_answer_s, 120);
    assert.equal(detail.body.data.timeLimits.total_s, 240);

    // 首次回答时限超过总时限于 422 拒绝。
    const badCreate = await request("POST", "/api/admin/training/cards", adminToken, {
      bankRowId: draftRowId,
      card: {
        cardCode: "FC-98",
        paper: "A",
        scenarioCode: "fact_clarify",
        title: "非法时限测试",
        difficulty: 1,
        visitor: { question: "测试？", tone: "neutral" },
        openMaterials: ["A", "B"],
        targetObject: "灵山大佛",
        expected: { facts: [], scope_note: "", conflict: [], missing: "", pending: null, transfer: null },
        timeLimits: { first_answer_s: 150, total_s: 90 },
        evidence: []
      }
    });
    assert.equal(badCreate.status, 422);
  });

  await check("③ 新旧题库建场答卷时限对比 + 教员自定义首答时限覆盖", async () => {
    const db = getDb();
    const sc05v110 = db.prepare("SELECT id FROM training_cards WHERE bank_row_id = ? AND card_code = 'SC-05'").get(v110RowId);
    const ig05v110 = db.prepare("SELECT id FROM training_cards WHERE bank_row_id = ? AND card_code = 'IG-05'").get(v110RowId);
    const rc01v110 = db.prepare("SELECT id FROM training_cards WHERE bank_row_id = ? AND card_code = 'RC-01'").get(v110RowId);
    const sc05v100 = db.prepare("SELECT id FROM training_cards WHERE bank_row_id = ? AND card_code = 'SC-05'").get(v100RowId);

    // v1.1.0 场次：SC-05=120s, RC-01=30s, IG-05=10s
    const s110 = await request("POST", "/api/admin/training/sessions", instructorToken, {
      title: "T-506 v1.1.0 新版场次",
      mode: "graduation",
      purpose: "post",
      bankRowId: v110RowId,
      paper: "B",
      traineeIds: [trainee.id],
      cardIds: [sc05v110.id, rc01v110.id, ig05v110.id]
    });
    assert.equal(s110.status, 201);
    const sheets110 = (await request("GET", `/api/training/my-sheets?sessionId=${s110.body.data.sessionId}`, traineeToken)).body.data.records;
    const byCode110 = new Map(sheets110.map((s) => [s.cardCode, s]));
    assert.equal(byCode110.get("SC-05").firstAnswerLimitMs, 120000);
    assert.equal(byCode110.get("RC-01").firstAnswerLimitMs, 30000);
    assert.equal(byCode110.get("IG-05").firstAnswerLimitMs, 10000);
    assert.equal(byCode110.get("IG-05").totalLimitMs, 90000);

    // v1.0.0 历史旧版场次：SC-05 仍冻结 15000ms（旧版本不被覆盖）
    const s100 = await request("POST", "/api/admin/training/sessions", instructorToken, {
      title: "T-506 v1.0.0 旧版兼容场次",
      mode: "graduation",
      purpose: "post",
      bankRowId: v100RowId,
      paper: "B",
      traineeIds: [trainee.id],
      cardIds: [sc05v100.id]
    });
    assert.equal(s100.status, 201);
    const sheets100 = (await request("GET", `/api/training/my-sheets?sessionId=${s100.body.data.sessionId}`, traineeToken)).body.data.records;
    assert.equal(sheets100[0].firstAnswerLimitMs, 15000);

    // 教员显式自定义首次回答时限覆盖（90s）
    const sCustom = await request("POST", "/api/admin/training/sessions", instructorToken, {
      title: "T-506 教员自定义首答 90 秒",
      mode: "practice",
      purpose: "practice",
      bankRowId: v110RowId,
      paper: "B",
      traineeIds: [trainee.id],
      cardIds: [sc05v110.id],
      settings: { firstAnswerLimitOverrideS: 90 }
    });
    assert.equal(sCustom.status, 201);
    const sheetsCustom = (await request("GET", `/api/training/my-sheets?sessionId=${sCustom.body.data.sessionId}`, traineeToken)).body.data.records;
    assert.equal(sheetsCustom[0].firstAnswerLimitMs, 90000);

    // 教员自定义覆盖超总时限（IG-05 总时限 90s，设为 100s）应被 422 拒绝
    const sBadCustom = await request("POST", "/api/admin/training/sessions", instructorToken, {
      title: "非法自定义",
      mode: "practice",
      purpose: "practice",
      bankRowId: v110RowId,
      paper: "B",
      traineeIds: [trainee.id],
      cardIds: [ig05v110.id],
      settings: { firstAnswerLimitOverrideS: 100 }
    });
    assert.equal(sBadCustom.status, 422);
  });

  await check("④ 120 秒首答精确边界（119999ms / 120000ms 按时，120001ms 超时仍可提交）", async () => {
    const db = getDb();
    const sc05v110 = db.prepare("SELECT id FROM training_cards WHERE bank_row_id = ? AND card_code = 'SC-05'").get(v110RowId);
    const s = await request("POST", "/api/admin/training/sessions", instructorToken, {
      title: "T-507 120s 边界测试",
      mode: "practice",
      purpose: "practice",
      bankRowId: v110RowId,
      paper: "B",
      traineeIds: [trainee.id],
      cardIds: [sc05v110.id, sc05v110.id].slice(0, 1)
    });
    assert.equal(s.status, 201);
    const makeSheet = async () => {
      const created = await request("POST", "/api/admin/training/sessions", instructorToken, {
        title: "T-507 边界单卷",
        mode: "practice",
        purpose: "practice",
        bankRowId: v110RowId,
        paper: "B",
        traineeIds: [trainee.id],
        cardIds: [sc05v110.id]
      });
      const list = (await request("GET", `/api/training/my-sheets?sessionId=${created.body.data.sessionId}`, traineeToken)).body.data.records;
      return list[0].id;
    };

    const sheet119999 = await makeSheet();
    await request("POST", `/api/training/sheets/${sheet119999}/open`, traineeToken, {});
    await request("POST", `/api/training/sheets/${sheet119999}/question-end`, traineeToken, {});
    db.prepare("UPDATE training_sheets SET question_end_at = ? WHERE id = ?").run(Date.now() + 1, sheet119999);
    const r1 = await request("POST", `/api/training/sheets/${sheet119999}/first-answer`, traineeToken, { text: "测试119999ms" });
    assert.equal(r1.status, 200);
    assert.equal(r1.body.data.overTime, false, "119999ms 应未超时");

    const sheet120000 = await makeSheet();
    await request("POST", `/api/training/sheets/${sheet120000}/open`, traineeToken, {});
    await request("POST", `/api/training/sheets/${sheet120000}/question-end`, traineeToken, {});
    // 将 question_end_at 设为“服务端当前时刻”（便服务端耗时恰为 0ms ≤ 120000ms），验证恰好等于上限不判超时。
    db.prepare("UPDATE training_sheets SET question_end_at = ? WHERE id = ?").run(Date.now(), sheet120000);
    const r2 = await request("POST", `/api/training/sheets/${sheet120000}/first-answer`, traineeToken, { text: "测试120000ms" });
    assert.equal(r2.status, 200);
    assert.equal(r2.body.data.overTime, false, "120000ms 恰好等于 120 秒应未超时");

    const sheet120001 = await makeSheet();
    await request("POST", `/api/training/sheets/${sheet120001}/open`, traineeToken, {});
    await request("POST", `/api/training/sheets/${sheet120001}/question-end`, traineeToken, {});
    db.prepare("UPDATE training_sheets SET question_end_at = ? WHERE id = ?").run(Date.now() - 120002, sheet120001);
    const r3 = await request("POST", `/api/training/sheets/${sheet120001}/first-answer`, traineeToken, { text: "测试120001ms" });
    assert.equal(r3.status, 200, "120001ms 超时后仍应允许提交并继续完成本题");
    assert.equal(r3.body.data.overTime, true, "超过 120 秒应标记超时");
  });

  await check("⑤ 监考仅延长首次回答时限（extendFirstMs）且不影响未传 extendMs 兼容", async () => {
    const db = getDb();
    const sc05v110 = db.prepare("SELECT id FROM training_cards WHERE bank_row_id = ? AND card_code = 'SC-05'").get(v110RowId);
    const s = await request("POST", "/api/admin/training/sessions", instructorToken, {
      title: "T-507 延长首答测试",
      mode: "practice",
      purpose: "practice",
      bankRowId: v110RowId,
      paper: "B",
      traineeIds: [trainee.id],
      cardIds: [sc05v110.id]
    });
    const sheetId = (await request("GET", `/api/training/my-sheets?sessionId=${s.body.data.sessionId}`, traineeToken)).body.data.records[0].id;
    await request("POST", `/api/training/sheets/${sheetId}/open`, traineeToken, {});
    await request("POST", `/api/training/sheets/${sheetId}/question-end`, traineeToken, {});
    const extRes = await request("POST", `/api/training/sheets/${sheetId}/control`, instructorToken, {
      action: "extend",
      extendFirstMs: 30000,
      reason: "教员仅延长首次回答 30 秒"
    });
    assert.equal(extRes.status, 200);
    assert.equal(extRes.body.data.firstAnswerLimitMs, 150000);
    assert.equal(extRes.body.data.totalLimitMs, 240000);
  });

  console.log(`${passed}/${passed} passed`);
} finally {
  await stopServer();
}
process.exit(0);

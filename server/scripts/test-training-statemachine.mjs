/**
 * @fileoverview 答卷状态机与交卷封存克制测试（T-206）。
 * @description 在内存库 + 随机端口 HTTP 服务上验证清单 T-206 的 7 项断言：
 * ① 跳过 open 直接交首答 409；② 重复交首答 409；③ 超时首答被接收且标记超时；
 * ④ 交卷后 seal_hash 为 64 位小写 hex；⑤ 交卷后再调首答/确认稿/最终答复全部 409；
 * ⑥ 篡改任一事件后 verifySealHash() 返回 false；⑦ 学员 B 访问学员 A 的答卷 403。
 * 另覆盖完整七步演练（检索/澄清/待核/转交/修订回退）与学员安全脚本零泄露。
 *
 * 运行前必须显式 `SQLITE_PATH=":memory:"`。
 */
process.env.SQLITE_PATH = ":memory:";
process.env.ADMIN_PASSWORD = "admin123";
process.env.JWT_SECRET = "training-statemachine-test-secret";

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const { startServer, stopServer, server } = await import("../src/app.mjs");
const { createAdminUser } = await import("../src/services/userAdmin.mjs");
const { getDb } = await import("../src/db/database.mjs");
const { verifySealHash } = await import("../src/domains/training/services/sheetStateMachine.mjs");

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
createAdminUser({ username: "ins-t206", password: "Teach@12345", role: "instructor" });
const traineeA = createAdminUser({ username: "traA-t206", password: "Learn@12345", role: "trainee" });
const traineeB = createAdminUser({ username: "traB-t206", password: "Learn@12345", role: "trainee" });

try {
  const adminToken = await login("admin", "admin123", "admin");
  const instructorToken = await login("ins-t206", "Teach@12345", "instructor");
  const traineeAToken = await login("traA-t206", "Learn@12345", "trainee");
  const traineeBToken = await login("traB-t206", "Learn@12345", "trainee");

  const imported = await request("POST", "/api/admin/training/banks/import", adminToken, { bank: sourceBank });
  assert.equal(imported.status, 200);
  const publishedClone = await request("POST", `/api/admin/training/banks/${imported.body.data.bankRowId}/clone`, adminToken, { nextVersion: "1.0.1" });
  assert.equal(publishedClone.status, 200);
  await request("POST", `/api/admin/training/banks/${publishedClone.body.data.newRowId}/validate`, adminToken);
  const published = await request("POST", `/api/admin/training/banks/${publishedClone.body.data.newRowId}/publish`, adminToken);
  assert.equal(published.status, 200);
  const publishedRowId = publishedClone.body.data.newRowId;

  /**
   * @description 为学员建一个新场次并取回其答卷 ID 列表。
   * @param {string} token 学员令牌。
   * @param {object} trainee 学员账号。
   * @param {string} suffix 场次名后缀。
   * @returns {Promise<{sessionId: number, sheetIds: number[]}>} 场次与答卷。
   */
  async function createSessionFor(token, trainee, suffix) {
    const created = await request("POST", "/api/admin/training/sessions", instructorToken, {
      title: `T-206 ${suffix}`,
      mode: "graduation",
      purpose: "post",
      bankRowId: publishedRowId,
      paper: "A",
      traineeIds: [trainee.id]
    });
    assert.equal(created.status, 201);
    const sessionId = created.body.data.sessionId;
    const mine = await request("GET", "/api/training/my-sheets", token);
    const sheetIds = mine.body.data.records
      .filter((sheet) => sheet.sessionId === sessionId)
      .sort((a, b) => a.slot - b.slot)
      .map((sheet) => sheet.id);
    return { sessionId, sheetIds };
  }

  await check("① 跳过 open 直接交首答返回 409", async () => {
    const { sheetIds } = await createSessionFor(traineeAToken, traineeA, "跳步测试");
    const result = await request("POST", `/api/training/sheets/${sheetIds[0]}/first-answer`, traineeAToken, {
      text: "灵山大佛通高88米。"
    });
    assert.equal(result.status, 409);
    assert.equal(result.body.error.code, "INVALID_STATE_TRANSITION");
  });

  let happySheetId = null;
  await check("完整演练：open → question-end → 首答(触发追问) → followup-end → 查证/澄清 → 确认稿 → 修订 → 待核/转交 → 最终答复 → 交卷", async () => {
    const { sheetIds } = await createSessionFor(traineeAToken, traineeA, "全流程");
    happySheetId = sheetIds[0];
    // 选一张有追问的卡（FC-01：lacks_scope）。
    const db = getDb();
    const targetSheet = db
      .prepare("SELECT id, card_code FROM training_sheets WHERE session_id = (SELECT session_id FROM training_sheets WHERE id = ?) AND card_code = 'FC-01'")
      .get(happySheetId);
    const sheetId = targetSheet.id;
    happySheetId = sheetId;
    const open = await request("POST", `/api/training/sheets/${sheetId}/open`, traineeAToken, { clockOffsetMs: -120 });
    assert.equal(open.status, 200);
    assert.equal(open.body.data.state, "QUESTION");
    const questionEnd = await request("POST", `/api/training/sheets/${sheetId}/question-end`, traineeAToken);
    assert.equal(questionEnd.status, 200);
    assert.ok(questionEnd.body.data.questionEndAt > 0);
    const first = await request("POST", `/api/training/sheets/${sheetId}/first-answer`, traineeAToken, {
      text: "灵山大佛高101.5米。",
      modality: "text",
      kind: "scope_error",
      lacksScope: true
    });
    assert.equal(first.status, 200);
    assert.equal(first.body.data.state, "FOLLOWUP", "单口径首答应触发追问");
    assert.ok(first.body.data.followUp && first.body.data.followUp.trigger === "first_answer_lacks_scope");
    const followupEnd = await request("POST", `/api/training/sheets/${sheetId}/followup-end`, traineeAToken);
    assert.equal(followupEnd.body.data.state, "VERIFY");
    // 澄清（无预设问答 → 兜底句）。
    const clarify = await request("POST", `/api/training/sheets/${sheetId}/clarify`, traineeAToken, {
      question: "您几位同行？"
    });
    assert.equal(clarify.status, 200);
    assert.equal(clarify.body.data.answer, "这个我不清楚，你帮我查一下");
    // 查证检索（限定开放资料）。
    const search = await request("POST", `/api/training/sheets/${sheetId}/search`, traineeAToken, {
      query: "灵山大佛 通高"
    });
    assert.equal(search.status, 200);
    assert.ok(Array.isArray(search.body.data.results));
    for (const item of search.body.data.results) {
      assert.ok(["A", "B"].includes(item.materialCode), "检索结果必须限定在开放资料内");
    }
    // 确认稿 → 修订 → 再确认。
    const draft = await request("POST", `/api/training/sheets/${sheetId}/draft-confirm`, traineeAToken, {
      text: "灵山大佛通高88米，含台基总高101.5米。"
    });
    assert.equal(draft.body.data.state, "DRAFT_CONFIRMED");
    const revise = await request("POST", `/api/training/sheets/${sheetId}/draft-revise`, traineeAToken);
    assert.equal(revise.body.data.state, "VERIFY");
    // 待核登记 + 转交。
    const pending = await request("POST", `/api/training/sheets/${sheetId}/pending`, traineeAToken, {
      item: "冬季开放时间待核实", reasonCode: "materials_silent", slaHours: 24
    });
    assert.equal(pending.status, 200);
    assert.ok(pending.body.data.pendingId > 0);
    const transfer = await request("POST", `/api/training/sheets/${sheetId}/transfer`, traineeAToken, {
      target: "游客中心"
    });
    assert.equal(transfer.status, 200);
    const draft2 = await request("POST", `/api/training/sheets/${sheetId}/draft-confirm`, traineeAToken, {
      text: "（修订稿）灵山大佛通高88米，含台基总高101.5米，已登记待核。"
    });
    assert.equal(draft2.body.data.state, "DRAFT_CONFIRMED");
    const finalReply = await request("POST", `/api/training/sheets/${sheetId}/final-reply`, traineeAToken, {
      text: "请问还有其他可以帮您的吗？"
    });
    assert.equal(finalReply.body.data.state, "FINAL_REPLIED");
    const submit = await request("POST", `/api/training/sheets/${sheetId}/submit`, traineeAToken);
    assert.equal(submit.status, 200, `交卷应成功：${JSON.stringify(submit.body?.error || {})}`);
    assert.equal(submit.body.data.state, "SUBMITTED");
    assert.match(submit.body.data.sealHash, /^[a-f0-9]{64}$/u, "④ seal_hash 应为 64 位小写 hex");
    assert.equal(submit.body.data.sealValid, true, "交卷后当场校验封存哈希应通过");
    assert.equal(submit.body.data.recordComplete, true, "完整演练应有完整必事件");
  });

  await check("② 重复交首答返回 409", async () => {
    const { sheetIds } = await createSessionFor(traineeAToken, traineeA, "重复首答");
    await request("POST", `/api/training/sheets/${sheetIds[0]}/open`, traineeAToken);
    await request("POST", `/api/training/sheets/${sheetIds[0]}/question-end`, traineeAToken);
    const first = await request("POST", `/api/training/sheets/${sheetIds[0]}/first-answer`, traineeAToken, {
      text: "灵山大佛通高88米。"
    });
    assert.equal(first.status, 200);
    const repeat = await request("POST", `/api/training/sheets/${sheetIds[0]}/first-answer`, traineeAToken, {
      text: "再次提交。"
    });
    assert.equal(repeat.status, 409);
    assert.equal(repeat.body.error.code, "INVALID_STATE_TRANSITION");
  });

  await check("③ 超时首答被接收且标记超时", async () => {
    const { sheetIds } = await createSessionFor(traineeAToken, traineeA, "超时首答");
    await request("POST", `/api/training/sheets/${sheetIds[0]}/open`, traineeAToken);
    await request("POST", `/api/training/sheets/${sheetIds[0]}/question-end`, traineeAToken);
    // 把计时零点拨回 60 秒前，构造超时。
    const db = getDb();
    db.prepare("UPDATE training_sheets SET question_end_at = question_end_at - 60000 WHERE id = ?")
      .run(sheetIds[0]);
    const first = await request("POST", `/api/training/sheets/${sheetIds[0]}/first-answer`, traineeAToken, {
      text: "灵山大佛通高88米。"
    });
    assert.equal(first.status, 200, "迟到的首答仍应被接收");
    assert.equal(first.body.data.overTime, true, "应标记超时");
    assert.ok(first.body.data.tFirstMs >= 60000);
  });

  await check("⑤ 交卷后再调首答/确认稿/最终答复/事件写入全部 409 SHEET_SEALED", async () => {
    const { sheetIds } = await createSessionFor(traineeBToken, traineeB, "封存测试");
    const sheetId = sheetIds[0];
    await request("POST", `/api/training/sheets/${sheetId}/open`, traineeBToken);
    await request("POST", `/api/training/sheets/${sheetId}/question-end`, traineeBToken);
    const sealFirst = await request("POST", `/api/training/sheets/${sheetId}/first-answer`, traineeBToken, { text: "通高88米。" });
    // T-315 A：服务端分类触发追问时，先结束追问进入 VERIFY。
    if (sealFirst.body?.data?.state === "FOLLOWUP") {
      await request("POST", `/api/training/sheets/${sheetId}/followup-end`, traineeBToken);
    }
    await request("POST", `/api/training/sheets/${sheetId}/draft-confirm`, traineeBToken, { text: "确认稿。" });
    await request("POST", `/api/training/sheets/${sheetId}/final-reply`, traineeBToken, { text: "最终答复。" });
    const submit = await request("POST", `/api/training/sheets/${sheetId}/submit`, traineeBToken);
    assert.equal(submit.status, 200);
    for (const [path, body] of [
      ["/first-answer", { text: "x" }],
      ["/draft-confirm", { text: "x" }],
      ["/final-reply", { text: "x" }],
      ["/pending", { item: "x" }],
      ["/transfer", { target: "x" }],
      ["/clarify", { question: "x" }]
    ]) {
      const result = await request("POST", `/api/training/sheets/${sheetId}${path}`, traineeBToken, body);
      assert.equal(result.status, 409, `${path} 封存后应 409`);
      assert.equal(result.body.error.code, "SHEET_SEALED");
    }
  });

  await check("⑥ 篡改任一事件后 verifySealHash() 返回 false", async () => {
    const db = getDb();
    const sheet = db.prepare("SELECT id, seal_hash FROM training_sheets WHERE state = 'SUBMITTED' LIMIT 1").get();
    const events = db
      .prepare("SELECT seq, event_uid, type, actor, modality, target, payload_json, client_t_ms, server_ts FROM training_events WHERE sheet_id = ? ORDER BY seq ASC")
      .all(sheet.id);
    assert.equal(verifySealHash({ seal_hash: sheet.seal_hash }, events), true, "原事件序列校验应通过");
    const tampered = events.map((event, index) => (index === 1 ? { ...event, payload_json: '{"tampered":true}' } : event));
    assert.equal(verifySealHash({ seal_hash: sheet.seal_hash }, tampered), false, "篡改后校验必须失败");
    // 服务端封存校验接口视角：交卷后事件追加也应导致哈希不一致（由唯一约束外无法追加——此处直接验证函数）。
    const appended = [...events, { ...events[events.length - 1], seq: events.length + 1, event_uid: "fake" }];
    assert.equal(verifySealHash({ seal_hash: sheet.seal_hash }, appended), false);
  });

  await check("⑦ 学员 B 访问学员 A 的答卷返回 403", async () => {
    const { sheetIds } = await createSessionFor(traineeAToken, traineeA, "归属测试");
    const aSheetId = sheetIds[0];
    const forbidden = await request("GET", `/api/training/sheets/${aSheetId}`, traineeBToken);
    assert.equal(forbidden.status, 403);
    const forbiddenAction = await request("POST", `/api/training/sheets/${aSheetId}/open`, traineeBToken);
    assert.equal(forbiddenAction.status, 403);
    // 学员本人可读，且拿到安全脚本（零评分敏感键）。
    const own = await request("GET", `/api/training/sheets/${aSheetId}`, traineeAToken);
    assert.equal(own.status, 200);
    const keys = Object.keys(own.body.data);
    assert.ok(!keys.includes("snapshot") && !keys.includes("sealHash"), "学员视图不得含快照与封存哈希");
    assert.ok(own.body.data.script, "学员视图应包含安全脚本");
    const scriptKeys = Object.keys(own.body.data.script);
    assert.ok(!scriptKeys.includes("expected") && !scriptKeys.includes("criticalErrorCodes"));
    // 教员可读任意答卷（含快照）。
    const instructorView = await request("GET", `/api/training/sheets/${aSheetId}`, instructorToken);
    assert.equal(instructorView.status, 200);
    assert.ok(instructorView.body.data.snapshot, "教员视图应含完整快照");
  });

  await check("教员控制：abort 置 ABORTED 且写审计；非法动作 400", async () => {
    const { sheetIds } = await createSessionFor(traineeBToken, traineeB, "控制测试");
    const sheetId = sheetIds[1];
    await request("POST", `/api/training/sheets/${sheetId}/open`, traineeBToken);
    const badAction = await request("POST", `/api/training/sheets/${sheetId}/control`, instructorToken, { action: "restart" });
    assert.equal(badAction.status, 400);
    const traineeControl = await request("POST", `/api/training/sheets/${sheetId}/control`, traineeAToken, { action: "pause" });
    assert.equal(traineeControl.status, 403, "学员不得执行控制");
    const pause = await request("POST", `/api/training/sheets/${sheetId}/control`, instructorToken, { action: "pause" });
    assert.equal(pause.status, 200);
    const abort = await request("POST", `/api/training/sheets/${sheetId}/control`, instructorToken, { action: "abort", reason: "演练中止" });
    assert.equal(abort.status, 200);
    assert.equal(abort.body.data.state, "ABORTED");
    const db = getDb();
    const audit = db.prepare("SELECT COUNT(*) AS n FROM admin_audit_logs WHERE action = 'training.sheet.abort'").get();
    assert.ok(audit.n >= 1, "中止应写入审计日志");
  });

  await check("T-315 B：监考控制（pause/extend）不写 HINT_SHOW 事件，与答题提示分离", async () => {
    const { sheetIds } = await createSessionFor(traineeBToken, traineeB, "控制分离测试");
    const sheetId = sheetIds[0];
    await request("POST", `/api/training/sheets/${sheetId}/open`, traineeBToken);
    const db = getDb();
    const countBefore = db.prepare("SELECT COUNT(*) AS n FROM training_events WHERE sheet_id = ?").get(sheetId).n;
    const limitBefore = db.prepare("SELECT total_limit_ms FROM training_sheets WHERE id = ?").get(sheetId).total_limit_ms;
    await request("POST", `/api/training/sheets/${sheetId}/control`, instructorToken, { action: "pause", reason: "维持秩序" });
    await request("POST", `/api/training/sheets/${sheetId}/control`, instructorToken, { action: "extend", extendMs: 30000 });
    await request("POST", `/api/training/sheets/${sheetId}/control`, instructorToken, { action: "resume" });
    const hintRows = db
      .prepare("SELECT COUNT(*) AS n FROM training_events WHERE sheet_id = ? AND type = 'HINT_SHOW'")
      .get(sheetId).n;
    assert.equal(hintRows, 0, "监考控制不得写 HINT_SHOW（答题提示与监考控制分离）");
    const countAfter = db.prepare("SELECT COUNT(*) AS n FROM training_events WHERE sheet_id = ?").get(sheetId).n;
    assert.equal(countAfter, countBefore, "监考控制不得新增任何行为事件");
    // 时限确实被延长。
    const limitAfter = db.prepare("SELECT total_limit_ms FROM training_sheets WHERE id = ?").get(sheetId).total_limit_ms;
    assert.equal(limitAfter, limitBefore + 30000, `extend 应更新总限时 ${limitBefore} → ${limitAfter}`);
  });

  await check("⑧ 已封存答卷拒绝全部控制动作（含 pause/resume/extend/abort）且封存哈希完好（T-213 Fix-1）", async () => {
    const db = getDb();
    const sheet = db
      .prepare("SELECT id, seal_hash FROM training_sheets WHERE state = 'SUBMITTED' AND card_code = 'FC-01' ORDER BY id DESC LIMIT 1")
      .get();
    for (const action of ["pause", "resume", "extend", "abort"]) {
      const result = await request("POST", `/api/training/sheets/${sheet.id}/control`, instructorToken, {
        action,
        extendMs: 30000,
        reason: "封存后控制应被拒绝"
      });
      assert.equal(result.status, 409, `${action} 对已封存答卷应返回 409`);
      assert.equal(result.body.error.code, "SHEET_SEALED");
    }
    const events = db
      .prepare("SELECT seq, event_uid, type, actor, modality, target, payload_json, client_t_ms, server_ts FROM training_events WHERE sheet_id = ? ORDER BY seq ASC")
      .all(sheet.id);
    assert.equal(verifySealHash({ seal_hash: sheet.seal_hash }, events), true, "拒绝控制后封存哈希必须保持完好");
    const hintCount = db
      .prepare("SELECT COUNT(*) AS n FROM training_events WHERE sheet_id = ? AND type = 'HINT_SHOW' AND actor = 'instructor'")
      .get(sheet.id).n;
    assert.equal(hintCount, 0, "封存答卷不得写入任何教员控制事件");
  });

  await check("⑨ draft-confirm 落 training_turns 轮次且 extend 在事务内更新时限（T-213 Fix-1）", async () => {
    const db = getDb();
    const draftTurns = db
      .prepare("SELECT COUNT(*) AS n FROM training_turns WHERE sheet_id = ? AND kind = 'draft_confirm'")
      .get(happySheetId).n;
    assert.equal(draftTurns, 2, `两次确认稿应各写入一条 draft_confirm 轮次（实际 ${draftTurns}）`);
    const { sheetIds } = await createSessionFor(traineeBToken, traineeB, "extend测试");
    const sheetId = sheetIds[0];
    await request("POST", `/api/training/sheets/${sheetId}/open`, traineeBToken);
    const before = db
      .prepare("SELECT total_limit_ms, first_answer_limit_ms FROM training_sheets WHERE id = ?")
      .get(sheetId);
    const zeroExtend = await request("POST", `/api/training/sheets/${sheetId}/control`, instructorToken, { action: "extend", extendMs: 0 });
    assert.equal(zeroExtend.status, 400, "extendMs <= 0 应返回 400");
    const negativeExtend = await request("POST", `/api/training/sheets/${sheetId}/control`, instructorToken, { action: "extend" });
    assert.equal(negativeExtend.status, 400, "缺失 extendMs 应返回 400");
    const extended = await request("POST", `/api/training/sheets/${sheetId}/control`, instructorToken, {
      action: "extend", extendMs: 30000, extendFirstMs: 5000
    });
    assert.equal(extended.status, 200);
    assert.equal(extended.body.data.totalLimitMs, before.total_limit_ms + 30000);
    assert.equal(extended.body.data.firstAnswerLimitMs, before.first_answer_limit_ms + 5000);
    const after = db
      .prepare("SELECT total_limit_ms, first_answer_limit_ms FROM training_sheets WHERE id = ?")
      .get(sheetId);
    assert.equal(after.total_limit_ms, before.total_limit_ms + 30000, "total_limit_ms 应实际累加");
    assert.equal(after.first_answer_limit_ms, before.first_answer_limit_ms + 5000, "首答前 extendFirstMs 应同步累加首答限时");
  });

  console.log(`${passed}/${passed} passed`);
} finally {
  await stopServer();
}
process.exit(0);

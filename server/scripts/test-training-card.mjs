/**
 * @fileoverview 题卡 CRUD 与事实并排比较克制测试（T-203）。
 * @description 在内存库 + 随机端口 HTTP 服务上验证：
 * ① 题卡分页返回 `{ records, total, current, size }` 且筛选（题库/卷别/场景/状态/关键词）生效；
 * ② 已发布题库的题卡写操作返回 409 BANK_IMMUTABLE；
 * ③ draft 题库可新建/编辑/启停题卡，编号重复 409、字段或证据不可解析 422；
 * ④ `GET /api/admin/training/facts/compare?object=九龙灌浴&materials=A,B` 返回 200，
 *    两份资料的句子均非空且含数值，无效代号返回 400 MATERIAL_NOT_REGISTERED。
 *
 * 运行前必须显式 `SQLITE_PATH=":memory:"`。
 */
process.env.SQLITE_PATH = ":memory:";
process.env.ADMIN_PASSWORD = "admin123";
process.env.JWT_SECRET = "training-card-test-secret";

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
createAdminUser({ username: "ins-t203", password: "Teach@12345", role: "instructor" });
createAdminUser({ username: "tra-t203", password: "Learn@12345", role: "trainee" });

try {
  const adminToken = await login("admin", "admin123", "admin");
  const instructorToken = await login("ins-t203", "Teach@12345", "instructor");
  const traineeToken = await login("tra-t203", "Learn@12345", "trainee");

  // 导入真实题库（validated）并发布一份克隆副本用于写保护测试。
  const imported = await request("POST", "/api/admin/training/banks/import", adminToken, { bank: sourceBank });
  assert.equal(imported.status, 200);
  const bankRowId = imported.body.data.bankRowId;
  const publishClone = await request("POST", `/api/admin/training/banks/${bankRowId}/clone`, adminToken, {
    nextVersion: "1.0.1",
    changelog: "T-203 写保护测试"
  });
  assert.equal(publishClone.status, 200);
  const publishedRowId = publishClone.body.data.newRowId;
  await request("POST", `/api/admin/training/banks/${publishedRowId}/validate`, adminToken);
  const published = await request("POST", `/api/admin/training/banks/${publishedRowId}/publish`, adminToken);
  assert.equal(published.status, 200);
  // draft 副本用于写路径测试。
  const draftClone = await request("POST", `/api/admin/training/banks/${bankRowId}/clone`, adminToken, {
    nextVersion: "1.0.2",
    changelog: "T-203 写路径测试"
  });
  assert.equal(draftClone.status, 200);
  const draftRowId = draftClone.body.data.newRowId;

  await check("学员访问题卡与事实比较接口返回 403", async () => {
    const cards = await request("GET", "/api/admin/training/cards", traineeToken);
    assert.equal(cards.status, 403);
    const facts = await request("GET", "/api/admin/training/facts/compare?object=灵山大佛&materials=A,B", traineeToken);
    assert.equal(facts.status, 403);
  });

  await check("题卡分页返回 {records,total,current,size} 且筛选生效", async () => {
    const all = await request("GET", `/api/admin/training/cards?bankRowId=${bankRowId}&current=1&size=10`, instructorToken);
    assert.equal(all.status, 200);
    assert.equal(all.body.data.total, 24);
    assert.equal(all.body.data.records.length, 10);
    assert.equal(all.body.data.current, 1);
    assert.equal(all.body.data.size, 10);
    const paperA = await request("GET", `/api/admin/training/cards?bankRowId=${bankRowId}&paper=A&size=50`, instructorToken);
    assert.equal(paperA.body.data.total, 12, "A 卷应 12 张");
    const conflictA = await request(
      "GET",
      `/api/admin/training/cards?bankRowId=${bankRowId}&paper=A&scenarioCode=source_conflict&size=50`,
      instructorToken
    );
    assert.equal(conflictA.body.data.total, 3, "A 卷双来源冲突应 3 张");
    const keyword = await request(
      "GET",
      `/api/admin/training/cards?bankRowId=${bankRowId}&keyword=FC&size=50`,
      instructorToken
    );
    assert.ok(keyword.body.data.total >= 2, "关键词 FC 应命中事实口径题卡");
    const enabled = await request(
      "GET",
      `/api/admin/training/cards?bankRowId=${bankRowId}&status=enabled&size=50`,
      instructorToken
    );
    assert.equal(enabled.body.data.total, 24, "导入后全部题卡为启用态");
  });

  let firstCardId = null;
  await check("题卡详情含证据与所属题库状态", async () => {
    const list = await request("GET", `/api/admin/training/cards?bankRowId=${bankRowId}&size=1`, instructorToken);
    firstCardId = list.body.data.records[0].id;
    const detail = await request("GET", `/api/admin/training/cards/${firstCardId}`, instructorToken);
    assert.equal(detail.status, 200);
    assert.equal(detail.body.data.bank.status, "validated");
    assert.ok(detail.body.data.evidence.length >= 1, "详情应包含证据");
    assert.ok(detail.body.data.evidence[0].snapshotChunkHash, "证据应含快照哈希");
    const missing = await request("GET", "/api/admin/training/cards/999999", instructorToken);
    assert.equal(missing.status, 404);
  });

  await check("已发布题库的题卡写操作返回 409 BANK_IMMUTABLE", async () => {
    const db = getDb();
    const publishedCardId = db
      .prepare("SELECT id FROM training_cards WHERE bank_row_id = ? ORDER BY id LIMIT 1")
      .get(publishedRowId).id;
    const publishedCard = await request("GET", `/api/admin/training/cards/${publishedCardId}`, adminToken);
    assert.equal(publishedCard.status, 200);
    const put = await request(
      "PUT",
      `/api/admin/training/cards/${publishedCardId}`,
      adminToken,
      { card: { ...sourceBank.cards[0] } }
    );
    assert.equal(put.status, 409, "对已发布题库题卡的 PUT 应 409");
    assert.equal(put.body.error.code, "BANK_IMMUTABLE");
    const create = await request(
      "POST",
      "/api/admin/training/cards",
      adminToken,
      { bankRowId: publishedRowId, card: { ...sourceBank.cards[0], id: "XX-99" } }
    );
    assert.equal(create.status, 409, "对已发布题库新建题卡应 409");
    const patch = await request(
      "PATCH",
      `/api/admin/training/cards/${publishedCardId}/status`,
      adminToken,
      { status: "disabled" }
    );
    assert.equal(patch.status, 409, "对已发布题库题卡启停应 409");
  });

  await check("draft 题库可新建/编辑/启停题卡；重复编号 409；非法输入 422", async () => {
    const source = sourceBank.cards[0];
    const newCard = {
      cardCode: "FC-90",
      paper: "A",
      scenarioCode: "fact_clarify",
      title: "T-203 新建题卡",
      difficulty: 1,
      visitor: { persona_hint: "散客", question: "灵山大佛有多高？", tone: "neutral" },
      openMaterials: ["A", "B"],
      targetObject: "灵山大佛",
      expected: { facts: [], scope_note: "", conflict: [], missing: "", pending: null, transfer: null },
      evidence: [{ doc: "A", chunk_id: "chunk_guide_09_031", section: "灵山大佛", supports: [] }],
      critical_errors: ["CE-01"],
      time_limits: { first_answer_s: 15, total_s: 180 },
      text: { primary_value: "通高88米" }
    };
    const create = await request("POST", "/api/admin/training/cards", adminToken, {
      bankRowId: draftRowId,
      card: newCard
    });
    assert.equal(create.status, 201, `新建应 201：${JSON.stringify(create.body?.error || {})}`);
    const cardId = create.body.data.cardId;
    // 编号重复 → 409。
    const dup = await request("POST", "/api/admin/training/cards", adminToken, {
      bankRowId: draftRowId,
      card: { ...newCard }
    });
    assert.equal(dup.status, 409);
    assert.equal(dup.body.error.code, "CARD_CODE_EXISTS");
    // 非法 difficulty → 422。
    const badDifficulty = await request("POST", "/api/admin/training/cards", adminToken, {
      bankRowId: draftRowId,
      card: { ...newCard, cardCode: "FC-91", difficulty: 9 }
    });
    assert.equal(badDifficulty.status, 422);
    // 证据不可解析 → 422。
    const badEvidence = await request("POST", "/api/admin/training/cards", adminToken, {
      bankRowId: draftRowId,
      card: {
        ...newCard,
        cardCode: "FC-92",
        evidence: [{ doc: "A", chunk_id: "chunk_not_exists_t203", section: "不存在的章节", supports: [] }]
      }
    });
    assert.equal(badEvidence.status, 422);
    assert.ok((badEvidence.body.error.details || []).some((line) => line.includes("无法解析")));
    // 编辑：改标题 + 全量替换证据（含来源乙切片）。
    const edit = await request("PUT", `/api/admin/training/cards/${cardId}`, adminToken, {
      card: {
        ...newCard,
        title: "T-203 修改后题卡",
        evidence: [{ doc: "B", chunk_id: "chunk_spot_LS-011", section: "LS-011", supports: ["height_tonggao"] }]
      }
    });
    assert.equal(edit.status, 200, `编辑应 200：${JSON.stringify(edit.body?.error || {})}`);
    const detail = await request("GET", `/api/admin/training/cards/${cardId}`, adminToken);
    assert.equal(detail.body.data.title, "T-203 修改后题卡");
    assert.equal(detail.body.data.evidence.length, 1);
    assert.equal(detail.body.data.evidence[0].materialCode, "B");
    // 启停。
    const disable = await request("PATCH", `/api/admin/training/cards/${cardId}/status`, adminToken, {
      status: "disabled"
    });
    assert.equal(disable.status, 200);
    assert.equal(disable.body.data.status, "disabled");
    const badStatus = await request("PATCH", `/api/admin/training/cards/${cardId}/status`, adminToken, {
      status: "frozen"
    });
    assert.equal(badStatus.status, 400);
  });

  await check("事实并排比较：双资料非空含数值句，无效代号 400", async () => {
    const result = await request(
      "GET",
      "/api/admin/training/facts/compare?object=九龙灌浴&materials=A,B",
      instructorToken
    );
    assert.equal(result.status, 200, `比较应 200：${JSON.stringify(result.body?.error || {})}`);
    const data = result.body.data;
    assert.equal(data.object, "九龙灌浴");
    assert.ok(data.materials.A.chunkCount >= 1, "来源甲应命中切片");
    assert.ok(data.materials.B.chunkCount >= 1, "来源乙应命中切片");
    assert.ok(data.materials.A.factSentences.length >= 1, "来源甲应含数值/时间句");
    assert.ok(data.materials.B.factSentences.length >= 1, "来源乙应含数值/时间句");
    const numericSentence = data.materials.A.factSentences.some((item) => /\d/u.test(item.text));
    assert.ok(numericSentence, "来源甲句子应含数字");
    assert.ok(Array.isArray(data.comparison), "并排明细应为数组");
    assert.ok(Array.isArray(data.conflicts), "冲突标注应为数组");
    // 无效代号。
    const badCode = await request(
      "GET",
      "/api/admin/training/facts/compare?object=九龙灌浴&materials=A,Z",
      instructorToken
    );
    assert.equal(badCode.status, 400);
    assert.equal(badCode.body.error.code, "MATERIAL_NOT_REGISTERED");
    // 缺对象。
    const noObject = await request("GET", "/api/admin/training/facts/compare?materials=A,B", instructorToken);
    assert.equal(noObject.status, 400);
  });

  console.log(`${passed}/${passed} passed`);
} finally {
  await stopServer();
}
process.exit(0);

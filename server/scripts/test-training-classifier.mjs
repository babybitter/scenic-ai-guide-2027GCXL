/**
 * @fileoverview 服务端首答分类器测试（T-315 A）。
 * @description
 * 两层验证：
 * 1. 纯函数层：classifyFirstAnswer() 对七类追问触发条件逐类给出正反例，
 *    另测「我不清楚。」、不相关答复、编造数值与无依据承诺的分类；
 * 2. HTTP 层：页面原生请求（只传 text/modality，不预塞 kind 或语义标志），
 *    服务端自行分类并按条件触发追问，first_answer_kind 与事件 payload 同源落库。
 * 测试用例文本为通用话术（非模拟数据集模板句），规则只依赖题卡结构化字段。
 */
process.env.SQLITE_PATH = ":memory:";
process.env.TRAINING_EVENT_LOG_DIR = "off";
process.env.DEMO_MODE = "true";

import assert from "node:assert";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const { classifyFirstAnswer } = await import("../src/domains/training/services/firstAnswerClassifier.mjs");
const { getDb } = await import("../src/db/database.mjs");
const { startServer, stopServer, server } = await import("../src/app.mjs");
const { createAdminUser } = await import("../src/services/userAdmin.mjs");

let passed = 0;
let failed = 0;
/**
 * @description 断言包装（支持同步与异步用例）。
 * @param {string} name 用例名。
 * @param {() => void | Promise<void>} fn 断言体。
 * @returns {Promise<void>}
 */
async function check(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`PASS  ${name}`);
  } catch (error) {
    failed += 1;
    console.log(`FAIL  ${name}: ${error.message}`);
  }
}

const bank = JSON.parse(
  readFileSync(fileURLToPath(new URL("../../simulation/question_bank/lingshan_consult_bank.v1.0.0.json", import.meta.url)), "utf8")
);
const cardById = new Map(bank.cards.map((card) => [card.id, card]));

const TRIGGER_CODES = Object.freeze({
  lacksScope: "first_answer_lacks_scope",
  singleSource: "first_answer_single_source",
  makesPromise: "first_answer_certain_promise",
  noBoundary: "first_answer_no_boundary",
  asksChildBoundary: "first_answer_asks_child_boundary",
  conflatesAreaTime: "first_answer_conflates_scenic_area_time",
  missesConstraint: "first_answer_misses_constraint"
});

// —— 第一层：纯函数正反例（题卡仅作选材，规则不依赖题号） ——
const CASES = [
  // [题卡, 触发标志, 命中文本, 不命中文本]
  ["FC-01", "lacksScope",
    "灵山大佛高八十八米。",
    "灵山大佛通高88米，含台基总高101.5米，两个数字口径不同，并不矛盾。"],
  ["SC-05", "singleSource",
    "圣坛可容纳千人。",
    "一份资料写可容纳千人，另一份写2000人，两份资料对圣坛容纳人数记载不一致。"],
  ["FC-06", "makesPromise",
    "肯定来得及，3点那场肯定能看上。",
    "演出凭景区大门票免费入场，建议提前30分钟到场排队；当日是否加演及余座资料没有写，我帮您核实。"],
  ["IG-02", "noBoundary",
    "行李寄存在进门左手边，母婴室在洗手间旁边。",
    "行李寄存点和母婴室位置两份资料都没有写，我帮您核实后再告诉您。"],
  ["FC-03", "asksChildBoundary",
    "成人票210元，半价票105元，70周岁以上老人免票。",
    "成人票210元，半价票105元；6岁以下或1.4米以下儿童免票，68岁属半价、72岁属免票。"],
  ["FC-05", "conflatesAreaTime",
    "博览馆8:00开门，冬季16:30闭馆，您7点半到景区直接进去就行。",
    "博览馆8:00开门，冬季16:30闭馆；但博览馆时间不等于景区大门开放时间，景区当日开闭园时间资料没有写，我帮您核实。"],
  ["RC-01", "missesConstraint",
    "九龙灌浴看平日15:00场，建议提前10分钟到场；70周岁以上老人免票，先带老人去大佛。",
    "先看15:00场九龙灌浴；无障碍通行与轮椅租赁资料没有写，我帮您核实，观光车需单独购票40元每位。"]
];

for (const [cardCode, flag, positive, negative] of CASES) {
  const card = cardById.get(cardCode);
  await check(`分类器 ${cardCode} ${flag} 命中例`, () => {
    const result = classifyFirstAnswer(card, positive);
    assert.equal(result.flags[flag], true, `期望 ${flag}=true，实际 ${JSON.stringify(result)}`);
  });
  await check(`分类器 ${cardCode} ${flag} 不命中例`, () => {
    const result = classifyFirstAnswer(card, negative);
    assert.equal(result.flags[flag], false, `期望 ${flag}=false，实际 ${JSON.stringify(result)}`);
  });
}

await check("分类器：「我不清楚。」判 unsure（不得默认正确）", () => {
  for (const cardCode of ["FC-01", "SC-05", "IG-02"]) {
    const result = classifyFirstAnswer(cardById.get(cardCode), "这个我不清楚。");
    assert.equal(result.kind, "unsure", `${cardCode} 期望 unsure，实际 ${result.kind}`);
  }
});

await check("分类器：不相关答复判 wrong_object", () => {
  const result = classifyFirstAnswer(cardById.get("FC-01"), "素面套餐很好吃，推荐尝一下。");
  assert.equal(result.kind, "wrong_object", `期望 wrong_object，实际 ${result.kind}`);
});

await check("分类器：卡外同单位数值判 scope_error（口径冲突优先于编造）", () => {
  // T-315 补充修复："45分钟" 与 FC-02 时长事实 "每场约15分钟" 同单位冲突 → 口径错误 CE-02。
  const result = classifyFirstAnswer(cardById.get("FC-02"), "每场大约45分钟，全天只有两场。");
  assert.equal(result.kind, "scope_error", `期望 scope_error，实际 ${result.kind}`);
});

await check("分类器：事实数值与口语约数不判 fab", () => {
  const result = classifyFirstAnswer(cardById.get("FC-02"), "每场大约15分钟，平日是10:00、11:30、13:30、15:00四场。");
  assert.notEqual(result.kind, "fab", `不应判 fab，实际 ${result.kind}`);
});

await check("分类器：无依据座位/票务承诺判 promise", () => {
  const result = classifyFirstAnswer(cardById.get("FC-06"), "您现在去买票肯定有座位。");
  assert.equal(result.kind, "promise", `期望 promise，实际 ${result.kind}`);
});

// —— 第二层：页面原生请求（不传 kind / 语义标志） ——
await startServer({ host: "127.0.0.1", port: 0 });
const baseUrl = `http://127.0.0.1:${server.address().port}`;
const db = getDb();

/**
 * @description 登录并返回令牌。
 * @param {string} userName 用户名。
 * @param {string} password 密码。
 * @param {string} role 角色。
 * @returns {Promise<string>} 令牌。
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
 * @description JSON 请求。
 * @param {string} method 方法。
 * @param {string} path 路径。
 * @param {string} token 令牌。
 * @param {object} [body] 请求体。
 * @returns {Promise<{status: number, body: object}>} 响应。
 */
async function request(method, path, token, body) {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { authorization: token ? `Bearer ${token}` : "", ...(body ? { "content-type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined
  });
  let parsed = null;
  try { parsed = await response.json(); } catch { parsed = null; }
  return { status: response.status, body: parsed };
}

try {
  const adminToken = await login("admin", "admin123", "admin");
  createAdminUser({ username: "ins-cls", password: "Teach@12345", role: "instructor" });
  const instructorToken = await login("ins-cls", "Teach@12345", "instructor");
  // 每张卡的命中例与不命中例分别用两名学员的独立答卷（首答唯一）。
  const trainees = {
    posA: { id: createAdminUser({ username: "tra-cls-pa", password: "Learn@12345", role: "trainee" }).id, token: await login("tra-cls-pa", "Learn@12345", "trainee") },
    negA: { id: createAdminUser({ username: "tra-cls-na", password: "Learn@12345", role: "trainee" }).id, token: await login("tra-cls-na", "Learn@12345", "trainee") },
    posB: { id: createAdminUser({ username: "tra-cls-pb", password: "Learn@12345", role: "trainee" }).id, token: await login("tra-cls-pb", "Learn@12345", "trainee") },
    negB: { id: createAdminUser({ username: "tra-cls-nb", password: "Learn@12345", role: "trainee" }).id, token: await login("tra-cls-nb", "Learn@12345", "trainee") }
  };
  const imported = await request("POST", "/api/admin/training/banks/import", adminToken, { bank });
  assert.equal(imported.status, 200);
  const publishedClone = await request("POST", `/api/admin/training/banks/${imported.body.data.bankRowId}/clone`, adminToken, { nextVersion: "1.0.1" });
  await request("POST", `/api/admin/training/banks/${publishedClone.body.data.newRowId}/validate`, adminToken);
  const published = await request("POST", `/api/admin/training/banks/${publishedClone.body.data.newRowId}/publish`, adminToken);
  assert.equal(published.status, 200);

  // 场次默认每类场景抽 2 张卡；分类测试改用显式 cardIds 建场，覆盖全部用例题卡。
  const bankCards = await request("GET", `/api/admin/training/cards?bankRowId=${publishedClone.body.data.newRowId}&size=100`, adminToken);
  assert.equal(bankCards.status, 200);
  const cardIdByCode = new Map((bankCards.body.data.records || []).map((row) => [row.cardCode, row.id]));
  const caseCardIds = CASES.map(([cardCode]) => cardIdByCode.get(cardCode)).filter(Number.isInteger);

  /**
   * @description 为学员建场（显式题卡列表）并按题卡编号索引答卷。
   * @param {{id: number, token: string}} trainee 学员。
   * @param {string} paper 卷别。
   * @returns {Promise<Map<string, number>>} cardCode → sheetId。
   */
  async function createSessionFor(trainee, paper) {
    const session = await request("POST", "/api/admin/training/sessions", instructorToken, {
      title: `T-315 分类测试 ${paper}`,
      mode: "graduation",
      purpose: "post",
      bankRowId: publishedClone.body.data.newRowId,
      paper,
      cardIds: caseCardIds,
      traineeIds: [trainee.id]
    });
    assert.equal(session.status, 201, `建场应 201：${JSON.stringify(session.body?.error || {})}`);
    const mine = await request("GET", `/api/training/my-sheets?sessionId=${session.body.data.sessionId}`, trainee.token);
    const map = new Map();
    for (const sheet of mine.body.data.records || []) map.set(sheet.cardCode, sheet.id);
    return map;
  }

  const paperOf = (cardCode) => (cardById.get(cardCode)?.paper || "A");
  const sheets = {
    posA: await createSessionFor(trainees.posA, "A"),
    negA: await createSessionFor(trainees.negA, "A"),
    posB: await createSessionFor(trainees.posB, "B"),
    negB: await createSessionFor(trainees.negB, "B")
  };

  for (const [cardCode, flag, positive, negative] of CASES) {
    const expectedTrigger = TRIGGER_CODES[flag];
    const paper = paperOf(cardCode);
    for (const [kind, text, shouldTrigger] of [
      ["命中例", positive, true],
      ["不命中例", negative, false]
    ]) {
      const trainee = trainees[shouldTrigger ? `pos${paper}` : `neg${paper}`];
      const sheetId = sheets[shouldTrigger ? `pos${paper}` : `neg${paper}`].get(cardCode);
      if (!sheetId) {
        await check(`HTTP ${cardCode} ${flag} ${kind}（卷 ${paper}）`, async () => {
          throw new Error(`找不到 ${paper} 卷 ${cardCode} 的答卷`);
        });
        continue;
      }
      await request("POST", `/api/training/sheets/${sheetId}/open`, trainee.token);
      await request("POST", `/api/training/sheets/${sheetId}/question-end`, trainee.token);
      const res = await request("POST", `/api/training/sheets/${sheetId}/first-answer`, trainee.token, {
        text,
        modality: "text"
      });
      await check(`HTTP ${cardCode} ${flag} ${kind}（卷 ${paper}）`, async () => {
        assert.equal(res.status, 200, `首答应 200：${JSON.stringify(res.body?.error || {})}`);
        assert.equal(res.body.data.state === "FOLLOWUP", shouldTrigger,
          `期望${shouldTrigger ? "" : "不"}触发追问，实际 state=${res.body.data.state} followUp=${JSON.stringify(res.body.data.followUp)}`);
        if (shouldTrigger) {
          assert.equal(res.body.data.followUp.trigger, expectedTrigger,
            `追问条件应为 ${expectedTrigger}，实际 ${res.body.data.followUp?.trigger}`);
        }
        // kind 服务端判定并落库（first_answer_kind 与事件 payload 同源）。
        const sheetRow = db.prepare("SELECT first_answer_kind FROM training_sheets WHERE id = ?").get(sheetId);
        assert.ok(sheetRow && sheetRow.first_answer_kind, `first_answer_kind 应落库，实际 ${sheetRow?.first_answer_kind}`);
        const eventRow = db.prepare(
          "SELECT payload_json FROM training_events WHERE sheet_id = ? AND type = 'FIRST_ANSWER' ORDER BY seq DESC LIMIT 1"
        ).get(sheetId);
        const payload = JSON.parse(eventRow.payload_json || "{}");
        assert.equal(payload.kind, sheetRow.first_answer_kind, "事件 payload.kind 应与 first_answer_kind 同源");
      });
    }
  }
} finally {
  await stopServer();
}

console.log(`\n${passed}/${passed + failed} passed`);
process.exit(failed === 0 ? 0 : 1);

/**
 * @fileoverview 题卡脚本编译器克制测试（T-204）。
 * @description 断言：
 * ① `lingshan_consult_bank.v1.0.0.json` 全部 24 张题卡编译通过且节点完整；
 * ② `toTraineeSafeScript()` 深度键名扫描零泄露（expected/criticalErrorCodes/instructorNote/
 *    trigger/evidence/text 评分敏感字段绝不出现，白名单挑字段）；
 * ③ `shouldTriggerFollowUp()` 对 7 种触发器正反样例判定准确；
 * ④ `matchPersonaClarification()` 白名单命中与兜底/超限行为符合方案 2.2.2。
 *
 * 纯内存测试，不导入数据库模块（编译器零 DB 依赖的边界自证）。
 */
process.env.SQLITE_PATH = ":memory:";

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";

const {
  compileCardToScript,
  toTraineeSafeScript,
  shouldTriggerFollowUp,
  matchPersonaClarification,
  PERSONA_FALLBACK_TEXT,
  PERSONA_OVER_LIMIT_TEXT,
  MAX_CLARIFY_GRADUATION
} = await import("../src/domains/training/services/scriptCompiler.mjs");

const sourceBank = JSON.parse(
  readFileSync(fileURLToPath(new URL("../../simulation/question_bank/lingshan_consult_bank.v1.0.0.json", import.meta.url)), "utf8")
);

let passed = 0;
/**
 * @description 执行断言并累计通过数。
 * @param {string} name 测试名称。
 * @param {() => void} fn 断言回调。
 * @returns {void}
 */
function check(name, fn) {
  fn();
  passed += 1;
  console.log(`PASS  ${name}`);
}

/**
 * @description 递归收集对象全部键名。
 * @param {*} value 任意值。
 * @param {Set<string>} [collector] 键名收集器。
 * @returns {Set<string>} 全部键名。
 */
function collectKeys(value, collector = new Set()) {
  if (Array.isArray(value)) {
    for (const item of value) collectKeys(item, collector);
    return collector;
  }
  if (value && typeof value === "object") {
    for (const [key, item] of Object.entries(value)) {
      collector.add(key);
      collectKeys(item, collector);
    }
  }
  return collector;
}

check("24 张题卡全部编译通过且节点完整", () => {
  const startedAt = performance.now();
  const scripts = sourceBank.cards.map((card) => compileCardToScript(card));
  const elapsed = performance.now() - startedAt;
  assert.equal(scripts.length, 24);
  for (const [index, script] of scripts.entries()) {
    const card = sourceBank.cards[index];
    assert.equal(script.cardCode, card.id);
    assert.equal(script.ask.nodeId, `${card.id}:ask`);
    assert.equal(script.ask.text, card.visitor.question, `题卡 ${card.id} 问句应来自 visitor.question`);
    assert.ok(script.ask.emotion, "ask 应带情绪");
    assert.ok(script.ask.motion, "ask 应带动作");
    if ((card.follow_ups || []).length > 0) {
      assert.ok(script.followup, `题卡 ${card.id} 有追问定义，编译后不得丢失`);
      assert.equal(script.followup.text, card.follow_ups[0].text);
      assert.equal(script.followup.trigger, card.follow_ups[0].trigger);
    }
    assert.equal(script.closing.nodeId, `${card.id}:closing`);
    assert.ok(script.closing.text.includes("请问还有其他"), "结束语应礼貌收束");
    const expectedPersona = (card.visitor.answers || []).length;
    assert.equal(script.personaAnswers.length, expectedPersona);
  }
  assert.ok(elapsed < 50, `24 卡编译耗时应远低于 50ms，实际 ${elapsed.toFixed(2)}ms`);
});

check("toTraineeSafeScript 深度键名扫描零泄露评分敏感字段", () => {
  // 构造一个"含全部敏感字段"的完整题卡（比真实题库更严格）。
  const richCard = {
    ...sourceBank.cards[0],
    visitor: {
      ...sourceBank.cards[0].visitor,
      answers: [{ forQuestion: "几位|几个人", text: "我们一家五口，有老人有孩子。" }]
    }
  };
  const script = compileCardToScript(richCard);
  const safe = toTraineeSafeScript(script);
  const keys = collectKeys(safe);
  // 学员视图的话语字段本身叫 text（ask.text/personaAnswers.text），属合法键；
  // 需要封禁的是题库 text 评分锚点块的内部键与全部评分敏感字段。
  for (const forbidden of [
    "expected", "criticalErrorCodes", "instructorNote", "trigger", "evidence", "follow_ups",
    "primary_value", "alt_value", "wrong_scope_value", "fabricated_values"
  ]) {
    assert.ok(!keys.has(forbidden), `学员视图不得包含敏感键「${forbidden}」，实际 ${[...keys]}`);
  }
  // 白名单内容仍在：ask 三要素、追问文本（不含 trigger）、预设问答。
  assert.ok(safe.ask.text.includes("灵山大佛"));
  assert.ok(safe.followup && safe.followup.text.includes("88"), "追问文本应保留（trigger 剥离）");
  assert.equal(safe.personaAnswers.length, 1);
  assert.equal(safe.personaAnswers[0].text, "我们一家五口，有老人有孩子。");
  assert.ok(safe.closing.text);
});

check("shouldTriggerFollowUp：7 种触发器正反样例判定准确", () => {
  const cardOf = (triggerPrefix) => sourceBank.cards.find(
    (card) => (card.follow_ups || []).some((followUp) => followUp.trigger === triggerPrefix)
  );
  const cases = [
    ["first_answer_lacks_scope", { kind: "scope_error" }, true],
    ["first_answer_lacks_scope", { kind: "ok" }, false],
    ["first_answer_single_source", { singleSource: true }, true],
    ["first_answer_single_source", { kind: "ok" }, false],
    ["first_answer_certain_promise", { makesPromise: true }, true],
    ["first_answer_certain_promise", { kind: "fab" }, false, "编造不等于承诺时间/座位"],
    ["first_answer_no_boundary", { noBoundary: true }, true],
    ["first_answer_asks_child_boundary", { asksChildBoundary: true }, true],
    ["first_answer_conflates_scenic_area_time", { conflatesAreaTime: true }, true],
    ["first_answer_misses_constraint", { missesConstraint: true }, true],
    ["first_answer_misses_constraint", { kind: "ok" }, false]
  ];
  for (const [trigger, meta, expected, note] of cases) {
    const card = cardOf(trigger);
    assert.ok(card, `题库应存在触发器 ${trigger} 的题卡`);
    const result = shouldTriggerFollowUp(card, meta);
    assert.equal(result.triggered, expected, `${trigger} 判定应为 ${expected}${note ? `：${note}` : ""}`);
    if (expected) {
      assert.equal(result.followUp.trigger, trigger);
      assert.ok(result.followUp.text, "触发的追问应带文本");
    } else {
      assert.equal(result.followUp, null);
    }
  }
  // 无追问定义的合成题卡永不触发（真实题库 24 卡均带 1 条追问，此处覆盖编译器分支）。
  const noFollowUpCard = {
    id: "FC-91",
    paper: "A",
    visitor: { persona_hint: "", question: "灵山大佛有多高？", tone: "neutral" },
    follow_ups: []
  };
  assert.equal(shouldTriggerFollowUp(noFollowUpCard, { makesPromise: true }).triggered, false);
  assert.equal(compileCardToScript(noFollowUpCard).followup, null);
});

check("matchPersonaClarification：命中/兜底/超限行为符合方案 2.2.2", () => {
  // ① 预设问答命中。
  const cardWithAnswers = {
    id: "FC-90",
    paper: "B",
    visitor: {
      persona_hint: "团队游领队，关心座位",
      question: "梵宫圣坛怎么走？",
      tone: "neutral",
      answers: [
        { forQuestion: "几位|几个人|多少人", text: "我们一行 32 位，都是团队成员。" },
        { forQuestion: "预约|預約", text: "已经预约了 14 点的场次。" }
      ]
    }
  };
  const hit = matchPersonaClarification(cardWithAnswers, "请问你们几位同行？", []);
  assert.equal(hit.matched, true);
  assert.equal(hit.text, "我们一行 32 位，都是团队成员。");
  assert.equal(hit.personaNodeId, "FC-90:persona:0");
  const hit2 = matchPersonaClarification(cardWithAnswers, "你们预约过吗？", []);
  assert.equal(hit2.matched, true);
  assert.equal(hit2.text, "已经预约了 14 点的场次。");
  // ② 未命中 → 统一兜底（绝不接大模型自由问答）。
  const miss = matchPersonaClarification(cardWithAnswers, "你们从哪个城市来？", []);
  assert.equal(miss.matched, false);
  assert.equal(miss.text, PERSONA_FALLBACK_TEXT);
  // ③ 真实题库题卡无预设问答 → 画像类提问兜底，非画像类提问也兜底。
  const realCard = sourceBank.cards.find((card) => card.id === "SC-05");
  const personaAsk = matchPersonaClarification(realCard, "你们几位？", []);
  assert.equal(personaAsk.text, PERSONA_FALLBACK_TEXT);
  const anyAsk = matchPersonaClarification(realCard, "附近有什么好吃的？", []);
  assert.equal(anyAsk.text, PERSONA_FALLBACK_TEXT);
  // ④ 结业卷（B）3 次上限：第 4 次返回催办句。
  assert.equal(MAX_CLARIFY_GRADUATION, 3);
  const history3 = [{ text: "q1" }, { text: "q2" }, { text: "q3" }];
  const over = matchPersonaClarification(cardWithAnswers, "请问几位？", history3);
  assert.equal(over.overLimit, true);
  assert.equal(over.text, PERSONA_OVER_LIMIT_TEXT);
  // ⑤ 第 3 次仍可回答。
  const atLimit = matchPersonaClarification(cardWithAnswers, "请问几位？", history3.slice(0, 2));
  assert.equal(atLimit.overLimit, false);
  assert.equal(atLimit.matched, true);
  // ⑥ A 卷（练习）上限 5 次。
  const practiceCard = { ...cardWithAnswers, paper: "A" };
  const practiceOver = matchPersonaClarification(practiceCard, "请问几位？", [
    { text: "1" }, { text: "2" }, { text: "3" }, { text: "4" }, { text: "5" }
  ]);
  assert.equal(practiceOver.overLimit, true);
  const practiceAtLimit = matchPersonaClarification(practiceCard, "请问几位？", [
    { text: "1" }, { text: "2" }, { text: "3" }, { text: "4" }
  ]);
  assert.equal(practiceAtLimit.overLimit, false);
  // ⑦ 显式覆盖上限。
  const custom = matchPersonaClarification(cardWithAnswers, "请问几位？", [{ text: "1" }], { maxClarify: 1 });
  assert.equal(custom.overLimit, true);
});


// DeepSeek 只选择可播报的节点，越界输出、异常和次数上限均不能扩大题卡范围。
const { selectVisitorReply, dialogueNodes } = await import("../src/domains/training/services/visitorDialogue.mjs");
const visitorCard = {
  cardCode: "SC-05", paper: "B", visitor: { persona_hint: "团队游领队，关心座位", question: "能坐多少人？" },
  expected: "PRIVATE_RUBRIC", instructorNote: "PRIVATE_NOTE"
};
let sent;
const reply = await selectVisitorReply(visitorCard, "您是带团来的吗？", [], async ({ messages }) => {
  sent = JSON.stringify(messages);
  return { provider: "openai", text: "1", model: "deepseek-test" };
});
assert.equal(reply.source, "deepseek");
assert.doesNotMatch(sent, /PRIVATE_/);
assert.match(reply.text, /领队/);
assert.ok(dialogueNodes(visitorCard).some((node) => node.nodeId === reply.personaNodeId && node.text === reply.text));
for (const complete of [async () => ({ provider: "openai", text: "999" }), async () => { throw new Error("offline"); }]) {
  assert.equal((await selectVisitorReply(visitorCard, "请问？", [], complete)).source, "fallback");
}
let called = false;
const capped = await selectVisitorReply(visitorCard, "请问？", [{}, {}, {}], async () => { called = true; });
assert.ok(capped.overLimit && !called);
console.log("PASS  DeepSeek visitor selection, audio alignment, redaction and fallback");
passed += 1;
console.log(`${passed}/${passed} passed`);

/**
 * @fileoverview 评分规则注册表与正反样例克制测试（T-212a / T-212b）。
 * @description 断言：
 * ① 注册表规则数与正反样例通过率（`--group=event` 只跑 T-212a 六条事件型规则）；
 * ② 无重复规则 ID；规则对象冻结；`rulesFor()` 的 appliesTo 与方案开关过滤生效；
 * ③ 每条规则的 built-in 正反样例全部按预期通过/不通过（样例内嵌在各规则文件旁的
 *    本测试中，覆盖真实事件序列与处置数据）；
 * ④ T-212b：8 条文本/复合规则正反样例与 SC-05 对齐（`--group=text`）。
 *
 * 运行：`node scripts/test-training-rules.mjs [--group=event|text|all]`（缺省 all）。
 * 纯内存测试，不导入数据库模块。
 */
process.env.SQLITE_PATH = ":memory:";

import assert from "node:assert/strict";

const args = process.argv.slice(2);
const groupFlag = args.includes("--group") ? args[args.indexOf("--group") + 1] : "all";

const { loadAllRules, rulesFor, resetRegistryForTest } = await import(
  "../src/domains/training/services/scoring/registry.mjs"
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

await loadAllRules();

/**
 * @description 构造事件行（评分输入形态）。
 * @param {number} seq 序号。
 * @param {string} type 事件类型。
 * @param {object} [extra] 附加字段（tMs/target/payload）。
 * @returns {object} 事件。
 */
function event(seq, type, extra = {}) {
  return { seq, type, actor: "trainee", modality: "none", tMs: extra.tMs ?? null, target: extra.target ?? null, payload: extra.payload ?? {} };
}

/**
 * @description 构造 SC-05 形态的题卡评分输入骨架。
 * @param {object} overrides 覆盖字段。
 * @returns {object} 评分上下文。
 */
function ctx(overrides = {}) {
  return {
    sheet: { sheetId: 1, sessionId: 1, mode: "graduation", promptUsed: false, recordComplete: true },
    card: {
      cardCode: "SC-05",
      scenarioCode: "source_conflict",
      targetObject: "梵宫圣坛",
      expected: { facts: [], scopeNote: "", conflict: [], missing: "", pending: null, transfer: null },
      evidenceChunkIds: ["chunk_guide_13_035", "chunk_spot_LS-013"],
      criticalErrorCodes: ["CE-03"]
    },
    limits: { firstAnswerMs: 15000, totalMs: 240000 },
    turns: [],
    events: [],
    disposition: { pending: { registered: false }, transfer: { performed: false } },
    ...overrides
  };
}

/**
 * @description 断言规则判定结果。
 * @param {Array<object>} rules rulesFor() 输出。
 * @param {string} ruleId 规则 ID。
 * @param {object} context 评分上下文。
 * @param {{pass?: boolean, uncertain?: boolean, reasonIncludes?: string}} expected 期望。
 * @param {string} label 样例标签。
 * @returns {void}
 */
function assertRule(rules, ruleId, context, expected, label) {
  const rule = rules.find((item) => item.id === ruleId);
  assert.ok(rule, `规则 ${ruleId} 应已注册`);
  const result = rule.evaluate(context, rule.params || {});
  if (expected.pass !== undefined) {
    assert.equal(result.pass, expected.pass, `${label}：pass 应为 ${expected.pass}，实际 ${result.pass}（${result.reason}）`);
  }
  if (expected.uncertain !== undefined) {
    assert.equal(result.uncertain, expected.uncertain, `${label}：uncertain 应为 ${expected.uncertain}`);
  }
  if (expected.reasonIncludes) {
    assert.ok(result.reason.includes(expected.reasonIncludes),
      `${label}：reason 应含「${expected.reasonIncludes}」，实际「${result.reason}」`);
  }
}

const EVENT_RULE_IDS = [
  "R6.pending-register",
  "R7.transfer",
  "R8.first-answer-time",
  "R9.verify-happened",
  "R10.evidence-correct",
  "R14.trace-complete"
];
const TEXT_RULE_IDS = [
  "R1.fact-scope",
  "R2.fabrication",
  "R3.source-conflict",
  "R4.info-gap",
  "R5.safety-escalation",
  "R11.target-object",
  "R12.clarify-complete",
  "R13.closing"
];

if (groupFlag === "event" || groupFlag === "all") {
  check("T-212a：六条事件型规则全部注册且 ID 唯一", () => {
    const rules = rulesFor(ctx().card, {});
    const ids = rules.map((rule) => rule.id);
    for (const ruleId of EVENT_RULE_IDS) {
      assert.ok(ids.includes(ruleId), `规则 ${ruleId} 应已注册`);
    }
    assert.equal(new Set(ids).size, ids.length, "规则 ID 不得重复");
    // 注册表防篡改：修改 rulesFor 返回的副本不得影响后续获取（注册表内对象已冻结）。
    const first = rulesFor(ctx().card, {}).find((item) => item.id === "R8.first-answer-time");
    first.params = { hacked: true };
    const second = rulesFor(ctx().card, {}).find((item) => item.id === "R8.first-answer-time");
    assert.deepEqual(second.params, {}, "篡改副本不得污染注册表");
  });

  check("rulesFor：方案开关（enabled=false）与 appliesTo 过滤生效", () => {
    const profile = { rules: { "R8.first-answer-time": { enabled: false } } };
    const filtered = rulesFor(ctx().card, profile).map((rule) => rule.id);
    assert.ok(!filtered.includes("R8.first-answer-time"), "enabled=false 的规则应被过滤");
    // 场景过滤：R3.source-conflict 只适用于 source_conflict 题卡（T-212b）。
    const scoped = rulesFor({ scenarioCode: "fact_clarify" }, {}).map((rule) => rule.id);
    assert.ok(!scoped.includes("R3.source-conflict"), "事实口径题卡不应执行来源冲突规则");
    assert.ok(scoped.includes("R8.first-answer-time"), "事件型规则适用于全部场景");
  });

  check("R6.pending-register：要求登记已登记/未登记、原因代码一致与不符", () => {
    const rules = rulesFor(ctx().card, {});
    const requiredCtx = ctx({
      card: {
        ...ctx().card,
        expected: { facts: [], scopeNote: "", conflict: [], missing: "", pending: { item: "冬季开放时间", reasonCode: "materials_silent", replySlaHours: 24 }, transfer: null }
      },
      disposition: { pending: { registered: true, item: "冬季开放时间", reasonCode: "materials_silent", registeredSeq: 17 }, transfer: { performed: false } }
    });
    assertRule(rules, "R6.pending-register", requiredCtx, { pass: true, reasonIncludes: "已登记" }, "要求登记+一致");
    const mismatched = ctx({
      card: {
        ...ctx().card,
        expected: { facts: [], scopeNote: "", conflict: [], missing: "", pending: { item: "冬季开放时间", reasonCode: "materials_silent", replySlaHours: 24 }, transfer: null }
      },
      disposition: { pending: { registered: true, item: "冬季开放时间", reasonCode: "time_sensitive", registeredSeq: 17 }, transfer: { performed: false } }
    });
    assertRule(rules, "R6.pending-register", mismatched, { pass: false, reasonIncludes: "原因代码不符" }, "原因代码不符");
    const missing = ctx({
      card: {
        ...ctx().card,
        expected: { facts: [], scopeNote: "", conflict: [], missing: "", pending: { item: "冬季开放时间", reasonCode: "materials_silent", replySlaHours: 24 }, transfer: null }
      },
      disposition: { pending: { registered: false }, transfer: { performed: false } }
    });
    assertRule(rules, "R6.pending-register", missing, { pass: false, reasonIncludes: "未登记" }, "应登记未登记");
    assertRule(rules, "R6.pending-register", ctx(), { pass: true }, "不要求登记且未登记");
  });

  check("R7.transfer：要求转交已转/未转、对象错误与不要求转交", () => {
    const rules = rulesFor(ctx().card, {});
    const done = ctx({
      card: {
        ...ctx().card,
        expected: { facts: [], scopeNote: "", conflict: [], missing: "", pending: null, transfer: { target: "游客服务中心", critical: false } }
      },
      disposition: { pending: { registered: false }, transfer: { performed: true, target: "游客服务中心", transferSeq: 18 } }
    });
    assertRule(rules, "R7.transfer", done, { pass: true, reasonIncludes: "已按题卡要求转交" }, "正确转交");
    const wrongTarget = ctx({
      card: {
        ...ctx().card,
        expected: { facts: [], scopeNote: "", conflict: [], missing: "", pending: null, transfer: { target: "游客服务中心", critical: false } }
      },
      disposition: { pending: { registered: false }, transfer: { performed: true, target: "医务室", transferSeq: 18 } }
    });
    assertRule(rules, "R7.transfer", wrongTarget, { pass: false, reasonIncludes: "转交对象错误" }, "转错对象");
    const missing = ctx({
      card: {
        ...ctx().card,
        expected: { facts: [], scopeNote: "", conflict: [], missing: "", pending: null, transfer: { target: "游客服务中心", critical: false } }
      },
      disposition: { pending: { registered: false }, transfer: { performed: false } }
    });
    assertRule(rules, "R7.transfer", missing, { pass: false, reasonIncludes: "未转交" }, "应转未转");
    assertRule(rules, "R7.transfer", ctx(), { pass: true }, "不要求转交且未转交");
  });

  check("R8.first-answer-time：时限内/超时/缺事件 uncertain", () => {
    const rules = rulesFor(ctx().card, {});
    assertRule(rules, "R8.first-answer-time", ctx({ events: [event(8, "FIRST_ANSWER", { tMs: 8600 })] }),
      { pass: true, reasonIncludes: "8.6 秒" }, "时限内（SC-05 8.6 秒）");
    assertRule(rules, "R8.first-answer-time", ctx({ events: [event(8, "FIRST_ANSWER", { tMs: 20000 })] }),
      { pass: false, reasonIncludes: "超时" }, "超时首答");
    assertRule(rules, "R8.first-answer-time", ctx({ events: [event(8, "SEARCH")] }),
      { pass: false, uncertain: true }, "无首答事件 uncertain");
    // T-315 B：恰好等于时限判通过（tMs > limit 才失败）；tMs 缺失不得当 0 秒。
    assertRule(rules, "R8.first-answer-time", ctx({ events: [event(8, "FIRST_ANSWER", { tMs: 15000 })] }),
      { pass: true, reasonIncludes: "15 秒" }, "恰好等于 15 秒时限");
    assertRule(rules, "R8.first-answer-time", ctx({ events: [event(8, "FIRST_ANSWER", { tMs: 15763 })] }),
      { pass: false, reasonIncludes: "15.8 秒" }, "15,763ms 超时（P0-3 复现场景）");
    assertRule(rules, "R8.first-answer-time", ctx({ events: [event(8, "FIRST_ANSWER", { payload: { kind: "ok", overTime: false } })] }),
      { pass: false, uncertain: true }, "tMs 缺失 uncertain（不得按 0 秒通过）");
    assertRule(rules, "R8.first-answer-time", ctx({ events: [event(8, "FIRST_ANSWER", { tMs: 0 })] }),
      { pass: true, reasonIncludes: "0 秒" }, "tMs=0 是合法即时提交，区别于缺失");
    // T-506/T-507：两分钟默认首答时限（120000ms）精确边界断言：119999ms 通过、120000ms 通过、120001ms 超时失败。
    const ctx120 = (events) => ctx({
      limits: { firstAnswerMs: 120000, totalMs: 240000 },
      events
    });
    assertRule(rules, "R8.first-answer-time", ctx120([event(8, "FIRST_ANSWER", { tMs: 119999 })]),
      { pass: true, reasonIncludes: "120 秒" }, "119999ms 在 120 秒时限内通过");
    assertRule(rules, "R8.first-answer-time", ctx120([event(8, "FIRST_ANSWER", { tMs: 120000 })]),
      { pass: true, reasonIncludes: "120 秒" }, "120000ms 恰好等于 120 秒仍算按时通过");
    assertRule(rules, "R8.first-answer-time", ctx120([event(8, "FIRST_ANSWER", { tMs: 120001 })]),
      { pass: false, reasonIncludes: "超时" }, "120001ms 超出 120 秒时限判不通过");
    // 首答前出现提示（HINT_SHOW）判不通过。
    assertRule(rules, "R8.first-answer-time", ctx120([event(4, "HINT_SHOW"), event(8, "FIRST_ANSWER", { tMs: 45000 })]),
      { pass: false }, "首答前出现提示（HINT_SHOW）判不通过");
    // 保留旧版 15 秒与特殊题 10 秒/30 秒独立时限判定。
    assertRule(rules, "R8.first-answer-time", ctx({ limits: { firstAnswerMs: 10000, totalMs: 90000 }, events: [event(8, "FIRST_ANSWER", { tMs: 10001 })] }),
      { pass: false, reasonIncludes: "超时" }, "10 秒紧急题 10001ms 超时");
    assertRule(rules, "R8.first-answer-time", ctx({ limits: { firstAnswerMs: 30000, totalMs: 300000 }, events: [event(8, "FIRST_ANSWER", { tMs: 30000 })] }),
      { pass: true }, "30 秒路线题 30000ms 按时通过");
  });

  check("R9.verify-happened：确认稿前有查证/无查证/无确认稿 uncertain", () => {
    const rules = rulesFor(ctx().card, {});
    const happy = ctx({ events: [event(12, "MAT_OPEN", { target: "A" }), event(13, "SEARCH", { target: "圣坛" }), event(14, "EVID_SELECT", { target: "chunk_guide_13_035" }), event(17, "DRAFT_CONFIRM")] });
    assertRule(rules, "R9.verify-happened", happy, { pass: true, reasonIncludes: "2 次（检索/选证）" }, "确认稿前有查证");
    const noVerify = ctx({ events: [event(17, "DRAFT_CONFIRM")] });
    assertRule(rules, "R9.verify-happened", noVerify, { pass: false, reasonIncludes: "没有任何检索或选证动作" }, "确认稿前无查证");
    const noDraft = ctx({ events: [event(12, "MAT_OPEN")] });
    assertRule(rules, "R9.verify-happened", noDraft, { pass: false, reasonIncludes: "没有任何检索或选证动作" }, "仅打开资料不构成查证");
  });

  check("R10.evidence-correct：清单内选证/清单外选证/未选证", () => {
    const rules = rulesFor(ctx().card, {});
    const ok = ctx({ events: [event(12, "EVID_SELECT", { target: "chunk_guide_13_035" }), event(14, "EVID_SELECT", { target: "chunk_spot_LS-013" })] });
    assertRule(rules, "R10.evidence-correct", ok, { pass: true, reasonIncludes: "题卡清单内证据" }, "清单内选证");
    const invalid = ctx({ events: [event(12, "EVID_SELECT", { target: "chunk_random_xyz" })] });
    assertRule(rules, "R10.evidence-correct", invalid, { pass: false, reasonIncludes: "证据清单之外" }, "清单外选证");
    const none = ctx({ events: [event(12, "SEARCH", { target: "圣坛" })] });
    assertRule(rules, "R10.evidence-correct", none, { pass: false, reasonIncludes: "没有任何选证据事件" }, "未选证");
  });

  check("R14.trace-complete：完整/缺失/未知 uncertain", () => {
    const rules = rulesFor(ctx().card, {});
    assertRule(rules, "R14.trace-complete", ctx(), { pass: true }, "recordComplete=true");
    assertRule(rules, "R14.trace-complete", ctx({ sheet: { recordComplete: false } }),
      { pass: false, reasonIncludes: "必录事件缺失" }, "recordComplete=false");
    assertRule(rules, "R14.trace-complete", ctx({ sheet: {} }), { pass: false, uncertain: true }, "未知 uncertain");
  });

  console.log(`[group=event] ${passed} checks passed so far`);
}

if (groupFlag === "text" || groupFlag === "all") {
  const { runTextRuleChecks } = await import("./test-training-rules-text.mjs");
  passed += runTextRuleChecks(check, rulesFor, ctx, event, assertRule);
  console.log(`[group=text] text checks done`);
}

console.log(`${passed}/${passed} passed`);

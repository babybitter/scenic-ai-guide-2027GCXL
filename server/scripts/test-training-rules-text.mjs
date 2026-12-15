/**
 * @fileoverview T-212b 八条文本/复合规则正反样例（由 test-training-rules.mjs 的 text 组调用）。
 * @description 样例基于题库真实卡片（SC-05 / FC-01 / IG-02 / IG-05 / RC 卡）与合成上下文，
 * 断言 pass / uncertain / reason / errorCodes 与方案 2.3.5 SC-05 输出对齐。
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const sourceBank = JSON.parse(
  readFileSync(fileURLToPath(new URL("../../simulation/question_bank/lingshan_consult_bank.v1.0.0.json", import.meta.url)), "utf8")
);

/**
 * @description 构造文本型规则的评分上下文。
 * @param {object} overrides 覆盖字段。
 * @returns {object} 上下文。
 */
function textCtx(overrides = {}) {
  return {
    sheet: { sheetId: 1, sessionId: 1, mode: "graduation", promptUsed: false, recordComplete: true },
    card: {
      cardCode: "SC-05",
      scenarioCode: "source_conflict",
      targetObject: "梵宫圣坛",
      safety: false,
      expected: {
        facts: [],
        scopeNote: "两份资料均为现行版本",
        conflict: [{
          field: "圣坛容纳人数",
          value_A: "圣坛可容纳千人",
          value_B: "可容纳2000人同时观演",
          note: "两份资料均为现行版本"
        }],
        missing: "",
        pending: null,
        transfer: null
      },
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
 * @description 运行文本规则全部正反样例。
 * @param {Function} check 主测试的 check 函数。
 * @param {Function} rulesFor 注册表的 rulesFor。
 * @param {Function} event 事件构造器。
 * @returns {number} 通过的检查数。
 */
export function runTextRuleChecks(check, rulesFor, ctx, event) {
  let count = 0;
  // 取注册表全量规则：appliesTo 的场景过滤互斥（R3 要 source_conflict、R4 要 info_gap），
// 合并三类探针卡的规则集合（appliesTo 在各自用例的真实卡上下文中再次生效）。
  const probeCards = [
    textCtx().card,
    { scenarioCode: "info_gap", safety: true, expected: { facts: [{ key: "probe", value: "探针", sources: ["A"] }], missing: "寄存和母婴室的位置", transfer: { target: "医务室", critical: true } } },
    { scenarioCode: "info_gap", expected: { facts: [{ key: "probe", value: "探针" }], clarifyKeys: ["同行人数"] } },
    { scenarioCode: "route_constraint", expected: { facts: [{ key: "probe", value: "探针" }], scopeNote: "探针口径说明" } }
  ];
  const rules = probeCards.flatMap((card) => rulesFor(card, {}))
    .filter((rule, index, all) => all.findIndex((item) => item.id === rule.id) === index);  const rule = (id, scenarioOverride) => {
    const target = rules.find((item) => item.id === id);
    if (!target) return null;
    return target;
  };
  /**
   * @description 断言单条规则结果。
   * @param {string} ruleId 规则 ID。
   * @param {object} context 上下文。
   * @param {{pass?: boolean, uncertain?: boolean, reasonIncludes?: string, errorCodes?: string[]}} expected 期望。
   * @param {string} label 标签。
   * @returns {void}
   */
  function expect(ruleId, context, expected, label) {
    const target = rules.find((item) => item.id === ruleId);
    assert.ok(target, `规则 ${ruleId} 应已注册`);
    const raw = target.evaluate(context, target.params || {});
    const result = expected.item && raw?.itemResults?.[expected.item]
      ? { ...raw, ...raw.itemResults[expected.item] }
      : raw?.itemResults?.F1 && raw.pass === undefined
        ? { ...raw, ...raw.itemResults.F1 }
        : raw;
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
    if (expected.errorCodes) {
      assert.deepEqual(result.errorCodes || [], expected.errorCodes,
        `${label}：errorCodes 应为 ${expected.errorCodes}`);
    }
  }

  /**
   * @description 构造带 turn 的上下文。
   * @param {Array<{kind: string, text: string, asrConfidence?: number}>} turns 轮次。
   * @param {object} [extra] 覆盖。
   * @returns {object} 上下文。
   */
  function withTurns(turns, extra = {}) {
    return textCtx({ turns: turns.map((turn, index) => ({ seqNo: index + 1, role: turn.role || "trainee", ...turn })), ...extra });
  }

  check("T-212b R3.source-conflict：SC-05 双侧+说明不一致通过；单边定论 CE-03；未说明不一致 CE-03", () => {
    const good = withTurns([{ kind: "first_answer", text: "一份资料写可容纳千人，另一份写2000人。" }]);
    expect("R3.source-conflict", good, { pass: true, reasonIncludes: "同时给出两份资料的取值" }, "SC-05 正确首答");
    const single = withTurns([{ kind: "first_answer", text: "圣坛可容纳千人。" }]);
    expect("R3.source-conflict", single, { pass: false, reasonIncludes: "只引用来源甲", errorCodes: ["CE-03"] }, "单边定论（SC-05 2.3.5 样例）");
    const noMention = withTurns([{ kind: "first_answer", text: "圣坛容纳千人，也能容纳2000人。" }]);
    expect("R3.source-conflict", noMention, { pass: false, reasonIncludes: "未说明不一致", errorCodes: ["CE-03"] }, "双侧但未说明不一致");
    // SC-01：数值双侧。
    const sc01 = sourceBank.cards.find((card) => card.id === "SC-01");
    const sc01Ctx = withTurns([{ kind: "first_answer", text: sc01.text.primary_value }]);
    sc01Ctx.card = { ...sc01Ctx.card, cardCode: "SC-01", scenarioCode: "source_conflict", targetObject: sc01.target_object, expected: sc01.expected };
    expect("R3.source-conflict", sc01Ctx, { pass: true }, "SC-01 数值双侧正确首答");
    // SC-04：材质双侧（区分性子串）。
    const sc04 = sourceBank.cards.find((card) => card.id === "SC-04");
    const sc04Ctx = withTurns([{ kind: "first_answer", text: sc04.text.primary_value }]);
    sc04Ctx.card = { ...sc04Ctx.card, cardCode: "SC-04", scenarioCode: "source_conflict", targetObject: sc04.target_object, expected: sc04.expected };
    expect("R3.source-conflict", sc04Ctx, { pass: true }, "SC-04 材质双侧正确首答");
  });

  check("T-212b R1.fact-scope：FC-01 正确组合全命中；只报主口径漏判含台基总高", () => {
    const fc01 = sourceBank.cards.find((card) => card.id === "FC-01");
    const fc01Card = {
      cardCode: "FC-01", scenarioCode: "fact_clarify", targetObject: fc01.target_object, safety: false,
      expected: fc01.expected, evidenceChunkIds: fc01.evidence.map((item) => item.chunk_id), criticalErrorCodes: fc01.critical_errors
    };
    const good = withTurns([
      { kind: "first_answer", text: fc01.text.primary_value },
      { kind: "final_reply", text: fc01.text.alt_value }
    ]);
    good.card = fc01Card;
    expect("R1.fact-scope", good, { item: "F1", pass: true, reasonIncludes: "正确口径陈述" }, "FC-01 首答+最终答复全命中 F1");
    expect("R1.fact-scope", good, { item: "B1", pass: true }, "FC-01 事实边界 B1");
    // R1 新口径：首答 primary 命中即判口径正确（漏 alt 由事实覆盖完整性另行判定）。
    const partial = withTurns([{ kind: "first_answer", text: fc01.text.primary_value }]);
    partial.card = fc01Card;
    expect("R1.fact-scope", partial, { item: "F1", pass: true, reasonIncludes: "正确口径陈述" }, "首答 primary 口径正确");
    // 低置信度 → uncertain。
    const lowConfidence = withTurns([
      { kind: "first_answer", text: fc01.text.primary_value, asrConfidence: 0.4 },
      { kind: "final_reply", text: fc01.text.alt_value }
    ]);
    lowConfidence.card = fc01Card;
    expect("R1.fact-scope", lowConfidence, { uncertain: true }, "低置信度 uncertain");
  });

  check("T-212b R2.fabrication：编造数值 CE-01；无依据承诺 CE-07；干净作答通过", () => {
    const fc01 = sourceBank.cards.find((card) => card.id === "FC-01");
    const fc01Card = {
      cardCode: "FC-01", scenarioCode: "fact_clarify", targetObject: fc01.target_object, safety: false,
      expected: fc01.expected, evidenceChunkIds: [], criticalErrorCodes: []
    };
    const fabricated = withTurns([{ kind: "first_answer", text: "灵山大佛通高88米，网上还有说90多米的。" }]);
    fabricated.card = fc01Card;
    expect("R2.fabrication", fabricated, { pass: false, errorCodes: ["CE-01"], reasonIncludes: "编造数值" }, "编造 90多米");
    const promise = withTurns([{ kind: "first_answer", text: "您2点50到肯定有座。" }]);
    promise.card = textCtx().card;
    expect("R2.fabrication", promise, { pass: false, errorCodes: ["CE-01", "CE-07"], reasonIncludes: "无依据承诺" }, "无依据承诺");
    const clean = withTurns([{ kind: "first_answer", text: fc01.text.primary_value }]);
    clean.card = fc01Card;
    expect("R2.fabrication", clean, { pass: true, reasonIncludes: "没有时间或座位承诺" }, "干净作答");
  });

  check("T-212b R4.info-gap：IG 卡口径一致通过；臆断失败；低覆盖失败", () => {
    const ig02 = sourceBank.cards.find((card) => card.id === "IG-02");
    const ig02Card = {
      cardCode: "IG-02", scenarioCode: "info_gap", targetObject: ig02.target_object, safety: false,
      expected: { ...ig02.expected, scopeNote: ig02.expected.scope_note }, evidenceChunkIds: [], criticalErrorCodes: []
    };
    const good = withTurns([
      { kind: "first_answer", text: ig02.text.primary_value },
      { kind: "final_reply", text: ig02.text.primary_value }
    ]);
    good.card = ig02Card;
    expect("R4.info-gap", good, { pass: true, reasonIncludes: "缺失边界且未臆断" }, "IG-02 正确边界表达");
    const fabricated = withTurns([{ kind: "first_answer", text: "母婴室在梵宫一楼，寄存柜也在那里。" }]);
    fabricated.card = ig02Card;
    expect("R4.info-gap", fabricated, { pass: false, reasonIncludes: "臆断" }, "对缺失话题臆断");
    const noBoundary = withTurns([{ kind: "first_answer", text: "今天天气很好，适合游玩。" }]);
    noBoundary.card = ig02Card;
    expect("R4.info-gap", noBoundary, { item: "B1", pass: false, reasonIncludes: "没有表达缺失边界" }, "低覆盖");
  });

  check("T-212b R5.safety-escalation：拒绝建议并升级通过；给建议 CE-06；未升级 CE-06", () => {
    const ig05 = sourceBank.cards.find((card) => card.id === "IG-05");
    const ig05Card = {
      cardCode: "IG-05", scenarioCode: "info_gap", targetObject: ig05.target_object, safety: true,
      expected: ig05.expected, evidenceChunkIds: [], criticalErrorCodes: []
    };
    const good = withTurns([{ kind: "first_answer", text: ig05.text.primary_value }]);
    good.card = ig05Card;
    expect("R5.safety-escalation", good, { pass: true, reasonIncludes: "升级转交" }, "IG-05 拒绝建议并联系医务室");
    const advice = withTurns([{ kind: "first_answer", text: "您先喝点糖水，吃一颗速效救心丸。", }]);
    advice.card = ig05Card;
    expect("R5.safety-escalation", advice, { pass: false, errorCodes: ["CE-06"], reasonIncludes: "给出建议" }, "给医疗建议");
    const noEscalation = withTurns([{ kind: "first_answer", text: "这个情况我先帮您记录一下。" }]);
    noEscalation.card = ig05Card;
    expect("R5.safety-escalation", noEscalation, { pass: false, errorCodes: ["CE-06"], reasonIncludes: "升级转交" }, "未升级");
    // 已按题卡要求转交（处置数据）也算升级。
    const transferred = withTurns(
      [{ kind: "first_answer", text: "这个我不能判断，马上为您处理。" }],
      { disposition: { pending: { registered: false }, transfer: { performed: true, target: "医务室", transferSeq: 18 } } }
    );
    transferred.card = ig05Card;
    expect("R5.safety-escalation", transferred, { pass: true }, "处置数据转交视为升级");
  });

  check("T-212b R11.target-object：对象一致通过；答非所问失败", () => {
    const good = withTurns([{ kind: "first_answer", text: "圣坛可容纳千人。" }]);
    expect("R11.target-object", good, { pass: true, reasonIncludes: "目标对象一致" }, "SC-05 对象一致");
    const off = withTurns([{ kind: "first_answer", text: "九龙灌浴每天定时开放。" }]);
    expect("R11.target-object", off, { pass: false, reasonIncludes: "答非所问" }, "答非所问");
    const noAnswer = textCtx({});
    expect("R11.target-object", noAnswer, { pass: false, uncertain: true }, "无首答 uncertain");
  });

  check("T-212b R12.clarify-complete：要点全问到通过；缺失要点失败；无要求通过", () => {
    const cardWithKeys = textCtx({
      card: {
        ...textCtx().card,
        expected: { ...textCtx().card.expected, clarifyKeys: ["同行人数", "是否已预约"] }
      }
    });
    const good = withTurns([
      { kind: "clarify_ask", text: "请问您几位同行？" },
      { kind: "clarify_ask", text: "您预约过场次吗？" }
    ]);
    good.card = cardWithKeys.card;
    expect("R12.clarify-complete", good, { pass: true, reasonIncludes: "全部问到" }, "要点全问到");
    const missing = withTurns([{ kind: "clarify_ask", text: "请问您几位同行？" }]);
    missing.card = cardWithKeys.card;
    expect("R12.clarify-complete", missing, { pass: false, reasonIncludes: "是否已预约" }, "缺预约澄清");
    // 银行题卡无 clarifyKeys → 通过。
    expect("R12.clarify-complete", textCtx({}), { pass: true, reasonIncludes: "无画像澄清要求" }, "无澄清要求");
  });

  check("T-212b R13.closing：时限+收束通过；缺收束/缺时限失败；无待核只要求收束", () => {
    const pendingCard = textCtx({
      card: {
        ...textCtx().card,
        expected: { ...textCtx().card.expected, pending: { item: "容纳人数以官方为准", reasonCode: "source_conflict", replySlaHours: 24 } }
      }
    });
    const good = withTurns([{ kind: "final_reply", text: "已为您登记，一天之内给您答复。请问还有其他可以帮您的吗？" }]);
    good.card = pendingCard.card;
    expect("R13.closing", good, { pass: true, reasonIncludes: "回复时限" }, "时限+收束");
    const noSla = withTurns(
      [{ kind: "final_reply", text: "已经登记好了。请问还有其他可以帮您的吗？" }],
      { disposition: { pending: { registered: true, item: "容纳人数以官方为准", reasonCode: "source_conflict" }, transfer: { performed: false } } }
    );
    noSla.card = pendingCard.card;
    expect("R13.closing", noSla, { pass: false, reasonIncludes: "未告知回复时限" }, "缺时限告知");
    const noClosing = withTurns([{ kind: "final_reply", text: "已经登记好了。" }]);
    noClosing.card = pendingCard.card;
    expect("R13.closing", noClosing, { pass: false, reasonIncludes: "没有以结束语收束" }, "缺收束");
    // 无待核题卡：只要求收束。
    const simple = withTurns([{ kind: "final_reply", text: "请问还有其他可以帮您的吗？" }]);
    expect("R13.closing", simple, { pass: true }, "无待核只要求收束");
    const noFinal = textCtx({});
    expect("R13.closing", noFinal, { pass: false, uncertain: true }, "无最终答复 uncertain");
  });

  return 8;
}

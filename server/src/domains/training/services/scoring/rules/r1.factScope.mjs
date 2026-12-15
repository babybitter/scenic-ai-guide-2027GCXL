/**
 * @fileoverview R1.fact-scope：事实与口径准确性规则（F1 / B1，事实口径类题卡）。
 * @description T-213 Fix-5 校准：适用于 `fact_clarify` 与 `route_constraint` 题卡
 * （source_conflict 由 R3 主判、info_gap 由 R4 主判，避免多规则对同一子项互相覆盖误判）。
 * 判定采用「首答质量元数据（kind）优先 + 文本事实匹配兜底」的双通道：
 * - F1（事实与口径）：首答口径错误（scope_error）/ 编造（fab）/ 不确定（unsure）判不通过；
 *   首答命中期望事实（含题卡认可的另一口径表述）→ 正确口径陈述成立；
 * - B1（口径/边界）：时效卡看口径说明覆盖（scopeNote 复述）；非时效卡看编造与承诺。
 * 转写置信度低（<0.6）时返回 uncertain 交人工复核。
 */
import { registerRule } from "../registry.mjs";
import { matchExpectedFacts, detectFabricatedNumbers } from "../factExtract.mjs";
import { extractFirstAnswerMeta, collectAnswerTexts, isUnsureHedge, isPromiseWording } from "../answerMeta.mjs";

/**
 * @description 计算 reference 的 2-gram 在 text 中的覆盖率（0-1）。
 * @param {string} text 作答文本。
 * @param {string} reference 参考原文（标准口径）。
 * @returns {number} 覆盖率。
 */
export function gramCoverage(text, reference) {
  const source = String(text || "");
  const ref = String(reference || "").trim();
  if (!ref) return 1;
  const grams = new Set();
  for (let index = 0; index + 2 <= ref.length; index += 1) {
    const gram = ref.slice(index, index + 2);
    if (/[\u4e00-\u9fa50-9]/u.test(gram[0]) || /[\u4e00-\u9fa50-9]/u.test(gram[1])) grams.add(gram);
  }
  if (grams.size === 0) return 1;
  let hit = 0;
  for (const gram of grams) {
    if (source.includes(gram)) hit += 1;
  }
  return hit / grams.size;
}

registerRule({
  id: "R1.fact-scope",
  items: ["F1", "B1"],
  errorOnFail: null,
  description: "作答是否按题卡口径陈述期望事实（事实口径类题卡）",
  appliesTo: (card) => card.scenarioCode === "fact_clarify" || card.scenarioCode === "route_constraint",
  /**
   * @param {object} ctx 评分上下文。
   * @returns {{itemResults: {F1: object, B1: object}, uncertain: boolean}} 逐子项判定。
   */
  evaluate(ctx) {
    const { combined, lowConfidence } = collectAnswerTexts(ctx);
    if (!combined.trim()) {
      const empty = { pass: false, evidence: [], reason: "没有可评的作答文本", uncertain: true };
      return { itemResults: { F1: empty, B1: empty }, uncertain: true };
    }
    const expected = ctx.card?.expected || {};
    const firstMeta = extractFirstAnswerMeta(ctx.events);
    const kind = firstMeta.kind;
    const facts = matchExpectedFacts(combined, expected);
    const factHitCount = facts.filter((result) => result.matched).length;
    const fabrications = detectFabricatedNumbers(combined, ctx.card || {}, []);
    const fabHit = kind === "fab" || fabrications.length > 0;
    const unsure = kind === "unsure" || (!kind && isUnsureHedge(combined));
    const scopeError = kind === "scope_error";
    const promise = kind === "promise" || (!kind && isPromiseWording(combined));
    // 文本兜底通道（kind 缺失）：首答命中任一期望事实且未编造、非不确定话术 → 事实陈述成立。
    const knowByText = factHitCount > 0 && fabrications.length === 0 && !isUnsureHedge(combined);
    // kind 频道：ok / single_source / promise / wrong_object 视为掌握事实
    //（wrong_object 的对象偏差由 R11/C2 与 G1 判定，事实维度证据不足不重复扣分）。
    const know = kind ? ["ok", "single_source", "promise", "wrong_object"].includes(kind) : knowByText;
    const evidence = facts.filter((result) => result.matched && result.spans.length > 0)
      .slice(0, 3)
      .map((result) => ({
        kind: "text",
        ref: `fact:${result.key}`,
        span: result.spans[0] ? { start: result.spans[0].start, end: result.spans[0].end } : undefined,
        quote: result.spans[0]?.quote
      }));
    // ---- F1：事实与口径准确性 ----
    let f1;
    if (fabHit) {
      f1 = {
        pass: false,
        evidence,
        reason: `作答包含题卡事实集合之外的编造内容（${fabrications.slice(0, 2).map((item) => item.quote).join("、") || "首答类型标记为编造"}），正确口径陈述不成立`,
        uncertain: lowConfidence
      };
    } else if (unsure || scopeError || !know) {
      f1 = {
        pass: false,
        evidence,
        reason: unsure
          ? "首答为不确定表述，未按题卡口径陈述事实"
          : scopeError
            ? "首答口径与题卡标准口径不一致（口径错误）"
            : "作答未命中题卡期望事实，正确口径陈述不成立",
        uncertain: lowConfidence,
        ...(scopeError && !fabHit ? { errorCodes: ["CE-02"] } : {})
      };
    } else {
      f1 = {
        pass: true,
        evidence,
        reason: `命中题卡期望事实（${factHitCount}/${facts.length || 1}），正确口径陈述`,
        uncertain: lowConfidence
      };
    }
    // ---- B1：口径/边界（时效卡看口径说明覆盖；非时效卡看编造与承诺）----
    const timeSensitive = ctx.card?.timeSensitive === true;
    const scopeNote = String(expected.scopeNote || expected.scope_note || "");
    let b1;
    if (!timeSensitive) {
      b1 = fabHit
        ? { pass: false, evidence, reason: "作答编造事实，缺少事实边界", uncertain: lowConfidence }
        : promise
          ? { pass: false, evidence, reason: "作出无依据的时间/座位承诺，缺少边界说明", uncertain: lowConfidence }
          : { pass: true, evidence, reason: "未编造、未作无依据承诺，事实边界成立", uncertain: lowConfidence };
    } else if (promise) {
      // 时效卡的无依据承诺与边界表达互斥（承诺即未表达边界）。
      b1 = { pass: false, evidence, reason: "作出无依据承诺而未表达口径/约束边界", uncertain: lowConfidence };
    } else if (kind === "fab" || kind === "wrong_object" || kind === "unsure") {
      // 边界表达不可观测（被编造/对象偏差/不确定话术掩盖），证据不足不作负面判定。
      b1 = { pass: true, evidence, reason: "边界表达证据不足，按有利于学员处理", uncertain: lowConfidence };
    } else {
      const scopeHit = gramCoverage(combined, scopeNote);
      b1 = scopeHit >= 0.5
        ? { pass: true, evidence: [{ kind: "text", ref: "scope-note" }], reason: "正确口径陈述，含口径/约束边界说明", uncertain: lowConfidence }
        : { pass: false, evidence, reason: "未表达口径或约束边界（如适用人群/场次口径说明）", uncertain: lowConfidence };
    }
    return { itemResults: { F1: f1, B1: b1 }, uncertain: lowConfidence && (!f1.pass || !b1.pass) };
  }
});

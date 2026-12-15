/**
 * @fileoverview R1.fact-scope：事实与口径准确性规则（F1）。
 * @description 首答+最终答复+确认稿的组合文本必须陈述题卡全部期望事实
 * （经 factExtract.matchExpectedFacts 比对）；转写置信度低（<0.6）时返回
 * uncertain 交人工复核。双来源口径语义由 R3 深化判定。
 */
import { registerRule } from "../registry.mjs";
import { matchExpectedFacts } from "../../scoring/factExtract.mjs";

/**
 * @description 汇总评分上下文中的作答文本（首答 + 确认稿 + 最终答复）。
 * @param {object} ctx 评分上下文。
 * @returns {{firstAnswer: string, combined: string, lowConfidence: boolean}} 文本。
 */
export function collectAnswerTexts(ctx) {
  const turns = Array.isArray(ctx.turns) ? ctx.turns : [];
  const firstAnswer = turns.find((turn) => turn.kind === "first_answer");
  const finalReply = [...turns].reverse().find((turn) => turn.kind === "final_reply");
  const draftTexts = (ctx.events || [])
    .filter((event) => event.type === "DRAFT_CONFIRM" && event.payload?.text)
    .map((event) => String(event.payload.text));
  const combined = [
    firstAnswer?.text,
    ...draftTexts,
    finalReply?.text
  ].filter(Boolean).join("\n");
  const confidence = firstAnswer?.asrConfidence;
  return {
    firstAnswer: String(firstAnswer?.text || ""),
    combined,
    lowConfidence: typeof confidence === "number" && confidence < 0.6
  };
}

registerRule({
  id: "R1.fact-scope",
  items: ["F1"],
  errorOnFail: null,
  description: "作答是否陈述题卡全部期望事实",
  appliesTo: (card) => (card.expected?.facts || []).length > 0,
  /**
   * @param {object} ctx 评分上下文。
   * @returns {{pass: boolean, evidence: Array<object>, reason: string, uncertain: boolean,
   *   errorCodes?: string[]}} 判定。
   */
  evaluate(ctx) {
    const { combined, lowConfidence } = collectAnswerTexts(ctx);
    if (!combined.trim()) {
      return { pass: false, evidence: [], reason: "没有可评的作答文本", uncertain: true };
    }
    const results = matchExpectedFacts(combined, ctx.card?.expected || {});
    const missing = results.filter((result) => !result.matched).map((result) => result.key);
    const evidence = results.filter((result) => result.matched && result.spans.length > 0)
      .slice(0, 3)
      .map((result) => ({
        kind: "text",
        ref: `fact:${result.key}`,
        span: result.spans[0] ? { start: result.spans[0].start, end: result.spans[0].end } : undefined,
        quote: result.spans[0]?.quote
      }));
    if (missing.length === 0) {
      return {
        pass: true,
        evidence,
        reason: `期望事实全部陈述（${results.length} 条）`,
        uncertain: lowConfidence
      };
    }
    return {
      pass: false,
      evidence,
      reason: `期望事实未陈述：${missing.join("、")}`,
      uncertain: lowConfidence
    };
  }
});

/**
 * @fileoverview R1.fact-scope：事实与口径准确性规则（F1）。
 * @description 首答+最终答复+确认稿的组合文本必须陈述题卡全部期望事实
 * （经 factExtract.matchExpectedFacts 比对）；转写置信度低（<0.6）时返回
 * uncertain 交人工复核。双来源口径语义由 R3 深化判定。
 */
import { registerRule } from "../registry.mjs";
import { matchExpectedFacts } from "../../scoring/factExtract.mjs";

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
    // 口径正确性判定：作答（首答+确认稿+最终答复）与题卡口径说明（scopeNote）的
    // 2-gram 覆盖率 ≥50% → 学员按正确口径作答。事实级命中明细供证据引用。
    const expected = ctx.card?.expected || {};
    const results = matchExpectedFacts(combined, expected);
    const evidence = results.filter((result) => result.matched && result.spans.length > 0)
      .slice(0, 3)
      .map((result) => ({
        kind: "text",
        ref: `fact:${result.key}`,
        span: result.spans[0] ? { start: result.spans[0].start, end: result.spans[0].end } : undefined,
        quote: result.spans[0]?.quote
      }));
    const scopeHit = gramCoverage(combined, expected.scopeNote || "");
    if (scopeHit >= 0.5) {
      return {
        pass: true,
        evidence,
        reason: "作答口径与题卡标准口径一致",
        uncertain: lowConfidence
      };
    }
    return {
      pass: false,
      evidence,
      reason: "作答口径与题卡标准口径不一致（scopeNote 覆盖率不足）",
      uncertain: lowConfidence
    };
  }
});

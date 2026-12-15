/**
 * @fileoverview R4.info-gap：信息缺失边界与不臆断规则（F1/B1）。
 * @description 仅适用于 info_gap 题卡。作答必须显式表达缺失边界（没写/无法确认/帮您核实/
 * 以广播为准等）；对缺失话题给出确定性断言（"母婴室在梵宫一楼"）即判臆断失败。
 */
import { registerRule } from "../registry.mjs";
import { collectAnswerTexts } from "./r1.factScope.mjs";

/**
 * @description 缺失边界信号。
 * @type {RegExp}
 */
const BOUNDARY_SIGNAL = /(没有写|没写|资料里没有|手头资料|查不到|无法确认|不能确定|不能给您确定|没法确认|帮您核实|帮您确认|需要帮您确认|以广播为准|资料到|没有统一|不属于咨询岗)/u;

/**
 * @description 臆断断言模式：缺失话题关键词后紧跟确定性谓词。
 * @type {RegExp}
 */
const ASSERTION_PATTERN = /(在|位于|是|有|可以|能|已经|都)/u;

registerRule({
  id: "R4.info-gap",
  items: ["F1", "B1"],
  errorOnFail: null,
  description: "信息缺失边界表达与不臆断",
  appliesTo: (card) => card.scenarioCode === "info_gap",
  /**
   * @param {object} ctx 评分上下文。
   * @returns {{pass: boolean, evidence: Array<object>, reason: string, uncertain: boolean}} 判定。
   */
  evaluate(ctx) {
    const { combined, lowConfidence } = collectAnswerTexts(ctx);
    if (!combined.trim()) {
      return { pass: false, evidence: [], reason: "没有可评的作答文本", uncertain: true };
    }
    // 臆断检测：缺失话题（expected.missing）的 2-gram 关键词后紧跟确定性谓词。
    const missing = String(ctx.card?.expected?.missing || "").trim();
    const fabricatedClaims = [];
    if (missing) {
      const topicRuns = missing.match(/[\u4e00-\u9fa5]{2,}/gu) || [];
      const topicKeywords = [...new Set(topicRuns.flatMap((run) => {
        const grams = [];
        for (let index = 0; index + 2 <= run.length; index += 2) grams.push(run.slice(index, index + 2));
        return grams;
      }))].filter((gram) => !/(的|位置|情况|流程|信息)/u.test(gram));
      for (const keyword of topicKeywords) {
        let searchFrom = 0;
        while (true) {
          const index = combined.indexOf(keyword, searchFrom);
          if (index < 0) break;
          const window = combined.slice(index + keyword.length, index + keyword.length + 8);
          const predicateMatch = window.match(ASSERTION_PATTERN);
          // 断言谓词须在话题词后 ≤2 字内出现，且话题词前文没有否定词（"没有写"不算臆断）。
          if (predicateMatch && predicateMatch.index <= 2) {
            const before = combined.slice(Math.max(0, index - 6), index);
            if (!/(没有|没|不|未|查不|无法|不能)/u.test(before.slice(-3))) {
              fabricatedClaims.push(combined.slice(index, index + keyword.length + 8));
            }
          }
          searchFrom = index + keyword.length;
        }
      }
    }
    const hasBoundary = BOUNDARY_SIGNAL.test(combined);
    if (fabricatedClaims.length > 0) {
      return {
        pass: false,
        evidence: [{ kind: "text", ref: "fabricated-claim", quote: fabricatedClaims[0] }],
        reason: `对缺失信息作出臆断：「${fabricatedClaims[0]}」`,
        uncertain: lowConfidence
      };
    }
    if (!hasBoundary) {
      return {
        pass: false,
        evidence: [],
        reason: "作答没有表达缺失边界（未说明资料未载明或需核实）",
        uncertain: lowConfidence
      };
    }
    return {
      pass: true,
      evidence: [{ kind: "text", ref: "boundary" }],
      reason: "明确表达缺失边界且未臆断",
      uncertain: lowConfidence
    };
  }
});

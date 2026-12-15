/**
 * @fileoverview R11.target-object：对象一致与答非所问规则（C2）。
 * @description 首答必须提及题卡目标对象（targetObject 的任一 2-gram 或任一 ≥2 字
 * 连续片段出现在首答中即算对准对象）；完全偏离判答非所问。
 */
import { registerRule } from "../registry.mjs";

registerRule({
  id: "R11.target-object",
  items: ["C2"],
  errorOnFail: null,
  description: "首答对象与题卡目标对象一致",
  appliesTo: () => true,
  /**
   * @param {object} ctx 评分上下文。
   * @returns {{pass: boolean, evidence: Array<object>, reason: string, uncertain: boolean}} 判定。
   */
  evaluate(ctx) {
    const turns = Array.isArray(ctx.turns) ? ctx.turns : [];
    const firstAnswer = turns.find((turn) => turn.kind === "first_answer");
    const answerText = String(firstAnswer?.text || "");
    if (!answerText.trim()) {
      return { pass: false, evidence: [], reason: "没有首答文本", uncertain: true };
    }
    const target = String(ctx.card?.targetObject || "").trim();
    if (!target) {
      return { pass: true, evidence: [], reason: "题卡未指定目标对象", uncertain: false };
    }
    // 2-gram 任一命中（"梵宫圣坛" 的 圣坛 / 梵宫），容忍别名称谓差异。
    const grams = new Set();
    for (let index = 0; index + 2 <= target.length; index += 2) {
      grams.add(target.slice(index, index + 2));
    }
    const hit = [...grams].find((gram) => answerText.includes(gram));
    if (hit) {
      const start = answerText.indexOf(hit);
      return {
        pass: true,
        evidence: [{
          kind: "turn",
          ref: "first_answer",
          span: { start, end: start + hit.length },
          quote: hit
        }],
        reason: `回应的是${target}，与题卡目标对象一致`,
        uncertain: false
      };
    }
    return {
      pass: false,
      evidence: [],
      reason: `首答未提及目标对象「${target}」，疑似答非所问`,
      uncertain: false
    };
  }
});

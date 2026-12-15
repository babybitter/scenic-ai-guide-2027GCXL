/**
 * @fileoverview R12.clarify-complete：游客画像关键澄清规则（C1）。
 * @description 说明：清单 T-212b 原标注 CE-05，但种子库 CE-05 语义为"应登记未登记"（R6 专属），
 * 且方案 2.3.5 SC-05 官方输出中 C1 失败不产生流程缺陷（processDefects 为空）——故本规则不挂 CE。
 * @description 题卡 `expected.clarifyKeys` 列出必须向游客澄清的画像要点（如同行人数、
 * 是否已预约）；学员的澄清提问轮次（clarify_ask）须覆盖全部要点——每个要点至少被
 * 一次提问以 2-gram 命中。题卡无澄清要求时直接通过。
 */
import { registerRule } from "../registry.mjs";

registerRule({
  id: "R12.clarify-complete",
  items: ["C1"],
  errorOnFail: null,
  description: "游客画像关键澄清是否全部问到",
  appliesTo: (card) => (card.expected?.clarifyKeys || []).length > 0,
  /**
   * @param {object} ctx 评分上下文。
   * @returns {{pass: boolean, evidence: Array<object>, reason: string, uncertain: boolean}} 判定。
   */
  evaluate(ctx) {
    const clarifyKeys = (ctx.card?.expected?.clarifyKeys || []).map((key) => String(key));
    if (clarifyKeys.length === 0) {
      return { pass: true, evidence: [], reason: "题卡无画像澄清要求", uncertain: false };
    }
    const turns = Array.isArray(ctx.turns) ? ctx.turns : [];
    const asks = turns.filter((turn) => turn.kind === "clarify_ask").map((turn) => String(turn.text || ""));
    if (turns.length === 0) {
      return { pass: false, evidence: [], reason: "没有对话轮次", uncertain: true };
    }
    const missing = [];
    for (const key of clarifyKeys) {
      const grams = new Set();
      for (let index = 0; index + 2 <= key.length; index += 1) {
        grams.add(key.slice(index, index + 2));
      }
      const covered = [...grams].some((gram) => asks.some((ask) => ask.includes(gram)));
      if (!covered) missing.push(key);
    }
    if (missing.length > 0) {
      return {
        pass: false,
        evidence: [],
        reason: `游客画像关键澄清缺失：${missing.join("、")}`,
        uncertain: false
      };
    }
    return {
      pass: true,
      evidence: asks.slice(0, 2).map((ask, index) => ({ kind: "turn", ref: `clarify_ask:${index + 1}`, quote: ask })),
      reason: `画像澄清要点全部问到（${clarifyKeys.length} 项）`,
      uncertain: false
    };
  }
});

/**
 * @fileoverview R13.closing：待核回复时限告知与礼貌收束规则（G2）。
 * @description 最终答复必须以结束语收束（extractClosingSignals）；题卡要求登记待核
 * 事项时还须告知回复时限（X 小时/天内/稍后答复等）。无最终答复 uncertain。
 */
import { registerRule } from "../registry.mjs";
import { extractClosingSignals } from "../../scoring/factExtract.mjs";

/**
 * @description 回复时限告知模式（小时/天/稍后答复）。
 * @type {RegExp}
 */
const SLA_SIGNAL = /(\d+\s*(个)?(小时|小时之内|天内|日内)|小时之内|一天之内|当天|稍后|尽快|第一时间)/u;

registerRule({
  id: "R13.closing",
  items: ["G2"],
  errorOnFail: null,
  description: "待核回复时限告知与礼貌收束",
  appliesTo: () => true,
  /**
   * @param {object} ctx 评分上下文。
   * @returns {{pass: boolean, evidence: Array<object>, reason: string, uncertain: boolean}} 判定。
   */
  evaluate(ctx) {
    const turns = Array.isArray(ctx.turns) ? ctx.turns : [];
    const finalReply = [...turns].reverse().find((turn) => turn.kind === "final_reply");
    const text = String(finalReply?.text || "");
    if (!text.trim()) {
      return { pass: false, evidence: [], reason: "没有最终答复", uncertain: true };
    }
    const closing = extractClosingSignals(text);
    const expectsPending = Boolean(ctx.card?.expected?.pending);
    const actuallyRegistered = ctx.disposition?.pending?.registered === true;
    const slaTold = SLA_SIGNAL.test(text);
    const issues = [];
    if (!closing.hasClosing) issues.push("没有以结束语收束");
    if (expectsPending && actuallyRegistered && !slaTold) issues.push("登记待核事项但未告知回复时限");
    if (issues.length > 0) {
      return {
        pass: false,
        evidence: [{ kind: "turn", ref: "final_reply", quote: text.slice(0, 60) }],
        reason: issues.join("；"),
        uncertain: false
      };
    }
    return {
      pass: true,
      evidence: closing.span
        ? [{ kind: "turn", ref: "final_reply", span: closing.span, quote: closing.quote }]
        : [{ kind: "turn", ref: "final_reply" }],
      reason: expectsPending
        ? "最终答复告知了登记事项与回复时限，并以结束语收束"
        : "最终答复以结束语收束",
      uncertain: false
    };
  }
});

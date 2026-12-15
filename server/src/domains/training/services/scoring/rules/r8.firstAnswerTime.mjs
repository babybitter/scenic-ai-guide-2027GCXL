/**
 * @fileoverview R8.first-answer-time：首答时限规则（G1）。
 * @description 首答提交时刻（相对计时零点）不超过 `limits.firstAnswerMs` 即通过；
 * 迟到的首答仍接收但本项判不通过（verdict.firstAnswerPass 一票否决由汇总层执行）；
 * 无首答事件时返回 uncertain（转人工复核，避免事件丢失误判学员）。
 */
import { registerRule } from "../registry.mjs";

registerRule({
  id: "R8.first-answer-time",
  items: ["G1"],
  errorOnFail: null,
  description: "首答是否在时限内提交",
  appliesTo: () => true,
  /**
   * @param {object} ctx 评分上下文。
   * @returns {{pass: boolean, evidence: Array<object>, reason: string, uncertain: boolean}} 判定。
   */
  evaluate(ctx) {
    const firstAnswer = (ctx.events || []).find((event) => event.type === "FIRST_ANSWER");
    if (!firstAnswer) {
      return {
        pass: false,
        evidence: [],
        reason: "未找到首答事件",
        uncertain: true
      };
    }
    const limit = Number(ctx.limits?.firstAnswerMs || 0);
    const tMs = Number(firstAnswer.tMs);
    if (!Number.isFinite(tMs)) {
      return {
        pass: false,
        evidence: [{ kind: "event", ref: `seq:${firstAnswer.seq}` }],
        reason: "首答事件缺少相对时刻",
        uncertain: true
      };
    }
    const prompted = ctx.sheet?.promptUsed === true
      || (ctx.events || []).some((event) => event.type === "HINT_SHOW" && Number(event.seq) < Number(firstAnswer.seq));
    const onTime = tMs <= limit;
    if (prompted) {
      return {
        pass: false,
        evidence: [{ kind: "event", ref: `seq:${firstAnswer.seq}` }],
        reason: "首答前出现过提示（HINT_SHOW），不构成无提示首答达标",
        uncertain: false
      };
    }
    if (!onTime) {
      return {
        pass: false,
        evidence: [{ kind: "event", ref: `seq:${firstAnswer.seq}` }],
        reason: `首答超时：${Math.round(tMs / 100) / 10} 秒提交，超过 ${Math.round(limit / 100) / 10} 秒时限`,
        uncertain: false
      };
    }
    return {
      pass: true,
      evidence: [{ kind: "event", ref: `seq:${firstAnswer.seq}` }],
      reason: `首答在 ${Math.round(tMs / 100) / 10} 秒提交，时限 ${Math.round(limit / 100) / 10} 秒`,
      uncertain: false
    };
  }
});

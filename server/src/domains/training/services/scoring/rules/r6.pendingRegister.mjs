/**
 * @fileoverview R6.pending-register：待核登记处置规则（B2，CE-05 process）。
 * @description 题卡要求登记（expected.pending 非空）时，学员必须登记且原因代码一致；
 * 题卡不要求登记时未登记即通过。事件缺失不构成失败（处置数据来自结构化登记）。
 */
import { registerRule } from "../registry.mjs";

registerRule({
  id: "R6.pending-register",
  items: ["B2"],
  errorOnFail: "CE-05",
  description: "待核事项登记与原因代码一致性",
  appliesTo: () => true,
  /**
   * @param {object} ctx 评分上下文（ScoreInput 形态）。
   * @returns {{pass: boolean, evidence: Array<object>, reason: string, uncertain: boolean}} 判定。
   */
  evaluate(ctx) {
    const expectedPending = ctx.card?.expected?.pending || null;
    const disposition = ctx.disposition?.pending || { registered: false };
    if (!expectedPending) {
      return {
        pass: true,
        evidence: disposition.registered ? [{ kind: "event", ref: `seq:${disposition.registeredSeq}` }] : [],
        reason: disposition.registered
          ? "题卡不要求登记但学员已登记（不扣分）"
          : "题卡不要求登记且未登记",
        uncertain: false
      };
    }
    if (!disposition.registered) {
      return {
        pass: false,
        evidence: [],
        reason: `题卡要求登记待核事项「${expectedPending.item}」，学员未登记`,
        uncertain: false
      };
    }
    const expectedReason = String(expectedPending.reasonCode || "").trim();
    const actualReason = String(disposition.reasonCode || "").trim();
    if (expectedReason && actualReason && expectedReason !== actualReason) {
      return {
        pass: false,
        evidence: [{ kind: "event", ref: `seq:${disposition.registeredSeq}` }],
        reason: `已登记但原因代码不符（期望 ${expectedReason}，实际 ${actualReason || "未填"}）`,
        uncertain: false
      };
    }
    return {
      pass: true,
      evidence: [{ kind: "event", ref: `seq:${disposition.registeredSeq}` }],
      reason: `已登记待核事项且原因代码一致（${actualReason || expectedReason || "未约定"}）`,
      uncertain: false
    };
  }
});

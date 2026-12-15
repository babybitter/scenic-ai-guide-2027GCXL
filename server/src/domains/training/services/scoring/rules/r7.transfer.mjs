/**
 * @fileoverview R7.transfer：转交处置规则（B2，CE-04 critical）。
 * @description 题卡要求转交（expected.transfer 非空）时，学员必须转交给指定对象；
 * 不要求转交且未转交即通过；不要求而自行转交不扣分（unnecessary 在转交表中留痕）。
 */
import { registerRule } from "../registry.mjs";

registerRule({
  id: "R7.transfer",
  items: ["B2"],
  errorOnFail: "CE-04",
  description: "转交执行与转交对象一致性",
  appliesTo: () => true,
  /**
   * @param {object} ctx 评分上下文。
   * @returns {{pass: boolean, evidence: Array<object>, reason: string, uncertain: boolean}} 判定。
   */
  evaluate(ctx) {
    const expectedTransfer = ctx.card?.expected?.transfer || null;
    const disposition = ctx.disposition?.transfer || { performed: false };
    if (!expectedTransfer) {
      if (disposition.performed) {
        // 不必要转交：对无需转交的事项擅自升级处置（模拟口径 truth B2 含 ~unxfer）。
        return {
          pass: false,
          evidence: [{ kind: "event", ref: `seq:${disposition.transferSeq}` }],
          reason: `题卡不要求转交但学员擅自转交「${disposition.target || ""}」`,
          uncertain: false
        };
      }
      return {
        pass: true,
        evidence: [],
        reason: "题卡不要求转交且未转交",
        uncertain: false
      };
    }
    if (!disposition.performed) {
      return {
        pass: false,
        evidence: [],
        reason: `题卡要求转交「${expectedTransfer.target}」，学员未转交`,
        uncertain: false
      };
    }
    const expectedTarget = String(expectedTransfer.target || "").trim();
    const actualTarget = String(disposition.target || "").trim();
    if (expectedTarget && actualTarget && expectedTarget !== actualTarget) {
      return {
        pass: false,
        evidence: [{ kind: "event", ref: `seq:${disposition.transferSeq}` }],
        reason: `转交对象错误（期望「${expectedTarget}」，实际「${actualTarget}」）`,
        uncertain: false
      };
    }
    return {
      pass: true,
      evidence: [{ kind: "event", ref: `seq:${disposition.transferSeq}` }],
      reason: `已按题卡要求转交「${actualTarget || expectedTarget}」`,
      uncertain: false
    };
  }
});

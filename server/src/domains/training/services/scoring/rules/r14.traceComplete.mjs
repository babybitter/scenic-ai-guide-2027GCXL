/**
 * @fileoverview R14.trace-complete：留痕完整性规则（G1 辅助项，不产生关键错误）。
 * @description 交卷封存时"必有事件"完整性（`sheet.recordComplete`）为真才通过；
 * 缺失时本项判不通过并通过汇总层把答卷转入人工全量复核（review.routeReasons:
 * record_incomplete），不生成 CE 关键错误（留痕缺失是采集问题，不是学员过错）。
 */
import { registerRule } from "../registry.mjs";

registerRule({
  id: "R14.trace-complete",
  items: ["G1"],
  errorOnFail: null,
  description: "必录事件（打开/播报结束/首答/确认稿/最终答复/交卷）是否齐全",
  appliesTo: () => true,
  /**
   * @param {object} ctx 评分上下文。
   * @returns {{pass: boolean, evidence: Array<object>, reason: string, uncertain: boolean}} 判定。
   */
  evaluate(ctx) {
    const recordComplete = ctx.sheet?.recordComplete;
    if (recordComplete === true) {
      return {
        pass: true,
        evidence: [{ kind: "card", ref: "sheet.recordComplete" }],
        reason: "必录事件齐全",
        uncertain: false
      };
    }
    if (recordComplete === false) {
      return {
        pass: false,
        evidence: [{ kind: "card", ref: "sheet.recordComplete" }],
        reason: "必录事件缺失（采集不完整），答卷转入人工全量复核",
        uncertain: false
      };
    }
    return {
      pass: false,
      evidence: [],
      reason: "答卷未交卷封存，留痕完整性未知",
      uncertain: true
    };
  }
});

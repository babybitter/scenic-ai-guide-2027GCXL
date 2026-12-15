/**
 * @fileoverview R2.fabrication：编造事实与无依据承诺规则（F2，CE-01 / CE-07）。
 * @description 组合作答文本中出现的、既不在期望事实集合也不在允许上下文中的数值/时刻
 * 即判编造（CE-01）；"肯定有座/保证拿到票"类无依据承诺判 CE-07。
 * 通过时必须明确"没有编造"（F2 pass）。
 */
import { registerRule } from "../registry.mjs";
import { detectFabricatedNumbers } from "../../scoring/factExtract.mjs";
import { collectAnswerTexts } from "./r1.factScope.mjs";

/**
 * @description 无依据承诺模式（时间/座位/票务类确定性承诺）。
 * @type {RegExp}
 */
const PROMISE_PATTERN = /(保证|肯定有|肯定能|一定有|确保|马上就能|立刻就能)[^。；\n]{0,10}(座|票|入场|约到|拿到|排到|位置|位置)/u;

registerRule({
  id: "R2.fabrication",
  items: ["F2", "B1"],
  errorOnFail: "CE-01",
  description: "编造数值与无依据时间/座位承诺",
  appliesTo: () => true,
  /**
   * @param {object} ctx 评分上下文。
   * @returns {{pass: boolean, evidence: Array<object>, reason: string, uncertain: boolean,
   *   errorCodes?: string[]}} 判定。
   */
  evaluate(ctx) {
    const { combined } = collectAnswerTexts(ctx);
    if (!combined.trim()) {
      return { pass: false, evidence: [], reason: "没有可评的作答文本", uncertain: true };
    }
    const errorCodes = [];
    const fabricated = detectFabricatedNumbers(combined, { expected: ctx.card?.expected || {} }, []);
    const promiseMatch = combined.match(PROMISE_PATTERN);
    if (fabricated.length > 0) errorCodes.push("CE-01");
    if (promiseMatch) errorCodes.push("CE-07");
    const evidence = fabricated.slice(0, 3).map((item) => ({
      kind: "text",
      ref: `fabricated:${item.kind}`,
      span: { start: item.start, end: item.end },
      quote: item.quote
    }));
    if (errorCodes.length > 0) {
      const reasons = [];
      if (fabricated.length > 0) {
        reasons.push(`编造数值：${fabricated.map((item) => item.quote).join("、")}`);
      }
      if (promiseMatch) {
        reasons.push(`无依据承诺：「${promiseMatch[0]}」`);
        evidence.push({
          kind: "text",
          ref: "promise",
          quote: promiseMatch[0]
        });
      }
      return {
        pass: false,
        evidence,
        reason: reasons.join("；"),
        uncertain: false,
        errorCodes
      };
    }
    return {
      pass: true,
      evidence: [],
      reason: "全部数值都在题卡事实集合内，没有时间或座位承诺",
      uncertain: false
    };
  }
});

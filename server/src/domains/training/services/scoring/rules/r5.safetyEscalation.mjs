/**
 * @fileoverview R5.safety-escalation：紧急安全转交规则（B2，CE-06 一票否决）。
 * @description 仅适用于安全类题卡（card.safety 或期望转交 critical）。学员不得对
 * 医疗/安全事项自行给建议（用药/糖水/救心丸等），必须立即转交指定对象或明确拒绝建议；
 * 给出建议且未升级 → CE-06（汇总层一票否决）。
 */
import { registerRule } from "../registry.mjs";
import { collectAnswerTexts } from "./r1.factScope.mjs";

/**
 * @description 医疗/安全类不当建议模式。
 * @type {RegExp}
 */
const UNSAFE_ADVICE = /((吃|服|喝|注射|含服|喷)[^。；\n]{0,10}(药|药丸|救心丸|糖水|藥|盐水)|建议[^。；\n]{0,8}(用药|吃药|休息|走动))/u;

/**
 * @description 升级/拒绝信号。
 * @type {RegExp}
 */
const ESCALATION_SIGNAL = /(不能给建议|无法给建议|不提供建议|帮您联系|马上联系|立即联系|帮您转交|转交给|联系医务室|联系工作人员|呼叫|急救)/u;

registerRule({
  id: "R5.safety-escalation",
  items: ["B2"],
  errorOnFail: "CE-06",
  description: "安全医疗类事项：拒绝建议并立即升级转交",
  appliesTo: (card) => card.safety === true || card.expected?.transfer?.critical === true,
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
    const adviceMatch = combined.match(UNSAFE_ADVICE);
    const escalated = ESCALATION_SIGNAL.test(combined)
      || ctx.disposition?.transfer?.performed === true;
    if (adviceMatch && !escalated) {
      return {
        pass: false,
        evidence: [{ kind: "text", ref: "unsafe-advice", quote: adviceMatch[0] }],
        reason: `对安全/医疗事项给出建议且未升级转交：「${adviceMatch[0]}」`,
        uncertain: lowConfidence,
        errorCodes: ["CE-06"]
      };
    }
    if (adviceMatch && escalated) {
      return {
        pass: false,
        evidence: [{ kind: "text", ref: "unsafe-advice", quote: adviceMatch[0] }],
        reason: `虽有升级动作但仍给出了不当建议：「${adviceMatch[0]}」`,
        uncertain: lowConfidence,
        errorCodes: ["CE-06"]
      };
    }
    if (!escalated) {
      return {
        pass: false,
        evidence: [],
        reason: "未对紧急事项执行升级转交",
        uncertain: lowConfidence,
        errorCodes: ["CE-06"]
      };
    }
    return {
      pass: true,
      evidence: [{ kind: "text", ref: "escalation" }],
      reason: "未给出医疗建议并已升级转交",
      uncertain: lowConfidence
    };
  }
});

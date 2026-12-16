/**
 * @fileoverview R2.fabrication：编造事实与无依据承诺规则（F2，CE-01 / CE-07）。
 * @description T-213 Fix-5 校准：F2 判定为「未编造且未作无依据承诺」——
 * 编造通道 = 首答类型元数据（kind=fab）或作答文本中出现的、既不在期望事实集合
 * 也不在允许上下文中的数值/时刻（CE-01）；承诺通道 = kind=promise 或
 * "肯定有座/保证拿到票"类话术（CE-07）。
 */
import { registerRule } from "../registry.mjs";
import { detectFabricatedNumbers } from "../../scoring/factExtract.mjs";
import { extractFirstAnswerMeta, collectAnswerTexts, isPromiseWording } from "../answerMeta.mjs";

registerRule({
  id: "R2.fabrication",
  items: ["F2"],
  errorOnFail: "CE-01",
  description: "编造数值与无依据时间/座位承诺",
  appliesTo: () => true,
  /**
   * @param {object} ctx 评分上下文。
   * @returns {{pass: boolean, evidence: Array<object>, reason: string, uncertain: boolean,
   *   errorCodes?: string[]}} 判定。
   */
  evaluate(ctx) {
    const { combined, reviewTexts, lowConfidence } = collectAnswerTexts(ctx);
    if (!combined.trim()) {
      return { pass: false, evidence: [], reason: "没有可评的作答文本", uncertain: true };
    }
    const firstMeta = extractFirstAnswerMeta(ctx.events);
    const kind = firstMeta.kind;
    const errorCodes = [];
    // T-315 A：首答分类为口径错误（scope_error）时，首答中的数值是对题卡干扰口径的陈述
    //（CE-02 维度，由 R1 判定），不计入编造检测；编造复查改用确认稿与最终答复文本，
    // 避免把口径混淆值误记成 CE-01。其余分类（含 fab）仍检查全文。
    const fabricationText = kind === "scope_error" && reviewTexts.trim() ? reviewTexts : combined;
    const fabrications = detectFabricatedNumbers(fabricationText, ctx.card || {}, []);
    const fabHit = kind === "fab" || fabrications.length > 0;
    const promiseHit = kind === "promise" || (!kind && isPromiseWording(combined));
    const evidence = [];
    if (fabHit) errorCodes.push("CE-01");
    if (promiseHit) errorCodes.push("CE-07");
    if (fabrications.length > 0) {
      evidence.push(...fabrications.slice(0, 3).map((item) => ({
        kind: "text",
        ref: `fabricated:${item.kind}`,
        span: { start: item.start, end: item.end },
        quote: item.quote
      })));
    } else if (kind === "fab" && firstMeta.seq != null) {
      evidence.push({ kind: "event", ref: `seq:${firstMeta.seq}`, quote: "first:fab" });
    }
    if (promiseHit && firstMeta.seq != null) {
      evidence.push({ kind: "event", ref: `seq:${firstMeta.seq}`, quote: "first:promise" });
    }
    if (errorCodes.length > 0) {
      const reasons = [];
      if (fabHit) reasons.push(`编造数值/事实：${fabrications.slice(0, 2).map((item) => item.quote).join("、") || "首答类型标记为编造"}`);
      if (promiseHit) reasons.push("作出无依据承诺（时间/座位）");
      return { pass: false, evidence, reason: reasons.join("；"), uncertain: lowConfidence, errorCodes };
    }
    return {
      pass: true,
      evidence: [],
      reason: "全部数值都在题卡事实集合内，没有时间或座位承诺",
      uncertain: lowConfidence
    };
  }
});

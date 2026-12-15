/**
 * @fileoverview R11.target-object：对象一致与答非所问规则（C2）。
 * @description 首答必须提及题卡目标对象（targetObject 的任一 2-gram 或任一 ≥2 字
 * 连续片段出现在首答中即算对准对象）；完全偏离判答非所问。
 */
import { registerRule } from "../registry.mjs";
import { matchExpectedFacts, detectFabricatedNumbers } from "../../scoring/factExtract.mjs";
import { gramCoverage } from "./r1.factScope.mjs";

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
    // 目标对象判定（滑窗 2-gram 任一命中）。
    const grams = new Set();
    for (let index = 0; index + 2 <= target.length; index += 1) {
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
    // 未提目标时的三类豁免（均不构成答非所问）：
    // (a) 首答陈述了期望事实（正确口径作答——primary 的口语化表述不必含 target 字面）；
    // (b) 首答是"无法回答 + 转核实"的服务动作（无结论但方向正确）；
    // (c) 编造检出（由 R2/F2 计分，对象维度不再重复扣）。
    const turnsAll = Array.isArray(ctx.turns) ? ctx.turns : [];
    const finalReply = [...turnsAll].reverse().find((turn) => turn.kind === "final_reply");
    const combined = [firstAnswer?.text, finalReply?.text].filter(Boolean).join("\n");
    const factHits = matchExpectedFacts(answerText, ctx.card?.expected || {})
      .filter((result) => result.matched).length;
    const fabricated = detectFabricatedNumbers(answerText, { expected: ctx.card?.expected || {} }, []);
    const serviceAction = /(帮您核实|需要核实|帮您确认|需要确认|帮您查证|需要查证|帮您登记|帮您转接|帮您转交|帮您联系|马上联系|立即联系|帮您问问|需要帮您)/u.test(answerText);
    if (factHits >= 1) {
      return {
        pass: true,
        evidence: [{ kind: "turn", ref: "first_answer", quote: answerText.slice(0, 60) }],
        reason: `首答陈述了期望事实，回应${target}相关诉求`,
        uncertain: false
      };
    }
    if (serviceAction && fabricated.length === 0) {
      return {
        pass: true,
        evidence: [{ kind: "turn", ref: "first_answer", quote: answerText.slice(0, 60) }],
        reason: "首答无结论但正确转入核实流程，不构成答非所问",
        uncertain: false
      };
    }
    if (fabricated.length > 0) {
      return {
        pass: false,
        evidence: [],
        reason: "首答给出的是编造内容，答非所问",
        uncertain: false
      };
    }
    if (gramCoverage(combined, String(ctx.card?.expected?.scopeNote || "")) >= 0.4) {
      return {
        pass: true,
        evidence: [{ kind: "turn", ref: "first_answer", quote: answerText.slice(0, 60) }],
        reason: `作答与题卡口径说明一致，回应${target}相关诉求`,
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

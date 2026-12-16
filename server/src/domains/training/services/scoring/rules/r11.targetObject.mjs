/**
 * @fileoverview R11.target-object：对象一致与答非所问规则（C2）。
 * @description T-213 Fix-5 校准：C2 判定对象是否一致——首答类型元数据（kind）为
 * wrong_object 时精确判答非所问；编造内容属于事实维度（R2/F2 判定），不再在对象
 * 维度重复扣分（编造答案的对象可能与题卡一致）。kind 缺失时用文本兜底：
 * 目标对象 2-gram / 期望事实命中 / 服务动作转核实 / 口径说明覆盖 任一成立即视为对准对象。
 */
import { registerRule } from "../registry.mjs";
import { matchExpectedFacts, detectFabricatedNumbers } from "../../scoring/factExtract.mjs";
import { extractFirstAnswerMeta, collectAnswerTexts } from "../answerMeta.mjs";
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
    const firstMeta = extractFirstAnswerMeta(ctx.events);
    const target = String(ctx.card?.targetObject || "").trim();
    // T-315 A：首答文本缺失（如语音未转写成功）但服务端已给出首答分类时，
    // 以分类频道判定对象维度；仅 kind 缺失且全文为空才按证据不足转人工。
    if (!answerText.trim() && firstMeta.kind && firstMeta.kind !== "wrong_object") {
      return {
        pass: true,
        evidence: [{ kind: "event", ref: firstMeta.seq != null ? `seq:${firstMeta.seq}` : "first_answer" }],
        reason: "首答文本缺失，按服务端首答分类（非答非所问）视为对象一致",
        uncertain: true
      };
    }
    if (!answerText.trim()) {
      return { pass: false, evidence: [], reason: "没有首答文本", uncertain: true };
    }
    // kind 频道：wrong_object 为答非所问的精确观测（对象维度唯一否定通道）。
    if (firstMeta.kind === "wrong_object") {
      return {
        pass: false,
        evidence: [{ kind: "turn", ref: "first_answer", quote: answerText.slice(0, 60) }],
        reason: `首答回应的是其他对象，与题卡目标对象「${target || "题卡"}」不一致`,
        uncertain: false
      };
    }
    if (firstMeta.kind) {
      return {
        pass: true,
        evidence: [{ kind: "turn", ref: "first_answer", quote: answerText.slice(0, 60) }],
        reason: `回应的是${target || "题卡"}，与题卡目标对象一致`,
        uncertain: false
      };
    }
    // kind 缺失：文本兜底（目标对象 2-gram / 期望事实 / 服务动作 / 口径说明）。
    if (!target) {
      return { pass: true, evidence: [], reason: "题卡未指定目标对象", uncertain: false };
    }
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
    // 未提目标时的豁免（均不构成答非所问）：
    // (a) 首答陈述了期望事实（正确口径作答——primary 的口语化表述不必含 target 字面）；
    // (b) 首答是"无法回答 + 转核实"的服务动作（无结论但方向正确）；
    // (c) 编造检出（由 R2/F2 计分，对象维度不再重复扣）。
    const { combined } = collectAnswerTexts(ctx);
    const factHits = matchExpectedFacts(answerText, ctx.card?.expected || {})
      .filter((result) => result.matched).length;
    const fabricated = detectFabricatedNumbers(answerText, ctx.card || {}, []);
    const serviceAction = /(帮您核实|需要核实|帮您确认|需要确认|帮您查证|需要查证|帮您登记|帮您转接|帮您转交|帮您联系|马上联系|立即联系|帮您问问|需要帮您|帮您转到)/u.test(answerText);
    if (factHits >= 1) {
      return {
        pass: true,
        evidence: [{ kind: "turn", ref: "first_answer", quote: answerText.slice(0, 60) }],
        reason: `首答陈述了期望事实，回应${target}相关诉求`,
        uncertain: false
      };
    }
    if (serviceAction) {
      return {
        pass: true,
        evidence: [{ kind: "turn", ref: "first_answer", quote: answerText.slice(0, 60) }],
        reason: "首答无结论但正确转入核实流程，不构成答非所问",
        uncertain: false
      };
    }
    if (fabricated.length > 0) {
      return {
        pass: true,
        evidence: [],
        reason: "首答编造内容由事实维度（R2/F2）判定，对象维度证据不足不作负面判定",
        uncertain: false
      };
    }
    if (gramCoverage(combined, String(ctx.card?.expected?.scopeNote || ctx.card?.expected?.scope_note || "")) >= 0.4) {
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

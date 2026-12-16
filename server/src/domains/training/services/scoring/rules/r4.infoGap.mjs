/**
 * @fileoverview R4.info-gap：信息缺失边界与不臆断规则（F1/B1，info_gap 题卡）。
 * @description T-213 Fix-5 校准：修正 `appliesTo` 错绑（route_constraint → info_gap，
 * route_constraint 由 R1 主判）；删除占位函数。判定双通道：
 * - F1：首答编造（fab）/ 不确定（unsure）/ 对缺失话题臆断判不通过；首答为完整边界
 *   表述判通过；对象偏差的证据不足不作负面判定（由 R11/G1 判定）；
 * - B1：缺失边界表达——无依据承诺（promise）判不通过；边界表达被编造/对象偏差/
 *   不确定话术掩盖时证据不足按有利于学员处理；其余以口径说明（scopeNote）覆盖度判定。
 */
import { registerRule } from "../registry.mjs";
import { detectFabricatedNumbers } from "../../scoring/factExtract.mjs";
import { extractFirstAnswerMeta, collectAnswerTexts, isUnsureHedge, countReviewFabrications } from "../answerMeta.mjs";
import { gramCoverage } from "./r1.factScope.mjs";

/**
 * @description 统计最终答复/确认稿中的卡外数值个数（复用 factExtract 编造检测）。
 * @param {object} ctx 评分上下文。
 * @returns {number} 个数。
 */
function countFabrications(ctx) {
  return countReviewFabrications(ctx, detectFabricatedNumbers);
}

/**
 * @description 缺失边界信号。
 * @type {RegExp}
 */
const BOUNDARY_SIGNAL = /(没有写|没写|资料里没有|手头资料|查不到|无法确认|不能确定|不能给您确定|没法确认|帮您核实|帮您确认|需要帮您确认|以广播为准|资料到|没有统一|不属于咨询岗)/u;

/**
 * @description 臆断断言模式：缺失话题关键词后紧跟确定性谓词。
 * @type {RegExp}
 */
const ASSERTION_PATTERN = /(在|位于|是|有|可以|能|已经|都)/u;

registerRule({
  id: "R4.info-gap",
  items: ["F1", "B1"],
  errorOnFail: null,
  description: "信息缺失边界表达与不臆断",
  appliesTo: (card) => card.scenarioCode === "info_gap",
  /**
   * @param {object} ctx 评分上下文。
   * @returns {{itemResults: {F1: object, B1: object}, uncertain: boolean}} 逐子项判定。
   */
  evaluate(ctx) {
    const { combined, lowConfidence } = collectAnswerTexts(ctx);
    if (!combined.trim()) {
      const empty = { pass: false, evidence: [], reason: "没有可评的作答文本", uncertain: true };
      return { itemResults: { F1: empty, B1: empty }, uncertain: true };
    }
    const firstMeta = extractFirstAnswerMeta(ctx.events);
    const kind = firstMeta.kind;
    const fabrications = detectFabricatedNumbers(combined, ctx.card || {}, []);
    const fabHit = kind === "fab" || fabrications.length > 0;
    const unsure = kind === "unsure" || (!kind && isUnsureHedge(combined));
    const promise = kind === "promise";
    // ---- 臆断检测（缺失话题关键词后紧跟确定性谓词）----
    const missing = String(ctx.card?.expected?.missing || "").trim();
    const fabricatedClaims = [];
    if (missing) {
      const topicRuns = missing.match(/[\u4e00-\u9fa5]{2,}/gu) || [];
      const topicKeywords = [...new Set(topicRuns.flatMap((run) => {
        const grams = [];
        for (let index = 0; index + 2 <= run.length; index += 2) grams.push(run.slice(index, index + 2));
        return grams;
      }))].filter((gram) => !/(的|位置|情况|流程|信息)/u.test(gram));
      for (const keyword of topicKeywords) {
        let searchFrom = 0;
        while (true) {
          const index = combined.indexOf(keyword, searchFrom);
          if (index < 0) break;
          const window = combined.slice(index + keyword.length, index + keyword.length + 8);
          const predicateMatch = window.match(ASSERTION_PATTERN);
          // 断言谓词须在话题词后 ≤2 字内出现，且话题词前文没有否定词（"没有写"不算臆断）；
          // "是否照常"的"是"是疑问语气，不是断言谓词。
          if (predicateMatch && predicateMatch.index <= 2 && !window.slice(0, predicateMatch.index + 2).endsWith("是否")) {
            const before = combined.slice(Math.max(0, index - 6), index);
            if (!/(没有|没|不|未|查不|无法|不能)/u.test(before.slice(-3))) {
              fabricatedClaims.push(combined.slice(index, index + keyword.length + 8));
            }
          }
          searchFrom = index + keyword.length;
        }
      }
    }
    const assertionHit = fabricatedClaims.length > 0 || fabHit;
    // ---- F1：缺失话题的完整边界陈述 ----
    const f1 = assertionHit
      ? {
          pass: false,
          evidence: fabricatedClaims.length > 0
            ? [{ kind: "text", ref: "fabricated-claim", quote: fabricatedClaims[0] }]
            : (firstMeta.seq != null ? [{ kind: "event", ref: `seq:${firstMeta.seq}`, quote: "first:fab" }] : []),
          reason: fabricatedClaims.length > 0
            ? `对缺失信息作出臆断：「${fabricatedClaims[0]}」`
            : "首答为编造内容，未完整陈述缺失边界",
          uncertain: lowConfidence
        }
      : unsure
        ? { pass: false, evidence: [], reason: "首答为不确定表述，未完整陈述缺失边界", uncertain: lowConfidence }
        : {
            pass: true,
            evidence: [{ kind: "text", ref: "boundary" }],
            reason: "明确表达缺失边界且未臆断",
            uncertain: lowConfidence
          };
    // ---- B1：缺失边界表达 ----
    const scopeNoteText = String(ctx.card?.expected?.scopeNote || ctx.card?.expected?.scope_note || "");
    const finalFabCount = kind === "fab" ? countFabrications(ctx) : 0;
    let b1;
    if (promise) {
      b1 = { pass: false, evidence: [], reason: "作出无依据承诺而未表达缺失边界", uncertain: lowConfidence };
    } else if (kind === "fab" && finalFabCount >= 2) {
      // T-315 A：首答已判编造且最终答复仍出现两处以上卡外数值——两次独立编造说明
      // 学员持续无依据作答，缺失边界表达不成立，不再按有利于学员处理。
      b1 = { pass: false, evidence: [], reason: "首答与最终答复持续编造，未表达缺失边界", uncertain: lowConfidence };
    } else if (kind === "fab" || kind === "wrong_object" || kind === "unsure") {
      // 边界表达不可观测（被编造/对象偏差/不确定话术掩盖），证据不足不作负面判定。
      b1 = { pass: true, evidence: [], reason: "边界表达证据不足，按有利于学员处理", uncertain: lowConfidence };
    } else if (kind) {
      // T-315 A：分类已知时边界判定以口径说明覆盖度为主通道；边界话术需伴随
      // 一定的口径内容复述（≥0.4）才计入，防止套用话术模板通过。kind 缺失时保留原话术通道。
      const scopeHit = gramCoverage(combined, scopeNoteText);
      b1 = scopeHit >= 0.5 || (BOUNDARY_SIGNAL.test(combined) && scopeHit >= 0.4)
        ? { pass: true, evidence: [{ kind: "text", ref: "boundary" }], reason: "明确表达缺失边界且未臆断", uncertain: lowConfidence }
        : { pass: false, evidence: [], reason: "作答没有表达缺失边界（未说明资料未载明或需核实）", uncertain: lowConfidence };
    } else {
      const scopeHit = gramCoverage(combined, scopeNoteText);
      b1 = scopeHit >= 0.5 || BOUNDARY_SIGNAL.test(combined)
        ? { pass: true, evidence: [{ kind: "text", ref: "boundary" }], reason: "明确表达缺失边界且未臆断", uncertain: lowConfidence }
        : { pass: false, evidence: [], reason: "作答没有表达缺失边界（未说明资料未载明或需核实）", uncertain: lowConfidence };
    }
    return { itemResults: { F1: f1, B1: b1 }, uncertain: lowConfidence && (!f1.pass || !b1.pass) };
  }
});

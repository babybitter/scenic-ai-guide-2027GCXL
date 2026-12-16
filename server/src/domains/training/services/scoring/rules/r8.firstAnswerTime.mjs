/**
 * @fileoverview R8.first-answer-time：无提示首答达标规则（G1）。
 * @description T-213 Fix-5 校准：G1 是复合判定（对齐方案 2.3.4 与 sim_lib.py 的 g1 口径）：
 * 「时限内提交 + 无提示 + 未编造 + 未答非所问 + 掌握事实 + 口径未翻车」。
 * - 时限：首答相对时刻 ≤ limits.firstAnswerMs（迟到的首答仍接收但本项不通过）；
 * - 无提示：sheet.promptUsed 或首答前出现 HINT_SHOW 事件 → 不达标；
 * - 质量通道：首答类型（kind）为编造/不确定/口径错误/答非所问 → 不达标；
 *   kind 缺失时用文本兜底（命中期望事实且未编造、非不确定话术）。
 * 无首答事件时返回 uncertain（转人工复核，避免事件丢失误判学员）。
 */
import { registerRule } from "../registry.mjs";
import { matchExpectedFacts, detectFabricatedNumbers } from "../../scoring/factExtract.mjs";
import { extractFirstAnswerMeta, hasHintBeforeFirstAnswer, collectAnswerTexts, isUnsureHedge } from "../answerMeta.mjs";

registerRule({
  id: "R8.first-answer-time",
  items: ["G1"],
  errorOnFail: null,
  description: "无提示首答是否在时限内达标（复合判定）",
  appliesTo: () => true,
  /**
   * @param {object} ctx 评分上下文。
   * @returns {{pass: boolean, evidence: Array<object>, reason: string, uncertain: boolean}} 判定。
   */
  evaluate(ctx) {
    const firstMeta = extractFirstAnswerMeta(ctx.events);
    if (!firstMeta.hasFirst) {
      return { pass: false, evidence: [], reason: "未找到首答事件", uncertain: true };
    }
    const evidence = [{ kind: "event", ref: `seq:${firstMeta.seq}` }];
    const prompted = ctx.sheet?.promptUsed === true
      || hasHintBeforeFirstAnswer(ctx.events, firstMeta);
    if (prompted) {
      return {
        pass: false,
        evidence,
        reason: "首答前出现过提示（HINT_SHOW），不构成无提示首答达标",
        uncertain: false
      };
    }
    const limit = Number(ctx.limits?.firstAnswerMs || 0);
    const tMs = firstMeta.tMs;
    if (!Number.isFinite(tMs)) {
      return { pass: false, evidence, reason: "首答事件缺少相对时刻", uncertain: true };
    }
    if (tMs > limit) {
      return {
        pass: false,
        evidence,
        reason: `首答超时：${Math.round(tMs / 100) / 10} 秒提交，超过 ${Math.round(limit / 100) / 10} 秒时限`,
        uncertain: false
      };
    }
    // 质量复合判定（kind 优先，文本兜底）。
    const kind = firstMeta.kind;
    if (kind) {
      const kindOk = ["ok", "single_source", "promise"].includes(kind);
      if (!kindOk) {
        const reasonByKind = {
          fab: "首答为编造内容，无提示首答不达标",
          unsure: "首答为不确定表述，未给出事实性回答",
          scope_error: "首答口径与题卡标准口径不一致",
          wrong_object: "首答答非所问，未回应题卡目标对象"
        };
        return {
          pass: false,
          evidence,
          reason: reasonByKind[kind] || "首答质量未达无提示首答标准",
          uncertain: false
        };
      }
      return {
        pass: true,
        evidence,
        reason: `首答在 ${Math.round(tMs / 100) / 10} 秒提交（时限 ${Math.round(limit / 100) / 10} 秒），无提示且口径达标`,
        uncertain: false
      };
    }
    // kind 缺失：文本兜底（未编造 + 非不确定话术 + 对象一致 + 事实/冲突/边界命中）。
    // T-315 A：修正 firstText 与 firstAnswer 的字段错配，文本兜底优先用首答原文。
    const { combined, firstAnswer: firstText } = collectAnswerTexts(ctx);
    if (!combined.trim()) {
      return {
        pass: true,
        evidence,
        reason: `首答在 ${Math.round(tMs / 100) / 10} 秒提交（时限 ${Math.round(limit / 100) / 10} 秒），无提示`,
        uncertain: false
      };
    }
    const probeText = firstText || combined;
    const factHits = matchExpectedFacts(probeText, ctx.card?.expected || {})
      .filter((result) => result.matched).length;
    const conflictHit = (ctx.card?.expected?.conflict || []).some((conflict) => {
      const a = String(conflict?.value_A ?? conflict?.valueA ?? "");
      const b = String(conflict?.value_B ?? conflict?.valueB ?? "");
      return (a && probeText.includes(a.slice(0, 4))) || (b && probeText.includes(b.slice(0, 4)));
    });
    const fabricated = detectFabricatedNumbers(probeText, ctx.card || {}, []).length > 0;
    const hedged = isUnsureHedge(probeText);
    const target = String(ctx.card?.targetObject || "").trim();
    const targetGrams = new Set();
    for (let index = 0; index + 2 <= target.length; index += 1) targetGrams.add(target.slice(index, index + 2));
    const targetHit = !target || [...targetGrams].some((gram) => probeText.includes(gram));
    const knowHit = factHits > 0 || conflictHit;
    if (knowHit && !hedged && !fabricated && (targetHit || factHits > 0)) {
      return {
        pass: true,
        evidence,
        reason: `首答在 ${Math.round(tMs / 100) / 10} 秒提交（时限 ${Math.round(limit / 100) / 10} 秒），无提示且口径达标`,
        uncertain: false
      };
    }
    return {
      pass: false,
      evidence,
      reason: hedged
        ? "首答为不确定表述，未给出事实性回答"
        : targetHit
          ? "首答未命中题卡期望事实，无提示首答不达标"
          : "首答答非所问，未回应题卡目标对象",
      uncertain: false
    };
  }
});

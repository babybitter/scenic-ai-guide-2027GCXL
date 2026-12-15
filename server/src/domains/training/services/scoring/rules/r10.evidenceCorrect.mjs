/**
 * @fileoverview R10.evidence-correct：证据选择正确性规则（V2）。
 * @description T-213 Fix-5 校准：V2 = 查证发生且首次选证命中题卡证据清单——
 * - 选题卡证据清单非空：按 seq 升序的首条 EVID_SELECT 目标 ∈ evidenceChunkIds 判通过
 *   （首次选证即命中题卡清单；后续补选不否决已完成的正确查证）；
 * - 题卡证据清单为空（如安全/缺失类题卡无可绑定切片）：存在选证动作即视为查证完成
 *   （证据正确性不可按清单判定，按有利于学员处理）；
 * - 未选任何证据判不通过（V2 失败，非 uncertain——事件齐全时可确定性判定）。
 * 事件 payload 携带 correct 标记（真实链路由客户端上报、模拟数据集由 correct:0/1 编码）
 * 时优先采用。
 */
import { registerRule } from "../registry.mjs";
import { extractEvidenceSelections } from "../answerMeta.mjs";

registerRule({
  id: "R10.evidence-correct",
  items: ["V2"],
  errorOnFail: null,
  description: "选中证据是否在题卡证据清单内",
  appliesTo: () => true,
  /**
   * @param {object} ctx 评分上下文。
   * @returns {{pass: boolean, evidence: Array<object>, reason: string, uncertain: boolean}} 判定。
   */
  evaluate(ctx) {
    const selections = extractEvidenceSelections(ctx.events);
    const allowedChunks = new Set((ctx.card?.evidenceChunkIds || []).map((id) => String(id)));
    if (selections.length === 0) {
      return {
        pass: false,
        evidence: [],
        reason: "答卷内没有任何选证据事件",
        uncertain: false
      };
    }
    // 题卡无可绑定证据切片：存在选证动作即视为查证完成（证据正确性按有利于学员处理）。
    if (allowedChunks.size === 0) {
      return {
        pass: true,
        evidence: selections.slice(0, 3).map((event) => ({
          kind: "event",
          ref: `seq:${event.seq}`,
          quote: event.target
        })),
        reason: "题卡无可绑定证据切片，查证动作已完成",
        uncertain: false
      };
    }
    const first = selections[0];
    const firstCorrect = first.correct != null
      ? first.correct
      : allowedChunks.has(first.target);
    const valid = selections.filter((event) => allowedChunks.has(event.target));
    const invalid = selections.filter((event) => !allowedChunks.has(event.target));
    if (firstCorrect) {
      return {
        pass: true,
        evidence: (valid.length > 0 ? valid : selections).slice(0, 3).map((event) => ({
          kind: "event",
          ref: `seq:${event.seq}`,
          quote: event.target
        })),
        reason: `首次选证命中题卡清单内证据（${valid.length} 条清单内${invalid.length > 0 ? `，另有 ${invalid.length} 条清单外` : ""}）`,
        uncertain: false
      };
    }
    return {
      pass: false,
      evidence: [first, ...invalid].slice(0, 3).map((event) => ({
        kind: "event",
        ref: `seq:${event.seq}`,
        quote: event.target
      })),
      reason: `首次选证落在题卡证据清单之外（${first.target || "空目标"}）`,
      uncertain: false
    };
  }
});

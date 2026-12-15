/**
 * @fileoverview R10.evidence-correct：证据选择正确性规则（V2）。
 * @description 选中的证据切片必须属于题卡证据清单（evidenceChunkIds）；
 * 未选任何证据判不通过（V2 失败，非 uncertain —— 事件齐全时可确定性判定）；
 * 双来源冲突题卡的加分语义（两份资料各选一条）由 reason 说明，不改变通过判定。
 */
import { registerRule } from "../registry.mjs";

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
    const events = ctx.events || [];
    const selections = events.filter((event) => event.type === "EVID_SELECT");
    const allowedChunks = new Set((ctx.card?.evidenceChunkIds || []).map((id) => String(id)));
    if (selections.length === 0) {
      return {
        pass: false,
        evidence: [],
        reason: "答卷内没有任何选证据事件",
        uncertain: false
      };
    }
    const invalid = selections.filter((event) => !allowedChunks.has(String(event.target || "")));
    if (invalid.length > 0) {
      return {
        pass: false,
        evidence: invalid.slice(0, 3).map((event) => ({
          kind: "event",
          ref: `seq:${event.seq}`,
          quote: String(event.target || "")
        })),
        reason: `选中了题卡证据清单之外的切片（${invalid.map((event) => event.target).join("、")}）`,
        uncertain: false
      };
    }
    const distinctTargets = [...new Set(selections.map((event) => String(event.target || "")))];
    return {
      pass: true,
      evidence: selections.slice(0, 3).map((event) => ({
        kind: "event",
        ref: `seq:${event.seq}`,
        quote: String(event.target || "")
      })),
      reason: `选中 ${distinctTargets.length} 条证据，均在题卡证据清单内`,
      uncertain: false
    };
  }
});

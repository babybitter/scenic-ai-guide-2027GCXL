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
    const valid = selections.filter((event) => allowedChunks.has(String(event.target || "")));
    const invalid = selections.filter((event) => !allowedChunks.has(String(event.target || "")));
    // 任一选证命中题卡证据清单即视为选证正确（后续混选不否决已完成的正确查证）。
    if (valid.length > 0) {
      return {
        pass: true,
        evidence: valid.slice(0, 3).map((event) => ({
          kind: "event",
          ref: `seq:${event.seq}`,
          quote: String(event.target || "")
        })),
        reason: `选中 ${valid.length} 条题卡清单内证据${invalid.length > 0 ? `（另有 ${invalid.length} 条清单外选证）` : ""}`,
        uncertain: false
      };
    }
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
});

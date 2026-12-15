/**
 * @fileoverview R9.verify-happened：查证发生规则（V1）。
 * @description 确认稿之前必须发生查证动作（打开资料 / 检索 / 选证至少其一）；
 * 无确认稿事件（流程未走到确认稿）返回 uncertain 交由人工复核。
 */
import { registerRule } from "../registry.mjs";

/**
 * @description 查证类事件类型。
 * @type {ReadonlyArray<string>}
 */
const VERIFY_EVENT_TYPES = Object.freeze(["MAT_OPEN", "SEARCH", "EVID_SELECT"]);

registerRule({
  id: "R9.verify-happened",
  items: ["V1"],
  errorOnFail: null,
  description: "确认稿之前是否发生查证（打开资料/检索/选证）",
  appliesTo: () => true,
  /**
   * @param {object} ctx 评分上下文。
   * @returns {{pass: boolean, evidence: Array<object>, reason: string, uncertain: boolean}} 判定。
   */
  evaluate(ctx) {
    const events = ctx.events || [];
    const draftConfirm = events.find((event) => event.type === "DRAFT_CONFIRM");
    if (!draftConfirm) {
      return {
        pass: false,
        evidence: [],
        reason: "答卷内没有确认稿事件，无法判定查证顺序",
        uncertain: true
      };
    }
    const verifyEvents = events.filter(
      (event) => VERIFY_EVENT_TYPES.includes(event.type) && Number(event.seq) < Number(draftConfirm.seq)
    );
    if (verifyEvents.length === 0) {
      return {
        pass: false,
        evidence: [{ kind: "event", ref: `seq:${draftConfirm.seq}` }],
        reason: "确认稿之前没有任何查证动作（未打开资料、未检索、未选证据）",
        uncertain: false
      };
    }
    return {
      pass: true,
      evidence: verifyEvents.slice(0, 3).map((event) => ({ kind: "event", ref: `seq:${event.seq}` })),
      reason: `确认稿之前发生了 ${verifyEvents.length} 次查证`,
      uncertain: false
    };
  }
});

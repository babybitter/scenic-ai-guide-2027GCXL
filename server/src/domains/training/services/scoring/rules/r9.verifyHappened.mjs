/**
 * @fileoverview R9.verify-happened：查证发生规则（V1）。
 * @description 查证行为以"检索 / 选证"事件为准（打开资料仅是浏览，verify=False 的
 * 答卷也可能随机浏览资料页——T-215 校准：排除 MAT_OPEN 后与模拟口径完全对齐）。
 */
import { registerRule } from "../registry.mjs";

/**
 * @description 查证类事件类型。
 * @type {ReadonlyArray<string>}
 */
const VERIFY_EVENT_TYPES = Object.freeze(["SEARCH", "EVID_SELECT"]);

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
    const verifyEvents = events.filter((event) => VERIFY_EVENT_TYPES.includes(event.type));
    if (verifyEvents.length === 0) {
      return {
        pass: false,
        evidence: [],
        reason: "答卷内没有任何检索或选证动作",
        uncertain: false
      };
    }
    return {
      pass: true,
      evidence: verifyEvents.slice(0, 3).map((event) => ({ kind: "event", ref: `seq:${event.seq}` })),
      reason: `查证发生了 ${verifyEvents.length} 次（检索/选证）`,
      uncertain: false
    };
  }
});

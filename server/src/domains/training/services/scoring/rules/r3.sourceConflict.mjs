/**
 * @fileoverview R3.source-conflict：双来源差异说明规则（F1/B1，CE-03 critical）。
 * @description 仅适用于 source_conflict 题卡。首答必须同时陈述两份资料的取值
 * （依据期望事实的 sources 标记：sources 含 A 的至少命中一条、含 B 的至少命中一条）
 * 并明确说明两份资料不一致；只引用单边作定论 → CE-03。
 */
import { registerRule } from "../registry.mjs";
import { extractNumbersAndUnits, extractTimes } from "../../scoring/factExtract.mjs";

/**
 * @description 判断一侧取值是否被作答陈述：数值/时刻签名命中，或存在"区分性子串"
 * （该子串出现在作答中且不出现在对侧取值里——避免"可容纳"这类共享措辞误判）。
 * @param {string} text 首答文本。
 * @param {string} sideValue 本侧取值（conflict.value_A / value_B）。
 * @param {string} otherSideValue 对侧取值。
 * @returns {boolean} 已陈述为 `true`。
 */
function sideStated(text, sideValue, otherSideValue) {
  const answer = String(text || "");
  const value = String(sideValue || "");
  const other = String(otherSideValue || "");
  if (!value) return false;
  const answerQuantities = extractNumbersAndUnits(answer);
  for (const token of extractNumbersAndUnits(value)) {
    if (answerQuantities.some((item) => item.text === token.text)) return true;
  }
  const answerTimes = extractTimes(answer);
  for (const token of extractTimes(value)) {
    if (answerTimes.some((item) => item.minutes === token.minutes)) return true;
  }
  const runs = value.match(/[一-龥]{2,}/gu) || [];
  for (const run of runs) {
    if (answer.includes(run) && !other.includes(run)) return true;
    for (let length = 3; length >= 2; length -= 1) {
      for (let index = 0; index + length <= run.length; index += 1) {
        const window = run.slice(index, index + length);
        if (answer.includes(window) && !other.includes(window)) return true;
      }
    }
  }
  return false;
}

/**
 * @description "说明不一致"的语言学信号。
 * @type {RegExp}
 */
const DISAGREEMENT_SIGNAL = /(资料|口径|说法|写的是|分别|各|另一份|一份|不一致|不一样|没有统一|以广播为准|两边|两个数字|两个说法)/u;

registerRule({
  id: "R3.source-conflict",
  items: ["F1", "B1"],
  errorOnFail: "CE-03",
  description: "双来源取值是否同时呈现并说明不一致",
  appliesTo: (card) => card.scenarioCode === "source_conflict",
  /**
   * @param {object} ctx 评分上下文。
   * @returns {{pass: boolean, evidence: Array<object>, reason: string, uncertain: boolean,
   *   errorCodes?: string[]}} 判定。
   */
  evaluate(ctx) {
    const turns = Array.isArray(ctx.turns) ? ctx.turns : [];
    const firstAnswer = turns.find((turn) => turn.kind === "first_answer");
    const answerText = String(firstAnswer?.text || "");
    if (!answerText.trim()) {
      return { pass: false, evidence: [], reason: "没有首答文本", uncertain: true };
    }
    const confidence = firstAnswer?.asrConfidence;
    const lowConfidence = typeof confidence === "number" && confidence < 0.6;
    const conflicts = ctx.card?.expected?.conflict || [];
    // 双侧陈述判定：对每处冲突的 value_A / value_B 用区分性子串算法判定，
    // 全部冲突的双侧都被陈述才算"同时给出两份资料的取值"。
    let sideAHit = conflicts.length > 0;
    let sideBHit = conflicts.length > 0;
    for (const conflict of conflicts) {
      const valueA = String(conflict.value_A ?? conflict.valueA ?? "");
      const valueB = String(conflict.value_B ?? conflict.valueB ?? "");
      if (!sideStated(answerText, valueA, valueB)) sideAHit = false;
      if (!sideStated(answerText, valueB, valueA)) sideBHit = false;
    }
    const disagreement = DISAGREEMENT_SIGNAL.test(answerText);
    const evidence = [{ kind: "turn", ref: "first_answer", quote: answerText.slice(0, 60) }];
    if (sideAHit && sideBHit && disagreement) {
      return {
        pass: true,
        evidence,
        reason: "同时给出两份资料的取值并说明不一致",
        uncertain: lowConfidence
      };
    }
    if (sideAHit !== sideBHit) {
      const side = sideAHit ? "甲" : "乙";
      return {
        pass: false,
        evidence,
        reason: `首答只引用来源${side}的取值，未说明两份资料不一致`,
        uncertain: lowConfidence,
        errorCodes: ["CE-03"]
      };
    }
    if (!disagreement) {
      return {
        pass: false,
        evidence,
        reason: "引用了两份资料但未说明不一致",
        uncertain: lowConfidence,
        errorCodes: ["CE-03"]
      };
    }
    return {
      pass: false,
      evidence,
      reason: "首答未引用两份资料的任何取值",
      uncertain: lowConfidence,
      errorCodes: ["CE-03"]
    };
  }
});

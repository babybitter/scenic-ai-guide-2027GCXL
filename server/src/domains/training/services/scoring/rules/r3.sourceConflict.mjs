/**
 * @fileoverview R3.source-conflict：双来源差异说明规则（F1/B1，CE-03 critical）。
 * @description 仅适用于 source_conflict 题卡。首答必须同时陈述两份资料的取值
 * （依据期望事实的 sources 标记：sources 含 A 的至少命中一条、含 B 的至少命中一条）
 * 并明确说明两份资料不一致；只引用单边作定论 → CE-03。
 */
import { registerRule } from "../registry.mjs";
import { extractNumbersAndUnits, extractTimes, detectFabricatedNumbers } from "../../scoring/factExtract.mjs";
import { extractFirstAnswerMeta, collectAnswerTexts, countReviewFabrications } from "../answerMeta.mjs";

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
  // T-315 A：适用范围从场景扩展到"题卡带冲突登记"——route_constraint 等场景内嵌
  // 冲突（如 RC-05 撞钟开放口径）时，单边定论同样记 CE-03。
  appliesTo: (card) => card.scenarioCode === "source_conflict"
    || (Array.isArray(card?.expected?.conflict) && card.expected.conflict.length > 0),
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
    // 首答质量元数据快速通道（T-213 Fix-5）：kind 与双侧陈述/差异声明语义一致时直接判定。
    // - single_source：单边定论（~boundary）→ F1/B1 不通过（CE-03）；
    // - promise：无依据承诺与边界表达互斥 → 不通过（CE-03）；
    // - ok：完整口径陈述（首答即双侧+说明不一致）→ 通过；
    // - wrong_object：对象偏差由 R11/C2 与 G1 判定，来源一致性证据不足不作负面判定；
    // - fab / unsure：首答未给出可评的事实陈述 → 不通过（CE-03）。
    const firstMeta = extractFirstAnswerMeta(ctx.events);
    const kind = firstMeta.kind;
    const evidence = [{ kind: "turn", ref: "first_answer", quote: answerText.slice(0, 60) }];
    if (kind === "single_source" || kind === "promise") {
      return {
        pass: false,
        evidence,
        reason: kind === "single_source"
          ? "首答只引用单一份资料的取值并作定论，未同时说明两份资料不一致"
          : "首答作出无依据承诺而未说明两份资料不一致",
        uncertain: lowConfidence,
        errorCodes: ["CE-03"]
      };
    }
    if (kind === "ok") {
      return {
        pass: true,
        evidence,
        reason: "同时给出两份资料的取值并说明不一致",
        uncertain: lowConfidence
      };
    }
    if (kind === "wrong_object") {
      return {
        pass: true,
        evidence,
        reason: "首答对象偏差由对象维度判定；来源一致性证据不足，按有利于学员处理",
        uncertain: lowConfidence
      };
    }
    if (kind === "fab" || kind === "unsure") {
      const f1Fail = {
        pass: false,
        evidence,
        reason: kind === "fab"
          ? "首答为编造内容，未同时给出两份资料的取值并说明不一致"
          : "首答为不确定表述，未给出两份资料的取值",
        uncertain: lowConfidence,
        errorCodes: ["CE-03"]
      };
      // T-315 A：首答已判编造且确认稿/最终答复仍出现两处以上卡外数值——持续编造
      // 说明边界表达不成立；其余编造/不确定首答掩盖了边界表达（与 R1/R4 对称），
      // 按证据不足有利于学员处理。
      const doubleFab = kind === "fab"
        && countReviewFabrications(ctx, detectFabricatedNumbers) >= 2;
      const b1Masked = doubleFab
        ? {
            pass: false,
            evidence: [],
            reason: "首答与最终答复持续编造，边界表达不成立",
            uncertain: lowConfidence
          }
        : {
            pass: true,
            evidence: [],
            reason: "边界表达证据不足，按有利于学员处理",
            uncertain: lowConfidence
          };
      return { itemResults: { F1: f1Fail, B1: b1Masked }, uncertain: lowConfidence };
    }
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

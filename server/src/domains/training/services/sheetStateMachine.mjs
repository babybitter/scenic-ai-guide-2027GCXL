/**
 * @fileoverview 答卷九态状态机与交卷封存哈希（T-206，方案 2.1.4）。
 * @description
 * 状态与动作集中在一张 `TRANSITIONS` 表里：新增动作只改这张表。
 * 时间判定以服务端收到请求的时刻为准；交卷封存对事件序列的规范化 JSON 求 SHA-256
 * （确定性字段：seq/event_uid/type/actor/modality/target/payload_json/client_t_ms/server_ts）。
 * 本模块零 DB / 零网络依赖。
 */
import { createHash } from "node:crypto";

/**
 * @description 答卷全部合法状态。
 * @type {ReadonlyArray<string>}
 */
export const SHEET_STATES = Object.freeze([
  "INIT",
  "QUESTION",
  "AWAIT_FIRST_ANSWER",
  "FOLLOWUP",
  "VERIFY",
  "DRAFT_CONFIRMED",
  "FINAL_REPLIED",
  "SUBMITTED",
  "ABORTED"
]);

/**
 * @description 已封存状态（任何写操作一律拒绝）。
 * @type {ReadonlyArray<string>}
 */
export const SEALED_STATES = Object.freeze(["SUBMITTED", "ABORTED"]);

/**
 * @description 状态转移表：`动作 → { 来源状态 → 目标状态 }`。
 * 回退转移：修订确认稿（draft-revise）、重录最终答复（final-revise）。
 * @type {Readonly<Record<string, Readonly<Record<string, string>>>>}
 */
export const TRANSITIONS = Object.freeze({
  open: Object.freeze({ INIT: "QUESTION" }),
  "question-end": Object.freeze({ QUESTION: "AWAIT_FIRST_ANSWER" }),
  "first-answer": Object.freeze({ AWAIT_FIRST_ANSWER: "FOLLOWUP" }),
  "followup-end": Object.freeze({ FOLLOWUP: "VERIFY" }),
  "first-answer-skip-followup": Object.freeze({ AWAIT_FIRST_ANSWER: "VERIFY" }),
  "draft-confirm": Object.freeze({ VERIFY: "DRAFT_CONFIRMED" }),
  "draft-revise": Object.freeze({ DRAFT_CONFIRMED: "VERIFY" }),
  "final-reply": Object.freeze({ DRAFT_CONFIRMED: "FINAL_REPLIED" }),
  "final-revise": Object.freeze({ FINAL_REPLIED: "DRAFT_CONFIRMED" }),
  submit: Object.freeze({ FINAL_REPLIED: "SUBMITTED" }),
  abort: Object.freeze({
    INIT: "ABORTED",
    QUESTION: "ABORTED",
    AWAIT_FIRST_ANSWER: "ABORTED",
    FOLLOWUP: "ABORTED",
    VERIFY: "ABORTED",
    DRAFT_CONFIRMED: "ABORTED",
    FINAL_REPLIED: "ABORTED"
  })
});

/**
 * @description 不改变状态但允许发生的动作（校验、检索、登记、转交、澄清等）。
 * @type {Readonly<Record<string, ReadonlyArray<string>>>}
 */
export const SIDE_EFFECT_ACTIONS = Object.freeze({
  clarify: Object.freeze(["AWAIT_FIRST_ANSWER", "FOLLOWUP", "VERIFY"]),
  search: Object.freeze(["AWAIT_FIRST_ANSWER", "FOLLOWUP", "VERIFY", "DRAFT_CONFIRMED"]),
  pending: Object.freeze(["VERIFY", "DRAFT_CONFIRMED"]),
  transfer: Object.freeze(["VERIFY", "DRAFT_CONFIRMED"]),
  replay: Object.freeze(["QUESTION", "AWAIT_FIRST_ANSWER"])
});

/**
 * @description 交卷前必须出现的事件类型（record_complete 判定依据）。
 * @type {ReadonlyArray<string>}
 */
export const REQUIRED_EVENT_TYPES = Object.freeze([
  "ACK",
  "DH_UTTER_END",
  "FIRST_ANSWER",
  "DRAFT_CONFIRM",
  "FINAL_REPLY_SUBMIT",
  "SUBMIT"
]);

/**
 * @description 判断状态转移是否合法。
 * @param {string} state 当前状态。
 * @param {string} action 动作名。
 * @returns {string|null} 目标状态；不合法为 `null`。
 */
export function canTransition(state, action) {
  const rule = TRANSITIONS[String(action || "")];
  return rule ? rule[state] || null : null;
}

/**
 * @description 从事件行集合计算封存哈希（规范化 JSON 的 SHA-256，64 位小写 hex）。
 * 只使用确定性字段且按 seq 升序，避免入库后重算字段顺序漂移。
 * @param {Array<{seq: number, event_uid: string, type: string, actor: string, modality: string,
 *   target: string|null, payload_json: string|null, client_t_ms: number|null, server_ts: number}>} events 事件行。
 * @returns {string} 封存哈希。
 */
export function computeSealHash(events) {
  const normalized = (events || [])
    .slice()
    .sort((a, b) => Number(a.seq) - Number(b.seq))
    .map((event) => ({
      seq: Number(event.seq),
      event_uid: String(event.event_uid || ""),
      type: String(event.type || ""),
      actor: String(event.actor || ""),
      modality: String(event.modality || ""),
      target: event.target == null ? null : String(event.target),
      payload_json: event.payload_json == null ? null : String(event.payload_json),
      client_t_ms: event.client_t_ms == null ? null : Number(event.client_t_ms),
      server_ts: Number(event.server_ts)
    }));
  return createHash("sha256").update(JSON.stringify(normalized)).digest("hex");
}

/**
 * @description 校验答卷封存哈希：按当前事件序列重算并比对。
 * @param {{seal_hash: string|null}} sheet 答卷行。
 * @param {Array<object>} events 事件行集合。
 * @returns {boolean} 哈希一致为 `true`。
 */
export function verifySealHash(sheet, events) {
  if (!sheet?.seal_hash) return false;
  return computeSealHash(events) === sheet.seal_hash;
}

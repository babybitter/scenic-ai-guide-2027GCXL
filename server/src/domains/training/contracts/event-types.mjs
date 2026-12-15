/**
 * @fileoverview 实训域行为事件类型枚举（单一真源）。
 * @description 27 类事件与《调研与基线.md》4.5 节完全一致；服务端校验（T-207 normalizeEvent）、
 * 前端采集 SDK（T-312）与模拟数据导入（T-104）共用本枚举，新增事件类型只改这里。
 */

/**
 * @description 按类别分组的 27 类事件类型。
 * @type {Readonly<Record<string, readonly string[]>>}
 */
export const TRAINING_EVENT_GROUPS = Object.freeze({
  /** 数字人话语起止 */
  digitalHuman: ["DH_UTTER_START", "DH_UTTER_END"],
  /** 接收确认、回放请求与提示 */
  reception: ["ACK", "REPLAY_REQ", "HINT_SHOW"],
  /** 首答提交与追问触发 */
  answerAndFollowup: ["FIRST_ANSWER", "FU_TRIGGER"],
  /** 资料查证：打开资料、检索、选证据 */
  verification: ["MAT_OPEN", "SEARCH", "EVID_SELECT"],
  /** 确认稿、待核登记与转交 */
  disposition: ["DRAFT_CONFIRM", "PEND_REGISTER", "TRANSFER"],
  /** 作答采集（系统方式：录音与文字输入） */
  capture: ["REC_START", "REC_END", "TEXT_INPUT_START", "TEXT_SUBMIT"],
  /** 最终答复与交卷 */
  submission: ["FINAL_REPLY_SUBMIT", "SUBMIT"],
  /** 注意力监测 */
  attention: ["IDLE_15S", "TAB_BLUR", "TAB_FOCUS"],
  /** 传统考核方式（对照演练用） */
  traditional: ["ROLEPLAY_START", "AUDIO_REC_START", "AUDIO_REC_END", "PAPER_NOTE", "SCORE_SHEET_FILL"]
});

/**
 * @description 27 类事件的扁平冻结数组（单一真源，服务端校验用）。
 * @type {readonly string[]}
 */
export const TRAINING_EVENT_TYPES = Object.freeze(
  Object.values(TRAINING_EVENT_GROUPS).flat()
);

/**
 * @description 事件类型集合，供 O(1) 合法性判断。
 * @type {ReadonlySet<string>}
 */
export const TRAINING_EVENT_TYPE_SET = Object.freeze(new Set(TRAINING_EVENT_TYPES));

/**
 * @description 事件触发方枚举（与《扩展重构方案.md》2.1.5 节一致）。
 * @type {readonly string[]}
 */
export const TRAINING_EVENT_ACTORS = Object.freeze([
  "trainee",
  "visitor_digital_human",
  "system",
  "instructor"
]);

/**
 * @description 事件方式枚举。
 * @type {readonly string[]}
 */
export const TRAINING_EVENT_MODALITIES = Object.freeze(["voice", "text", "none"]);

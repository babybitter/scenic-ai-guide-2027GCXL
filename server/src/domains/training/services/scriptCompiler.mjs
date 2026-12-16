/**
 * @fileoverview 题卡对话脚本编译器（T-204）。
 * @description
 * 把题卡编译为纯函数节点集合 `{ ask, followup, personaAnswers, closing }`（方案 2.2.1），
 * 并提供学员端安全视图 `toTraineeSafeScript()` —— **白名单挑字段**，绝不向学员泄露
 * `expected`、`evidence`、`criticalErrorCodes`、`instructorNote`、追问触发条件等评分敏感字段。
 * 游客澄清问答 `matchPersonaClarification()` 只基于题卡 `visitor.answers` 预设问答对做
 * 关键词匹配，未命中统一兜底"这个我不清楚，你帮我查一下"；结业卷最多 3 次澄清。
 * 本模块零 DB / 零网络依赖，编译一份题卡远低于 1ms。
 */

/**
 * @description 游客语气 → 数字人情绪映射（与方案 2.2.1 情绪枚举对齐）。
 * @type {Readonly<Record<string, string>>}
 */
export const TONE_EMOTION_MAP = Object.freeze({
  neutral: "平静",
  anxious: "着急不安",
  hurried: "赶时间",
  tired: "疲惫",
  happy: "愉快"
});

/**
 * @description 情绪 → Live2D 默认动作建议（供 T-311 驱动器使用，此处仅随节点下发）。
 * @type {Readonly<Record<string, string>>}
 */
export const EMOTION_MOTION_MAP = Object.freeze({
  平静: "微笑-肯定点头",
  着急不安: "激动-左右摇晃说话",
  赶时间: "生气-双手叉腰",
  疲惫: "冷漠-看着你",
  愉快: "开心-眯眼笑点头"
});

/**
 * @description 未命中预设问答时的统一兜底句（方案 2.2.2）。
 * @type {string}
 */
export const PERSONA_FALLBACK_TEXT = "这个我不清楚，你帮我查一下";

/**
 * @description 达到澄清上限后的统一兜底句（方案 2.2.2）。
 * @type {string}
 */
export const PERSONA_OVER_LIMIT_TEXT = "你先帮我解决一下这个问题";

/**
 * @description 结业/复训卷（B 卷）每份答卷允许的澄清提问上限。
 * @type {number}
 */
export const MAX_CLARIFY_GRADUATION = 3;

/**
 * @description 练习/基线卷（A 卷）允许的澄清提问上限。
 * @type {number}
 */
export const MAX_CLARIFY_PRACTICE = 5;

/**
 * @description 结束语（与评分规则 R13 收束判定样例一致）。
 * @type {string}
 */
export const CLOSING_TEXT = "请问还有其他可以帮您的吗？";

/**
 * @description 语气归一化为情绪名（未知语气回退"平静"）。
 * @param {string} tone 题卡语气。
 * @returns {string} 情绪名。
 */
function toneToEmotion(tone) {
  return TONE_EMOTION_MAP[String(tone || "neutral")] || TONE_EMOTION_MAP.neutral;
}

/**
 * @description 把题卡编译为纯函数对话脚本节点集合。
 * @param {object} card 题卡（题库 JSON 原始形态或数据库规范化形态均可）。
 * @param {string} [card.id] 题卡编号（兼容 cardCode）。
 * @param {object} [card.visitor] 游客画像（question/tone/answers）。
 * @param {Array<{text: string, trigger: string}>} [card.follow_ups] 追问列表（兼容 followUps）。
 * @returns {{cardCode: string, ask: {nodeId: string, text: string, emotion: string, motion: string},
 *   followup: {nodeId: string, text: string, emotion: string, trigger: string}|null,
 *   personaAnswers: Array<{nodeId: string, forQuestion: string, text: string}>,
 *   closing: {nodeId: string, text: string}}} 编译结果。
 */
export function compileCardToScript(card) {
  const cardCode = String(card?.id ?? card?.cardCode ?? "").trim();
  const visitor = card?.visitor && typeof card.visitor === "object" ? card.visitor : {};
  const emotion = toneToEmotion(visitor.tone);
  const followUps = Array.isArray(card?.follow_ups) ? card.follow_ups : (Array.isArray(card?.followUps) ? card.followUps : []);
  const firstFollowUp = followUps.length > 0 ? followUps[0] : null;
  const answers = Array.isArray(visitor.answers) ? visitor.answers : [];
  return {
    cardCode,
    // T-315 H：开放资料范围（学员可见）透传给安全视图。
    openMaterials: Array.isArray(card?.open_materials)
      ? card.open_materials.map((item) => String(item))
      : Array.isArray(card?.openMaterials)
        ? card.openMaterials.map((item) => String(item))
        : [],
    ask: {
      nodeId: `${cardCode}:ask`,
      text: String(visitor.question || "").trim(),
      emotion,
      motion: EMOTION_MOTION_MAP[emotion] || EMOTION_MOTION_MAP["平静"]
    },
    followup: firstFollowUp
      ? {
          nodeId: `${cardCode}:followup`,
          text: String(firstFollowUp.text || "").trim(),
          emotion,
          trigger: String(firstFollowUp.trigger || "").trim()
        }
      : null,
    personaAnswers: answers.map((answer, index) => ({
      nodeId: `${cardCode}:persona:${index}`,
      forQuestion: String(answer?.forQuestion || answer?.keywords || "").trim(),
      text: String(answer?.text || "").trim()
    })),
    closing: {
      nodeId: `${cardCode}:closing`,
      text: CLOSING_TEXT
    }
  };
}

/**
 * @description 从对象中按白名单挑字段（学员端安全视图的唯一构造方式）。
 * @param {object} source 源对象。
 * @param {string[]} keys 白名单键。
 * @returns {object} 仅含白名单键的新对象。
 */
function pickFields(source, keys) {
  const result = {};
  for (const key of keys) {
    if (source && source[key] !== undefined) result[key] = source[key];
  }
  return result;
}

/**
 * @description 生成学员端安全脚本视图：白名单挑字段，剥离一切评分敏感字段。
 * 严格不包含 `expected` / `evidence` / `criticalErrorCodes` / `instructorNote` /
 * 追问 `trigger` 条件表达式。
 * @param {object} script `compileCardToScript()` 的输出。
 * @returns {{cardCode: string, ask: object, followup: object|null,
 *   personaAnswers: Array<object>, closing: object}} 学员端安全脚本。
 */
export function toTraineeSafeScript(script) {
  return {
    cardCode: String(script?.cardCode || ""),
    ask: pickFields(script?.ask, ["nodeId", "text", "emotion", "motion"]),
    followup: script?.followup
      ? pickFields(script.followup, ["nodeId", "text", "emotion"])
      : null,
    personaAnswers: (Array.isArray(script?.personaAnswers) ? script.personaAnswers : [])
      .map((answer) => pickFields(answer, ["nodeId", "forQuestion", "text"])),
    closing: pickFields(script?.closing, ["nodeId", "text"]),
    // T-315 H（P1）：本卡开放资料范围对学员可见（查证面板按卡显示标签、分来源检索），
    // 不属于评分敏感字段。compileCardToScript 透传 raw card.open_materials。
    openMaterials: Array.isArray(script?.openMaterials) ? script.openMaterials.slice() : []
  };
}

/**
 * @description 追问触发条件 → 首答元数据判定函数映射。
 * 触发器为题库冻结枚举（7 种 first_answer_* 条件）；判定只依赖显式布尔标志
 * 与首答分类 `kind`，不猜文本。
 * @type {Readonly<Record<string, (meta: object) => boolean>>}
 */
const TRIGGER_PREDICATES = Object.freeze({
  first_answer_lacks_scope: (meta) => meta.lacksScope === true || meta.kind === "scope_error",
  first_answer_single_source: (meta) => meta.singleSource === true || meta.kind === "single_source",
  first_answer_certain_promise: (meta) => meta.makesPromise === true || meta.kind === "promise",
  first_answer_no_boundary: (meta) => meta.noBoundary === true,
  first_answer_asks_child_boundary: (meta) => meta.asksChildBoundary === true,
  first_answer_conflates_scenic_area_time: (meta) => meta.conflatesAreaTime === true,
  first_answer_misses_constraint: (meta) => meta.missesConstraint === true
});

/**
 * @description 判定首答后是否触发追问：按题卡 follow_ups 顺序取第一个条件命中的追问节点。
 * @param {object} card 题卡。
 * @param {{kind?: string, lacksScope?: boolean, singleSource?: boolean, makesPromise?: boolean,
 *   noBoundary?: boolean, asksChildBoundary?: boolean, conflatesAreaTime?: boolean,
 *   missesConstraint?: boolean}} firstAnswerMeta 首答判定元数据。
 * @returns {{triggered: boolean, followUp: {text: string, trigger: string}|null}} 触发结果。
 */
export function shouldTriggerFollowUp(card, firstAnswerMeta = {}) {
  const followUps = Array.isArray(card?.follow_ups) ? card.follow_ups : (Array.isArray(card?.followUps) ? card.followUps : []);
  for (const followUp of followUps) {
    const trigger = String(followUp?.trigger || "").trim();
    const predicate = TRIGGER_PREDICATES[trigger];
    if (predicate && predicate(firstAnswerMeta)) {
      return { triggered: true, followUp: { text: String(followUp.text || ""), trigger } };
    }
  }
  return { triggered: false, followUp: null };
}

/**
 * @description 允许澄清的画像关键词（方案 2.2.2：出行类型、同行人数、情绪、时段、预约）。
 * @type {RegExp}
 */
const PERSONA_QUESTION_HINT = /(几位|多少人|人数|同行|几个人| family|家人|老人|孩子|小孩|婴儿|轮椅|婴儿车|情绪|着急|赶时间|时段|几点来的|下午|上午|预约|預約|订过|訂過|车位|座位|花费|预算|預算)/iu;

/**
 * @description 匹配学员澄清提问：仅基于题卡 `visitor.answers` 预设问答对做关键词匹配。
 * 命中返回预设回答；未命中返回统一兜底句；达到澄清上限（结业卷 3 次）返回催办句。
 * @param {object} card 题卡。
 * @param {string} questionText 学员的澄清提问原文。
 * @param {Array<{role?: string, text?: string}>} [history=[]] 本次答卷内已有的澄清对话轮次。
 * @param {{maxClarify?: number}} [options] 覆盖上限（缺省按卷别：B 卷 3 次、A 卷 5 次）。
 * @returns {{text: string, matched: boolean, overLimit: boolean, personaNodeId: string|null}} 匹配结果。
 */
export function matchPersonaClarification(card, questionText, history = [], options = {}) {
  const cardCode = String(card?.id ?? card?.cardCode ?? "").trim();
  const defaultMax = String(card?.paper) === "B" ? MAX_CLARIFY_GRADUATION : MAX_CLARIFY_PRACTICE;
  const maxClarify = Number.isFinite(Number(options.maxClarify)) && options.maxClarify > 0
    ? Number(options.maxClarify)
    : defaultMax;
  const asked = Array.isArray(history) ? history.length : 0;
  if (asked >= maxClarify) {
    return {
      text: PERSONA_OVER_LIMIT_TEXT,
      matched: false,
      overLimit: true,
      personaNodeId: `${cardCode}:persona:over-limit`
    };
  }
  const question = String(questionText || "").trim();
  const answers = Array.isArray(card?.visitor?.answers) ? card.visitor.answers : [];
  if (question) {
    for (const [index, answer] of answers.entries()) {
      const keywords = String(answer?.forQuestion || answer?.keywords || "")
        .split(/[|、，,\s/]+/u)
        .map((keyword) => keyword.trim())
        .filter((keyword) => keyword.length >= 2);
      if (keywords.some((keyword) => question.includes(keyword))) {
        return {
          text: String(answer?.text || "").trim() || PERSONA_FALLBACK_TEXT,
          matched: true,
          overLimit: false,
          personaNodeId: `${cardCode}:persona:${index}`
        };
      }
    }
    // 画像相关但未预设的问题仍由数字人统一兜底（绝不接入自由问答大模型）。
    if (answers.length === 0 && PERSONA_QUESTION_HINT.test(question)) {
      return {
        text: PERSONA_FALLBACK_TEXT,
        matched: false,
        overLimit: false,
        personaNodeId: `${cardCode}:persona:fallback`
      };
    }
  }
  return {
    text: PERSONA_FALLBACK_TEXT,
    matched: false,
    overLimit: false,
    personaNodeId: `${cardCode}:persona:fallback`
  };
}

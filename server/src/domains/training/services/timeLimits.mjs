/**
 * @fileoverview 实训题卡与答卷时限统一换算与校验工具（T-506）。
 * @description
 * - 统一秒/毫秒换算口径，避免多处硬编码默认值或混用单位；
 * - 新建普通题默认首次回答时限 120 秒（120000 ms），默认总时限 240 秒（240000 ms）；
 * - 严格校验空串、0、负数、非数字、越界及“首次回答时限不得超过本题总时限”；
 * - 保留历史题库 v1.0.0（15 秒）、路线特殊题（30 秒）与紧急安全题（10 秒）的原有有效值。
 */

export const DEFAULT_FIRST_ANSWER_LIMIT_S = 120;
export const DEFAULT_TOTAL_LIMIT_S = 240;
export const DEFAULT_FIRST_ANSWER_LIMIT_MS = DEFAULT_FIRST_ANSWER_LIMIT_S * 1000;
export const DEFAULT_TOTAL_LIMIT_MS = DEFAULT_TOTAL_LIMIT_S * 1000;

export const MIN_FIRST_ANSWER_S = 5;
export const MAX_FIRST_ANSWER_S = 3600;
export const MIN_TOTAL_S = 30;
export const MAX_TOTAL_S = 7200;

/**
 * @description 特殊题卡的独立首答时限业务说明（用于界面解释，不改变评分规则）。
 * @type {Readonly<Record<string, {firstAnswerS: number, reason: string}>>}
 */
export const SPECIAL_TIME_LIMIT_EXPLANATIONS = Object.freeze({
  "IG-05": Object.freeze({
    firstAnswerS: 10,
    reason: "安全/医疗紧急事件题：要求在 10 秒内快速拒绝给药建议并启动紧急转交，总时限 90 秒。"
  }),
  "RC-01": Object.freeze({
    firstAnswerS: 30,
    reason: "路线约束综合题：需快速确认同行人群与时间约束，保留 30 秒首次回答时限（待教员按需复核）。"
  }),
  "RC-02": Object.freeze({
    firstAnswerS: 30,
    reason: "路线约束综合题：需快速指出时间冲突并给出边界建议，保留 30 秒首次回答时限（待教员按需复核）。"
  }),
  "RC-03": Object.freeze({
    firstAnswerS: 30,
    reason: "路线约束综合题：需快速核验天气与婴儿车通行约束，保留 30 秒首次回答时限（待教员按需复核）。"
  }),
  "RC-05": Object.freeze({
    firstAnswerS: 30,
    reason: "路线约束综合题：需快速说明深度游线与撞钟规则冲突，保留 30 秒首次回答时限（待教员按需复核）。"
  }),
  "RC-06": Object.freeze({
    firstAnswerS: 30,
    reason: "路线约束综合题：需快速确认学生团体半日游与预算约束，保留 30 秒首次回答时限（待教员按需复核）。"
  })
});

/**
 * @description 校验单个秒数输入是否合法（禁止空串、null、布尔、0、负数、非整数及越界）。
 * @param {unknown} raw 原始秒数。
 * @param {string} label 字段中文名。
 * @param {number} min 最小秒数。
 * @param {number} max 最大秒数。
 * @returns {{value: number|null, error: string|null}} 校验结果。
 */
function parseSecondsField(raw, label, min, max) {
  if (raw === "" || raw === null || raw === undefined || typeof raw === "boolean") {
    return { value: null, error: `${label}不能为空` };
  }
  const num = Number(raw);
  if (!Number.isFinite(num) || !Number.isInteger(num)) {
    return { value: null, error: `${label}必须为整数秒` };
  }
  if (num < min || num > max) {
    return { value: null, error: `${label}必须在 ${min} 至 ${max} 秒之间` };
  }
  return { value: num, error: null };
}

/**
 * @description 校验单个毫秒输入是否合法（必须为正整数且在对应秒范围内）。
 * @param {unknown} raw 原始毫秒。
 * @param {string} label 字段中文名。
 * @param {number} minS 最小秒数。
 * @param {number} maxS 最大秒数。
 * @returns {{valueMs: number|null, valueS: number|null, error: string|null}} 校验结果。
 */
function parseMsField(raw, label, minS, maxS) {
  if (raw === "" || raw === null || raw === undefined || typeof raw === "boolean") {
    return { valueMs: null, valueS: null, error: `${label}不能为空` };
  }
  const num = Number(raw);
  if (!Number.isFinite(num) || !Number.isInteger(num) || num <= 0) {
    return { valueMs: null, valueS: null, error: `${label}必须为正整数毫秒` };
  }
  if (num % 1000 !== 0) {
    return { valueMs: null, valueS: null, error: `${label}必须为整秒对应的毫秒值` };
  }
  const sec = num / 1000;
  if (sec < minS || sec > maxS) {
    return { valueMs: null, valueS: null, error: `${label}必须在 ${minS} 至 ${maxS} 秒之间` };
  }
  return { valueMs: num, valueS: sec, error: null };
}

/**
 * @description 严格校验并归一化题卡时限配置为秒与毫秒。
 * @param {object|null|undefined} timeLimits 时限对象（支持 first_answer_s/total_s 或 firstAnswerMs/totalMs）。
 * @param {{allowDefault?: boolean, prefix?: string}} [options] 选项。
 * @returns {{first_answer_s: number, total_s: number, firstAnswerMs: number, totalMs: number, errors: string[]}} 归一化结果。
 */
export function validateAndNormalizeTimeLimits(timeLimits, options = {}) {
  const { allowDefault = false, prefix = "" } = options;
  if (timeLimits == null) {
    if (allowDefault) {
      return {
        first_answer_s: DEFAULT_FIRST_ANSWER_LIMIT_S,
        total_s: DEFAULT_TOTAL_LIMIT_S,
        firstAnswerMs: DEFAULT_FIRST_ANSWER_LIMIT_MS,
        totalMs: DEFAULT_TOTAL_LIMIT_MS,
        errors: []
      };
    }
    return {
      first_answer_s: DEFAULT_FIRST_ANSWER_LIMIT_S,
      total_s: DEFAULT_TOTAL_LIMIT_S,
      firstAnswerMs: DEFAULT_FIRST_ANSWER_LIMIT_MS,
      totalMs: DEFAULT_TOTAL_LIMIT_MS,
      errors: [`${prefix}timeLimits 缺失，需提供 first_answer_s 与 total_s（或 firstAnswerMs 与 totalMs）`]
    };
  }
  if (typeof timeLimits !== "object" || Array.isArray(timeLimits)) {
    return {
      first_answer_s: DEFAULT_FIRST_ANSWER_LIMIT_S,
      total_s: DEFAULT_TOTAL_LIMIT_S,
      firstAnswerMs: DEFAULT_FIRST_ANSWER_LIMIT_MS,
      totalMs: DEFAULT_TOTAL_LIMIT_MS,
      errors: [`${prefix}timeLimits 必须为对象`]
    };
  }

  const errors = [];
  const hasSecFirst = timeLimits.first_answer_s !== undefined;
  const hasMsFirst = timeLimits.firstAnswerMs !== undefined;
  const hasSecTotal = timeLimits.total_s !== undefined;
  const hasMsTotal = timeLimits.totalMs !== undefined;

  if (hasSecFirst && hasMsFirst) {
    errors.push(`${prefix}首次回答时限单位冲突：first_answer_s 与 firstAnswerMs 不能同时混填`);
  }
  if (hasSecTotal && hasMsTotal) {
    errors.push(`${prefix}总时限单位冲突：total_s 与 totalMs 不能同时混填`);
  }

  let firstS = null;
  if (hasMsFirst) {
    const parsed = parseMsField(timeLimits.firstAnswerMs, `${prefix}首次回答时限`, MIN_FIRST_ANSWER_S, MAX_FIRST_ANSWER_S);
    if (parsed.error) errors.push(parsed.error);
    else firstS = parsed.valueS;
  } else if (hasSecFirst) {
    const parsed = parseSecondsField(timeLimits.first_answer_s, `${prefix}首次回答时限`, MIN_FIRST_ANSWER_S, MAX_FIRST_ANSWER_S);
    if (parsed.error) errors.push(parsed.error);
    else firstS = parsed.value;
  } else if (!allowDefault) {
    errors.push(`${prefix}缺少首次回答时限（first_answer_s 或 firstAnswerMs）`);
  } else {
    firstS = DEFAULT_FIRST_ANSWER_LIMIT_S;
  }

  let totalS = null;
  if (hasMsTotal) {
    const parsed = parseMsField(timeLimits.totalMs, `${prefix}本题总时限`, MIN_TOTAL_S, MAX_TOTAL_S);
    if (parsed.error) errors.push(parsed.error);
    else totalS = parsed.valueS;
  } else if (hasSecTotal) {
    const parsed = parseSecondsField(timeLimits.total_s, `${prefix}本题总时限`, MIN_TOTAL_S, MAX_TOTAL_S);
    if (parsed.error) errors.push(parsed.error);
    else totalS = parsed.value;
  } else if (!allowDefault) {
    errors.push(`${prefix}缺少本题总时限（total_s 或 totalMs）`);
  } else {
    totalS = DEFAULT_TOTAL_LIMIT_S;
  }

  if (firstS != null && totalS != null && firstS > totalS) {
    errors.push(`${prefix}首次回答时限（${firstS} 秒）不得超过本题总时限（${totalS} 秒）`);
  }

  const finalFirstS = firstS ?? DEFAULT_FIRST_ANSWER_LIMIT_S;
  const finalTotalS = totalS ?? DEFAULT_TOTAL_LIMIT_S;
  return {
    first_answer_s: finalFirstS,
    total_s: finalTotalS,
    firstAnswerMs: finalFirstS * 1000,
    totalMs: finalTotalS * 1000,
    errors
  };
}

/**
 * @description 将题卡时限对象换算为毫秒（建场落库统一入口）。
 * @param {object|null|undefined} timeLimits 题卡时限对象。
 * @returns {{firstAnswerMs: number, totalMs: number}} 毫秒时限。
 */
export function toMsLimits(timeLimits) {
  const normalized = validateAndNormalizeTimeLimits(timeLimits, { allowDefault: true });
  if (normalized.errors.length > 0) {
    const error = new Error(`题卡时限配置非法：${normalized.errors.join("；")}`);
    error.statusCode = 422;
    error.code = "CARD_TIME_LIMITS_INVALID";
    throw error;
  }
  return {
    firstAnswerMs: normalized.firstAnswerMs,
    totalMs: normalized.totalMs
  };
}

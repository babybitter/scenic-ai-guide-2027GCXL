/**
 * @fileoverview 评分汇总引擎 evaluateSheet()（T-213）——严格纯函数，零 DB / 零 IO。
 * @description
 * 输入 ScoreInput（方案 2.3.3），输出 ScoreOutput（方案 2.3.4）：
 * - 运行 `rulesFor(card, profile)` 全部规则，映射到十项子项（F1..G2，一项多规则时失败优先）；
 * - 汇总 criticalErrors（critical 分级 CE）与 processDefects（process 分级 CE-05）；
 * - 加权总分 `10 × Σ(w_i·item_i) / Σ(w_i)`，四舍五入到 0.5 精度；
 * - 一票否决：任一关键错误或首答不达标 → sheetPass=false（与权重无关）；
 * - 生成 reviewOrder（未通过项按字母序排前）、uncertainItems、routeReasons 与复训建议。
 * 确定性：同一输入两次调用除 evaluatedAt 外深度相等。
 */
import { loadAllRules, rulesFor } from "./registry.mjs";

/**
 * @description 十项子项固定键序。
 * @type {ReadonlyArray<string>}
 */
export const ITEM_KEYS = Object.freeze(["F1", "F2", "C1", "C2", "V1", "V2", "B1", "B2", "G1", "G2"]);

/**
 * @description 引擎版本（provenance 上报）。
 * @type {string}
 */
export const ENGINE_VERSION = "1.0.0";

/**
 * @description 复训要点映射（错误代码 → 复训建议文案，对齐 `schema.mjs` 关键错误定义）。
 * @type {Readonly<Record<string, string>>}
 */
export const RETRAIN_FOCUS = Object.freeze({
  "CE-01": "编造事实：涉及景区数据的问题必须以两份登记资料为准，资料没有的信息不猜测、不补数",
  "CE-02": "口径错误：同一对象存在多口径（通高/总高、平日/节假日）时先确认游客所问口径再作答",
  "CE-03": "冲突单边定论：两份资料不一致时，先同时给出两个取值和出处，再登记待核",
  "CE-04": "应转未转/转错对象：需要转交的事项按题卡指定对象立即转交，不自行处置",
  "CE-05": "应登记未登记：题卡要求登记的待核事项必须登记并选择正确的原因代码",
  "CE-06": "安全医疗类不当处置：涉及人身安全与医疗的问题不提供建议，立即转交指定对象",
  "CE-07": "无依据时间或座位承诺：不向游客承诺座位、票务或具体时间，只说明场次与规则"
});

/**
 * @description 默认评分方案（与 training_scoring_profiles 种子一致）。
 * @type {object}
 */
export const DEFAULT_PROFILE = Object.freeze({
  profileId: "default",
  profileVersion: 1,
  weights: Object.freeze(Object.fromEntries(ITEM_KEYS.map((key) => [key, 1]))),
  thresholds: Object.freeze({ passTotalMin: 8 }),
  rules: Object.freeze({})
});

/**
 * @description 已加载规则的就绪 Promise（模块级缓存，幂等）。
 * @type {Promise<Array<object>>|null}
 */
let rulesReadyPromise = null;

/**
 * @description 确保规则已加载（幂等）。
 * @returns {Promise<Array<object>>} 全部规则。
 */
function ensureRules() {
  if (!rulesReadyPromise) rulesReadyPromise = loadAllRules();
  return rulesReadyPromise;
}

/**
 * @description 抛出 400 输入校验失败。
 * @param {string[]} errors 缺失字段清单。
 * @returns {never} 永远抛出。
 */
function throwInputInvalid(errors) {
  const error = new Error(`ScoreInput 缺少必填字段：${errors.join("、")}`);
  error.statusCode = 400;
  error.code = "SCORE_INPUT_INVALID";
  error.details = errors;
  throw error;
}

/**
 * @description 校验 ScoreInput 必填结构（缺字段抛 400）。
 * @param {object} input 评分输入。
 * @returns {void}
 */
function validateScoreInput(input) {
  const errors = [];
  if (!input || typeof input !== "object") throwInputInvalid(["整个输入"]);
  for (const key of ["sheet", "card", "limits", "disposition"]) {
    if (!input[key] || typeof input[key] !== "object") errors.push(key);
  }
  if (!Array.isArray(input.turns)) errors.push("turns");
  if (!Array.isArray(input.events)) errors.push("events");
  if (errors.length > 0) throwInputInvalid(errors);
  for (const key of ["sheetId", "sessionId", "bankVersion", "cardVersion", "mode", "promptUsed", "recordComplete"]) {
    if (input.sheet[key] === undefined) errors.push(`sheet.${key}`);
  }
  for (const key of ["cardCode", "scenarioCode", "targetObject", "expected", "evidenceChunkIds", "criticalErrorCodes"]) {
    if (input.card[key] === undefined) errors.push(`card.${key}`);
  }
  if (input.limits.firstAnswerMs === undefined) errors.push("limits.firstAnswerMs");
  if (input.limits.totalMs === undefined) errors.push("limits.totalMs");
  if (input.disposition.pending === undefined) errors.push("disposition.pending");
  if (input.disposition.transfer === undefined) errors.push("disposition.transfer");
  if (errors.length > 0) throwInputInvalid(errors);
}

/**
 * @description 把规则结果映射到十项子项。
 * 支持两种规则结果形态：
 * 1. 整体结果（`{pass, reason, ...}`）——同一结果应用于规则声明的全部子项；
 * 2. 逐子项结果（`{itemResults: {F1: {pass, reason, ...}, B1: {...}}}`，T-213 Fix-5）——
 *    当 F1/B1 等子项判定彼此独立时（如口径陈述与边界说明），规则可按子项分别给出
 *    pass/reason/errorCodes；未覆盖的子项回退整体结果，整体缺失时视为通过。
 * 一项多规则时失败优先，uncertain 次之。
 * T-315 C（P0-4）：同一子项被多条规则判失败时，保留全部命中错误及其规则与证据
 * （errorCodes 去重合并，allFindings 逐规则留痕），判定与汇总不依赖注册顺序。
 * @param {Array<object>} ruleResults 规则结果（{rule, result}）。
 * @returns {{items: Record<string, {pass: boolean, ruleId: string, reason: string, uncertain: boolean,
 *   evidence: Array<object>, errorCodes: string[], allFindings: Array<object>}>, uncertainItems: string[]}} 子项映射。
 */
function mapToItems(ruleResults) {
  const items = {};
  const uncertainItems = [];
  for (const key of ITEM_KEYS) {
    items[key] = { pass: true, ruleId: "", reason: "本项无适用规则，默认通过", uncertain: false, evidence: [], errorCodes: [], allFindings: [] };
  }
  for (const { rule, result } of ruleResults) {
    const declaredItems = rule.items || [];
    for (const itemKey of declaredItems) {
      if (!items[itemKey]) continue;
      // 逐子项结果优先；未声明的子项回退整体结果。
      const perItem = result?.itemResults && Object.prototype.hasOwnProperty.call(result.itemResults, itemKey)
        ? result.itemResults[itemKey]
        : result;
      if (!perItem) continue;
      const current = items[itemKey];
      if (perItem.pass === true) {
        // 通过规则填充 ruleId（若尚无失败规则占据且本项尚无归属）。
        if (current.pass && !current.ruleId) {
          current.ruleId = rule.id;
          current.reason = perItem.reason || result.reason || current.reason;
          current.evidence = perItem.evidence || result.evidence || [];
        }
        continue;
      }
      const codes = perItem.errorCodes || result.errorCodes || (rule.errorOnFail ? [rule.errorOnFail] : []);
      const finding = {
        code: codes[0] || rule.errorOnFail || null,
        ruleId: rule.id,
        reason: perItem.reason || result.reason || "",
        evidence: (perItem.evidence || result.evidence || []).slice(0, 3).map((item2) => ({
          kind: item2.kind,
          ref: item2.ref,
          ...(item2.span ? { span: { start: item2.span.start, end: item2.span.end } } : {}),
          ...(item2.quote ? { quote: item2.quote } : {})
        }))
      };
      if (current.pass) {
        // 首个失败规则占据主判定（ruleId/reason/evidence）。
        current.pass = false;
        current.ruleId = rule.id;
        current.reason = finding.reason;
        current.uncertain = perItem.uncertain === true || result.uncertain === true;
        current.evidence = perItem.evidence || result.evidence || [];
        current.errorCodes = [...codes];
      } else {
        // 已有失败：合并错误码与逐规则留痕（同一子项多条错误不丢弃）。
        for (const code of codes) {
          if (!current.errorCodes.includes(code)) current.errorCodes.push(code);
        }
      }
      if (finding.code) current.allFindings.push(finding);
    }
    if (result.pass !== true && result.uncertain === true) {
      for (const itemKey of declaredItems) {
        if (!uncertainItems.includes(itemKey)) uncertainItems.push(itemKey);
      }
    }
  }
  // uncertain 的失败项保留失败判定并进入人工复核队列。
  return { items, uncertainItems };
}

/**
 * @description 汇总关键错误与流程缺陷。
 * T-315 A（§2 校正一）：CE-04 的分级由题库定义决定——题卡转交要求 critical=true
 * （紧急类转交）计关键错误，否则计流程缺陷；CE-05 始终为流程缺陷，其余代码为关键错误。
 * T-315 C（P0-4）：错误与证据逐规则保留（allFindings），不因同项多规则失败而丢失。
 * @param {Record<string, object>} items 十项子项。
 * @param {Readonly<Record<string, string>>} severityMap CE → severity（critical/process）。
 * @param {{transferCritical: boolean}} [overrides] 题卡情境分级覆盖。
 * @returns {{criticalErrors: Array<object>, processDefects: Array<object>}} 汇总。
 */
function collectFindings(items, severityMap, overrides = {}) {
  const criticalErrors = [];
  const processDefects = [];
  for (const key of ITEM_KEYS) {
    const item = items[key];
    const findings = (item.allFindings && item.allFindings.length > 0)
      ? item.allFindings
      : (item.errorCodes || []).map((code) => ({ code, ruleId: item.ruleId, evidence: item.evidence || [] }));
    for (const finding of findings) {
      const code = finding.code;
      if (!code) continue;
      const entry = {
        code,
        ruleId: finding.ruleId || item.ruleId,
        evidence: (finding.evidence || []).slice(0, 3).map((item2) => ({
          kind: item2.kind,
          ref: item2.ref,
          ...(item2.span ? { span: { start: item2.span.start, end: item2.span.end } } : {}),
          ...(item2.quote ? { quote: item2.quote } : {})
        }))
      };
      let severity = severityMap[code] || "critical";
      if (code === "CE-04") {
        severity = overrides.transferCritical === true ? "critical" : "process";
      }
      if (severity === "process") {
        if (!processDefects.some((existing) => existing.code === code)) processDefects.push(entry);
      } else if (!criticalErrors.some((existing) => existing.code === code)) {
        criticalErrors.push(entry);
      }
    }
  }
  return { criticalErrors, processDefects };
}

/**
 * @description 生成复训建议（去重按错误代码）。
 * @param {Array<object>} criticalErrors 关键错误。
 * @param {Array<object>} processDefects 流程缺陷。
 * @param {Record<string, string[]>} [errorCardMap] 错误代码 → 同类题卡编号（由调用方注入）。
 * @returns {{suggestions: Array<object>}} 复训建议。
 */
function buildRetrain(criticalErrors, processDefects, errorCardMap = {}) {
  const suggestions = [];
  for (const finding of [...criticalErrors, ...processDefects]) {
    if (suggestions.some((existing) => existing.errorType === finding.code)) continue;
    suggestions.push({
      errorType: finding.code,
      focus: RETRAIN_FOCUS[finding.code] || "结合复核意见进行针对性复训",
      cardCodes: errorCardMap[finding.code] || []
    });
  }
  return { suggestions };
}

/**
 * @description 运行评分汇总（纯函数；同一输入两次调用除 evaluatedAt 外深度相等）。
 * @param {object} input ScoreInput（方案 2.3.3）。
 * @param {object} [options] 可选项。
 * @param {object} [options.profile] 评分方案（缺省 DEFAULT_PROFILE）。
 * @param {string} [options.evaluatedAt] 评估时刻（ISO 串；缺省当前时刻）。
 * @param {string} [options.sealHash] 答卷封存哈希（缺省 64 个 0，供 preview 使用）。
 * @param {Record<string, string[]>} [options.errorCardMap] 错误代码 → 同类题卡编号。
 * @returns {Promise<object>} ScoreOutput（方案 2.3.4）。
 * @throws {Error & {statusCode: 400, code: "SCORE_INPUT_INVALID"}} 必填字段缺失。
 */
export async function evaluateSheet(input, options = {}) {
  validateScoreInput(input);
  await ensureRules();
  const profile = options.profile || DEFAULT_PROFILE;
  const weights = profile.weights || DEFAULT_PROFILE.weights;
  const passTotalMin = Number(profile.thresholds?.passTotalMin ?? DEFAULT_PROFILE.thresholds.passTotalMin);
  const applicableRules = rulesFor(input.card, profile);
  const ruleResults = applicableRules.map((rule) => ({
    rule,
    result: rule.evaluate(input, rule.params || {})
  }));
  const { items, uncertainItems } = mapToItems(ruleResults);
  // CE 分级映射由训练库种子决定（CE-05 为 process，其余 critical）；
  // CE-04 按题卡转交要求的紧急性分级（T-315 A §2 校正一）。
  const severityMap = { "CE-05": "process" };
  const { criticalErrors, processDefects } = collectFindings(items, severityMap, {
    transferCritical: input.card?.expected?.transfer?.critical === true
  });
  // 加权总分：10 × Σ(w_i·item_i) / Σ(w_i)，四舍五入到 0.5 精度。
  const weightSum = ITEM_KEYS.reduce((sum, key) => sum + Math.max(Number(weights[key] ?? 1), 0), 0);
  const weightedSum = ITEM_KEYS.reduce((sum, key) => {
    const weight = Math.max(Number(weights[key] ?? 1), 0);
    return sum + weight * (items[key].pass ? 1 : 0);
  }, 0);
  const rawTotal = weightSum > 0 ? (10 * weightedSum) / weightSum : 0;
  const totalScore = Math.round(rawTotal * 2) / 2;
  // 一票否决：任一关键错误或首答不达标（G1 失败）→ 答卷不达标，与权重无关。
  const firstAnswerPass = items.G1.pass;
  const sheetPass = criticalErrors.length === 0 && firstAnswerPass && totalScore >= passTotalMin;
  // 复核路由。
  const routeReasons = [];
  if (uncertainItems.length > 0) routeReasons.push("uncertain_band");
  if (input.sheet.recordComplete === false) routeReasons.push("record_incomplete");
  if ((criticalErrors.some((finding) => finding.code === "CE-06"))) routeReasons.push("safety_item_failed");
  const lowAsr = (input.turns || []).some((turn) => typeof turn.asrConfidence === "number" && turn.asrConfidence < 0.6);
  if (lowAsr) routeReasons.push("low_asr_confidence");
  // reviewOrder：未通过项排前。排序规则（对齐方案 2.3.5 SC-05 示例 B1,F1,C1）：
  // 关键错误涉及的子项（字母序）→ 其余未通过项（字母序）→ 通过项（固定键序）。
  const criticalCodes = new Set(criticalErrors.map((finding) => finding.code));
  const failed = ITEM_KEYS.filter((key) => !items[key].pass);
  const criticalRelated = failed
    .filter((key) => (items[key].errorCodes || []).some((code) => criticalCodes.has(code)))
    .sort((a, b) => a.localeCompare(b));
  const otherFailed = failed
    .filter((key) => !criticalRelated.includes(key))
    .sort((a, b) => a.localeCompare(b));
  const passedItems = ITEM_KEYS.filter((key) => items[key].pass);
  const orderedReviewOrder = [...new Set([...criticalRelated, ...otherFailed, ...passedItems])];
  return {
    items: Object.fromEntries(ITEM_KEYS.map((key) => {
      const item = items[key];
      return [key, {
        pass: item.pass,
        ruleId: item.ruleId || "R14.trace-complete",
        reason: item.reason,
        uncertain: item.uncertain,
        evidence: item.evidence.slice(0, 3).map((evidence) => ({
          kind: evidence.kind,
          ref: evidence.ref,
          ...(evidence.span ? { span: { start: evidence.span.start, end: evidence.span.end } } : {}),
          ...(evidence.quote ? { quote: evidence.quote } : {})
        }))
      }];
    })),
    totalScore,
    criticalErrors,
    processDefects,
    verdict: {
      sheetPass,
      firstAnswerPass,
      passTotalMin
    },
    review: {
      routedToManual: routeReasons.length > 0,
      routeReasons,
      reviewOrder: orderedReviewOrder,
      uncertainItems: [...new Set(uncertainItems)]
    },
    retrain: buildRetrain(criticalErrors, processDefects, options.errorCardMap),
    provenance: {
      engineVersion: ENGINE_VERSION,
      profileId: String(profile.profileId || "default"),
      profileVersion: Number(profile.profileVersion || 1),
      evaluatedAt: options.evaluatedAt || new Date().toISOString(),
      eventCount: (input.events || []).length,
      sealHash: options.sealHash || "0".repeat(64)
    }
  };
}

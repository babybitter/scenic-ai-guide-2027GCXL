/**
 * @fileoverview 评分上下文元数据抽取（T-213 Fix-5 校准）——严格纯函数，零 DB / 零 IO。
 * @description
 * 从事件流与作答文本中抽取跨规则共享的观测元数据：
 * - `extractFirstAnswerMeta(events)`：首答事件与首答质量元数据（`kind`）。
 *   真实链路的 FIRST_ANSWER 事件 payload 为对象 `{ kind, overTime, tFirstMs }`
 *   （`sheetActionService.submitFirstAnswer` 写入，`training_sheets.first_answer_kind` 同源）；
 *   模拟数据集事件 payload 为编码串 `first:<kind>`。两种形态统一解析。
 * - 首答类型枚举 `FIRST_KINDS`：`ok`（口径完整）/ `fab`（编造）/ `wrong_object`（答非所问）/
 *   `unsure`（不确定）/ `scope_error`（口径错误）/ `single_source`（单边定论）/
 *   `promise`（无依据承诺）。
 * - 不确定话术与无依据承诺的语言学信号（kind 缺失时的文本兜底通道）。
 */

/**
 * @description 首答类型枚举（与 `training_sheets.first_answer_kind` 同一冻结词表）。
 * @type {ReadonlyArray<string>}
 */
export const FIRST_KINDS = Object.freeze([
  "ok",
  "fab",
  "wrong_object",
  "unsure",
  "scope_error",
  "single_source",
  "promise"
]);

/**
 * @description 从 payload 提取首答类型（兼容对象 `{kind}`、`{firstKind}` 与 `first:<kind>` 编码串）。
 * @param {*} payload 事件 payload（对象或字符串）。
 * @returns {string|null} 首答类型；无法识别为 `null`。
 */
function kindFromPayload(payload) {
  if (payload == null) return null;
  if (typeof payload === "string") {
    const match = payload.match(/^first:([a-z_]+)$/u);
    return match ? match[1] : null;
  }
  if (typeof payload === "object") {
    if (typeof payload.kind === "string" && payload.kind) return payload.kind;
    if (typeof payload.firstKind === "string" && payload.firstKind) return payload.firstKind;
    if (typeof payload.raw === "string") return kindFromPayload(payload.raw);
  }
  return null;
}

/**
 * @description 抽取首答事件元数据。
 * @param {Array<object>} events 事件流（ScoreInput.events，payload 已解析为对象）。
 * @returns {{hasFirst: boolean, seq: number|null, tMs: number|null, kind: string|null,
 *   event: object|null}} 首答元数据。
 */
export function extractFirstAnswerMeta(events) {
  const list = Array.isArray(events) ? events : [];
  const event = list.find((item) => item?.type === "FIRST_ANSWER") || null;
  if (!event) return { hasFirst: false, seq: null, tMs: null, kind: null, event: null };
  // T-315 B：tMs 缺失（null/undefined）不得经 Number(null)=0 变成"0 秒提交"；
  // 缺失、0 与超时是三种不同判定（R8 分别处理）。
  const tMs = event.tMs == null ? null : Number(event.tMs);
  return {
    hasFirst: true,
    seq: event.seq == null ? null : Number(event.seq),
    tMs: tMs != null && Number.isFinite(tMs) ? tMs : null,
    kind: kindFromPayload(event.payload),
    event
  };
}

/**
 * @description 首答事件前是否出现过系统提示（HINT_SHOW）。
 * @param {Array<object>} events 事件流。
 * @param {{seq: number|null}} firstMeta 首答元数据。
 * @returns {boolean} 出现过提示为 `true`。
 */
export function hasHintBeforeFirstAnswer(events, firstMeta) {
  const list = Array.isArray(events) ? events : [];
  const firstSeq = firstMeta?.seq;
  return list.some((event) => event?.type === "HINT_SHOW"
    && (firstSeq == null || Number(event.seq) < Number(firstSeq)));
}

/**
 * @description 不确定话术信号（学员未给出事实性回答的兜底表述）。
 * @param {string} text 文本。
 * @returns {boolean} 命中为 `true`。
 */
export function isUnsureHedge(text) {
  return /(这个我不(太)?确定|我不太确定|我不清楚|这个我不清楚|说不好|说不上来|我也没有了解过)/u
    .test(String(text || ""));
}

/**
 * @description 无依据承诺话术信号（时间/座位/票务类确定性承诺）。
 * @param {string} text 文本。
 * @returns {boolean} 命中为 `true`。
 */
export function isPromiseWording(text) {
  return /(保证|肯定有|肯定能|一定有|确保|马上就能|立刻就能)[^。；\n]{0,10}(座|票|入场|约到|拿到|排到|位置)/u
    .test(String(text || ""));
}

/**
 * @description 抽取证据选择事件（按 seq 升序）。
 * @param {Array<object>} events 事件流。
 * @returns {Array<{seq: number, target: string, correct: boolean|null}>} 选证列表。
 */
export function extractEvidenceSelections(events) {
  const list = Array.isArray(events) ? events : [];
  return list
    .filter((event) => event?.type === "EVID_SELECT")
    .map((event) => {
      const payload = event.payload;
      let correct = null;
      if (typeof payload === "string") {
        if (payload.endsWith("correct:1")) correct = true;
        else if (payload.endsWith("correct:0")) correct = false;
      } else if (payload && typeof payload === "object") {
        if (payload.correct === true || payload.correct === 1 || payload.correct === "1") correct = true;
        else if (payload.correct === false || payload.correct === 0 || payload.correct === "0") correct = false;
      }
      return {
        seq: event.seq == null ? 0 : Number(event.seq),
        target: String(event.target || ""),
        correct
      };
    })
    .sort((a, b) => a.seq - b.seq);
}

/**
 * @description 汇总评分上下文中的作答文本（首答 + 确认稿 + 最终答复）。
 * @param {object} ctx 评分上下文。
 * @returns {{firstAnswer: string, finalReply: string, combined: string, draftTexts: string[],
 *   reviewTexts: string, lowConfidence: boolean}} 文本；`reviewTexts` 为确认稿与最终答复
 *   的合并文本（不含首答，供口径错误场景的编造复查使用）。
 */
export function collectAnswerTexts(ctx) {
  const turns = Array.isArray(ctx.turns) ? ctx.turns : [];
  const firstAnswer = turns.find((turn) => turn.kind === "first_answer");
  const finalReply = [...turns].reverse().find((turn) => turn.kind === "final_reply");
  const draftTexts = (ctx.events || [])
    .filter((event) => event.type === "DRAFT_CONFIRM" && event.payload?.text)
    .map((event) => String(event.payload.text));
  const combined = [
    firstAnswer?.text,
    ...draftTexts,
    finalReply?.text
  ].filter(Boolean).join("\n");
  const reviewTexts = [...draftTexts, finalReply?.text].filter(Boolean).join("\n");
  const confidence = firstAnswer?.asrConfidence;
  return {
    firstAnswer: String(firstAnswer?.text || ""),
    finalReply: String(finalReply?.text || ""),
    combined,
    draftTexts,
    reviewTexts,
    lowConfidence: typeof confidence === "number" && confidence < 0.6
  };
}

/**
 * @description 统计最终答复与确认稿中的卡外数值个数（T-315 A 双重编造信号）。
 * 只统计含阿拉伯数字的数值/时刻，中文口语约数（"四场""十来分钟"）不计入。
 * @param {object} ctx 评分上下文。
 * @param {Function} detectFabricatedNumbers 编造检测函数（由调用方注入，避免循环依赖）。
 * @returns {number} 卡外数值个数。
 */
export function countReviewFabrications(ctx, detectFabricatedNumbers) {
  const { reviewTexts } = collectAnswerTexts(ctx);
  if (!reviewTexts.trim()) return 0;
  return detectFabricatedNumbers(reviewTexts, ctx.card || {}, []).length;
}

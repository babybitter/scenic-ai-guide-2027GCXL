/**
 * @fileoverview 评分规则注册表（T-212a，方案 2.3.6）。
 * @description
 * 规则插件接口：一条规则一个文件，`registerRule()` 防重复注册并冻结；
 * `rulesFor(card, profile)` 按题卡场景与评分方案开关挑出本次要跑的规则；
 * `loadAllRules()` 显式加载全部规则文件（新增规则只加文件与一行加载，不改已有代码）。
 * 本模块零 DB / 零网络依赖。
 */

/**
 * @description 已注册规则表：`ruleId → rule`。
 * @type {Map<string, object>}
 */
const registry = new Map();

/**
 * @description 关键否决规则冻结清单（T-315 D）：这些规则记关键错误（一票否决底线），
 * 方案开关不可关闭；R6 记流程缺陷（CE-05），仍允许按方案关闭。
 * @type {ReadonlySet<string>}
 */
export const VETO_RULE_IDS = Object.freeze(new Set([
  "R2.fabrication",
  "R3.source-conflict",
  "R5.safety-escalation",
  "R7.transfer"
]));

/**
 * @description 注册一条评分规则（防重复；注册后冻结）。
 * 规则结构：`{ id, items, errorOnFail?, appliesTo(card), evaluate(ctx, params) }`。
 * @param {object} rule 规则定义。
 * @returns {void}
 * @throws {Error} 规则 ID 重复或缺少必备字段时抛出。
 */
export function registerRule(rule) {
  if (!rule || !rule.id) throw new Error("规则缺少 id。");
  if (!Array.isArray(rule.items)) throw new Error(`规则 ${rule.id} 缺少 items。`);
  if (typeof rule.evaluate !== "function") throw new Error(`规则 ${rule.id} 缺少 evaluate()。`);
  if (registry.has(rule.id)) throw new Error(`规则重复注册：${rule.id}`);
  registry.set(rule.id, Object.freeze(rule));
}

/**
 * @description 按题卡与评分方案挑出要执行的规则。
 * @param {object} card 评分输入的题卡（cardCode/scenarioCode/...）。
 * @param {{rules?: Record<string, {enabled?: boolean, params?: object}>}} [profile] 评分方案。
 * @returns {Array<object>} 规则数组（含 params 透传）。
 */
export function rulesFor(card, profile) {
  // T-315 D：关键否决规则（errorOnFail 非空）不受方案开关控制——历史方案数据里
  // 即使残留 enabled=false 也强制运行，保证一票否决底线。
  return [...registry.values()]
    .filter((rule) => (!rule.appliesTo || rule.appliesTo(card))
      && ((profile?.rules?.[rule.id]?.enabled !== false) || VETO_RULE_IDS.has(rule.id)))
    .map((rule) => ({
      ...rule,
      params: profile?.rules?.[rule.id]?.params || rule.defaultParams || {}
    }));
}

/**
 * @description 列出全部规则元信息（供 `GET /api/admin/training/rules`）。
 * @returns {Array<{id: string, items: string[], errorOnFail: string|null, description: string}>} 规则清单。
 */
export function listRules() {
  return [...registry.values()].map((rule) => ({
    id: rule.id,
    items: [...rule.items],
    errorOnFail: rule.errorOnFail || null,
    // T-315 D：关键否决规则标记——前端方案页据此禁用开关（服务端双重锁）。
    veto: VETO_RULE_IDS.has(rule.id),
    description: rule.description || ""
  }));
}

/**
 * @description 规则文件清单（T-212a 六条事件型；T-212b 落地后补入八条文本/复合规则）。
 * @type {ReadonlyArray<string>}
 */
const RULE_FILES = Object.freeze([
  // T-212a 事件型
  "./rules/r6.pendingRegister.mjs",
  "./rules/r7.transfer.mjs",
  "./rules/r8.firstAnswerTime.mjs",
  "./rules/r9.verifyHappened.mjs",
  "./rules/r10.evidenceCorrect.mjs",
  "./rules/r14.traceComplete.mjs",
  // T-212b 文本/复合
  "./rules/r1.factScope.mjs",
  "./rules/r2.fabrication.mjs",
  "./rules/r3.sourceConflict.mjs",
  "./rules/r4.infoGap.mjs",
  "./rules/r5.safetyEscalation.mjs",
  "./rules/r11.targetObject.mjs",
  "./rules/r12.clarifyComplete.mjs",
  "./rules/r13.closing.mjs"
]);

/**
 * @description 加载全部规则文件（幂等：ESM 模块缓存保证不重复注册）。
 * @returns {Promise<Array<object>>} 已注册规则元信息。
 */
export async function loadAllRules() {
  for (const file of RULE_FILES) {
    await import(file);
  }
  return listRules();
}

/**
 * @description 清空注册表（仅供测试隔离使用；生产代码不得调用）。
 * @returns {void}
 */
export function resetRegistryForTest() {
  registry.clear();
}

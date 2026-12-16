/**
 * @fileoverview `training_scores.items_json` 统一解析辅助（T-213 Fix-2）。
 * @description
 * 兼容两种落库格式：
 * - 模拟导入（T-104）的扁平 0/1 格式：`{ "F1": 1, "G1": 0 }`；
 * - 实时评分引擎与人工提交的嵌套格式：`{ "F1": { pass: true, reason: "..." } }`。
 * 供 `reviewService.mjs`、`retrainService.mjs`、`kpiService.mjs` 共用，避免各处重复解析。
 */
import { ITEM_KEYS } from "./scoring/evaluate.mjs";

export { ITEM_KEYS };

/**
 * @description 把任意格式的 items 解析为统一嵌套结构（十项固定键）。
 * 未出现的子项 `pass` 为 `null`（不可观测），布尔与 0/1 数值映射为布尔。
 * @param {string|Record<string, *>|null|undefined} raw items_json 原文或已解析对象。
 * @returns {Record<string, {pass: boolean|null, reason?: string}>} 统一结构。
 */
export function normalizeScoreItems(raw) {
  let source = raw;
  if (typeof source === "string") {
    try {
      source = JSON.parse(source || "{}");
    } catch {
      source = {};
    }
  }
  const input = source && typeof source === "object" ? source : {};
  const result = {};
  for (const key of ITEM_KEYS) {
    const value = input[key];
    if (value == null) {
      result[key] = { pass: null };
      continue;
    }
    if (typeof value === "boolean") {
      result[key] = { pass: value };
    } else if (typeof value === "number") {
      result[key] = { pass: value === 1 };
    } else if (typeof value === "object") {
      // T-315 G：复核视图保留规则 ID、证据引用与理由代码（供三栏复核联动高亮）。
      result[key] = {
        pass: value.pass === true || value.pass === 1,
        ...(value.reason != null ? { reason: String(value.reason) } : {}),
        ...(value.reasonCode != null ? { reasonCode: String(value.reasonCode) } : {}),
        ...(value.ruleId != null ? { ruleId: String(value.ruleId) } : {}),
        ...(Array.isArray(value.evidence) ? { evidence: value.evidence } : {})
      };
    } else {
      result[key] = { pass: null };
    }
  }
  return result;
}

/**
 * @description 计算两名评分（机器建议/主评/副评/终评）在十项子项上的差异计数与差异子项列表。
 * `pass` 为 `null`（未观测）的子项不参与差异比对。
 * @param {Record<string, {pass: boolean|null}>} itemsA 统一结构 A。
 * @param {Record<string, {pass: boolean|null}>} itemsB 统一结构 B。
 * @returns {{count: number, changedKeys: string[]}} 差异计数与子项编码列表。
 */
export function countItemDisputes(itemsA, itemsB) {
  const changedKeys = [];
  for (const key of ITEM_KEYS) {
    const passA = itemsA?.[key]?.pass;
    const passB = itemsB?.[key]?.pass;
    if (passA != null && passB != null && passA !== passB) changedKeys.push(key);
  }
  return { count: changedKeys.length, changedKeys };
}

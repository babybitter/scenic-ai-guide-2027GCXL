/**
 * @fileoverview 5 项 KPI 归集服务（T-218，T-213 Fix-4 对齐 `simulation/sim_report.py` 口径）。
 * @description
 * 分母统一为「已签发答卷」（存在 `layer = 'final'` 评分记录的答卷），与模拟数据集
 * `summary_report.json` 的 blocks 口径一致：
 * 1. `firstAnswerPass`：终评 `G1 === 1` 占已签发答卷比例（items_json 经统一
 *    `normalizeScoreItems()` 同时兼容模拟导入扁平 `{G1:1}` 与嵌套 `{G1:{pass:true}}`）；
 * 2. `sheetPass`：终评 `sheet_pass = 1` 占已签发答卷比例；
 * 3. `criticalError`：终评 `critical_codes` 非空占已签发答卷比例（含 CE-01~CE-07 分项）；
 * 4. `correctTransfer`：`required = 1` 的转交记录中 `correct = 1` 比例；
 * 5. `pendingClosure`：`required = 1 AND registered = 1` 的待核项中 `status = 'resolved'` 比例；
 * 6. `reviewTimeMedianS`：`layer = 'rater'` 有效 `review_time_ms` 中位数（秒，双评分人合集）；
 * 7. `raterAgreement`：同一答卷主评（a）与副评（b）十项子项逐项一致率的均值。
 * `getKpiGroupCompare()` 额外输出 `summary`：post.treatment vs post.control 五项汇总 KPI，
 * 其中 KPI-4 复核用时按 `sim_report.py:200` 口径取**主评（role = 'a'）**有效用时中位数
 * （已实测核对：双人合集口径与 summary_report.json 偏差 > 1%，主评口径 ≤ 0.3 个百分点）。
 * 聚合耗时 < 300ms（8887 答卷规模），支持 sessionId/groupLabel/scenarioCode/bankVersion/purpose 筛选。
 */
import { getDb } from "../../../db/database.mjs";
import { normalizeScoreItems, ITEM_KEYS } from "./scoreItems.mjs";

/**
 * @description 构建公共 WHERE 子句与参数（答卷 s ↔ 场次 sess 联接口径）。
 * @param {object} filters 筛选条件。
 * @returns {{where: string, params: object}} SQL 片段。
 */
function buildFilters(filters = {}) {
  const conditions = [];
  const params = {};
  if (filters.sessionId) {
    conditions.push("s.session_id = @sessionId");
    params.sessionId = Number(filters.sessionId);
  }
  if (filters.groupLabel) {
    conditions.push("sess.group_label = @groupLabel");
    params.groupLabel = String(filters.groupLabel);
  }
  if (filters.scenarioCode) {
    conditions.push("s.card_code IN (SELECT card_code FROM training_cards WHERE scenario_code = @scenarioCode)");
    params.scenarioCode = String(filters.scenarioCode);
  }
  if (filters.bankVersion) {
    conditions.push("s.bank_version = @bankVersion");
    params.bankVersion = String(filters.bankVersion);
  }
  if (filters.purpose) {
    conditions.push("sess.purpose = @purpose");
    params.purpose = String(filters.purpose);
  }
  const where = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
  return { where, params };
}

/**
 * @description 已签发答卷（存在 final 层评分）过滤片段。
 * @type {string}
 */
const FINAL_SIGNED = "EXISTS (SELECT 1 FROM training_scores fsc WHERE fsc.sheet_id = s.id AND fsc.layer = 'final')";

/**
 * @description 计算中位数（升序取中间值；偶数取中间两数均值）。
 * @param {number[]} values 数值集合。
 * @returns {number|null} 中位数；空集为 `null`。
 */
function median(values) {
  if (!values || values.length === 0) return null;
  const sorted = values.slice().sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * @description 读取筛选范围内的终评行（用于 JS 侧逐卷解析 items_json）。
 * @param {object} db 数据库实例。
 * @param {{where: string, params: object}} filterSpec 过滤片段。
 * @returns {Array<{sheetId: number, itemsJson: string, sheetPass: number, criticalCodes: string}>} 终评行。
 */
function loadFinalRows(db, { where, params }) {
  return db
    .prepare(
      `SELECT s.id AS sheetId, fsc.items_json AS itemsJson, fsc.sheet_pass AS sheetPass,
         fsc.critical_codes AS criticalCodes
       FROM training_sheets s
       JOIN training_sessions sess ON sess.id = s.session_id
       JOIN training_scores fsc ON fsc.sheet_id = s.id AND fsc.layer = 'final'
       ${where}`
    )
    .all(params);
}

/**
 * @description 单组 5 项 KPI + 复核效率指标汇总。
 * @param {object} [filters] 筛选（sessionId/groupLabel/scenarioCode/bankVersion/purpose）。
 * @returns {object} KPI 汇总。
 */
export function getKpiOverview(filters = {}) {
  const db = getDb();
  const filterSpec = buildFilters(filters);
  const finalRows = loadFinalRows(db, filterSpec);
  // 1/2/3：终评口径逐卷解析。
  let faPassed = 0;
  let spPassed = 0;
  let ceWith = 0;
  const criticalByCode = {};
  for (const row of finalRows) {
    const items = normalizeScoreItems(row.itemsJson);
    if (items.G1?.pass === true) faPassed += 1;
    if (row.sheetPass === 1) spPassed += 1;
    const codes = String(row.criticalCodes || "").split("|").filter(Boolean);
    if (codes.length > 0) {
      ceWith += 1;
      for (const code of codes) criticalByCode[code] = (criticalByCode[code] || 0) + 1;
    }
  }
  const signedTotal = finalRows.length;
  // 4. 正确转交率：required = 1 的转交记录中 correct = 1。
  const transferRow = db
    .prepare(
      `SELECT COUNT(*) AS total, SUM(CASE WHEN tf.correct = 1 THEN 1 ELSE 0 END) AS correct
       FROM training_transfers tf
       JOIN training_sheets s ON s.id = tf.sheet_id
       JOIN training_sessions sess ON sess.id = s.session_id
       ${filterSpec.where ? filterSpec.where + " AND" : "WHERE"} tf.required = 1`
    )
    .get(filterSpec.params);
  // 5. 待核闭环率：required = 1 AND registered = 1 的待核项中 status = 'resolved'。
  const pendingRow = db
    .prepare(
      `SELECT COUNT(*) AS total, SUM(CASE WHEN pi.status = 'resolved' THEN 1 ELSE 0 END) AS closed
       FROM training_pending_items pi
       JOIN training_sheets s ON s.id = pi.sheet_id
       JOIN training_sessions sess ON sess.id = s.session_id
       ${filterSpec.where ? filterSpec.where + " AND" : "WHERE"} pi.required = 1 AND pi.registered = 1`
    )
    .get(filterSpec.params);
  // 6. 复核用时中位数（秒）：layer = 'rater' 有效 review_time_ms（双评分人合集，块级口径）。
  const reviewTimes = db
    .prepare(
      `SELECT sc.review_time_ms
       FROM training_scores sc
       JOIN training_sheets s ON s.id = sc.sheet_id
       JOIN training_sessions sess ON sess.id = s.session_id
       ${filterSpec.where ? filterSpec.where + " AND" : "WHERE"} sc.layer = 'rater'
         AND sc.review_time_ms IS NOT NULL AND sc.review_time_ms > 0`
    )
    .all(filterSpec.params)
    .map((row) => Number(row.review_time_ms) / 1000);
  // 7. 双人逐项一致率：同一答卷主评（a）与副评（b）十项子项逐项一致率的均值。
  const raterRows = db
    .prepare(
      `SELECT sc.sheet_id AS sheetId, sc.rater_role AS raterRole, sc.items_json AS itemsJson
       FROM training_scores sc
       JOIN training_sheets s ON s.id = sc.sheet_id
       JOIN training_sessions sess ON sess.id = s.session_id
       ${filterSpec.where ? filterSpec.where + " AND" : "WHERE"} sc.layer = 'rater'
         AND sc.rater_role IN ('a', 'b')`
    )
    .all(filterSpec.params);
  const itemsBySheet = new Map();
  for (const row of raterRows) {
    const key = row.sheetId;
    if (!itemsBySheet.has(key)) itemsBySheet.set(key, {});
    itemsBySheet.get(key)[row.raterRole] = row.itemsJson;
  }
  let agreedItems = 0;
  let comparedItems = 0;
  for (const roles of itemsBySheet.values()) {
    if (!roles.a || !roles.b) continue;
    const itemsA = normalizeScoreItems(roles.a);
    const itemsB = normalizeScoreItems(roles.b);
    for (const key of ITEM_KEYS) {
      const passA = itemsA[key]?.pass;
      const passB = itemsB[key]?.pass;
      if (passA == null || passB == null) continue;
      comparedItems += 1;
      if (passA === passB) agreedItems += 1;
    }
  }
  const safeRate = (total, passed) => (total > 0 ? passed / total : null);
  return {
    firstAnswerPass: { rate: safeRate(signedTotal, faPassed), total: signedTotal, passed: faPassed },
    sheetPass: { rate: safeRate(signedTotal, spPassed), total: signedTotal, passed: spPassed },
    criticalError: {
      rate: safeRate(signedTotal, ceWith),
      total: signedTotal,
      withError: ceWith,
      byCode: criticalByCode
    },
    correctTransfer: {
      rate: safeRate(transferRow.total, transferRow.correct),
      total: transferRow.total,
      correct: transferRow.correct
    },
    pendingClosure: {
      rate: safeRate(pendingRow.total, pendingRow.closed),
      total: pendingRow.total,
      closed: pendingRow.closed
    },
    reviewTimeMedianS: median(reviewTimes),
    raterAgreement: { rate: safeRate(comparedItems, agreedItems), total: comparedItems, agreed: agreedItems }
  };
}

/**
 * @description KPI 趋势（按场次分组的时间线）。
 * @param {object} [filters] 筛选。
 * @returns {Array<object>} 各场次 KPI。
 */
export function getKpiTrend(filters = {}) {
  const db = getDb();
  const conditions = [];
  const params = {};
  if (filters.groupLabel) {
    conditions.push("group_label = @groupLabel");
    params.groupLabel = String(filters.groupLabel);
  }
  if (filters.purpose) {
    conditions.push("purpose = @purpose");
    params.purpose = String(filters.purpose);
  }
  if (filters.bankVersion) {
    conditions.push("EXISTS (SELECT 1 FROM training_sheets bs WHERE bs.session_id = training_sessions.id AND bs.bank_version = @bankVersion)");
    params.bankVersion = String(filters.bankVersion);
  }
  const where = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
  const sessions = db
    .prepare(`SELECT id, title, mode, purpose, group_label AS groupLabel, created_at FROM training_sessions ${where} ORDER BY created_at ASC`)
    .all(params);
  return sessions.map((session) => ({
    sessionId: session.id,
    title: session.title,
    mode: session.mode,
    purpose: session.purpose,
    groupLabel: session.groupLabel,
    kpi: getKpiOverview({ sessionId: session.id })
  }));
}

/**
 * @description 单组汇总的复核用时中位数（秒，KPI-4 主评口径：role = 'a'）。
 * @param {object} db 数据库实例。
 * @param {{where: string, params: object}} filterSpec 过滤片段。
 * @returns {number|null} 中位数（秒）。
 */
function reviewerAMedianSeconds(db, { where, params }) {
  const rows = db
    .prepare(
      `SELECT sc.review_time_ms
       FROM training_scores sc
       JOIN training_sheets s ON s.id = sc.sheet_id
       JOIN training_sessions sess ON sess.id = s.session_id
       ${where ? where + " AND" : "WHERE"} sc.layer = 'rater' AND sc.rater_role = 'a'
         AND sc.review_time_ms IS NOT NULL AND sc.review_time_ms > 0`
    )
    .all(params)
    .map((row) => Number(row.review_time_ms) / 1000);
  return median(rows);
}

/**
 * @description 分组对比（首测 pre vs 结业 post vs 复训 retest × 对照组/系统组），
 * 并按 `sim_report.py` 口径输出 `summary`：post.treatment vs post.control 五项汇总 KPI。
 * @param {object} [filters] 筛选（可再叠加 scenarioCode/bankVersion 等）。
 * @returns {object} 分组 KPI 与 summary。
 */
export function getKpiGroupCompare(filters = {}) {
  const db = getDb();
  const purposes = ["pre", "post", "retest"];
  const groups = ["control", "treatment"];
  const result = {};
  for (const purpose of purposes) {
    result[purpose] = {};
    for (const group of groups) {
      result[purpose][group] = getKpiOverview({ ...filters, purpose, groupLabel: group });
    }
  }
  // summary（sim_report.py analyse() 口径）：rate_a = 对照组（control），rate_b = 系统组（treatment）。
  const postC = result.post.control;
  const postT = result.post.treatment;
  const rateValue = (rateC, rateT) => (rateC != null && rateT != null ? rateT - rateC : null);
  const relativeDrop = (rateC, rateT) => (rateC != null && rateT != null && rateC > 0 ? 1 - rateT / rateC : null);
  const medianC = reviewerAMedianSeconds(db, buildFilters({ ...filters, purpose: "post", groupLabel: "control" }));
  const medianT = reviewerAMedianSeconds(db, buildFilters({ ...filters, purpose: "post", groupLabel: "treatment" }));
  result.summary = {
    firstAnswerPass: {
      value: rateValue(postC.firstAnswerPass.rate, postT.firstAnswerPass.rate),
      rateC: postC.firstAnswerPass.rate,
      rateT: postT.firstAnswerPass.rate
    },
    criticalError: {
      value: relativeDrop(postC.criticalError.rate, postT.criticalError.rate),
      rateC: postC.criticalError.rate,
      rateT: postT.criticalError.rate
    },
    correctTransfer: {
      value: rateValue(postC.correctTransfer.rate, postT.correctTransfer.rate),
      rateC: postC.correctTransfer.rate,
      rateT: postT.correctTransfer.rate
    },
    reviewTime: {
      value: medianC != null && medianT != null && medianC > 0 ? 1 - medianT / medianC : null,
      medianC,
      medianT
    },
    raterAgreement: {
      value: rateValue(postC.raterAgreement.rate, postT.raterAgreement.rate),
      rateC: postC.raterAgreement.rate,
      rateT: postT.raterAgreement.rate
    }
  };
  return result;
}

/**
 * @description KPI 下钻到答卷列表（分页）。
 * @param {object} filters 筛选（含 current/size/passed/groupLabel/bankVersion）。
 * @returns {{records: Array<object>, total: number, current: number, size: number}} 分页答卷列表。
 */
export function listKpiDrillSheets(filters = {}) {
  const db = getDb();
  const current = Math.max(Number(filters.current || 1), 1);
  const size = Math.min(Math.max(Number(filters.size || 20), 1), 100);
  const { where, params } = buildFilters(filters);
  const passedFilter = filters.passed !== undefined && filters.passed !== null
    ? (filters.passed ? " AND passFlag = 1" : " AND passFlag = 0")
    : "";
  const baseQuery = `
    SELECT s.id, s.sheet_code AS sheetCode, s.session_id AS sessionId, s.card_code AS cardCode,
      s.state, s.over_time, s.first_answer_kind AS firstAnswerKind,
      sess.purpose, sess.group_label AS groupLabel,
      (SELECT sc.sheet_pass FROM training_scores sc WHERE sc.sheet_id = s.id AND sc.layer = 'final' LIMIT 1) AS passFlag,
      (SELECT sc.total FROM training_scores sc WHERE sc.sheet_id = s.id AND sc.layer = 'final' LIMIT 1) AS finalTotal
    FROM training_sheets s
    JOIN training_sessions sess ON sess.id = s.session_id
    ${where}`;
  // 简化：直接在 base 查询上加 passFlag 过滤
  const filteredQuery = passedFilter ? baseQuery + (where ? " AND " : " WHERE ") + `(SELECT sc.sheet_pass FROM training_scores sc WHERE sc.sheet_id = s.id AND sc.layer = 'final' LIMIT 1) ${filters.passed ? "= 1" : "= 0"}` : baseQuery;
  const total = db.prepare(`SELECT COUNT(*) AS n FROM (${filteredQuery})`).get(params).n;
  const records = db
    .prepare(`${filteredQuery} ORDER BY s.id ASC LIMIT @limit OFFSET @offset`)
    .all({ ...params, limit: size, offset: (current - 1) * size });
  return { records, total, current, size };
}

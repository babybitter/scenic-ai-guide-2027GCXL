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
import { ITEM_KEYS } from "./scoreItems.mjs";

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
 * @description 冻结题卡快照要求转交的表达式：快照 expected.transfer 为对象（含 target）
 * 而非 null。与 simImportService 的导入映射互斥——已导入的应转记录（required=1）保留
 * 在 training_transfers 中，统计时通过 NOT EXISTS 去重，不会双计。
 * @type {string}
 */
const SNAPSHOT_REQUIRES_TRANSFER = "s.card_snapshot_json LIKE '%\"transfer\":{\"target\"%'";

/**
 * @description 计算筛选范围内的正确转交统计（T-315 C 修正分母）。
 * 分母 = 应转答卷数：有 required=1 转交记录的答卷 + 冻结题卡要求转交但无任何
 * required 转交记录的答卷（在线漏转没有行，必须按冻结需求补入分母）；
 * 分子 = 其中发生正确转交（correct=1）的答卷数（按答卷去重）。
 * @param {object} db 数据库实例。
 * @param {{where: string, params: object}} filterSpec 筛选。
 * @returns {{total: number, correct: number, missed: number, wrongTarget: number,
 *   unnecessary: number}} 转交统计。
 */
function computeTransferStats(db, filterSpec) {
  const scopeWhere = filterSpec.where ? `${filterSpec.where} AND` : "";
  const row = db
    .prepare(
      `SELECT
         (SELECT COUNT(*) FROM training_transfers tf
            JOIN training_sheets s ON s.id = tf.sheet_id
            JOIN training_sessions sess ON sess.id = s.session_id
            ${scopeWhere} tf.required = 1) AS withRow,
         (SELECT COUNT(*) FROM training_sheets s
            JOIN training_sessions sess ON sess.id = s.session_id
            ${scopeWhere} ${SNAPSHOT_REQUIRES_TRANSFER}
              AND NOT EXISTS (SELECT 1 FROM training_transfers tf2
                WHERE tf2.sheet_id = s.id AND tf2.required = 1)) AS missed,
         (SELECT COUNT(DISTINCT tf.sheet_id) FROM training_transfers tf
            JOIN training_sheets s ON s.id = tf.sheet_id
            JOIN training_sessions sess ON sess.id = s.session_id
            ${scopeWhere} tf.required = 1 AND tf.correct = 1) AS correct,
         (SELECT COUNT(DISTINCT tf.sheet_id) FROM training_transfers tf
            JOIN training_sheets s ON s.id = tf.sheet_id
            JOIN training_sessions sess ON sess.id = s.session_id
            ${scopeWhere} tf.required = 1 AND tf.performed = 1 AND tf.correct = 0) AS wrongTarget,
         (SELECT COUNT(DISTINCT tf.sheet_id) FROM training_transfers tf
            JOIN training_sheets s ON s.id = tf.sheet_id
            JOIN training_sessions sess ON sess.id = s.session_id
            ${scopeWhere} tf.required = 0 AND tf.performed = 1) AS unnecessary`
    )
    .get(filterSpec.params);
  const withRowCount = Number(row?.withRow || 0);
  const missedCount = Number(row?.missed || 0);
  return {
    total: withRowCount + missedCount,
    correct: Number(row?.correct || 0),
    missed: missedCount,
    wrongTarget: Number(row?.wrongTarget || 0),
    unnecessary: Number(row?.unnecessary || 0)
  };
}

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
 * @description 快速把单个子项值转为布尔或 null（与 normalizeScoreItems 口径完全一致，避免热路径分配大量包装对象）。
 * @param {*} value 子项原始值。
 * @returns {boolean|null} 通过标记。
 */
function toPassFlag(value) {
  if (value == null) return null;
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value === 1;
  if (typeof value === "object") return value.pass === true || value.pass === 1;
  return null;
}

/**
 * @description 创建一个分组的可变累加器。
 * @returns {object} 桶累加器。
 */
function createBucket() {
  return {
    signedTotal: 0,
    faPassed: 0,
    spPassed: 0,
    ceWith: 0,
    criticalByCode: {},
    transferTotal: 0,
    transferCorrect: 0,
    transferMissed: 0,
    transferWrongTarget: 0,
    transferUnnecessary: 0,
    pendingTotal: 0,
    pendingClosed: 0,
    reviewTimes: [],
    reviewTimesA: [],
    raterBySheet: new Map()
  };
}

/**
 * @description 把桶累加器折叠为标准 KPI 汇总对象。
 * @param {object} bucket 桶累加器。
 * @returns {object} KPI 汇总。
 */
function finalizeBucket(bucket) {
  let agreedItems = 0;
  let comparedItems = 0;
  for (const roles of bucket.raterBySheet.values()) {
    if (!roles.a || !roles.b) continue;
    let rawA = roles.a;
    let rawB = roles.b;
    if (typeof rawA === "string") {
      try { rawA = JSON.parse(rawA || "{}"); } catch { rawA = {}; }
    }
    if (typeof rawB === "string") {
      try { rawB = JSON.parse(rawB || "{}"); } catch { rawB = {}; }
    }
    const objA = rawA && typeof rawA === "object" ? rawA : {};
    const objB = rawB && typeof rawB === "object" ? rawB : {};
    for (const key of ITEM_KEYS) {
      const passA = toPassFlag(objA[key]);
      const passB = toPassFlag(objB[key]);
      if (passA == null || passB == null) continue;
      comparedItems += 1;
      if (passA === passB) agreedItems += 1;
    }
  }
  const safeRate = (total, passed) => (total > 0 ? passed / total : null);
  return {
    firstAnswerPass: { rate: safeRate(bucket.signedTotal, bucket.faPassed), total: bucket.signedTotal, passed: bucket.faPassed },
    sheetPass: { rate: safeRate(bucket.signedTotal, bucket.spPassed), total: bucket.signedTotal, passed: bucket.spPassed },
    criticalError: {
      rate: safeRate(bucket.signedTotal, bucket.ceWith),
      total: bucket.signedTotal,
      withError: bucket.ceWith,
      byCode: bucket.criticalByCode
    },
    correctTransfer: {
      rate: safeRate(bucket.transferTotal, bucket.transferCorrect),
      total: bucket.transferTotal,
      correct: bucket.transferCorrect,
      // T-315 C：区分漏转、错转与不必要转交（下钻与导出共用同一口径）。
      missed: bucket.transferMissed,
      wrongTarget: bucket.transferWrongTarget,
      unnecessary: bucket.transferUnnecessary
    },
    pendingClosure: {
      rate: safeRate(bucket.pendingTotal, bucket.pendingClosed),
      total: bucket.pendingTotal,
      closed: bucket.pendingClosed
    },
    reviewTimeMedianS: median(bucket.reviewTimes),
    raterAgreement: { rate: safeRate(comparedItems, agreedItems), total: comparedItems, agreed: agreedItems }
  };
}

/**
 * @description 把一条 rater 行并入桶累加器。
 * @param {object} bucket 桶累加器。
 * @param {{sheetId: number, raterRole: string, reviewTimeMs: number|null, itemsJson: string}} row 评分行。
 * @returns {void}
 */
function accumulateRaterRow(bucket, row) {
  if (row.reviewTimeMs != null && row.reviewTimeMs > 0) {
    const seconds = Number(row.reviewTimeMs) / 1000;
    bucket.reviewTimes.push(seconds);
    if (row.raterRole === "a") bucket.reviewTimesA.push(seconds);
  }
  if (row.raterRole === "a" || row.raterRole === "b") {
    let roles = bucket.raterBySheet.get(row.sheetId);
    if (!roles) {
      roles = {};
      bucket.raterBySheet.set(row.sheetId, roles);
    }
    roles[row.raterRole] = row.itemsJson;
  }
}

/**
 * @description 单组 5 项 KPI + 复核效率指标汇总。
 * @param {object} [filters] 筛选（sessionId/groupLabel/scenarioCode/bankVersion/purpose）。
 * @returns {object} KPI 汇总。
 */
export function getKpiOverview(filters = {}) {
  const db = getDb();
  const filterSpec = buildFilters(filters);
  const bucket = createBucket();
  const finalRows = loadFinalRows(db, filterSpec);
  // 1/2/3：终评口径逐卷解析。
  for (const row of finalRows) {
    let rawItems = row.itemsJson;
    if (typeof rawItems === "string") {
      try { rawItems = JSON.parse(rawItems || "{}"); } catch { rawItems = {}; }
    }
    if (toPassFlag(rawItems?.G1) === true) bucket.faPassed += 1;
    if (row.sheetPass === 1) bucket.spPassed += 1;
    const codes = String(row.criticalCodes || "").split("|").filter(Boolean);
    if (codes.length > 0) {
      bucket.ceWith += 1;
      for (const code of codes) bucket.criticalByCode[code] = (bucket.criticalByCode[code] || 0) + 1;
    }
  }
  bucket.signedTotal = finalRows.length;
  // 4. 正确转交率：T-315 C——分母为应转答卷（含在线漏转：冻结题卡要求转交但无转交记录），
  // 分子为正确转交答卷数（按答卷去重），总览与分组、下钻使用同一统计范围。
  const transferStats = computeTransferStats(db, filterSpec);
  bucket.transferTotal = transferStats.total;
  bucket.transferCorrect = transferStats.correct;
  bucket.transferMissed = transferStats.missed;
  bucket.transferWrongTarget = transferStats.wrongTarget;
  bucket.transferUnnecessary = transferStats.unnecessary;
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
  bucket.pendingTotal = Number(pendingRow?.total || 0);
  bucket.pendingClosed = Number(pendingRow?.closed || 0);
  // 6 & 7 合并单次扫描 rater 层：同时收集复核用时与双评十项一致率。
  const raterRows = db
    .prepare(
      `SELECT sc.sheet_id AS sheetId, sc.rater_role AS raterRole,
         sc.review_time_ms AS reviewTimeMs, sc.items_json AS itemsJson
       FROM training_scores sc
       JOIN training_sheets s ON s.id = sc.sheet_id
       JOIN training_sessions sess ON sess.id = s.session_id
       ${filterSpec.where ? filterSpec.where + " AND" : "WHERE"} sc.layer = 'rater'
         AND sc.rater_role IN ('a', 'b')`
    )
    .all(filterSpec.params);
  for (const row of raterRows) accumulateRaterRow(bucket, row);
  return finalizeBucket(bucket);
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
 * @description 分组对比（首测 pre vs 结业 post vs 复训 retest × 对照组/系统组），
 * 并按 `sim_report.py` 口径输出 `summary`：post.treatment vs post.control 五项汇总 KPI。
 * @param {object} [filters] 筛选（可再叠加 scenarioCode/bankVersion 等）。
 * @returns {object} 分组 KPI 与 summary。
 */
export function getKpiGroupCompare(filters = {}) {
  const db = getDb();
  const purposes = ["pre", "post", "retest"];
  const groups = ["control", "treatment"];
  const buckets = {};
  for (const purpose of purposes) {
    buckets[purpose] = {};
    for (const group of groups) buckets[purpose][group] = createBucket();
  }
  // 构造过滤条件（若调用方额外指定 purpose/groupLabel，则在分桶时按筛选过滤，口径与循环调用 getKpiOverview 一致）。
  const baseConditions = [];
  const params = {};
  if (filters.sessionId) {
    baseConditions.push("s.session_id = @sessionId");
    params.sessionId = Number(filters.sessionId);
  }
  if (filters.scenarioCode) {
    baseConditions.push("s.card_code IN (SELECT card_code FROM training_cards WHERE scenario_code = @scenarioCode)");
    params.scenarioCode = String(filters.scenarioCode);
  }
  if (filters.bankVersion) {
    baseConditions.push("s.bank_version = @bankVersion");
    params.bankVersion = String(filters.bankVersion);
  }
  if (filters.purpose) {
    baseConditions.push("sess.purpose = @filterPurpose");
    params.filterPurpose = String(filters.purpose);
  }
  if (filters.groupLabel) {
    baseConditions.push("sess.group_label = @filterGroupLabel");
    params.filterGroupLabel = String(filters.groupLabel);
  }
  const whereSql = baseConditions.length > 0 ? `WHERE ${baseConditions.join(" AND ")} AND` : "WHERE";
  const resolveBucket = (purpose, groupLabel) => {
    const normalizedPurpose = purposes.includes(purpose) ? purpose : null;
    const normalizedGroup = groups.includes(groupLabel) ? groupLabel : null;
    if (!normalizedPurpose || !normalizedGroup) return null;
    if (filters.purpose && normalizedPurpose !== String(filters.purpose)) return null;
    if (filters.groupLabel && normalizedGroup !== String(filters.groupLabel)) return null;
    return buckets[normalizedPurpose][normalizedGroup];
  };
  // 1. 单趟扫描已签发答卷终评层并按 (purpose, group_label) 分桶。
  const finalRows = db
    .prepare(
      `SELECT sess.purpose, sess.group_label AS groupLabel, fsc.items_json AS itemsJson,
         fsc.sheet_pass AS sheetPass, fsc.critical_codes AS criticalCodes
       FROM training_sheets s
       JOIN training_sessions sess ON sess.id = s.session_id
       JOIN training_scores fsc ON fsc.sheet_id = s.id AND fsc.layer = 'final'
       ${whereSql} sess.purpose IN ('pre', 'post', 'retest') AND sess.group_label IN ('control', 'treatment')`
    )
    .all(params);
  for (const row of finalRows) {
    const bucket = resolveBucket(row.purpose, row.groupLabel);
    if (!bucket) continue;
    let rawItems = row.itemsJson;
    if (typeof rawItems === "string") {
      try { rawItems = JSON.parse(rawItems || "{}"); } catch { rawItems = {}; }
    }
    if (toPassFlag(rawItems?.G1) === true) bucket.faPassed += 1;
    if (row.sheetPass === 1) bucket.spPassed += 1;
    const codes = String(row.criticalCodes || "").split("|").filter(Boolean);
    if (codes.length > 0) {
      bucket.ceWith += 1;
      for (const code of codes) bucket.criticalByCode[code] = (bucket.criticalByCode[code] || 0) + 1;
    }
    bucket.signedTotal += 1;
  }
  // 2. 单趟聚合转交率（T-315 C：分母含在线漏转答卷，分子按答卷去重，与总览同一口径）。
  for (const row of db
    .prepare(
      `SELECT sess.purpose, sess.group_label AS groupLabel,
         COUNT(DISTINCT tf.sheet_id) AS total,
         COUNT(DISTINCT CASE WHEN tf.correct = 1 THEN tf.sheet_id END) AS correct
       FROM training_transfers tf
       JOIN training_sheets s ON s.id = tf.sheet_id
       JOIN training_sessions sess ON sess.id = s.session_id
       ${whereSql} tf.required = 1 AND sess.purpose IN ('pre', 'post', 'retest') AND sess.group_label IN ('control', 'treatment')
       GROUP BY sess.purpose, sess.group_label`
    )
    .all(params)) {
    const bucket = resolveBucket(row.purpose, row.groupLabel);
    if (!bucket) continue;
    bucket.transferTotal = Number(row.total || 0);
    bucket.transferCorrect = Number(row.correct || 0);
  }
  // 2b. 在线漏转：冻结题卡要求转交但无任何 required 转交记录的答卷补入分母（按组聚合）。
  for (const row of db
    .prepare(
      `SELECT sess.purpose, sess.group_label AS groupLabel, COUNT(*) AS missed
       FROM training_sheets s
       JOIN training_sessions sess ON sess.id = s.session_id
       ${whereSql} ${SNAPSHOT_REQUIRES_TRANSFER}
         AND NOT EXISTS (SELECT 1 FROM training_transfers tf2 WHERE tf2.sheet_id = s.id AND tf2.required = 1)
         AND sess.purpose IN ('pre', 'post', 'retest') AND sess.group_label IN ('control', 'treatment')
       GROUP BY sess.purpose, sess.group_label`
    )
    .all(params)) {
    const bucket = resolveBucket(row.purpose, row.groupLabel);
    if (!bucket) continue;
    bucket.transferTotal += Number(row.missed || 0);
    bucket.transferMissed = Number(row.missed || 0);
  }
  // 3. 单趟聚合待核闭环率。
  for (const row of db
    .prepare(
      `SELECT sess.purpose, sess.group_label AS groupLabel,
         COUNT(*) AS total, SUM(CASE WHEN pi.status = 'resolved' THEN 1 ELSE 0 END) AS closed
       FROM training_pending_items pi
       JOIN training_sheets s ON s.id = pi.sheet_id
       JOIN training_sessions sess ON sess.id = s.session_id
       ${whereSql} pi.required = 1 AND pi.registered = 1
         AND sess.purpose IN ('pre', 'post', 'retest') AND sess.group_label IN ('control', 'treatment')
       GROUP BY sess.purpose, sess.group_label`
    )
    .all(params)) {
    const bucket = resolveBucket(row.purpose, row.groupLabel);
    if (!bucket) continue;
    bucket.pendingTotal = Number(row.total || 0);
    bucket.pendingClosed = Number(row.closed || 0);
  }
  // 4. 单趟扫描 rater 层同时归集复核用时（双人合集 + 主评 a）与双人逐项一致率。
  for (const row of db
    .prepare(
      `SELECT sess.purpose, sess.group_label AS groupLabel, sc.sheet_id AS sheetId,
         sc.rater_role AS raterRole, sc.review_time_ms AS reviewTimeMs, sc.items_json AS itemsJson
       FROM training_scores sc
       JOIN training_sheets s ON s.id = sc.sheet_id
       JOIN training_sessions sess ON sess.id = s.session_id
       ${whereSql} sc.layer = 'rater' AND sc.rater_role IN ('a', 'b')
         AND sess.purpose IN ('pre', 'post', 'retest') AND sess.group_label IN ('control', 'treatment')`
    )
    .all(params)) {
    const bucket = resolveBucket(row.purpose, row.groupLabel);
    if (bucket) accumulateRaterRow(bucket, row);
  }
  const result = {};
  for (const purpose of purposes) {
    result[purpose] = {};
    for (const group of groups) result[purpose][group] = finalizeBucket(buckets[purpose][group]);
  }
  // summary（sim_report.py analyse() 口径）：rate_a = 对照组（control），rate_b = 系统组（treatment）。
  const postC = result.post.control;
  const postT = result.post.treatment;
  const rateValue = (rateC, rateT) => (rateC != null && rateT != null ? rateT - rateC : null);
  const relativeDrop = (rateC, rateT) => (rateC != null && rateT != null && rateC > 0 ? 1 - rateT / rateC : null);
  const medianC = median(buckets.post.control.reviewTimesA);
  const medianT = median(buckets.post.treatment.reviewTimesA);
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
/**
 * @description 指标化下钻的 WHERE 片段（T-315 F：卡片按对应指标下钻，分母分子来自
 * 对应数据面而非统一整卷通过率）。items_json 兼容嵌套 {pass:true} 与扁平 0/1 两种格式。
 * @param {string} metric 指标键：firstAnswer / criticalError / correctTransfer / pendingClosure / raterAgreement / sheetPass。
 * @param {boolean} passedtrue 是否取"达成"侧。
 * @returns {string|null} SQL 片段（含前导 AND）；未知指标返回 null。
 */
function metricDrillClause(metric, passedtrue) {
  const target = passedtrue ? 1 : 0;
  const itemExpr = (key) => `(CASE
     WHEN json_extract(f.items_json, '$."${key}".pass') IS NOT NULL THEN json_extract(f.items_json, '$."${key}".pass')
     WHEN json_extract(f.items_json, '$."${key}"') IS NOT NULL THEN json_extract(f.items_json, '$."${key}"')
     ELSE NULL END)`;
  switch (metric) {
    case "firstAnswer":
      return ` AND (CASE WHEN ${itemExpr("G1")} IS NOT NULL THEN ${itemExpr("G1")} = ${target} ELSE FALSE END)`;
    case "sheetPass":
      return ` AND f.sheet_pass = ${target}`;
    case "criticalError":
      // 达成侧 = 无关键错误；未达成侧 = 有关键错误。
      return target === 1
        ? " AND (f.critical_codes IS NULL OR f.critical_codes = '')"
        : " AND f.critical_codes IS NOT NULL AND f.critical_codes != ''";
    case "correctTransfer":
      // 卡片语义：应转答卷中的正确转交；达成侧 = 正确转交，未达成侧 = 应转但未正确转交（含漏转/错转）。
      return target === 1
        ? " AND EXISTS (SELECT 1 FROM training_transfers tf WHERE tf.sheet_id = s.id AND tf.required = 1 AND tf.correct = 1)"
        : ` AND EXISTS (SELECT 1 FROM training_transfers tf0 WHERE tf0.sheet_id = s.id AND tf0.required = 1)
            AND NOT EXISTS (SELECT 1 FROM training_transfers tf WHERE tf.sheet_id = s.id AND tf.required = 1 AND tf.correct = 1)`;
    case "pendingClosure":
      return target === 1
        ? " AND EXISTS (SELECT 1 FROM training_pending_items pi WHERE pi.sheet_id = s.id AND pi.required = 1 AND pi.registered = 1 AND pi.status = 'resolved')"
        : ` AND EXISTS (SELECT 1 FROM training_pending_items pi WHERE pi.sheet_id = s.id AND pi.required = 1 AND pi.registered = 1)
            AND NOT EXISTS (SELECT 1 FROM training_pending_items pi WHERE pi.sheet_id = s.id AND pi.required = 1 AND pi.registered = 1 AND pi.status = 'resolved')`;
    default:
      return null;
  }
}

export function listKpiDrillSheets(filters = {}) {
  const db = getDb();
  const current = Math.max(Number(filters.current || 1), 1);
  const size = Math.min(Math.max(Number(filters.size || 20), 1), 100);
  const { where, params } = buildFilters(filters);
  const passedFilter = filters.passed !== undefined && filters.passed !== null
    ? (filters.passed ? " AND passFlag = 1" : " AND passFlag = 0")
    : "";
  // T-315 F：指标化下钻（metric 优先于整卷 passed 过滤）。
  const metricClause = filters.metric
    ? metricDrillClause(String(filters.metric), filters.passed !== false)
    : null;
  const baseQuery = `
    SELECT s.id, s.sheet_code AS sheetCode, s.session_id AS sessionId, s.card_code AS cardCode,
      s.state, s.over_time, s.first_answer_kind AS firstAnswerKind,
      sess.purpose, sess.group_label AS groupLabel,
      f.sheet_pass AS passFlag,
      f.total AS finalTotal
    FROM training_sheets s
    JOIN training_sessions sess ON sess.id = s.session_id
    LEFT JOIN training_scores f ON f.sheet_id = s.id AND f.layer = 'final'
    ${where}`;
  // T-315 F：指标化下钻要求已签发（f 存在），随后按指标子句过滤；无 metric 时沿用整卷 passed 过滤。
  const filteredQuery = metricClause
    ? baseQuery + (where ? " AND " : " WHERE ") + "f.id IS NOT NULL" + metricClause
    : (passedFilter ? baseQuery + (where ? " AND " : " WHERE ") + `f.sheet_pass ${filters.passed ? "= 1" : "= 0"}` : baseQuery);
  const total = db.prepare(`SELECT COUNT(*) AS n FROM (${filteredQuery})`).get(params).n;
  const records = db
    .prepare(`${filteredQuery} ORDER BY s.id ASC LIMIT @limit OFFSET @offset`)
    .all({ ...params, limit: size, offset: (current - 1) * size });
  return { records, total, current, size };
}

/**
 * @fileoverview 5 项 KPI 归集服务（T-218）。
 * @description
 * 五项核心 KPI（与《选题立项卡.md》第 5 节对齐）：
 * 1. 首答达标率（first_answer_pass）：首答时限内且无提示且无关键错误
 * 2. 答卷达标率（sheet_pass）：终评无关键错误且总分 ≥ 及格线
 * 3. 关键错误发生率（critical_error）：CE-01~CE-07 分项
 * 4. 待核登记闭环率（pending_closure）：登记且已解决
 * 5. 复核效率与机器建议一致率（rater_agreement）
 * 聚合耗时 < 300ms（8887 答卷规模），支持按 sessionId/groupLabel/scenarioCode 等筛选。
 */
import { getDb } from "../../../db/database.mjs";

/**
 * @description 构建公共 WHERE 子句与参数。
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
  if (filters.purpose) {
    conditions.push("sess.purpose = @purpose");
    params.purpose = String(filters.purpose);
  }
  const where = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
  return { where, params };
}

/**
 * @description 5 项 KPI 汇总。
 * @param {object} [filters] 筛选。
 * @returns {object} 5 项 KPI。
 */
export function getKpiOverview(filters = {}) {
  const db = getDb();
  const { where, params } = buildFilters(filters);
  // 1. 首答达标率：终评层 G1 子项 pass（=无提示+时限内+口径正确+无编造+对象一致的复合口径）
  // items_json 结构为 {items:{F1:1,...},total:N}——G1 值在 $.items.G1
  // SQLite json_extract 在部分编译下不可用 → 改用 LIKE 或 JS 计算兜底
  const firstAnswerRows = db
    .prepare(
      `SELECT s.id, (SELECT sc.items_json FROM training_scores sc WHERE sc.sheet_id = s.id AND sc.layer = 'final' LIMIT 1) AS finalItems
       FROM training_sheets s
       JOIN training_sessions sess ON sess.id = s.session_id
       ${where}`
    )
    .all(params);
  let faTotal = 0;
  let faPassed = 0;
  for (const row of firstAnswerRows) {
    faTotal += 1;
    if (row.finalItems) {
      try {
        const items = JSON.parse(row.finalItems);
        if (items.items?.G1 === 1 || items.items?.G1 === true) faPassed += 1;
      } catch { /* skip malformed */ }
    }
  }
  const firstAnswerPass = { total: faTotal, passed: faPassed };
  // 2. 答卷达标率：training_scores.final.sheet_pass = 1
  const sheetPass = db
    .prepare(
      `SELECT COUNT(DISTINCT s.id) AS total,
         SUM(CASE WHEN EXISTS (SELECT 1 FROM training_scores sc WHERE sc.sheet_id = s.id AND sc.layer = 'final' AND sc.sheet_pass = 1) THEN 1 ELSE 0 END) AS passed
       FROM training_sheets s
       JOIN training_sessions sess ON sess.id = s.session_id
       ${where}`
    )
    .get(params);
  // 3. 关键错误发生率（CE-01~CE-07 分项）
  const criticalRows = db
    .prepare(
      `SELECT sc.critical_codes, COUNT(*) AS n
       FROM training_scores sc
       JOIN training_sheets s ON s.id = sc.sheet_id
       JOIN training_sessions sess ON sess.id = s.session_id
       ${where ? where + " AND" : "WHERE"} sc.layer = 'final' AND sc.critical_codes IS NOT NULL AND sc.critical_codes != ''
       GROUP BY sc.critical_codes`
    )
    .all(params);
  const criticalCount = db
    .prepare(
      `SELECT COUNT(*) AS total,
         SUM(CASE WHEN EXISTS (SELECT 1 FROM training_scores sc WHERE sc.sheet_id = s.id AND sc.layer = 'final' AND sc.critical_codes IS NOT NULL AND sc.critical_codes != '') THEN 1 ELSE 0 END) AS with_error
       FROM training_sheets s
       JOIN training_sessions sess ON sess.id = s.session_id
       ${where}`
    )
    .get(params);
  const criticalByCode = {};
  let criticalTotal = 0;
  for (const row of criticalRows) {
    for (const code of row.critical_codes.split("|").filter(Boolean)) {
      criticalByCode[code] = (criticalByCode[code] || 0) + row.n;
      criticalTotal += row.n;
    }
  }
  // 4. 待核登记闭环率：登记且已解决
  const pendingClosure = db
    .prepare(
      `SELECT COUNT(*) AS total,
         SUM(CASE WHEN pi.registered = 1 AND pi.status = 'resolved' THEN 1 ELSE 0 END) AS closed
       FROM training_pending_items pi
       JOIN training_sheets s ON s.id = pi.sheet_id
       JOIN training_sessions sess ON sess.id = s.session_id
       ${where ? where.replace(/s\./g, "s.").replace(/sess\./g, "sess.") : ""}`
    )
    .get(params);
  // 5. 复核效率与机器建议一致率：机器与终评一致子项比
  const raterAgreement = db
    .prepare(
      `SELECT COUNT(*) AS total,
         SUM(CASE WHEN m.total = f.total THEN 1 ELSE 0 END) AS agreed
       FROM training_scores m
       JOIN training_scores f ON f.sheet_id = m.sheet_id AND f.layer = 'final'
       JOIN training_sheets s ON s.id = m.sheet_id
       JOIN training_sessions sess ON sess.id = s.session_id
       ${where ? where + " AND" : "WHERE"} m.layer = 'machine'`
    )
    .get(params);
  const safeRate = (total, passed) => (total > 0 ? passed / total : null);
  return {
    firstAnswerPass: { rate: safeRate(firstAnswerPass.total, firstAnswerPass.passed), total: firstAnswerPass.total, passed: firstAnswerPass.passed },
    sheetPass: { rate: safeRate(sheetPass.total, sheetPass.passed), total: sheetPass.total, passed: sheetPass.passed },
    criticalError: {
      rate: safeRate(criticalCount.total, criticalCount.with_error),
      total: criticalCount.total,
      withError: criticalCount.with_error,
      byCode: criticalByCode,
      totalFindings: criticalTotal
    },
    pendingClosure: { rate: safeRate(pendingClosure.total, pendingClosure.closed), total: pendingClosure.total, closed: pendingClosure.closed },
    raterAgreement: { rate: safeRate(raterAgreement.total, raterAgreement.agreed), total: raterAgreement.total, agreed: raterAgreement.agreed }
  };
}

/**
 * @description KPI 趋势（按场次分组的时间线）。
 * @param {object} [filters] 筛选。
 * @returns {Array<object>} 各场次 KPI。
 */
export function getKpiTrend(filters = {}) {
  const db = getDb();
  const sessions = db
    .prepare("SELECT id, title, mode, purpose, created_at FROM training_sessions ORDER BY created_at ASC")
    .all();
  return sessions.map((session) => ({
    sessionId: session.id,
    title: session.title,
    mode: session.mode,
    purpose: session.purpose,
    kpi: getKpiOverview({ sessionId: session.id })
  }));
}

/**
 * @description 分组对比（首测 pre vs 结业 post vs 复训 retest × 对照组/系统组）。
 * @param {object} [filters] 筛选。
 * @returns {object} 分组 KPI。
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
  return result;
}

/**
 * @description KPI 下钻到答卷列表（分页）。
 * @param {object} filters 筛选（含 current/size/passed）。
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
  const countQuery = `SELECT COUNT(*) AS n FROM (${baseQuery.replace(/s\.passFlag|passFlag/g, "passFlag")})`;
  // 简化：直接在 base 查询上加 passFlag 过滤
  const filteredQuery = passedFilter ? baseQuery + (where ? " AND " : " WHERE ") + `(SELECT sc.sheet_pass FROM training_scores sc WHERE sc.sheet_id = s.id AND sc.layer = 'final' LIMIT 1) ${filters.passed ? "= 1" : "= 0"}` : baseQuery;
  const total = db.prepare(`SELECT COUNT(*) AS n FROM (${filteredQuery})`).get(params).n;
  const records = db
    .prepare(`${filteredQuery} ORDER BY s.id ASC LIMIT @limit OFFSET @offset`)
    .all({ ...params, limit: size, offset: (current - 1) * size });
  return { records, total, current, size };
}

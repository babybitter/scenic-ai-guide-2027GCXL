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
 * T-406：等价改写为 instr(...) > 0（语义同为子串包含；快照键名由 JSON.stringify 固定为
 * 小写 "transfer"），配合 schema.mjs 的同名表达式索引可将该扫描降至毫秒级。
 * @type {string}
 */
const SNAPSHOT_REQUIRES_TRANSFER = "instr(s.card_snapshot_json, '\"transfer\":{\"target\"') > 0";

/**
 * @description 把单个子项的通过标志提取下推为 SQL 表达式（T-406 大档查询优化）。
 * 与 `toPassFlag` 逐分支语义等价：
 * - `object` → `pass === true || pass === 1`（json_extract 对 JSON true 返回 1，两种真值同式覆盖）；
 * - JSON 布尔 / 整数 / 实数 → `= 1`；
 * - 文本 / 键缺失 → NULL（沿用 toPassFlag 对字符串与 undefined 返回 null 的口径，不计入对比）。
 * 调用方须保证 items_json 为合法 JSON（必要时先加 `json_valid(...) = 0 THEN NULL` 守卫，
 * 与旧 JS 实现的 try/catch 降级口径一致）。
 * @param {string} alias 表别名。
 * @param {string} key 子项键（F1…G2）。
 * @returns {string} SQL 标量表达式（值域 0/1/NULL）。
 */
function jsonPassExpr(alias, key) {
  const column = `${alias}.items_json`;
  return `CASE
    WHEN json_type(${column}, '$.${key}') = 'object'
      THEN (CASE WHEN json_extract(${column}, '$.${key}.pass') = 1 THEN 1 ELSE 0 END)
    WHEN json_type(${column}, '$.${key}') IN ('integer', 'real', 'true', 'false')
      THEN (CASE WHEN json_extract(${column}, '$.${key}') = 1 THEN 1 ELSE 0 END)
    ELSE NULL
  END`;
}

/**
 * @description 十项旗标快速提取正则（T-406 大档优化）：单趟扫描同时覆盖两种规范编码——
 * 模拟导入扁平格式 `{"F1":1,…}` 与实时/终评嵌套格式 `{"F1":{"pass":true},…}`。
 * 与 toPassFlag 的可判定编码逐项等价（布尔/1/0、嵌套 pass 布尔或 1/0 可判定；
 * 字符串值与缺 pass 的对象不可判定 → 不产生旗标 → 不计入对比）。
 * @type {RegExp}
 */
const ITEM_FLAG_RE = /"(F1|F2|C1|C2|V1|V2|B1|B2|G1|G2)":(?:\{"pass":(true|false|1|0)\}|(1|0)(?=[,}\s]))/gu;

/**
 * @description 从 items_json 提取十项旗标映射（值 true/false；不可判定键缺省）。
 * @param {string} itemsJson 评分 JSON 串。
 * @returns {Record<string, boolean|undefined>} 旗标映射。
 */
function extractItemFlags(itemsJson) {
  const flags = {};
  const source = String(itemsJson || "");
  for (const match of source.matchAll(ITEM_FLAG_RE)) {
    flags[match[1]] = match[2] != null ? match[2] === "true" || match[2] === "1" : match[3] === "1";
  }
  return flags;
}

/**
 * @description 收集一条复核用时（>0 按秒；role a 分列 reviewTimesA）。
 * @param {object} bucket 桶累加器。
 * @param {string} role 评分角色（a/b）。
 * @param {number|null} reviewTimeMs 复核用时毫秒。
 * @returns {void}
 */
function collectReviewTime(bucket, role, reviewTimeMs) {
  if (reviewTimeMs == null || reviewTimeMs <= 0) return;
  const seconds = Number(reviewTimeMs) / 1000;
  bucket.reviewTimes.push(seconds);
  if (role === "a") bucket.reviewTimesA.push(seconds);
}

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
  // T-406 修复：无筛选时必须补 WHERE 前缀（原实现在 getKpiOverview({}) 空参下生成
  // "JOIN ... tf.required = 1" 的非法 SQL，公开路由 GET /kpi/overview 无查询参数即 500）。
  const scopeWhere = filterSpec.where ? ` AND ${filterSpec.where.replace(/^WHERE /u, "")}` : "";
  // T-406 优化：withRow/correct/wrongTarget/unnecessary 合并为转交表单次扫描（原为五个
  // 独立子查询各扫一遍）并以 CROSS JOIN 固定"答卷 → 转交"顺序；missed（冻结快照要求
  // 转交但无 required 转交记录）独立一次快照扫描——instr 表达式已建索引
  // （idx_training_sheets_transfer_snapshot）。
  const withRowAgg = db
    .prepare(
      `SELECT
         COUNT(DISTINCT CASE WHEN tf.required = 1 THEN tf.sheet_id END) AS withRow,
         COUNT(DISTINCT CASE WHEN tf.required = 1 AND tf.correct = 1 THEN tf.sheet_id END) AS correct,
         COUNT(DISTINCT CASE WHEN tf.required = 1 AND tf.performed = 1 AND tf.correct = 0 THEN tf.sheet_id END) AS wrongTarget,
         COUNT(DISTINCT CASE WHEN tf.required = 0 AND tf.performed = 1 THEN tf.sheet_id END) AS unnecessary
       FROM training_sheets s
       JOIN training_sessions sess ON sess.id = s.session_id
       CROSS JOIN training_transfers tf
       WHERE tf.sheet_id = s.id${scopeWhere}`
    )
    .get(filterSpec.params);
  const missedRow = db
    .prepare(
      `SELECT COUNT(*) AS missed
       FROM training_sheets s
       JOIN training_sessions sess ON sess.id = s.session_id
       WHERE 1 = 1${scopeWhere} AND ${SNAPSHOT_REQUIRES_TRANSFER}
         AND NOT EXISTS (SELECT 1 FROM training_transfers tf2
           WHERE tf2.sheet_id = s.id AND tf2.required = 1)`
    )
    .get(filterSpec.params);
  const withRowCount = Number(withRowAgg?.withRow || 0);
  const missedCount = Number(missedRow?.missed || 0);
  return {
    total: withRowCount + missedCount,
    correct: Number(withRowAgg?.correct || 0),
    missed: missedCount,
    wrongTarget: Number(withRowAgg?.wrongTarget || 0),
    unnecessary: Number(withRowAgg?.unnecessary || 0)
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
    comparedItems: 0,
    agreedItems: 0
  };
}

/**
 * @description 把桶累加器折叠为标准 KPI 汇总对象。
 * T-406 大档优化：双评一致率由调用方以 SQL 下推聚合（comparedItems/agreedItems），
 * 不再在 JS 侧逐卷解析 rater 层 items_json。
 * @param {object} bucket 桶累加器。
 * @returns {object} KPI 汇总。
 */
function finalizeBucket(bucket) {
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
    raterAgreement: { rate: safeRate(bucket.comparedItems, bucket.agreedItems), total: bucket.comparedItems, agreed: bucket.agreedItems }
  };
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
  const finalFilter = filterSpec.where ? ` AND ${filterSpec.where.replace(/^WHERE /u, "")}` : "";
  // T-406 大档优化：终评口径聚合（total/G1/sheetPass/关键错误）下推 SQL，
  // json_pass 表达式与旧 JS 逐卷 JSON.parse + toPassFlag 逐分支等价。
  // CROSS JOIN 固定"答卷 → 评分"连接顺序（SQLite 语义同 INNER JOIN，仅锁定计划），
  // 强制走 idx_training_sheets_session / idx_training_scores_sheet_layer_rater，
  // 规避 planner 在百万评分行上自选 layer 类索引全扫的劣化计划。
  const finalAgg = db
    .prepare(
      `SELECT COUNT(*) AS total,
         SUM(CASE WHEN ${jsonPassExpr("fsc", "G1")} = 1 THEN 1 ELSE 0 END) AS faPassed,
         SUM(CASE WHEN fsc.sheet_pass = 1 THEN 1 ELSE 0 END) AS spPassed,
         SUM(CASE WHEN fsc.critical_codes IS NOT NULL AND fsc.critical_codes != '' THEN 1 ELSE 0 END) AS ceWith
       FROM training_sheets s
       JOIN training_sessions sess ON sess.id = s.session_id
       CROSS JOIN training_scores fsc
       WHERE fsc.sheet_id = s.id AND fsc.layer = 'final' AND json_valid(fsc.items_json)${finalFilter}`
    )
    .get(filterSpec.params);
  bucket.signedTotal = Number(finalAgg?.total || 0);
  bucket.faPassed = Number(finalAgg?.faPassed || 0);
  bucket.spPassed = Number(finalAgg?.spPassed || 0);
  bucket.ceWith = Number(finalAgg?.ceWith || 0);
  // 关键错误按代码细分：仅取 critical_codes 非空行（少数行）在 JS 拆分。
  const criticalRows = db
    .prepare(
      `SELECT fsc.critical_codes AS criticalCodes
       FROM training_sheets s
       JOIN training_sessions sess ON sess.id = s.session_id
       CROSS JOIN training_scores fsc
       WHERE fsc.sheet_id = s.id AND fsc.layer = 'final'
         AND fsc.critical_codes IS NOT NULL AND fsc.critical_codes != ''${finalFilter}`
    )
    .all(filterSpec.params);
  for (const row of criticalRows) {
    for (const code of String(row.criticalCodes || "").split("|").filter(Boolean)) {
      bucket.criticalByCode[code] = (bucket.criticalByCode[code] || 0) + 1;
    }
  }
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
       FROM training_sheets s
       JOIN training_sessions sess ON sess.id = s.session_id
       CROSS JOIN training_pending_items pi
       WHERE pi.sheet_id = s.id AND pi.required = 1 AND pi.registered = 1${finalFilter}`
    )
    .get(filterSpec.params);
  bucket.pendingTotal = Number(pendingRow?.total || 0);
  bucket.pendingClosed = Number(pendingRow?.closed || 0);
  // 6 & 7（T-406 大档优化）：双评一致率——原始串相同的配对整对免解析（同串 ⇒ 同格式同
  // 旗标，可判定子项数与一致子项数相等，用同一份正则旗标计数），仅对差异串配对做两侧
  // 逐项提取；复核用时随同一次扫描收集（双角色合集 + 主评 a 分列，>0 按秒）。
  // 正则旗标与 toPassFlag 的可判定编码逐项等价：扁平 0/1 与嵌套 {"pass":true|false|1|0}；
  // 其余编码（字符串值、缺 pass 的对象等）不匹配 → 不可判定 → 不计入，口径一致。
  // 查询为纯字符串比较（无 JSON 函数），无需 json_valid 守卫。
  const differingRows = db
    .prepare(
      `SELECT ra.items_json AS aJson, rb.items_json AS bJson,
         ra.review_time_ms AS aTime, rb.review_time_ms AS bTime
       FROM training_sheets s
       JOIN training_sessions sess ON sess.id = s.session_id
       CROSS JOIN training_scores ra
       CROSS JOIN training_scores rb
       WHERE ra.sheet_id = s.id AND ra.layer = 'rater' AND ra.rater_role = 'a'
         AND rb.sheet_id = s.id AND rb.layer = 'rater' AND rb.rater_role = 'b'
         AND ra.items_json != rb.items_json${finalFilter}`
    )
    .all(filterSpec.params);
  const identicalRows = db
    .prepare(
      `SELECT ra.items_json AS aJson, ra.review_time_ms AS aTime, rb.review_time_ms AS bTime
       FROM training_sheets s
       JOIN training_sessions sess ON sess.id = s.session_id
       CROSS JOIN training_scores ra
       CROSS JOIN training_scores rb
       WHERE ra.sheet_id = s.id AND ra.layer = 'rater' AND ra.rater_role = 'a'
         AND rb.sheet_id = s.id AND rb.layer = 'rater' AND rb.rater_role = 'b'
         AND ra.items_json = rb.items_json${finalFilter}`
    )
    .all(filterSpec.params);
  for (const row of differingRows) {
    collectReviewTime(bucket, "a", row.aTime);
    collectReviewTime(bucket, "b", row.bTime);
    const flagsA = extractItemFlags(row.aJson);
    const flagsB = extractItemFlags(row.bJson);
    for (const key of ITEM_KEYS) {
      const passA = flagsA[key];
      const passB = flagsB[key];
      if (passA == null || passB == null) continue;
      bucket.comparedItems += 1;
      if (passA === passB) bucket.agreedItems += 1;
    }
  }
  for (const row of identicalRows) {
    collectReviewTime(bucket, "a", row.aTime);
    collectReviewTime(bucket, "b", row.bTime);
    // 同串 ⇒ 两侧旗标完全一致：可判定子项数 = 旗标数，且全部一致。
    const flags = extractItemFlags(row.aJson);
    let comparable = 0;
    for (const key of ITEM_KEYS) if (flags[key] != null) comparable += 1;
    bucket.comparedItems += comparable;
    bucket.agreedItems += comparable;
  }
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
  // 1. 终评口径分组聚合（T-406 大档优化：SQL 下推 + CROSS JOIN 固定"答卷 → 评分"顺序，
  // json_pass 表达式与旧 JS 逐卷解析等价）。
  const baseWhere = baseConditions.length > 0 ? baseConditions.join(" AND ") : "1 = 1";
  const finalAggRows = db
    .prepare(
      `SELECT sess.purpose, sess.group_label AS groupLabel,
         COUNT(*) AS total,
         SUM(CASE WHEN ${jsonPassExpr("fsc", "G1")} = 1 THEN 1 ELSE 0 END) AS faPassed,
         SUM(CASE WHEN fsc.sheet_pass = 1 THEN 1 ELSE 0 END) AS spPassed,
         SUM(CASE WHEN fsc.critical_codes IS NOT NULL AND fsc.critical_codes != '' THEN 1 ELSE 0 END) AS ceWith
       FROM training_sheets s
       JOIN training_sessions sess ON sess.id = s.session_id
       CROSS JOIN training_scores fsc
       WHERE fsc.sheet_id = s.id AND fsc.layer = 'final' AND json_valid(fsc.items_json)
         AND (${baseWhere}) AND sess.purpose IN ('pre', 'post', 'retest') AND sess.group_label IN ('control', 'treatment')
       GROUP BY sess.purpose, sess.group_label`
    )
    .all(params);
  for (const row of finalAggRows) {
    const bucket = resolveBucket(row.purpose, row.groupLabel);
    if (!bucket) continue;
    bucket.signedTotal = Number(row.total || 0);
    bucket.faPassed = Number(row.faPassed || 0);
    bucket.spPassed = Number(row.spPassed || 0);
    bucket.ceWith = Number(row.ceWith || 0);
  }
  // 1b. 关键错误按代码细分：仅取 critical_codes 非空行（少数行）在 JS 拆分。
  for (const row of db
    .prepare(
      `SELECT sess.purpose, sess.group_label AS groupLabel, fsc.critical_codes AS criticalCodes
       FROM training_sheets s
       JOIN training_sessions sess ON sess.id = s.session_id
       CROSS JOIN training_scores fsc
       WHERE fsc.sheet_id = s.id AND fsc.layer = 'final'
         AND fsc.critical_codes IS NOT NULL AND fsc.critical_codes != ''
         AND (${baseWhere}) AND sess.purpose IN ('pre', 'post', 'retest') AND sess.group_label IN ('control', 'treatment')`
    )
    .all(params)) {
    const bucket = resolveBucket(row.purpose, row.groupLabel);
    if (!bucket) continue;
    for (const code of String(row.criticalCodes || "").split("|").filter(Boolean)) {
      bucket.criticalByCode[code] = (bucket.criticalByCode[code] || 0) + 1;
    }
  }
  // 2. 单趟聚合转交率（T-315 C：分母含在线漏转答卷，分子按答卷去重，与总览同一口径）。
  for (const row of db
    .prepare(
      `SELECT sess.purpose, sess.group_label AS groupLabel,
         COUNT(DISTINCT CASE WHEN tf.required = 1 THEN tf.sheet_id END) AS total,
         COUNT(DISTINCT CASE WHEN tf.correct = 1 THEN tf.sheet_id END) AS correct
       FROM training_sheets s
       JOIN training_sessions sess ON sess.id = s.session_id
       CROSS JOIN training_transfers tf
       WHERE tf.sheet_id = s.id AND tf.required = 1
         AND (${baseWhere}) AND sess.purpose IN ('pre', 'post', 'retest') AND sess.group_label IN ('control', 'treatment')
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
       WHERE (${baseWhere}) AND ${SNAPSHOT_REQUIRES_TRANSFER}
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
       FROM training_sheets s
       JOIN training_sessions sess ON sess.id = s.session_id
       CROSS JOIN training_pending_items pi
       WHERE pi.sheet_id = s.id AND pi.required = 1 AND pi.registered = 1
         AND (${baseWhere}) AND sess.purpose IN ('pre', 'post', 'retest') AND sess.group_label IN ('control', 'treatment')
       GROUP BY sess.purpose, sess.group_label`
    )
    .all(params)) {
    const bucket = resolveBucket(row.purpose, row.groupLabel);
    if (!bucket) continue;
    bucket.pendingTotal = Number(row.total || 0);
    bucket.pendingClosed = Number(row.closed || 0);
  }
  // 4. 双评一致率分组聚合（T-406 大档优化：同串整对免解析 + 差异串两侧正则逐项提取）
  //    与复核用时（随同扫描收集，双角色合集 + 主评 a 分列，>0 按秒）。
  const differingRows = db
    .prepare(
      `SELECT sess.purpose, sess.group_label AS groupLabel,
         ra.items_json AS aJson, rb.items_json AS bJson,
         ra.review_time_ms AS aTime, rb.review_time_ms AS bTime
       FROM training_sheets s
       JOIN training_sessions sess ON sess.id = s.session_id
       CROSS JOIN training_scores ra
       CROSS JOIN training_scores rb
       WHERE ra.sheet_id = s.id AND ra.layer = 'rater' AND ra.rater_role = 'a'
         AND rb.sheet_id = s.id AND rb.layer = 'rater' AND rb.rater_role = 'b'
         AND ra.items_json != rb.items_json
         AND (${baseWhere}) AND sess.purpose IN ('pre', 'post', 'retest') AND sess.group_label IN ('control', 'treatment')`
    )
    .all(params);
  const identicalRows = db
    .prepare(
      `SELECT sess.purpose, sess.group_label AS groupLabel,
         ra.items_json AS aJson, ra.review_time_ms AS aTime, rb.review_time_ms AS bTime
       FROM training_sheets s
       JOIN training_sessions sess ON sess.id = s.session_id
       CROSS JOIN training_scores ra
       CROSS JOIN training_scores rb
       WHERE ra.sheet_id = s.id AND ra.layer = 'rater' AND ra.rater_role = 'a'
         AND rb.sheet_id = s.id AND rb.layer = 'rater' AND rb.rater_role = 'b'
         AND ra.items_json = rb.items_json
         AND (${baseWhere}) AND sess.purpose IN ('pre', 'post', 'retest') AND sess.group_label IN ('control', 'treatment')`
    )
    .all(params);
  for (const row of differingRows) {
    const bucket = resolveBucket(row.purpose, row.groupLabel);
    if (!bucket) continue;
    collectReviewTime(bucket, "a", row.aTime);
    collectReviewTime(bucket, "b", row.bTime);
    const flagsA = extractItemFlags(row.aJson);
    const flagsB = extractItemFlags(row.bJson);
    for (const key of ITEM_KEYS) {
      const passA = flagsA[key];
      const passB = flagsB[key];
      if (passA == null || passB == null) continue;
      bucket.comparedItems += 1;
      if (passA === passB) bucket.agreedItems += 1;
    }
  }
  for (const row of identicalRows) {
    const bucket = resolveBucket(row.purpose, row.groupLabel);
    if (!bucket) continue;
    collectReviewTime(bucket, "a", row.aTime);
    collectReviewTime(bucket, "b", row.bTime);
    // 同串 ⇒ 两侧旗标完全一致：可判定子项数 = 旗标数，且全部一致。
    const flags = extractItemFlags(row.aJson);
    let comparable = 0;
    for (const key of ITEM_KEYS) if (flags[key] != null) comparable += 1;
    bucket.comparedItems += comparable;
    bucket.agreedItems += comparable;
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
      // T-504 修复：卡片语义为全部应转答卷中的正确转交率；
      // 达成侧 = 应转且正确转交（tf.required = 1 AND tf.correct = 1）；
      // 未达成侧 = 应转（含存在 required=1 记录的答卷 + 冻结题卡要求转交但无转交记录的普通/紧急漏转答卷）
      //           且未正确转交，与 computeTransferStats 分母口径 100% 一致且与达成侧互斥。
      return target === 1
        ? " AND EXISTS (SELECT 1 FROM training_transfers tf WHERE tf.sheet_id = s.id AND tf.required = 1 AND tf.correct = 1)"
        : ` AND (EXISTS (SELECT 1 FROM training_transfers tf0 WHERE tf0.sheet_id = s.id AND tf0.required = 1) OR ${SNAPSHOT_REQUIRES_TRANSFER})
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

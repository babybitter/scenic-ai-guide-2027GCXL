/**
 * @fileoverview 版本化评分方案读写服务（T-213）。
 * @description 读写 `training_scoring_profiles`：十项权重取值 [0,3] 且总和 ≥5（否则 422）；
 * 每次 PUT 自动生成 `version = max(version)+1` 的新行，绝不覆盖历史版本；
 * 历史版本保持可读。禁改已有历史版本行。
 */
import { getDb } from "../../../../db/database.mjs";
import { ITEM_KEYS } from "./evaluate.mjs";
import { VETO_RULE_IDS } from "./registry.mjs";

/**
 * @description 校验方案体（权重范围/总和、及格线），返回错误列表。
 * @param {object} body 方案输入。
 * @returns {string[]} 错误列表。
 */
/**
 * @description 校验方案体（权重范围/总和、及格线、否决规则锁），返回错误列表。
 * @param {object} body 方案输入。
 * @returns {string[]} 错误列表。
 */
function validateProfileBody(body) {
  const errors = [];
  const weights = body?.weights || {};
  let weightSum = 0;
  for (const key of ITEM_KEYS) {
    const weight = Number(weights[key]);
    if (!Number.isFinite(weight) || weight < 0 || weight > 3) {
      errors.push(`weights.${key} 必须为 0-3 的数值，实际 ${weights[key]}`);
      weightSum += 0;
    } else {
      weightSum += weight;
    }
  }
  if (errors.length === 0 && weightSum < 5) {
    errors.push(`十项权重之和必须 ≥5，实际 ${weightSum}`);
  }
  const passTotalMin = Number(body?.thresholds?.passTotalMin ?? 8);
  if (!Number.isFinite(passTotalMin) || passTotalMin < 0 || passTotalMin > 10) {
    errors.push(`thresholds.passTotalMin 必须为 0-10，实际 ${body?.thresholds?.passTotalMin}`);
  }
  // T-315 D：关键否决规则在服务端不可关闭（一票否决底线）。
  for (const ruleId of VETO_RULE_IDS) {
    if (body?.rules?.[ruleId]?.enabled === false) {
      errors.push(`关键否决规则 ${ruleId} 不可关闭（一票否决底线）`);
    }
  }
  return errors;
}

/**
 * @description 把数据库行转换为方案对象。
 * @param {object} row 数据库行。
 * @returns {object} 方案对象。
 */
function toProfile(row) {
  return {
    profileId: row.id,
    profileVersion: row.version,
    name: row.name,
    scenarioCode: row.scenario_code || null,
    weights: JSON.parse(row.weights_json || "{}"),
    thresholds: JSON.parse(row.thresholds_json || "{}"),
    rules: JSON.parse(row.rules_json || "{}"),
    status: row.status,
    createdBy: row.created_by,
    createdAt: row.created_at
  };
}

/**
 * @description 查询评分方案（指定 ID 全版本，或全部方案最新版本）。
 * @param {{profileId?: string, latestOnly?: boolean}} [filters={}] 过滤。
 * @returns {Array<object>} 方案列表。
 */
export function listScoringProfiles(filters = {}) {
  const db = getDb();
  if (filters.profileId) {
    const rows = db
      .prepare("SELECT * FROM training_scoring_profiles WHERE id = ? ORDER BY version ASC")
      .all(String(filters.profileId));
    return rows.map(toProfile);
  }
  const rows = filters.latestOnly !== false
    ? db.prepare(
      "SELECT * FROM training_scoring_profiles WHERE (id, version) IN (SELECT id, MAX(version) FROM training_scoring_profiles GROUP BY id) ORDER BY id ASC"
    ).all()
    : db.prepare("SELECT * FROM training_scoring_profiles ORDER BY id, version ASC").all();
  return rows.map(toProfile);
}

/**
 * @description 读取一个具体版本的方案；不存在时回退默认方案。
 * @param {string} profileId 方案 ID。
 * @param {number} [version] 版本号（缺省取最新）。
 * @returns {object} 方案对象（含 weights/thresholds/rules）。
 */
export function getScoringProfile(profileId, version) {
  const db = getDb();
  const row = version
    ? db.prepare("SELECT * FROM training_scoring_profiles WHERE id = ? AND version = ?").get(String(profileId), Number(version))
    : db.prepare("SELECT * FROM training_scoring_profiles WHERE id = ? ORDER BY version DESC LIMIT 1").get(String(profileId));
  if (!row) return { ...getDefaultProfileObject() };
  return toProfile(row);
}

/**
 * @description 默认方案对象（与种子行一致；库无该行时由内存构造）。
 * @returns {object} 默认方案。
 */
export function getDefaultProfileObject() {
  const weights = Object.fromEntries(["F1", "F2", "C1", "C2", "V1", "V2", "B1", "B2", "G1", "G2"].map((key) => [key, 1]));
  return {
    profileId: "default",
    profileVersion: 1,
    name: "默认评分方案",
    scenarioCode: null,
    weights,
    thresholds: { passTotalMin: 8 },
    rules: {},
    status: "active"
  };
}

/**
 * @description 新建评分方案（version 1；同 ID 已存在则 409）。
 * @param {object} input 新建输入（{profileId?, name, scenarioCode?, weights, thresholds?, rules?, actor}）。
 * @returns {object} 新方案。
 * @throws {Error & {statusCode: 422}} 权重校验失败。
 * @throws {Error & {statusCode: 409}} ID 已存在。
 */
export function createScoringProfile(input = {}) {
  const db = getDb();
  const profileId = String(input.profileId || input.id || "").trim()
    || `profile_${Date.now()}`;
  const exists = db.prepare("SELECT id FROM training_scoring_profiles WHERE id = ?").get(profileId);
  if (exists) {
    const error = new Error(`评分方案 ${profileId} 已存在，如需调整请走更新接口。`);
    error.statusCode = 409;
    error.code = "PROFILE_EXISTS";
    throw error;
  }
  const body = {
    weights: input.weights,
    thresholds: input.thresholds || { passTotalMin: 8 },
    rules: input.rules || {}
  };
  const errors = validateProfileBody(body);
  if (errors.length > 0) {
    const error = new Error(`评分方案校验失败：${errors[0]}`);
    error.statusCode = 422;
    error.code = "PROFILE_VALIDATION_FAILED";
    error.details = errors;
    throw error;
  }
  const now = Date.now();
  db.prepare(
    `INSERT INTO training_scoring_profiles (id, name, version, scenario_code, weights_json,
      thresholds_json, rules_json, status, created_by, created_at)
     VALUES (?, ?, 1, ?, ?, ?, ?, 'active', ?, ?)`
  ).run(
    profileId,
    String(input.name || "未命名方案"),
    input.scenarioCode ? String(input.scenarioCode) : null,
    JSON.stringify(body.weights),
    JSON.stringify(body.thresholds),
    JSON.stringify(body.rules),
    input.actor?.uid ? String(input.actor.uid) : "instructor",
    now
  );
  return getScoringProfile(profileId, 1);
}

/**
 * @description 更新评分方案：自动生成 version = max+1 新行，不覆盖历史版本。
 * @param {string} profileId 方案 ID。
 * @param {object} input 更新输入（{weights?, thresholds?, rules?, name?, actor}）。
 * @returns {object} 新版本方案。
 * @throws {Error & {statusCode: 404}} 方案不存在。
 * @throws {Error & {statusCode: 422}} 权重校验失败。
 */
export function updateScoringProfile(profileId, input = {}) {
  const db = getDb();
  const latest = db
    .prepare("SELECT * FROM training_scoring_profiles WHERE id = ? ORDER BY version DESC LIMIT 1")
    .get(String(profileId));
  if (!latest) {
    const error = new Error(`评分方案 ${profileId} 不存在。`);
    error.statusCode = 404;
    error.code = "PROFILE_NOT_FOUND";
    throw error;
  }
  const body = {
    weights: input.weights ?? JSON.parse(latest.weights_json || "{}"),
    thresholds: input.thresholds ?? JSON.parse(latest.thresholds_json || "{}"),
    rules: input.rules ?? JSON.parse(latest.rules_json || "{}")
  };
  const errors = validateProfileBody(body);
  if (errors.length > 0) {
    const error = new Error(`评分方案校验失败：${errors[0]}`);
    error.statusCode = 422;
    error.code = "PROFILE_VALIDATION_FAILED";
    error.details = errors;
    throw error;
  }
  const nextVersion = latest.version + 1;
  const now = Date.now();
  db.prepare(
    `INSERT INTO training_scoring_profiles (id, name, version, scenario_code, weights_json,
      thresholds_json, rules_json, status, created_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)`
  ).run(
    String(profileId),
    String(input.name ?? latest.name),
    nextVersion,
    latest.scenario_code,
    JSON.stringify(body.weights),
    JSON.stringify(body.thresholds),
    JSON.stringify(body.rules),
    input.actor?.uid ? String(input.actor.uid) : "instructor",
    now
  );
  return getScoringProfile(String(profileId), nextVersion);
}

/**
 * @description 方案影响试算（T-315 D）：取最近至多 20 份已交卷答卷，用方案草稿
 * 逐卷重跑 evaluateSheet，与现行机器评分对照。试算只读、纯内存、不落库；
 * 结果区分无样本（no_samples）/ 全部失败（all_failed）/ 部分失败（partial_failed）/
 * 全部通过（all_passed），不存在本地虚构样例。
 * @param {object} profileDraft 方案草稿（{weights, thresholds, rules}）。
 * @param {{limit?: number}} [options] 选项（limit 缺省 20，上限 20）。
 * @returns {Promise<object>} 试算结果。
 */
export async function previewProfileImpact(profileDraft, options = {}) {
  const db = getDb();
  const limit = Math.min(Math.max(Number(options.limit || 20), 1), 20);
  const sheets = db
    .prepare(
      `SELECT id, card_code AS cardCode FROM training_sheets
       WHERE state = 'SUBMITTED' ORDER BY submitted_at DESC, id DESC LIMIT ?`
    )
    .all(limit);
  if (sheets.length === 0) {
    return { status: "no_samples", samples: [], note: "没有已交卷答卷可试算（请先完成演练交卷）" };
  }
  const { evaluateSheet } = await import("./evaluate.mjs");
  const { assembleScoreInput } = await import("./scoreService.mjs");
  const draftProfile = {
    profileId: "preview",
    profileVersion: 0,
    weights: profileDraft?.weights || {},
    thresholds: { passTotalMin: Number(profileDraft?.thresholds?.passTotalMin ?? 8) },
    rules: profileDraft?.rules || {}
  };
  const samples = [];
  for (const sheet of sheets) {
    try {
      const input = assembleScoreInput(sheet.id);
      const output = await evaluateSheet(input, { profile: draftProfile, sealHash: "0".repeat(64) });
      samples.push({
        sheetId: sheet.id,
        cardCode: sheet.cardCode,
        previewTotal: output.totalScore,
        previewPass: output.verdict.sheetPass,
        criticalCount: output.criticalErrors.length
      });
    } catch (error) {
      samples.push({ sheetId: sheet.id, cardCode: sheet.cardCode, error: error.message });
    }
  }
  const evaluated = samples.filter((sample) => sample.error == null);
  const failedCount = evaluated.filter((sample) => sample.previewPass === false).length;
  const status = evaluated.length === 0
    ? "all_failed"
    : failedCount === 0
      ? "all_passed"
      : failedCount === evaluated.length
        ? "all_failed"
        : "partial_failed";
  return {
    status,
    samples,
    summary: { total: samples.length, evaluated: evaluated.length, failed: failedCount }
  };
}

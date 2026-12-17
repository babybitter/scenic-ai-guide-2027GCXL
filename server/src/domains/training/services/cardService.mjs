/**
 * @fileoverview 实训域题卡 CRUD 管理与双来源事实并排比较服务（T-203）。
 * @description
 * 题卡的增删改查围绕 `training_cards` / `training_card_evidence` 展开：
 * - 保存前校验所属题库为 `draft`/`validated`（复用 T-202 `assertBankMutable`）；
 * - 必填字段校验与题库导入同口径；
 * - 证据切片按 `resolveEvidenceChunk()` 解析到当前激活切片并记录快照哈希；
 * - 列表分页返回 `{ records, total, current, size }`，对齐 `useTable` 适配器契约。
 * 事实并排比较复用 T-109 `searchWithinMaterials()` 与 T-108 `compareMaterialFacts()`，
 * 只在指定资料范围内检索，绝不越出两份资料。
 */
import { getDb } from "../../../db/database.mjs";
import { ensureDefaultMaterialSources, resolveEvidenceChunk } from "./materialService.mjs";
import { searchWithinMaterials } from "./materialSearchService.mjs";
import { compareMaterialFacts } from "../../../services/factCompare.mjs";
import { assertBankMutable } from "./bankService.mjs";
import {
  DEFAULT_FIRST_ANSWER_LIMIT_S,
  DEFAULT_TOTAL_LIMIT_S,
  validateAndNormalizeTimeLimits
} from "./timeLimits.mjs";

/**
 * @description 合法的场景类型编码。
 * @type {string[]}
 */
const SCENARIO_CODES = ["fact_clarify", "source_conflict", "info_gap", "route_constraint"];

export { DEFAULT_FIRST_ANSWER_LIMIT_S, DEFAULT_TOTAL_LIMIT_S };

/**
 * @description 合法的卷别。
 * @type {string[]}
 */
const PAPER_CODES = ["A", "B"];

/**
 * @description 题卡状态取值。
 * @type {string[]}
 */
const CARD_STATUSES = ["draft", "enabled", "disabled"];

/**
 * @description 抛出 422 题卡校验失败异常。
 * @param {string[]} errors 逐条错误。
 * @returns {never} 永远抛出。
 */
function throwCardValidationFailed(errors) {
  const error = new Error(`题卡校验失败（${errors.length} 项）：${errors.slice(0, 5).join("；")}`);
  error.statusCode = 422;
  error.code = "CARD_VALIDATION_FAILED";
  error.details = errors;
  throw error;
}

/**
 * @description 校验题卡字段与证据切片，返回规范化后的写入载荷。
 * @param {object} db 数据库实例。
 * @param {object} card 题卡输入。
 * @returns {object} 规范化字段集合。
 * @throws {Error & {statusCode: 422, code: "CARD_VALIDATION_FAILED"}} 校验失败。
 */
function normalizeAndValidateCard(db, card) {
  const errors = [];
  const cardCode = String(card?.cardCode ?? card?.id ?? "").trim();
  if (!cardCode) errors.push("cardCode 缺失或为空");
  if (!PAPER_CODES.includes(card?.paper)) errors.push("paper 必须为 A 或 B");
  if (!SCENARIO_CODES.includes(card?.scenarioCode ?? card?.type)) {
    errors.push(`scenarioCode 必须是 ${SCENARIO_CODES.join("/")}`);
  }
  if (!String(card?.title || "").trim()) errors.push("title 缺失或为空");
  const difficulty = Number(card?.difficulty);
  if (!Number.isInteger(difficulty) || difficulty < 1 || difficulty > 3) {
    errors.push("difficulty 必须为 1-3 的整数");
  }
  const visitor = card?.visitor && typeof card.visitor === "object" ? card.visitor : null;
  if (!visitor || !String(visitor.question || "").trim()) errors.push("visitor.question 缺失或为空");
  if (!String(card?.targetObject ?? card?.target_object ?? "").trim()) errors.push("targetObject 缺失或为空");
  const expected = card?.expected && typeof card.expected === "object" ? card.expected : null;
  if (!expected) errors.push("expected 缺失");
  const timeLimitsInput = card?.timeLimits !== undefined
    ? card.timeLimits
    : (card?.time_limits !== undefined ? card.time_limits : undefined);
  const normalizedLimits = validateAndNormalizeTimeLimits(timeLimitsInput, {
    allowDefault: true
  });
  if (normalizedLimits.errors.length > 0) {
    errors.push(...normalizedLimits.errors);
  }
  const evidenceInput = Array.isArray(card?.evidence) ? card.evidence : [];
  if (card?.evidence !== undefined && !Array.isArray(card.evidence)) errors.push("evidence 必须为数组");
  if (errors.length > 0) throwCardValidationFailed(errors);

  // 证据切片解析（信息缺失类题卡允许零证据）。
  ensureDefaultMaterialSources();
  const evidence = [];
  for (const [index, item] of evidenceInput.entries()) {
    const doc = String(item?.doc || "").trim();
    const chunkId = String(item?.chunk_id || "").trim();
    const section = String(item?.section || "").trim();
    if (!PAPER_CODES.includes(doc)) {
      throwCardValidationFailed([`evidence[${index}] doc 必须为 A 或 B`]);
    }
    const resolved = resolveEvidenceChunk({ materialCode: doc, chunkId, sectionTitle: section });
    if (!resolved) {
      throwCardValidationFailed([
        `evidence[${index}]（${doc}/${chunkId || "无编号"}，章节「${section || "未提供"}」）无法解析到当前激活切片`
      ]);
    }
    evidence.push({
      materialCode: doc,
      chunkId: resolved.chunkId,
      sectionTitle: section || null,
      supportsJson: JSON.stringify(Array.isArray(item?.supports) ? item.supports : []),
      snapshotChunkHash: resolved.contentHash
    });
  }
  return {
    cardCode,
    paper: card.paper,
    scenarioCode: card.scenarioCode ?? card.type,
    title: String(card.title).trim(),
    difficulty,
    isTimeSensitive: (card.isTimeSensitive ?? card.timeSensitive ?? card.time_sensitive) ? 1 : 0,
    isSafety: (card.isSafety ?? card.safety) ? 1 : 0,
    visitorJson: JSON.stringify(visitor),
    followUpsJson: JSON.stringify(Array.isArray(card?.followUps ?? card?.follow_ups) ? card.followUps ?? card.follow_ups : []),
    openMaterialsJson: JSON.stringify(
      Array.isArray(card?.openMaterials ?? card?.open_materials) ? card.openMaterials ?? card.open_materials : []
    ),
    targetObject: String(card.targetObject ?? card.target_object),
    expectedJson: JSON.stringify({ ...(expected || {}), text: card.text ?? null }),
    criticalErrorCodesJson: JSON.stringify(Array.isArray(card?.criticalErrorCodes ?? card?.critical_errors) ? card.criticalErrorCodes ?? card.critical_errors : []),
    timeLimitsJson: JSON.stringify({
      first_answer_s: normalizedLimits.first_answer_s,
      total_s: normalizedLimits.total_s
    }),
    instructorNote: card.instructorNote ?? card.instructor_note ?? null,
    evidence
  };
}

/**
 * @description 分页查询题卡（按题库/卷别/场景/状态/关键词筛选）。
 * @param {{bankRowId?: number, paper?: string, scenarioCode?: string, status?: string,
 *   keyword?: string, current?: number, size?: number}} [filters={}] 筛选与分页。
 * @returns {{records: Array<object>, total: number, current: number, size: number}} 分页结果。
 */
export function listCards(filters = {}) {
  const db = getDb();
  const current = Math.max(Number(filters.current || 1), 1);
  const size = Math.min(Math.max(Number(filters.size || 20), 1), 100);
  const conditions = [];
  const params = {};
  if (filters.bankRowId) {
    conditions.push("c.bank_row_id = @bankRowId");
    params.bankRowId = Number(filters.bankRowId);
  }
  if (filters.paper) {
    conditions.push("c.paper = @paper");
    params.paper = String(filters.paper);
  }
  if (filters.scenarioCode) {
    conditions.push("c.scenario_code = @scenarioCode");
    params.scenarioCode = String(filters.scenarioCode);
  }
  if (filters.status) {
    conditions.push("c.status = @status");
    params.status = String(filters.status);
  }
  const keyword = String(filters.keyword || "").trim();
  if (keyword) {
    conditions.push("(c.card_code LIKE @keyword OR c.title LIKE @keyword)");
    params.keyword = `%${keyword}%`;
  }
  const where = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
  const total = db.prepare(`SELECT COUNT(*) AS n FROM training_cards c ${where}`).get(params).n;
  const records = db
    .prepare(
      `SELECT c.id, c.bank_row_id AS bankRowId, c.card_code AS cardCode, c.card_version AS cardVersion,
         c.paper, c.scenario_code AS scenarioCode, c.title, c.difficulty,
         c.is_time_sensitive AS isTimeSensitive, c.is_safety AS isSafety, c.target_object AS targetObject,
         c.status, c.created_at AS createdAt, c.updated_at AS updatedAt,
         (SELECT COUNT(*) FROM training_card_evidence e WHERE e.card_id = c.id) AS evidenceCount,
         (SELECT COUNT(*) FROM training_card_evidence e WHERE e.card_id = c.id AND e.is_valid = 1) AS validEvidenceCount,
         b.status AS bankStatus
       FROM training_cards c
       JOIN training_banks b ON b.row_id = c.bank_row_id
       ${where}
       ORDER BY c.paper ASC, c.card_code ASC
       LIMIT @limit OFFSET @offset`
    )
    .all({ ...params, limit: size, offset: (current - 1) * size });
  return { records, total, current, size };
}

/**
 * @description 读取单张题卡详情（含证据与所属题库状态）。
 * @param {number} cardId 题卡 ID。
 * @returns {object|null} 题卡详情；不存在为 `null`。
 */
export function getCard(cardId) {
  const db = getDb();
  const card = db.prepare("SELECT * FROM training_cards WHERE id = ?").get(Number(cardId));
  if (!card) return null;
  const bank = db
    .prepare("SELECT row_id, bank_id, version, status FROM training_banks WHERE row_id = ?")
    .get(card.bank_row_id);
  return {
    id: card.id,
    bankRowId: card.bank_row_id,
    bank: bank ? { rowId: bank.row_id, bankId: bank.bank_id, version: bank.version, status: bank.status } : null,
    cardCode: card.card_code,
    cardVersion: card.card_version,
    paper: card.paper,
    scenarioCode: card.scenario_code,
    title: card.title,
    difficulty: card.difficulty,
    isTimeSensitive: card.is_time_sensitive === 1,
    isSafety: card.is_safety === 1,
    visitor: JSON.parse(card.visitor_json || "{}"),
    followUps: JSON.parse(card.follow_ups_json || "[]"),
    openMaterials: JSON.parse(card.open_materials_json || "[]"),
    targetObject: card.target_object,
    expected: JSON.parse(card.expected_json || "{}"),
    criticalErrorCodes: JSON.parse(card.critical_error_codes_json || "[]"),
    timeLimits: JSON.parse(card.time_limits_json || "{}"),
    instructorNote: card.instructor_note,
    status: card.status,
    createdAt: card.created_at,
    updatedAt: card.updated_at,
    evidence: db
      .prepare("SELECT * FROM training_card_evidence WHERE card_id = ? ORDER BY id ASC")
      .all(card.id)
      .map((item) => ({
        id: item.id,
        materialCode: item.material_code,
        chunkId: item.chunk_id,
        sectionTitle: item.section_title,
        supports: JSON.parse(item.supports_json || "[]"),
        snapshotChunkHash: item.snapshot_chunk_hash,
        isValid: item.is_valid === 1
      }))
  };
}

/**
 * @description 新建题卡（所属题库必须可编辑；证据切片实时解析并冻结哈希）。
 * @param {object} input 新建输入。
 * @param {number} input.bankRowId 所属题库行 ID。
 * @param {object} input.card 题卡字段。
 * @param {{uid?: string, role?: string}} [input.actor] 操作人。
 * @returns {{cardId: number, cardCode: string}} 新建结果。
 * @throws {Error & {statusCode: 409}} 题库已发布或题卡编号重复时抛出。
 * @throws {Error & {statusCode: 422, code: "CARD_VALIDATION_FAILED"}} 字段或证据校验失败。
 */
export function createCard({ bankRowId, card, actor = {} } = {}) {
  const db = getDb();
  const bank = assertBankMutable(bankRowId);
  const fields = normalizeAndValidateCard(db, card);
  const now = Date.now();
  let cardId = null;
  try {
    const apply = db.transaction(() => {
      const result = db
        .prepare(
          `INSERT INTO training_cards (bank_row_id, card_code, card_version, paper, scenario_code,
            title, difficulty, is_time_sensitive, is_safety, visitor_json, follow_ups_json,
            open_materials_json, target_object, expected_json, critical_error_codes_json,
            time_limits_json, instructor_note, status, created_at, updated_at)
           VALUES (@bankRowId, @cardCode, 1, @paper, @scenarioCode, @title, @difficulty,
            @isTimeSensitive, @isSafety, @visitorJson, @followUpsJson, @openMaterialsJson,
            @targetObject, @expectedJson, @criticalErrorCodesJson, @timeLimitsJson, @instructorNote,
            'enabled', @now, @now)`
        )
        .run({ ...fields, bankRowId: bank.row_id, now });
      cardId = Number(result.lastInsertRowid);
      const insertEvidence = db.prepare(
        `INSERT INTO training_card_evidence (card_id, material_code, chunk_id, section_title,
          supports_json, snapshot_chunk_hash, is_valid)
         VALUES (@cardId, @materialCode, @chunkId, @sectionTitle, @supportsJson, @snapshotChunkHash, 1)`
      );
      for (const item of fields.evidence) insertEvidence.run({ ...item, cardId });
    });
    apply();
  } catch (error) {
    if (String(error.message || "").includes("UNIQUE")) {
      const dup = new Error(`题库 ${bank.bank_id}@${bank.version} 已存在编号「${fields.cardCode}」的题卡`);
      dup.statusCode = 409;
      dup.code = "CARD_CODE_EXISTS";
      throw dup;
    }
    throw error;
  }
  return { cardId, cardCode: fields.cardCode, bankRowId: bank.row_id, actorId: actor.uid || "" };
}

/**
 * @description 编辑题卡（可编辑字段与证据全量替换；发布/归档题库拒绝）。
 * @param {number} cardId 题卡 ID。
 * @param {object} card 题卡字段（cardCode 不可改）。
 * @param {{uid?: string, role?: string}} [actor] 操作人。
 * @returns {{cardId: number, cardCode: string}} 更新结果。
 */
export function updateCard(cardId, card, actor = {}) {
  const db = getDb();
  const existing = db.prepare("SELECT * FROM training_cards WHERE id = ?").get(Number(cardId));
  if (!existing) {
    const error = new Error("Training card not found.");
    error.statusCode = 404;
    error.code = "CARD_NOT_FOUND";
    throw error;
  }
  const bank = assertBankMutable(existing.bank_row_id);
  const fields = normalizeAndValidateCard(db, card);
  if (fields.cardCode !== existing.card_code) {
    throwCardValidationFailed(["cardCode 不可修改；如需变更请克隆题库新版本"]);
  }
  const now = Date.now();
  const apply = db.transaction(() => {
    db.prepare(
      `UPDATE training_cards SET paper = @paper, scenario_code = @scenarioCode, title = @title,
        difficulty = @difficulty, is_time_sensitive = @isTimeSensitive, is_safety = @isSafety,
        visitor_json = @visitorJson, follow_ups_json = @followUpsJson,
        open_materials_json = @openMaterialsJson, target_object = @targetObject,
        expected_json = @expectedJson, critical_error_codes_json = @criticalErrorCodesJson,
        time_limits_json = @timeLimitsJson, instructor_note = @instructorNote,
        card_version = card_version + 1, updated_at = @now
       WHERE id = @cardId`
    ).run({ ...fields, cardId: existing.id, now });
    db.prepare("DELETE FROM training_card_evidence WHERE card_id = ?").run(existing.id);
    const insertEvidence = db.prepare(
      `INSERT INTO training_card_evidence (card_id, material_code, chunk_id, section_title,
        supports_json, snapshot_chunk_hash, is_valid)
       VALUES (@cardId, @materialCode, @chunkId, @sectionTitle, @supportsJson, @snapshotChunkHash, 1)`
    );
    for (const item of fields.evidence) insertEvidence.run({ ...item, cardId: existing.id });
  });
  apply();
  return { cardId: existing.id, cardCode: fields.cardCode, bankRowId: bank.row_id, actorId: actor.uid || "" };
}

/**
 * @description 启用/停用题卡（发布/归档题库拒绝）。
 * @param {number} cardId 题卡 ID。
 * @param {"enabled"|"disabled"|"draft"} status 目标状态。
 * @param {{uid?: string, role?: string}} [actor] 操作人。
 * @returns {{cardId: number, status: string}} 结果。
 * @throws {Error & {statusCode: 400, code: "CARD_STATUS_INVALID"}} 状态取值非法。
 */
export function setCardStatus(cardId, status, actor = {}) {
  const db = getDb();
  const normalized = String(status || "").trim();
  if (!CARD_STATUSES.includes(normalized)) {
    const error = new Error(`题卡状态「${status}」非法，仅允许 ${CARD_STATUSES.join("/")}`);
    error.statusCode = 400;
    error.code = "CARD_STATUS_INVALID";
    throw error;
  }
  const existing = db.prepare("SELECT * FROM training_cards WHERE id = ?").get(Number(cardId));
  if (!existing) {
    const error = new Error("Training card not found.");
    error.statusCode = 404;
    error.code = "CARD_NOT_FOUND";
    throw error;
  }
  assertBankMutable(existing.bank_row_id);
  db.prepare("UPDATE training_cards SET status = ?, updated_at = ? WHERE id = ?")
    .run(normalized, Date.now(), existing.id);
  return { cardId: existing.id, status: normalized, actorId: actor.uid || "" };
}

/**
 * @description 从句子集合中筛选含数值/时间/规则表述的句子（事实并排比较展示用）。
 * @param {string[]} sentences 原始句子。
 * @returns {Array<{text: string}>} 含事实信息的句子。
 */
function pickFactSentences(sentences) {
  const FACT_SENTENCE = /(\d+(?:\.\d+)?\s*(?:米|m|吨|噸|元|人|块|万平方米|平方米)|\d{1,2}:\d{2}|容纳|容納|免费|免費|凭|憑|预约|預約|以广播为准|以廣播為準|开放时间|開放時間|演出|表演|场次)/iu;
  return sentences
    .filter((sentence) => FACT_SENTENCE.test(sentence))
    .map((sentence) => ({ text: sentence }));
}

/**
 * @description 双来源事实并排比较：对每份指定资料做限定检索，抽取含数值/时间/规则的句子，
 * 调用 `compareMaterialFacts()` 输出并排明细与疑似冲突项。
 * @param {object} input 比较输入。
 * @param {string} input.object 比较对象（如"九龙灌浴"）。
 * @param {string[]} input.materials 资料代号（如 ["A","B"]）。
 * @param {number} [input.limit=8] 每份资料检索条数。
 * @returns {Promise<{object: string, materials: object, comparison: Array<object>, conflicts: Array<object>}>} 比较结果。
 */
export async function compareObjectFacts({ object: targetObject, materials, limit = 8 } = {}) {
  const target = String(targetObject || "").trim();
  if (!target) {
    const error = new Error("Query param `object` is required.");
    error.statusCode = 400;
    error.code = "OBJECT_REQUIRED";
    throw error;
  }
  const codes = (Array.isArray(materials) ? materials : String(materials || "").split(","))
    .map((code) => String(code || "").trim().toUpperCase())
    .filter(Boolean);
  if (codes.length < 2) {
    const error = new Error("Query param `materials` requires at least two codes, e.g. A,B.");
    error.statusCode = 400;
    error.code = "MATERIALS_REQUIRED";
    throw error;
  }
  const materialResults = {};
  const factsByCode = {};
  for (const code of codes) {
    const results = await searchWithinMaterials({ query: target, materialCodes: [code], limit });
    materialResults[code] = results;
    factsByCode[code] = results;
  }
  const firstCode = codes[0];
  const secondCode = codes[1];
  const { factsA, factsB, comparison, conflicts } = compareMaterialFacts(
    materialResults[firstCode].map((item) => ({
      id: item.chunkId,
      content: item.content,
      title: item.title,
      scenicSpotId: null,
      scenicArea: null,
      citation: { citationId: item.chunkId, documentName: item.documentId }
    })),
    materialResults[secondCode].map((item) => ({
      id: item.chunkId,
      content: item.content,
      title: item.title,
      scenicSpotId: null,
      scenicArea: null,
      citation: { citationId: item.chunkId, documentName: item.documentId }
    })),
    { sourceLabelA: firstCode, sourceLabelB: secondCode }
  );
  const materialsPayload = {};
  for (const code of codes) {
    const sentences = (factsByCode[code] || [])
      .flatMap((item) => String(item.content || "")
        .split(/[。；;\n]+/u)
        .map((sentence) => sentence.trim())
        .filter(Boolean));
    materialsPayload[code] = {
      chunkCount: (factsByCode[code] || []).length,
      chunks: (factsByCode[code] || []).map((item) => ({
        chunkId: item.chunkId,
        title: item.title,
        sectionPath: item.sectionPath,
        materialCode: item.materialCode
      })),
      factSentences: pickFactSentences(sentences)
    };
  }
  return {
    object: target,
    materials: materialsPayload,
    comparison,
    conflicts,
    factsA,
    factsB
  };
}

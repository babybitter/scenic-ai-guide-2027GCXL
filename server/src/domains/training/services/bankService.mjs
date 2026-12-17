/**
 * @fileoverview 实训域题库 JSON 导入、结构校验与导出服务（T-201）。
 * @description
 * 输入样本为 `simulation/question_bank/lingshan_consult_bank.v1.0.0.json`（只读，键名为
 * `bank_id`/`version`/`papers`/`materials`/`cards` 等）。导入时逐条校验题库结构，
 * 并用 `resolveEvidenceChunk()` 把知识库重建后漂移/缺失的证据回链到当前激活切片
 * （漂移判定：chunk_id 命中但其章节语义与证据 `section` 不符时，按章节标题重新解析）。
 *
 * 存储映射（保持往返无损）：
 * - `training_banks.papers_json` ← 原 `papers`；
 * - `training_banks.materials_json` ← `{ materials: 原 materials, meta: {语言/场景/题量维度/
 *   评分细则/关键错误/默认时限等题库级元数据} }`（导出时原样还原）；
 * - `training_cards.expected_json` ← `{ ...原 expected, text: 原卡 text | null }`
 *   （`text` 是评分锚点数据，随 expected 一并冻结，导出时剥离还原）；
 * - 证据 `chunk_id` 统一存不含版本前缀的原始切片编号并记录 `snapshot_chunk_hash`。
 */
import { getDb } from "../../../db/database.mjs";
import { createHash } from "node:crypto";
import { recordAdminAudit } from "../../../services/adminAudit.mjs";
import {
  ensureDefaultMaterialSources,
  resolveEvidenceChunk,
  validateBankEvidence
} from "./materialService.mjs";
import { validateAndNormalizeTimeLimits } from "./timeLimits.mjs";

/**
 * @description 合法的场景类型编码。
 * @type {string[]}
 */
const SCENARIO_CODES = ["fact_clarify", "source_conflict", "info_gap", "route_constraint"];

/**
 * @description 合法的卷别。
 * @type {string[]}
 */
const PAPER_CODES = ["A", "B"];

/**
 * @description 语义化版本号模式。
 * @type {RegExp}
 */
const SEMVER_PATTERN = /^\d+\.\d+\.\d+$/u;

/**
 * @description 导览文档 ID：T-106 重建后其切片编号整体平移，是漂移回链的目标文档。
 * @type {string}
 */
const GUIDE_DOCUMENT_ID = "doc_lingshan_guide";

/**
 * @description 抛出 422 校验失败异常。
 * @param {string[]} errors 逐条可读错误列表。
 * @returns {never} 永远抛出。
 */
function throwValidationFailed(errors) {
  const error = new Error(`题库结构校验失败（${errors.length} 项）：${errors.slice(0, 5).join("；")}`);
  error.statusCode = 422;
  error.code = "BANK_VALIDATION_FAILED";
  error.details = errors;
  throw error;
}

/**
 * @description 校验题库 JSON 顶层结构与必填字段，返回逐条错误列表。
 * @param {object} bank 题库 JSON 对象。
 * @returns {string[]} 错误列表（空数组表示通过）。
 */
function validateBankJson(bank) {
  const errors = [];
  const bankId = String(bank?.bank_id || "").trim();
  if (!bankId) errors.push("bank_id 缺失或为空");
  if (!SEMVER_PATTERN.test(String(bank?.version || "").trim())) {
    errors.push(`version「${bank?.version}」不符合 semver（x.y.z）`);
  }
  const papers = bank?.papers;
  if (!papers || typeof papers !== "object" || Array.isArray(papers)
    || PAPER_CODES.some((code) => !String(papers[code] || "").trim())) {
    errors.push("papers 必须包含 A/B 两卷的非空定义");
  }
  const materials = bank?.materials;
  if (!materials || typeof materials !== "object" || Array.isArray(materials)
    || PAPER_CODES.some((code) => !String(materials[code]?.document_id || "").trim())) {
    errors.push("materials 必须包含 A/B 两份资料的 document_id");
  }
  const cards = bank?.cards;
  if (!Array.isArray(cards) || cards.length === 0) {
    errors.push("cards 必须为非空数组");
    return errors;
  }
  const seenIds = new Set();
  const perPaperScenario = { A: new Set(), B: new Set() };
  cards.forEach((card, index) => {
    const label = `cards[${index}]`;
    const cardId = String(card?.id || "").trim();
    if (!cardId) errors.push(`${label} 缺少 id`);
    else if (seenIds.has(cardId)) errors.push(`${label} 题卡编号「${cardId}」重复（A/B 卷不得重复）`);
    else seenIds.add(cardId);
    if (!PAPER_CODES.includes(card?.paper)) errors.push(`${label}（${cardId}）paper 必须为 A 或 B`);
    if (!SCENARIO_CODES.includes(card?.type)) {
      errors.push(`${label}（${cardId}）type 必须是 ${SCENARIO_CODES.join("/")}`);
    }
    if (PAPER_CODES.includes(card?.paper) && SCENARIO_CODES.includes(card?.type)) {
      perPaperScenario[card.paper].add(card.type);
    }
    if (!String(card?.title || "").trim()) errors.push(`${label}（${cardId}）缺少 title`);
    const difficulty = Number(card?.difficulty);
    if (!Number.isInteger(difficulty) || difficulty < 1 || difficulty > 3) {
      errors.push(`${label}（${cardId}）difficulty 必须为 1-3 的整数`);
    }
    if (!card?.visitor || typeof card.visitor !== "object" || !String(card.visitor.question || "").trim()) {
      errors.push(`${label}（${cardId}）缺少 visitor.question`);
    }
    if (!String(card?.target_object || "").trim()) errors.push(`${label}（${cardId}）缺少 target_object`);
    if (!card?.expected || typeof card.expected !== "object") errors.push(`${label}（${cardId}）缺少 expected`);
    const limitCheck = validateAndNormalizeTimeLimits(card?.time_limits, {
      allowDefault: false,
      prefix: `${label}（${cardId}）`
    });
    if (limitCheck.errors.length > 0) {
      errors.push(...limitCheck.errors);
    }
    // 信息缺失类题卡可能合法地没有任何证据（资料确实无记载），故仅在提供证据时逐条校验。
    if (card?.evidence !== undefined && !Array.isArray(card.evidence)) {
      errors.push(`${label}（${cardId}）evidence 必须为数组`);
    } else if (Array.isArray(card.evidence)) {
      card.evidence.forEach((item, evIndex) => {
        if (!PAPER_CODES.includes(item?.doc)) {
          errors.push(`${label} evidence[${evIndex}] doc 必须为 A 或 B`);
        }
        if (!String(item?.chunk_id || "").trim() && !String(item?.section || "").trim()) {
          errors.push(`${label}（${cardId}）evidence[${evIndex}] 需提供 chunk_id 或 section 以定位切片`);
        }
      });
    }
  });
  for (const paper of PAPER_CODES) {
    for (const scenario of SCENARIO_CODES) {
      if (!perPaperScenario[paper].has(scenario)) {
        errors.push(`${paper} 卷缺少场景「${scenario}」题卡，四类场景必须齐全`);
      }
    }
  }
  return errors;
}

/**
 * @description 归一化文本（去除全部空白），用于章节语义一致性比较。
 * @param {string} value 原始文本。
 * @returns {string} 归一化文本。
 */
function normalizeText(value) {
  return String(value || "").replace(/\s+/gu, "");
}

/**
 * @description 判断切片与证据章节标题是否语义一致（用于漂移判定）。
 * 一致标准：章节首段（或其冒号前缀/剥括号形式）命中切片 title / section_path，
 * 或切片正文首行以该段开头。
 * @param {{title: string, section_path: string, content: string}} chunkRow 切片行。
 * @param {string} section 证据章节标题。
 * @returns {boolean} 语义一致为 `true`。
 */
function sectionAgrees(chunkRow, section) {
  const first = String(section || "").split("/")[0].trim();
  if (!first) return true;
  const variants = [first];
  const plain = first.replace(/（[^）]*）$/u, "").trim();
  if (plain && plain !== first) variants.push(plain);
  if (first.includes("：")) variants.push(first.split("：")[0].trim());
  const titleSet = new Set([normalizeText(chunkRow?.title), normalizeText(chunkRow?.section_path)]);
  const contentHead = normalizeText(String(chunkRow?.content || "").slice(0, 120));
  return variants.some((variant) => {
    const norm = normalizeText(variant);
    if (!norm) return false;
    return titleSet.has(norm) || contentHead.startsWith(norm);
  });
}

/**
 * @description 解析单条证据到当前激活切片（含漂移回链）。
 * @param {object} db 数据库实例。
 * @param {{doc: string, chunk_id: string, section: string}} evidence 证据原始条目。
 * @returns {{chunkId: string, versionedId: string, documentId: string, contentHash: string|null,
 *   relinked: boolean, driftFrom?: string}|{error: string}} 解析结果或错误描述。
 */
function resolveEvidenceToChunk(db, evidence) {
  const doc = String(evidence.doc || "").trim();
  const chunkId = String(evidence.chunk_id || "").trim();
  const section = String(evidence.section || "").trim();
  const byChunk = resolveEvidenceChunk({ materialCode: doc, chunkId, sectionTitle: section });
  if (byChunk && byChunk.matchedBy === "chunk_id") {
    // 导览文档重建后编号整体平移：chunk_id 命中但章节语义不符 → 漂移，按章节标题重新解析。
    if (byChunk.documentId === GUIDE_DOCUMENT_ID && section) {
      const chunkRow = db
        .prepare("SELECT title, section_path, content FROM knowledge_chunks WHERE id = ?")
        .get(byChunk.versionedId);
      if (!sectionAgrees(chunkRow, section)) {
        const bySection = resolveEvidenceChunk({ materialCode: doc, sectionTitle: section });
        // 章节解析命中同一切片（子节名经弱匹配落在本片）不算漂移，保持 chunk_id 结果稳定。
        if (bySection && bySection.chunkId !== byChunk.chunkId) {
          return { ...bySection, relinked: true, driftFrom: byChunk.chunkId };
        }
        if (bySection) {
          return { ...byChunk, relinked: false };
        }
        return {
          error: `证据 ${doc}/${chunkId} 已漂移到「${chunkRow?.title}」章节，且章节「${section}」在来源文档中无匹配切片`
        };
      }
    }
    return { ...byChunk, relinked: false };
  }
  if (byChunk) return { ...byChunk, relinked: true };
  const bySection = resolveEvidenceChunk({ materialCode: doc, sectionTitle: section });
  if (bySection) return { ...bySection, relinked: true };
  return { error: `证据 ${doc}/${chunkId}（章节「${section || "未提供"}」）无法解析到当前激活切片` };
}

/**
 * @description 导入题库 JSON（校验通过后单事务写入，证据自动回链并记录快照哈希）。
 * 幂等：重复导入同一 bank_id+version 不会产生重复题卡/证据行。
 * @param {object} input 导入输入。
 * @param {object} input.bank 题库 JSON 对象（顶层键 bank_id/version/papers/materials/cards…）。
 * @param {{uid?: string, role?: string}} [input.actor] 操作人（写审计日志）。
 * @returns {{bankRowId: number, bankId: string, version: string, status: string,
 *   cards: number, evidence: number, relinked: Array<object>, warnings: string[]}} 导入结果。
 * @throws {Error & {statusCode: 422, code: "BANK_VALIDATION_FAILED", details: string[]}} 校验失败。
 */
export function importBankJson({ bank, actor } = {}) {
  const errors = validateBankJson(bank);
  if (errors.length > 0) throwValidationFailed(errors);
  // 登记资料（幂等）：证据回链与文档归属校验依赖 code → document_id 映射。
  ensureDefaultMaterialSources();
  const db = getDb();
  const now = Date.now();
  const bankId = String(bank.bank_id).trim();
  const version = String(bank.version).trim();
  const cards = bank.cards;
  const warnings = [];
  const relinked = [];

  // ---- 预解析全部证据（不写库）：任何一条无法解析都整体拒绝，避免半截写入 ----
  const resolvedEvidence = [];
  for (const card of cards) {
    for (const item of card.evidence || []) {
      const resolved = resolveEvidenceToChunk(db, {
        doc: item.doc,
        chunk_id: item.chunk_id,
        section: item.section
      });
      if (resolved.error) {
        throwValidationFailed([`题卡「${card.id}」${resolved.error}`]);
      }
      if (resolved.relinked) {
        relinked.push({
          cardId: card.id,
          doc: item.doc,
          from: resolved.driftFrom || item.chunk_id,
          to: resolved.chunkId,
          section: item.section || ""
        });
        if (resolved.driftFrom) {
          warnings.push(`题卡「${card.id}」来源${item.doc}证据 ${resolved.driftFrom} 漂移，已按章节回链到 ${resolved.chunkId}`);
        }
      }
      resolvedEvidence.push({ card, item, resolved });
    }
  }

  // ---- 单事务写入题库/题卡/证据（校验全部通过后才执行）----
  const insertBank = db.prepare(
    `INSERT OR IGNORE INTO training_banks (bank_id, version, status, content_hash, papers_json,
      materials_json, default_profile_id, changelog, created_by, published_at, created_at)
     VALUES (@bankId, @version, 'validated', NULL, @papersJson, @materialsJson, 'default',
       @changelog, @createdBy, NULL, @now)`
  );
  const insertCard = db.prepare(
    `INSERT OR IGNORE INTO training_cards (bank_row_id, card_code, card_version, paper, scenario_code,
      title, difficulty, is_time_sensitive, is_safety, visitor_json, follow_ups_json,
      open_materials_json, target_object, expected_json, critical_error_codes_json,
      time_limits_json, instructor_note, status, created_at, updated_at)
     VALUES (@bankRowId, @cardCode, 1, @paper, @scenarioCode, @title, @difficulty,
      @isTimeSensitive, @isSafety, @visitorJson, @followUpsJson, @openMaterialsJson,
      @targetObject, @expectedJson, @criticalErrorCodesJson, @timeLimitsJson, @instructorNote,
      'enabled', @now, @now)`
  );
  const evidenceExists = db.prepare(
    "SELECT 1 FROM training_card_evidence WHERE card_id = ? AND material_code = ? AND chunk_id = ? LIMIT 1"
  );
  const insertEvidence = db.prepare(
    `INSERT INTO training_card_evidence (card_id, material_code, chunk_id, section_title,
      supports_json, snapshot_chunk_hash, is_valid)
     VALUES (@cardId, @materialCode, @chunkId, @sectionTitle, @supportsJson, @snapshotChunkHash, 1)`
  );

  const bankRowIdResult = { rowId: null };
  const applyImport = db.transaction(() => {
    insertBank.run({
      bankId,
      version,
      papersJson: JSON.stringify(bank.papers || {}),
      materialsJson: JSON.stringify({
        materials: bank.materials || {},
        meta: {
          status: bank.status || null,
          created_at: bank.created_at || null,
          language: bank.language || null,
          scene: bank.scene || null,
          scenario_types: bank.scenario_types || [],
          dimensions: bank.dimensions || [],
          rubric_items: bank.rubric_items || [],
          critical_error_types: bank.critical_error_types || [],
          defaults: bank.defaults || {}
        }
      }),
      changelog: "初始导入（T-201）",
      createdBy: actor?.uid ? String(actor.uid) : "bank-import",
      now
    });
    const bankRow = db
      .prepare("SELECT row_id, status FROM training_banks WHERE bank_id = ? AND version = ?")
      .get(bankId, version);
    bankRowIdResult.rowId = bankRow.row_id;
    const cardIdsByCode = new Map();
    for (const card of cards) {
      insertCard.run({
        bankRowId: bankRow.row_id,
        cardCode: String(card.id).trim(),
        paper: card.paper,
        scenarioCode: card.type,
        title: String(card.title).trim(),
        difficulty: Number(card.difficulty),
        isTimeSensitive: card.time_sensitive ? 1 : 0,
        isSafety: card.safety ? 1 : 0,
        visitorJson: JSON.stringify(card.visitor || {}),
        followUpsJson: JSON.stringify(card.follow_ups || []),
        openMaterialsJson: JSON.stringify(card.open_materials || []),
        targetObject: String(card.target_object || ""),
        // text（评分锚点）随 expected 一并冻结，导出时剥离还原。
        expectedJson: JSON.stringify({ ...(card.expected || {}), text: card.text || null }),
        criticalErrorCodesJson: JSON.stringify(card.critical_errors || []),
        timeLimitsJson: JSON.stringify(card.time_limits || {}),
        instructorNote: card.instructor_note || null,
        now
      });
    }
    for (const row of db
      .prepare("SELECT id, card_code FROM training_cards WHERE bank_row_id = ?")
      .all(bankRow.row_id)) {
      cardIdsByCode.set(row.card_code, row.id);
    }
    for (const entry of resolvedEvidence) {
      const cardDbId = cardIdsByCode.get(String(entry.card.id).trim());
      insertEvidence.run({
        cardId: cardDbId,
        materialCode: entry.item.doc,
        chunkId: entry.resolved.chunkId,
        sectionTitle: entry.item.section || null,
        supportsJson: JSON.stringify(entry.item.supports || []),
        snapshotChunkHash: entry.resolved.contentHash
      });
    }
  });
  applyImport();

  // 幂等保护：重复导入时按 (card_id, material_code, chunk_id) 去重（与模拟导入同口径）。
  const dedupeEvidence = db.transaction(() => {
    db.prepare(
      `DELETE FROM training_card_evidence
       WHERE id NOT IN (
         SELECT MIN(id) FROM training_card_evidence
         GROUP BY card_id, material_code, chunk_id
       )
       AND card_id IN (SELECT id FROM training_cards WHERE bank_row_id = ?)`
    ).run(bankRowIdResult.rowId);
  });
  dedupeEvidence();

  const cardCount = db
    .prepare("SELECT COUNT(*) AS n FROM training_cards WHERE bank_row_id = ?")
    .get(bankRowIdResult.rowId).n;
  const evidenceCount = db
    .prepare(
      `SELECT COUNT(*) AS n FROM training_card_evidence e
       JOIN training_cards c ON c.id = e.card_id
       WHERE c.bank_row_id = ?`
    )
    .get(bankRowIdResult.rowId).n;

  recordAdminAudit({
    actorId: actor?.uid ? String(actor.uid) : "",
    actorRole: actor?.role ? String(actor.role) : "",
    action: "training.bank.import",
    targetType: "training_bank",
    targetId: `${bankId}@${version}`,
    status: "success",
    details: { cards: cardCount, evidence: evidenceCount, relinked: relinked.length }
  });

  return {
    bankRowId: bankRowIdResult.rowId,
    bankId,
    version,
    status: db
      .prepare("SELECT status FROM training_banks WHERE row_id = ?")
      .get(bankRowIdResult.rowId).status,
    cards: cardCount,
    evidence: evidenceCount,
    relinked,
    warnings
  };
}

/**
 * @description 读取题库列表（含证据健康度摘要），按登记时间倒序分页。
 * @param {{current?: number, size?: number, status?: string}} [filters={}] 分页与状态筛选。
 * @returns {{records: Array<object>, total: number, current: number, size: number}} 分页结果。
 */
export function listBanks(filters = {}) {
  const current = Math.max(Number(filters.current || 1), 1);
  const size = Math.min(Math.max(Number(filters.size || 20), 1), 100);
  const statusFilter = String(filters.status || "").trim();
  const where = statusFilter ? "WHERE status = @statusFilter" : "";
  const total = getDb()
    .prepare(`SELECT COUNT(*) AS n FROM training_banks ${where}`)
    .get(statusFilter ? { statusFilter } : {}).n;
  const records = getDb()
    .prepare(
      `SELECT b.row_id AS rowId, b.bank_id AS bankId, b.version, b.status, b.content_hash AS contentHash,
         b.default_profile_id AS defaultProfileId, b.changelog, b.created_by AS createdBy,
         b.published_at AS publishedAt, b.created_at AS createdAt,
         (SELECT COUNT(*) FROM training_cards c WHERE c.bank_row_id = b.row_id) AS cardCount,
         (SELECT COUNT(*) FROM training_card_evidence e JOIN training_cards c2 ON c2.id = e.card_id
           WHERE c2.bank_row_id = b.row_id AND e.is_valid = 1) AS validEvidenceCount,
         (SELECT COUNT(*) FROM training_card_evidence e JOIN training_cards c2 ON c2.id = e.card_id
           WHERE c2.bank_row_id = b.row_id) AS evidenceCount,
         (SELECT COUNT(*) FROM training_card_evidence e JOIN training_cards c2 ON c2.id = e.card_id
           WHERE c2.bank_row_id = b.row_id) AS totalEvidenceCount
       FROM training_banks b ${where}
       ORDER BY b.created_at DESC, b.row_id DESC
       LIMIT @limit OFFSET @offset`
    )
    .all({ ...(statusFilter ? { statusFilter } : {}), limit: size, offset: (current - 1) * size });
  return { records, total, current, size };
}

/**
 * @description 读取单个题库详情（含全部题卡与证据）。
 * @param {number} rowId 题库行 ID。
 * @returns {object|null} 题库详情；不存在时为 `null`。
 */
export function getBankDetail(rowId) {
  const db = getDb();
  const bank = db.prepare("SELECT * FROM training_banks WHERE row_id = ?").get(Number(rowId));
  if (!bank) return null;
  const cards = db
    .prepare("SELECT * FROM training_cards WHERE bank_row_id = ? ORDER BY paper ASC, card_code ASC")
    .all(bank.row_id)
    .map((card) => ({
      id: card.id,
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
    }));
  return {
    rowId: bank.row_id,
    bankId: bank.bank_id,
    version: bank.version,
    status: bank.status,
    contentHash: bank.content_hash,
    papers: JSON.parse(bank.papers_json || "{}"),
    materials: JSON.parse(bank.materials_json || "{}"),
    defaultProfileId: bank.default_profile_id,
    changelog: bank.changelog,
    createdBy: bank.created_by,
    publishedAt: bank.published_at,
    createdAt: bank.created_at,
    cards
  };
}

/**
 * @description 导出题库为与导入格式等价的 JSON（往返无损）。
 * @param {number} rowId 题库行 ID。
 * @returns {object|null} 与 `lingshan_consult_bank.v1.0.0.json` 结构等价的题库对象；不存在为 `null`。
 */
export function exportBankJson(rowId) {
  const detail = getBankDetail(rowId);
  if (!detail) return null;
  const materialsBundle = detail.materials || {};
  const meta = materialsBundle.meta || {};
  const bank = {
    bank_id: detail.bankId,
    version: detail.version,
    status: detail.status || meta.status || "draft",
    created_at: meta.created_at || new Date(detail.createdAt).toISOString(),
    language: meta.language || "zh-CN",
    scene: meta.scene || null,
    papers: detail.papers || {},
    // 导出时剥离登记快照字段，还原为源 JSON 的 materials 形态。
    materials: materialsBundle.materials || {},
    scenario_types: meta.scenario_types || [],
    dimensions: meta.dimensions || [],
    rubric_items: meta.rubric_items || [],
    critical_error_types: meta.critical_error_types || [],
    defaults: meta.defaults || {},
    cards: detail.cards.map((card) => {
      const expected = { ...(card.expected || {}) };
      const text = expected.text;
      delete expected.text;
      const result = {
        id: card.cardCode,
        paper: card.paper,
        type: card.scenarioCode,
        title: card.title,
        difficulty: card.difficulty,
        time_sensitive: card.isTimeSensitive,
        safety: card.isSafety,
        visitor: card.visitor,
        follow_ups: card.followUps,
        open_materials: card.openMaterials,
        target_object: card.targetObject,
        expected,
        evidence: card.evidence.map((item) => ({
          doc: item.materialCode,
          chunk_id: item.chunkId,
          ...(item.sectionTitle ? { section: item.sectionTitle } : {}),
          supports: item.supports
        })),
        critical_errors: card.criticalErrorCodes,
        ...(card.instructorNote ? { instructor_note: card.instructorNote } : {}),
        time_limits: card.timeLimits
      };
      // text 放在 instructor_note 之后、与源 JSON 的键序习惯一致（键序不影响深度比较）。
      if (text) result.text = text;
      return result;
    })
  };
  return bank;
}

/**
 * @description 导入后对题库跑一次证据有效性复查（供调用方与测试断言 46/46）。
 * @param {number} rowId 题库行 ID。
 * @returns {{checked: number, valid: number, invalid: Array<object>}} 校验摘要。
 */
export function verifyImportedBank(rowId) {
  return validateBankEvidence(Number(rowId));
}

/**
 * @description 题库版本合法状态机（T-202）。
 * `draft → validated → published → archived`；回退/跳步一律拒绝。
 * @type {Readonly<Record<string, string>>}
 */
const BANK_TRANSITIONS = Object.freeze({
  validate: { draft: "validated", validated: "validated" },
  publish: { validated: "published" },
  archive: { published: "archived" }
});

/**
 * @description 递归规范化对象键序（用于确定性内容哈希）。
 * @param {*} value 任意 JSON 值。
 * @returns {*} 键序排序后的值。
 */
function canonicalize(value) {
  if (Array.isArray(value)) return value.map((item) => canonicalize(item));
  if (value && typeof value === "object") {
    const result = {};
    for (const key of Object.keys(value).sort()) result[key] = canonicalize(value[key]);
    return result;
  }
  return value;
}

/**
 * @description 读取题库行或抛 404。
 * @param {object} db 数据库实例。
 * @param {number} rowId 题库行 ID。
 * @returns {{row_id: number, bank_id: string, version: string, status: string, papers_json: string,
 *   materials_json: string, content_hash: string|null, published_at: number|null}} 题库行。
 */
function requireBankRow(db, rowId) {
  const bank = db.prepare("SELECT * FROM training_banks WHERE row_id = ?").get(Number(rowId));
  if (!bank) {
    const error = new Error("Training bank not found.");
    error.statusCode = 404;
    error.code = "BANK_NOT_FOUND";
    throw error;
  }
  return bank;
}

/**
 * @description 断言题库尚未发布/归档（题卡可编辑）；已发布/归档抛 409 BANK_IMMUTABLE。
 * @param {number} rowId 题库行 ID。
 * @returns {{row_id: number, bank_id: string, version: string, status: string}} 题库行。
 * @throws {Error & {statusCode: 409, code: "BANK_IMMUTABLE"}} 已发布或已归档时抛出。
 */
export function assertBankMutable(rowId) {
  const db = getDb();
  const bank = requireBankRow(db, rowId);
  if (bank.status === "published" || bank.status === "archived") {
    const error = new Error(`题库 ${bank.bank_id}@${bank.version} 已${bank.status === "published" ? "发布" : "归档"}，题卡不可修改；请克隆新版本后再编辑。`);
    error.statusCode = 409;
    error.code = "BANK_IMMUTABLE";
    throw error;
  }
  return bank;
}

/**
 * @description 执行题库状态流转（含 409 非法跳转守卫）。
 * @param {object} db 数据库实例。
 * @param {number} rowId 题库行 ID。
 * @param {"validate"|"publish"|"archive"} action 动作。
 * @returns {{row_id: number, status: string}} 目标行与目标状态。
 * @throws {Error & {statusCode: 409, code: "INVALID_BANK_TRANSITION"}} 非法跳转时抛出。
 */
function transitionBank(db, rowId, action) {
  const bank = requireBankRow(db, rowId);
  const rule = BANK_TRANSITIONS[action];
  const next = rule[bank.status];
  if (!next) {
    const error = new Error(
      `题库 ${bank.bank_id}@${bank.version} 状态为 ${bank.status}，不允许执行 ${action}（合法链路 draft → validated → published → archived）`
    );
    error.statusCode = 409;
    error.code = "INVALID_BANK_TRANSITION";
    throw error;
  }
  db.prepare("UPDATE training_banks SET status = ? WHERE row_id = ?").run(next, bank.row_id);
  return { row_id: bank.row_id, status: next };
}

/**
 * @description 快照两份登记资料当前的索引版本与内容哈希到 materials_json（发布时调用）。
 * 文档级 content_hash 为空时（生成器不填），用该文档全部激活切片哈希聚合出确定性指纹。
 * @param {object} db 数据库实例。
 * @param {number} rowId 题库行 ID。
 * @returns {object} 快照对象（A/B → index_version + content_hash）。
 */
function snapshotMaterialVersions(db, rowId) {
  requireBankRow(db, rowId);
  const bundle = getDb()
    .prepare("SELECT materials_json FROM training_banks WHERE row_id = ?")
    .get(rowId);
  const snapshots = {};
  for (const row of db
    .prepare(
      `SELECT s.code, d.index_version, d.content_hash
       FROM training_material_sources s
       JOIN knowledge_documents d ON d.id = s.document_id`
    )
    .all()) {
    let contentHash = row.content_hash;
    if (!contentHash) {
      const chunkHashes = db
        .prepare(
          "SELECT content_hash FROM knowledge_chunks WHERE document_id = ? AND index_version = ? ORDER BY id ASC"
        )
        .all(row.code ? requireDocumentIdByCode(row.code) : "", row.index_version)
        .map((item) => item.content_hash || "");
      contentHash = createHash("sha256").update(chunkHashes.join("|")).digest("hex");
    }
    snapshots[row.code] = { index_version: row.index_version, content_hash: contentHash };
  }
  db.prepare("UPDATE training_banks SET materials_json = ? WHERE row_id = ?").run(
    JSON.stringify({ ...JSON.parse(bundle?.materials_json || "{}"), snapshots }),
    rowId
  );
  return snapshots;
}

/**
 * @description 按资料代号查询登记的文档 ID。
 * @param {string} code 资料代号。
 * @returns {string|null} 文档 ID。
 */
function requireDocumentIdByCode(code) {
  const row = getDb()
    .prepare("SELECT document_id FROM training_material_sources WHERE code = ?")
    .get(String(code || ""));
  return row ? row.document_id : null;
}

/**
 * @description 校验题库版本（draft/validated → validated）：复查证据有效性并流转状态。
 * @param {number} rowId 题库行 ID。
 * @param {{uid?: string, role?: string}} [actor] 操作人。
 * @returns {{rowId: number, status: string, evidence: {checked: number, valid: number, invalid: Array<object>}}} 结果。
 * @throws {Error & {statusCode: 404|409}} 题库不存在或非法跳转时抛出。
 */
export function validateBankVersion(rowId, actor = {}) {
  const db = getDb();
  const result = transitionBank(db, rowId, "validate");
  const evidence = validateBankEvidence(result.row_id);
  recordAdminAudit({
    actorId: actor.uid ? String(actor.uid) : "",
    actorRole: actor.role ? String(actor.role) : "",
    action: "training.bank.validate",
    targetType: "training_bank",
    targetId: String(result.row_id),
    status: "success",
    details: { checked: evidence.checked, valid: evidence.valid, invalid: evidence.invalid.length }
  });
  return { rowId: result.row_id, status: result.status, evidence };
}

/**
 * @description 发布题库版本：复查证据（无效 422）→ 计算规范化内容 SHA-256 → 快照资料版本 → 状态 published。
 * @param {number} rowId 题库行 ID。
 * @param {{uid?: string, role?: string}} [actor] 操作人。
 * @returns {{rowId: number, status: string, contentHash: string, publishedAt: number,
 *   snapshots: object}} 发布结果。
 * @throws {Error & {statusCode: 409, code: "INVALID_BANK_TRANSITION"}} 未验证即发布等非法跳转。
 * @throws {Error & {statusCode: 422, code: "EVIDENCE_INVALID"}} 存在无效证据时抛出。
 */
export function publishBankVersion(rowId, actor = {}) {
  const db = getDb();
  const bank = requireBankRow(db, rowId);
  const nextStatus = BANK_TRANSITIONS.publish[bank.status];
  if (!nextStatus) {
    const error = new Error(
      `题库 ${bank.bank_id}@${bank.version} 状态为 ${bank.status}，不允许执行 publish（合法链路 draft → validated → published → archived）`
    );
    error.statusCode = 409;
    error.code = "INVALID_BANK_TRANSITION";
    throw error;
  }
  // 先校验全部证据切片，失效直接 422 拒绝发布且不修改题库状态。
  const evidence = validateBankEvidence(bank.row_id);
  if (evidence.invalid.length > 0) {
    const error = new Error(`证据复查未通过（${evidence.invalid.length} 条失效），拒绝发布。`);
    error.statusCode = 422;
    error.code = "EVIDENCE_INVALID";
    error.details = evidence.invalid;
    throw error;
  }
  const exported = exportBankJson(bank.row_id);
  // 按 card_code 排序，仅对题卡集合计算规范化 JSON 的 SHA-256（方案 2.1.3：
  // 不含自增主键/时间戳/版本号，确保相同题卡内容重算哈希一致）。
  const cardsSorted = [...(exported?.cards || [])].sort((a, b) => String(a.id).localeCompare(String(b.id)));
  const canonical = canonicalize(cardsSorted.map(({ id, ...rest }) => ({ cardCode: id, ...rest })));
  const contentHash = createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
  const publishedAt = Date.now();
  let snapshots = {};
  const applyPublish = db.transaction(() => {
    db.prepare("UPDATE training_banks SET status = ? WHERE row_id = ?").run(nextStatus, bank.row_id);
    snapshots = snapshotMaterialVersions(db, bank.row_id);
    db.prepare("UPDATE training_banks SET content_hash = ?, published_at = ? WHERE row_id = ?")
      .run(contentHash, publishedAt, bank.row_id);
  });
  applyPublish();
  recordAdminAudit({
    actorId: actor.uid ? String(actor.uid) : "",
    actorRole: actor.role ? String(actor.role) : "",
    action: "training.bank.publish",
    targetType: "training_bank",
    targetId: String(bank.row_id),
    status: "success",
    details: { contentHash, snapshots, cards: cardsSorted.length }
  });
  return { rowId: bank.row_id, status: nextStatus, contentHash, publishedAt, snapshots };
}

/**
 * @description 归档题库版本（published → archived）。
 * @param {number} rowId 题库行 ID。
 * @param {{uid?: string, role?: string}} [actor] 操作人。
 * @returns {{rowId: number, status: string}} 结果。
 * @throws {Error & {statusCode: 409}} 未发布即归档时抛出。
 */
export function archiveBankVersion(rowId, actor = {}) {
  const db = getDb();
  const result = transitionBank(db, rowId, "archive");
  recordAdminAudit({
    actorId: actor.uid ? String(actor.uid) : "",
    actorRole: actor.role ? String(actor.role) : "",
    action: "training.bank.archive",
    targetType: "training_bank",
    targetId: String(result.row_id),
    status: "success",
    details: {}
  });
  return { rowId: result.row_id, status: result.status };
}

/**
 * @description 克隆题库为新版本（新行状态 draft，题卡与证据原样复制）。
 * @param {number} rowId 源题库行 ID。
 * @param {string} nextVersion 新版本号（semver）。
 * @param {string} [changelog] 变更说明。
 * @param {{uid?: string, role?: string}} [actor] 操作人。
 * @returns {{sourceRowId: number, newRowId: number, bankId: string, version: string}} 克隆结果。
 * @throws {Error & {statusCode: 400, code: "BANK_VERSION_INVALID"}} 版本号不合法。
 * @throws {Error & {statusCode: 409, code: "BANK_VERSION_EXISTS"}} 新版本已存在。
 */
export function cloneBankToNewVersion(rowId, nextVersion, changelog = "", actor = {}) {
  const db = getDb();
  const source = requireBankRow(db, rowId);
  const version = String(nextVersion || "").trim();
  if (!SEMVER_PATTERN.test(version)) {
    const error = new Error(`新版本号「${nextVersion}」不符合 semver（x.y.z）`);
    error.statusCode = 400;
    error.code = "BANK_VERSION_INVALID";
    throw error;
  }
  const exists = db
    .prepare("SELECT row_id FROM training_banks WHERE bank_id = ? AND version = ?")
    .get(source.bank_id, version);
  if (exists) {
    const error = new Error(`题库 ${source.bank_id}@${version} 已存在，不能重复克隆。`);
    error.statusCode = 409;
    error.code = "BANK_VERSION_EXISTS";
    throw error;
  }
  const now = Date.now();
  const insertBank = db.prepare(
    `INSERT INTO training_banks (bank_id, version, status, content_hash, papers_json,
      materials_json, default_profile_id, changelog, created_by, published_at, created_at)
     VALUES (@bankId, @version, 'draft', NULL, @papersJson, @materialsJson, @defaultProfileId,
       @changelog, @createdBy, NULL, @now)`
  );
  const insertCard = db.prepare(
    `INSERT INTO training_cards (bank_row_id, card_code, card_version, paper, scenario_code,
      title, difficulty, is_time_sensitive, is_safety, visitor_json, follow_ups_json,
      open_materials_json, target_object, expected_json, critical_error_codes_json,
      time_limits_json, instructor_note, status, created_at, updated_at)
     SELECT @newRowId, card_code, card_version, paper, scenario_code, title, difficulty,
      is_time_sensitive, is_safety, visitor_json, follow_ups_json, open_materials_json,
      target_object, expected_json, critical_error_codes_json, time_limits_json, instructor_note,
      status, @now, @now
     FROM training_cards WHERE bank_row_id = @sourceRowId ORDER BY id ASC`
  );
  const insertEvidence = db.prepare(
    `INSERT INTO training_card_evidence (card_id, material_code, chunk_id, section_title,
      supports_json, snapshot_chunk_hash, is_valid)
     SELECT new_cards.new_id, material_code, chunk_id, section_title, supports_json,
       snapshot_chunk_hash, is_valid
     FROM training_card_evidence e
     JOIN (
       SELECT old.id AS old_id, new.id AS new_id
       FROM training_cards old
       JOIN training_cards new ON new.bank_row_id = @newRowId AND new.card_code = old.card_code
       WHERE old.bank_row_id = @sourceRowId
     ) new_cards ON new_cards.old_id = e.card_id
     ORDER BY e.id ASC`
  );
  const newRowIdHolder = { value: null };
  const applyClone = db.transaction(() => {
    const result = insertBank.run({
      bankId: source.bank_id,
      version,
      papersJson: source.papers_json,
      materialsJson: source.materials_json,
      defaultProfileId: source.default_profile_id,
      changelog: String(changelog || "").trim() || `克隆自 ${source.version}`,
      createdBy: actor.uid ? String(actor.uid) : source.created_by,
      now
    });
    newRowIdHolder.value = Number(result.lastInsertRowid);
    insertCard.run({ newRowId: newRowIdHolder.value, sourceRowId: source.row_id, now });
    insertEvidence.run({ newRowId: newRowIdHolder.value, sourceRowId: source.row_id });
  });
  applyClone();
  recordAdminAudit({
    actorId: actor.uid ? String(actor.uid) : "",
    actorRole: actor.role ? String(actor.role) : "",
    action: "training.bank.clone",
    targetType: "training_bank",
    targetId: String(newRowIdHolder.value),
    status: "success",
    details: { sourceRowId: source.row_id, from: source.version, to: version }
  });
  return {
    sourceRowId: source.row_id,
    newRowId: newRowIdHolder.value,
    bankId: source.bank_id,
    version
  };
}

/**
 * @description 对比两个题库版本的题卡差异（新增/删除/变更，含变更字段名）。
 * @param {number} fromRowId 基线版本行 ID。
 * @param {number} toRowId 目标版本行 ID。
 * @returns {{from: {bankId: string, version: string}, to: {bankId: string, version: string},
 *   added: Array<object>, removed: Array<object>, changed: Array<{cardCode: string, fields: string[]}>}} 差异。
 */
export function diffBankVersions(fromRowId, toRowId) {
  const db = getDb();
  const fromBank = requireBankRow(db, fromRowId);
  const toBank = requireBankRow(db, toRowId);
  const loadCards = (bankRowId) => {
    const cards = db
      .prepare(
        `SELECT id, card_code, paper, scenario_code, title, difficulty, is_time_sensitive, is_safety,
           visitor_json, follow_ups_json, open_materials_json, target_object, expected_json,
           critical_error_codes_json, time_limits_json, instructor_note, status
         FROM training_cards WHERE bank_row_id = ?`
      )
      .all(bankRowId);
    const evidenceStmt = db.prepare(
      `SELECT material_code, chunk_id, section_title, supports_json
       FROM training_card_evidence WHERE card_id = ? ORDER BY id ASC`
    );
    return new Map(
      cards.map((card) => [
        card.card_code,
        {
          ...card,
          evidence_signature: JSON.stringify(evidenceStmt.all(card.id))
        }
      ])
    );
  };
  const fromCards = loadCards(fromBank.row_id);
  const toCards = loadCards(toBank.row_id);
  const COMPARE_KEYS = [
    "paper",
    "scenario_code",
    "title",
    "difficulty",
    "is_time_sensitive",
    "is_safety",
    "visitor_json",
    "follow_ups_json",
    "open_materials_json",
    "target_object",
    "expected_json",
    "critical_error_codes_json",
    "time_limits_json",
    "instructor_note",
    "status",
    "evidence_signature"
  ];
  const added = [];
  const removed = [];
  const changed = [];
  for (const [code, card] of toCards) {
    if (!fromCards.has(code)) {
      added.push({ cardCode: code, paper: card.paper, scenarioCode: card.scenario_code, title: card.title });
      continue;
    }
    const before = fromCards.get(code);
    const fields = [];
    for (const key of COMPARE_KEYS) {
      if (String(before[key] ?? "") !== String(card[key] ?? "")) {
        fields.push(key === "evidence_signature" ? "evidence" : key.replace(/_json$/, ""));
      }
    }
    if (fields.length > 0) changed.push({ cardCode: code, fields });
  }
  for (const [code, card] of fromCards) {
    if (!toCards.has(code)) {
      removed.push({ cardCode: code, paper: card.paper, scenarioCode: card.scenario_code, title: card.title });
    }
  }
  return {
    from: { bankId: fromBank.bank_id, version: fromBank.version },
    to: { bankId: toBank.bank_id, version: toBank.version },
    added,
    removed,
    changed
  };
}

/**
 * @fileoverview 实训域资料来源登记与题卡证据有效性校验服务。
 * @description 把两份开放资料（来源甲《游览指南》/ 来源乙《景点结构化数据集》）登记到
 * `training_material_sources`（快照登记时的索引版本与内容哈希），并在知识库重建后
 * 逐条复查题卡证据切片是否仍然存在、归属文档正确且内容未漂移（`validateBankEvidence`，
 * 失效原因含 `chunk_missing` / `document_mismatch` / `hash_mismatch`，UPDATE 全程单事务）。
 * `resolveEvidenceChunk` 提供只读的"切片编号 + 章节标题"回链解析，供题库导入
 * （T-201）把知识库重建后漂移/缺失的证据重新挂到当前激活切片。
 *
 * chunk_id 匹配策略（统一约定）：`training_card_evidence.chunk_id` 存**不含版本前缀**的
 * 原始 `chunk.id`（如 `chunk_guide_09_031`），以跨知识库重建稳定关联；
 * SQLite 侧 `knowledge_chunks.id` 为 `${indexVersion}:${chunk.id}`，本服务负责换算与兼容。
 */
import { getDb } from "../../../db/database.mjs";

/**
 * @description 允许登记的资料代号。
 * @type {string[]}
 */
const ALLOWED_CODES = ["A", "B"];

/**
 * @description 读取当前激活的知识索引版本行。
 * @returns {{index_version: string, chunker_version: string, generated_at: string}|null} 激活版本；无激活版本时为 `null`。
 */
function getActiveIndexVersion() {
  return getDb()
    .prepare("SELECT index_version, chunker_version, generated_at FROM knowledge_index_versions WHERE active = 1 LIMIT 1")
    .get() || null;
}

/**
 * @description 把证据引用的 chunk_id 规范化为当前激活版本内的原始切片编号。
 * 兼容三种写法：完整 `${indexVersion}:${chunkId}`、带历史版本前缀的 `*:chunkId`、裸 `chunkId`。
 * @param {string} chunkId 证据引用的切片编号。
 * @param {string} indexVersion 激活索引版本。
 * @returns {string|null} 原始切片编号；输入为空时为 `null`。
 */
function resolveRawChunkId(chunkId, indexVersion) {
  const raw = String(chunkId || "").trim();
  if (!raw) return null;
  if (indexVersion && raw.startsWith(`${indexVersion}:`)) {
    return raw.slice(indexVersion.length + 1);
  }
  return raw.includes(":") ? raw.slice(raw.lastIndexOf(":") + 1) : raw;
}

/**
 * @description 查询实训资料来源登记列表。
 * @returns {Array<{id: number, code: string, title: string, documentId: string, sourceName: string,
 *   snapshotIndexVersion: string, snapshotContentHash: string, enabled: boolean, remark: string}>} 来源列表。
 */
export function listMaterialSources() {
  return getDb()
    .prepare("SELECT * FROM training_material_sources ORDER BY code ASC")
    .all()
    .map((row) => ({
      id: row.id,
      code: row.code,
      title: row.title,
      documentId: row.document_id,
      sourceName: row.source_name,
      snapshotIndexVersion: row.snapshot_index_version,
      snapshotContentHash: row.snapshot_content_hash,
      enabled: row.enabled === 1,
      remark: row.remark || ""
    }));
}

/**
 * @description 登记或更新一份开放资料来源（幂等，按 code 覆盖快照字段）。
 * @param {object} input 登记输入。
 * @param {string} input.code 资料代号，限定 `A`（来源甲）或 `B`（来源乙）。
 * @param {string} input.title 展示名，如"游览指南"。
 * @param {string} input.documentId 对应 `knowledge_documents.id`。
 * @param {string} [input.remark] 备注。
 * @returns {{source: object, indexVersion: string, warnings: string[]}} 登记结果与警告。
 * @throws {Error & {statusCode: 400, code: "MATERIAL_CODE_INVALID"}} 代号不合法时抛出。
 * @throws {Error & {statusCode: 404, code: "KNOWLEDGE_DOCUMENT_NOT_FOUND"}} 文档不存在时抛出。
 * @throws {Error & {statusCode: 409, code: "KNOWLEDGE_INDEX_NOT_ACTIVE"}} 无激活索引版本时抛出。
 */
export function registerMaterialSource({ code, title, documentId, remark } = {}) {
  const normalizedCode = String(code || "").trim().toUpperCase();
  if (!ALLOWED_CODES.includes(normalizedCode)) {
    const error = new Error("Material code must be A or B.");
    error.statusCode = 400;
    error.code = "MATERIAL_CODE_INVALID";
    throw error;
  }
  const db = getDb();
  const document = db
    .prepare("SELECT id, file_name, content_hash, index_version FROM knowledge_documents WHERE id = ?")
    .get(String(documentId || "").trim());
  if (!document) {
    const error = new Error("Knowledge document not found.");
    error.statusCode = 404;
    error.code = "KNOWLEDGE_DOCUMENT_NOT_FOUND";
    throw error;
  }
  const active = getActiveIndexVersion();
  if (!active) {
    const error = new Error("No active knowledge index version.");
    error.statusCode = 409;
    error.code = "KNOWLEDGE_INDEX_NOT_ACTIVE";
    throw error;
  }
  const warnings = [];
  const documentIndexVersion = document.index_version || active.index_version;
  if (documentIndexVersion !== active.index_version) {
    warnings.push(
      `文档 ${document.id} 记录的索引版本 ${documentIndexVersion} 与激活版本 ${active.index_version} 不一致，已按激活版本登记`
    );
  }
  const now = Date.now();
  const existing = db.prepare("SELECT id FROM training_material_sources WHERE code = ?").get(normalizedCode);
  if (existing) {
    db.prepare(
      `UPDATE training_material_sources
       SET title = @title, document_id = @documentId, source_name = @sourceName,
         snapshot_index_version = @indexVersion, snapshot_content_hash = @contentHash,
         enabled = 1, remark = @remark, updated_at = @now
       WHERE id = @id`
    ).run({
      id: existing.id,
      title: String(title || document.file_name).trim(),
      documentId: document.id,
      sourceName: document.file_name,
      indexVersion: active.index_version,
      contentHash: document.content_hash || "",
      remark: String(remark || "").trim(),
      now
    });
  } else {
    db.prepare(
      `INSERT INTO training_material_sources
        (code, title, document_id, source_name, snapshot_index_version, snapshot_content_hash,
         enabled, remark, created_at, updated_at)
       VALUES (@code, @title, @documentId, @sourceName, @indexVersion, @contentHash, 1, @remark, @now, @now)`
    ).run({
      code: normalizedCode,
      title: String(title || document.file_name).trim(),
      documentId: document.id,
      sourceName: document.file_name,
      indexVersion: active.index_version,
      contentHash: document.content_hash || "",
      remark: String(remark || "").trim(),
      now
    });
  }
  const source = listMaterialSources().find((item) => item.code === normalizedCode);
  return { source, indexVersion: active.index_version, warnings };
}

/**
 * @description 登记默认的两份开放资料：来源甲 = 游览指南，来源乙 = 景点结构化数据集。
 * @returns {{registered: object[], warnings: string[]}} 登记结果。
 */
export function ensureDefaultMaterialSources() {
  const defaults = [
    { code: "A", title: "游览指南", documentId: "doc_lingshan_guide" },
    { code: "B", title: "景点结构化数据集", documentId: "doc_structured_lingshan_spots" }
  ];
  const registered = [];
  const warnings = [];
  for (const item of defaults) {
    const result = registerMaterialSource(item);
    registered.push(result.source);
    warnings.push(...result.warnings);
  }
  return { registered, warnings };
}

/**
 * @description 读取当前激活版本全部切片的原始编号 → 内容哈希映射。
 * @returns {Map<string, {versionedId: string, contentHash: string|null, title: string|null, documentId: string}>} 映射。
 */
function loadActiveChunkIndex() {
  const active = getActiveIndexVersion();
  const map = new Map();
  if (!active) return map;
  const rows = getDb()
    .prepare(
      "SELECT id, content_hash, title, document_id FROM knowledge_chunks WHERE index_version = ?"
    )
    .all(active.index_version);
  for (const row of rows) {
    const rawId = row.id.startsWith(`${active.index_version}:`)
      ? row.id.slice(active.index_version.length + 1)
      : row.id;
    map.set(rawId, {
      versionedId: row.id,
      contentHash: row.content_hash,
      title: row.title,
      documentId: row.document_id
    });
  }
  return map;
}

/**
 * @description 读取已登记资料的代号 → 文档 ID 映射（含停用行：映射关系仍可用于归属校验）。
 * @returns {Map<string, string>} 资料代号 → `knowledge_documents.id`。
 */
function loadRegisteredSourceDocuments() {
  const map = new Map();
  for (const row of getDb()
    .prepare("SELECT code, document_id FROM training_material_sources")
    .all()) {
    map.set(String(row.code || "").trim().toUpperCase(), row.document_id);
  }
  return map;
}

/**
 * @description 复查单个题库版本全部题卡证据的有效性（切片存在性、文档归属与内容哈希一致性）。
 * 快照哈希缺失时按当前切片内容回填；切片缺失、归属文档不符或哈希不匹配时置 `is_valid = 0`。
 * 全部 UPDATE 在单个事务内执行（T-112 Fix-5）。
 * @param {number} bankRowId 题库行 ID。
 * @returns {{checked: number, valid: number, invalid: Array<{cardId: number, cardCode: string,
 *   evidenceId: number, chunkId: string, reason: string}>}} 校验摘要。
 */
export function validateBankEvidence(bankRowId) {
  const db = getDb();
  const chunkIndex = loadActiveChunkIndex();
  const active = getActiveIndexVersion();
  const sourceDocuments = loadRegisteredSourceDocuments();
  const rows = db
    .prepare(
      `SELECT e.id AS evidence_id, e.chunk_id, e.material_code, e.snapshot_chunk_hash, e.is_valid,
         c.id AS card_id, c.card_code
       FROM training_card_evidence e
       JOIN training_cards c ON c.id = e.card_id
       WHERE c.bank_row_id = ?
       ORDER BY c.card_code ASC, e.id ASC`
    )
    .all(bankRowId);
  const invalid = [];
  let valid = 0;
  const updateEvidence = db.prepare(
    "UPDATE training_card_evidence SET is_valid = ?, snapshot_chunk_hash = ifnull(snapshot_chunk_hash, ?) WHERE id = ?"
  );
  const applyValidation = db.transaction(() => {
    for (const row of rows) {
      const rawId = resolveRawChunkId(row.chunk_id, active ? active.index_version : "");
      const chunk = rawId ? chunkIndex.get(rawId) : null;
      if (!chunk) {
        invalid.push({
          cardId: row.card_id,
          cardCode: row.card_code,
          evidenceId: row.evidence_id,
          chunkId: row.chunk_id,
          reason: "chunk_missing"
        });
        updateEvidence.run(0, null, row.evidence_id);
        continue;
      }
      // 文档归属校验：证据登记在来源甲却命中来源乙（或其他文档）的切片 → 失效。
      const expectedDocumentId = sourceDocuments.get(String(row.material_code || "").trim().toUpperCase());
      if (expectedDocumentId && chunk.documentId !== expectedDocumentId) {
        invalid.push({
          cardId: row.card_id,
          cardCode: row.card_code,
          evidenceId: row.evidence_id,
          chunkId: row.chunk_id,
          reason: "document_mismatch"
        });
        updateEvidence.run(0, null, row.evidence_id);
        continue;
      }
      if (row.snapshot_chunk_hash && row.snapshot_chunk_hash !== chunk.contentHash) {
        invalid.push({
          cardId: row.card_id,
          cardCode: row.card_code,
          evidenceId: row.evidence_id,
          chunkId: row.chunk_id,
          reason: "hash_mismatch"
        });
        updateEvidence.run(0, null, row.evidence_id);
        continue;
      }
      updateEvidence.run(1, chunk.contentHash, row.evidence_id);
      valid += 1;
    }
  });
  applyValidation();
  return { checked: rows.length, valid, invalid };
}

/**
 * @description 按资料代号 + 原始切片编号（可附章节标题）解析当前激活切片，供题库导入回链。
 * 先按 `chunk_id` 精确查找并核对文档归属；未命中（或归属不符）且提供了 `sectionTitle` 时，
 * 在对应文档的当前激活切片中按 `section_path` / `title` / 正文标题行匹配章节首条切片。
 * 本函数严格只读，绝不写入 `knowledge_*` 表（T-112 Fix-5）。
 * @param {object} input 解析输入。
 * @param {string} input.materialCode 资料代号（A/B），用于确定证据应归属的文档。
 * @param {string} [input.chunkId] 原始切片编号（兼容带版本前缀写法）。
 * @param {string} [input.sectionTitle] 章节标题（如"灵山大佛 / 基本数据"）。
 * @returns {{chunkId: string, versionedId: string, documentId: string, contentHash: string|null,
 *   matchedBy: "chunk_id"|"section_title"}|null} 解析结果；无法解析时为 `null`。
 */
export function resolveEvidenceChunk({ materialCode, chunkId, sectionTitle } = {}) {
  const db = getDb();
  const active = getActiveIndexVersion();
  if (!active) return null;
  const rawId = resolveRawChunkId(chunkId, active.index_version);
  const expectedDocumentId = loadRegisteredSourceDocuments()
    .get(String(materialCode || "").trim().toUpperCase()) || null;
  // ① 按原始切片编号精确命中，并核对文档归属。
  if (rawId) {
    const hit = loadActiveChunkIndex().get(rawId);
    if (hit && (!expectedDocumentId || hit.documentId === expectedDocumentId)) {
      return {
        chunkId: rawId,
        versionedId: hit.versionedId,
        documentId: hit.documentId,
        contentHash: hit.contentHash,
        matchedBy: "chunk_id"
      };
    }
  }
  // ② 按章节标题回链：需要登记资料确定目标文档。
  const title = String(sectionTitle || "").trim();
  if (!title || !expectedDocumentId) return null;
  const segments = title.split("/").map((item) => item.trim()).filter(Boolean);
  if (segments.length === 0) return null;
  const rows = db
    .prepare(
      `SELECT rowid, id, title, section_path, content, content_hash, document_id
       FROM knowledge_chunks
       WHERE index_version = ? AND document_id = ?
       ORDER BY rowid ASC`
    )
    .all(active.index_version, expectedDocumentId);
  // 变体展开顺序（确定性）：
  // a) 原始段与整体标题 → b) 剥离括号后缀（"亲子家庭路线（4小时轻松游）" → "亲子家庭路线"）
  // → c) 冒号前缀（"祥符禅寺：千年古刹的历史遗存" → "祥符禅寺"，对齐章节标题）。
  const variants = [];
  for (const segment of [...segments, segments.join("/")]) {
    if (variantUnseen(variants, segment)) variants.push(segment);
    const plain = segment.replace(/（[^）]*）$/u, "").trim();
    if (plain && plain !== segment && variantUnseen(variants, plain)) variants.push(plain);
    if (segment.includes("：")) {
      const head = segment.split("：")[0].trim();
      if (head && variantUnseen(variants, head)) variants.push(head);
    }
  }
  const normalizePath = (value) =>
    String(value || "").split("/").map((item) => item.trim()).filter(Boolean).join("/");
  const normalizeText = (value) => String(value || "").replace(/\s+/gu, "");
  // 层 1/2：section_path 与 title 精确匹配（按变体顺序，取章节首条切片）。
  for (const variant of variants) {
    const norm = normalizePath(variant);
    const byPath = rows.find((row) => normalizePath(row.section_path) === norm)
      || rows.find((row) => normalizePath(row.title) === norm);
    if (byPath) return buildResolvedChunk(byPath, "section_title");
  }
  // 层 3：正文首行匹配（T-106 起章节正文回填了标题行）。
  for (const variant of variants) {
    const norm = normalizeText(variant);
    const byHead = rows.find((row) => normalizeText(String(row.content || "").slice(0, 120)).startsWith(norm));
    if (byHead) return buildResolvedChunk(byHead, "section_title");
  }
  // 层 4：正文包含匹配（章节降级为章内子节，如"门票与优惠政策"在"实用游览贴士"章内）。
  for (const variant of variants) {
    const norm = normalizeText(variant);
    const byContent = rows.find((row) => normalizeText(row.content).includes(norm));
    if (byContent) return buildResolvedChunk(byContent, "section_title");
  }
  return null;
}

/**
 * @description 判断变体是否尚未加入列表（保持匹配顺序确定性）。
 * @param {string[]} variants 已收集的变体。
 * @param {string} value 候选变体。
 * @returns {boolean} 未加入过为 `true`。
 */
function variantUnseen(variants, value) {
  return value && !variants.includes(value);
}

/**
 * @description 把 knowledge_chunks 行转换为回链结果结构。
 * @param {object} row 切片行。
 * @param {"chunk_id"|"section_title"} matchedBy 命中方式。
 * @returns {{chunkId: string, versionedId: string, documentId: string, contentHash: string|null,
 *   matchedBy: string}} 回链结果。
 */
function buildResolvedChunk(row, matchedBy) {
  const active = getActiveIndexVersion();
  const rawId = row.id.startsWith(`${active.index_version}:`)
    ? row.id.slice(active.index_version.length + 1)
    : row.id;
  return {
    chunkId: rawId,
    versionedId: row.id,
    documentId: row.document_id,
    contentHash: row.content_hash,
    matchedBy
  };
}

/**
 * @description 复查全部已发布/已归档题库的证据有效性。
 * @returns {Array<{bankRowId: number, bankId: string, version: string, checked: number, valid: number,
 *   invalid: Array<object>}>} 各题库校验摘要。
 */
export function validateAllPublishedBanks() {
  const banks = getDb()
    .prepare("SELECT row_id, bank_id, version FROM training_banks WHERE status IN ('published', 'archived')")
    .all();
  return banks.map((bank) => ({
    ...bank,
    ...validateBankEvidence(bank.row_id)
  }));
}

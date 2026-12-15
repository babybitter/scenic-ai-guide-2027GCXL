/**
 * @fileoverview 实训域资料来源登记与题卡证据有效性校验服务。
 * @description 把两份开放资料（来源甲《游览指南》/ 来源乙《景点结构化数据集》）登记到
 * `training_material_sources`（快照登记时的索引版本与内容哈希），并在知识库重建后
 * 逐条复查题卡证据切片是否仍然存在且内容未漂移（`validateBankEvidence`）。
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
 * @description 复查单个题库版本全部题卡证据的有效性（切片存在性与内容哈希一致性）。
 * 快照哈希缺失时按当前切片内容回填；不匹配或切片缺失时置 `is_valid = 0`。
 * @param {number} bankRowId 题库行 ID。
 * @returns {{checked: number, valid: number, invalid: Array<{cardId: number, cardCode: string,
 *   evidenceId: number, chunkId: string, reason: string}>}} 校验摘要。
 */
export function validateBankEvidence(bankRowId) {
  const db = getDb();
  const chunkIndex = loadActiveChunkIndex();
  const active = getActiveIndexVersion();
  const rows = db
    .prepare(
      `SELECT e.id AS evidence_id, e.chunk_id, e.snapshot_chunk_hash, e.is_valid,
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
  return { checked: rows.length, valid, invalid };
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

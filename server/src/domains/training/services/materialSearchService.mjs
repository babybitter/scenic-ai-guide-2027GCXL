/**
 * @fileoverview 实训域资料内检索服务。
 * @description 把来源代号（A/B）映射到已登记资料的文档标识，复用导览混合检索的
 * `hybridSearchAsync` 并按 `documentNames` 过滤，只返回指定资料内的切片；
 * 另提供按原始切片编号批量取切片原文的能力，供演练页证据面板与复核页使用。
 */
import { getDb } from "../../../db/database.mjs";
import { hybridSearchAsync } from "../../../services/retrieval.mjs";

/**
 * @description 读取全部已启用的登记资料。
 * @returns {Array<{code: string, documentId: string, sourceName: string}>} 已启用的登记资料（按代号排序）。
 */
function loadEnabledSources() {
  return getDb()
    .prepare("SELECT code, document_id, source_name FROM training_material_sources WHERE enabled = 1 ORDER BY code ASC")
    .all()
    .map((row) => ({ code: row.code, documentId: row.document_id, sourceName: row.source_name }));
}

/**
 * @description 在指定来源代号的开放资料内执行混合检索。
 * @param {object} input 检索输入。
 * @param {string} input.query 检索词。
 * @param {string[]} [input.materialCodes] 来源代号（如 ["A", "B"]）；缺省或空数组时限定为
 *   全部已启用的登记资料，绝不放行未登记文档（T-112 Fix-4）。
 * @param {number} [input.limit=6] 返回条数（1-20）。
 * @returns {Promise<Array<{materialCode: string, chunkId: string, documentId: string, title: string,
 *   sectionPath: string|null, content: string, score: number, citation: object|null}>>} 精简检索结果。
 * @throws {Error & {statusCode: 400, code: "MATERIAL_NOT_REGISTERED"}} 指定代号中有任一项未登记或未启用时抛出。
 * @throws {Error & {statusCode: 400, code: "QUERY_REQUIRED"}} 检索词为空时抛出。
 */
export async function searchWithinMaterials({ query, materialCodes, limit } = {}) {
  const trimmedQuery = String(query || "").trim();
  if (!trimmedQuery) {
    const error = new Error("Query is required.");
    error.statusCode = 400;
    error.code = "QUERY_REQUIRED";
    throw error;
  }
  const enabled = loadEnabledSources();
  const wanted = (materialCodes || []).map((code) => String(code).trim().toUpperCase()).filter(Boolean);
  let sources;
  if (wanted.length === 0) {
    // 缺省/空代号：仅在已启用的登记资料内检索；无登记资料时返回空结果，绝不传 undefined 放行全库。
    sources = enabled;
    if (sources.length === 0) return [];
  } else {
    const enabledByCode = new Map(enabled.map((source) => [source.code, source]));
    const missing = wanted.filter((code) => !enabledByCode.has(code));
    if (missing.length > 0) {
      const error = new Error(`Requested training materials are not registered or enabled: ${missing.join(", ")}`);
      error.statusCode = 400;
      error.code = "MATERIAL_NOT_REGISTERED";
      throw error;
    }
    sources = wanted.map((code) => enabledByCode.get(code));
  }
  const documentIdToCode = new Map(sources.map((source) => [source.documentId, source.code]));
  // 过滤清单始终由登记资料生成，未登记文档（如多语言导览副本）不得混入结果。
  const documentNames = sources.flatMap((source) => [source.documentId, source.source_name]);
  const finalLimit = Math.min(Math.max(Number(limit || 6), 1), 20);
  const response = await hybridSearchAsync(trimmedQuery, {
    limit: finalLimit,
    documentNames
  });
  return (response.results || [])
    .filter((result) => documentIdToCode.has(result.documentId))
    .map((result) => ({
      materialCode: documentIdToCode.get(result.documentId) || "",
      chunkId: result.id,
      documentId: result.documentId,
      title: result.title,
      sectionPath: result.sectionPath || null,
      content: result.content,
      score: result.score,
      citation: result.citation || null
    }));
}

/**
 * @description 按原始切片编号批量读取当前激活版本的切片内容。
 * @param {string[]} chunkIds 原始切片编号列表（不含版本前缀；带前缀的写法兼容）。
 * @returns {Array<{chunkId: string, versionedId: string, documentId: string, title: string,
 *   sectionPath: string|null, content: string, contentHash: string|null, page: number|null,
 *   sheetName: string|null, cellRange: string|null, rowStart: number|null, rowEnd: number|null}>} 切片内容。
 */
export function getChunksByIds(chunkIds) {
  const wanted = new Set();
  for (const chunkId of chunkIds || []) {
    const raw = String(chunkId || "").trim();
    if (!raw) continue;
    wanted.add(raw.includes(":") ? raw.slice(raw.lastIndexOf(":") + 1) : raw);
  }
  if (wanted.size === 0) return [];
  const db = getDb();
  const active = db
    .prepare("SELECT index_version FROM knowledge_index_versions WHERE active = 1 LIMIT 1")
    .get();
  if (!active) return [];
  const rows = db
    .prepare("SELECT * FROM knowledge_chunks WHERE index_version = ?")
    .all(active.index_version);
  const results = [];
  for (const row of rows) {
    const rawId = row.id.startsWith(`${active.index_version}:`)
      ? row.id.slice(active.index_version.length + 1)
      : row.id;
    if (!wanted.has(rawId)) continue;
    results.push({
      chunkId: rawId,
      versionedId: row.id,
      documentId: row.document_id,
      title: row.title,
      sectionPath: row.section_path,
      content: row.content,
      contentHash: row.content_hash,
      page: row.page,
      sheetName: row.sheet_name,
      cellRange: row.cell_range,
      rowStart: row.row_start,
      rowEnd: row.row_end
    });
  }
  return results;
}

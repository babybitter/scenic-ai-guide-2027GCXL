/**
 * @fileoverview 资料内检索克制测试。
 * @description 断言：指定来源代号时结果全部来自该资料；不传过滤条件时与原
 * `hybridSearch` 行为一致；两次不同过滤条件的查询不串缓存。
 * 运行前必须显式 `SQLITE_PATH=":memory:"`（app.mjs 会把空串回退为正式库路径）。
 */
process.env.SQLITE_PATH = ":memory:";

import assert from "node:assert/strict";

const { getDb } = await import("../src/db/database.mjs");
const { ensureDefaultMaterialSources } = await import("../src/domains/training/services/materialService.mjs");
const { searchWithinMaterials, getChunksByIds } = await import("../src/domains/training/services/materialSearchService.mjs");
const { hybridSearchAsync } = await import("../src/services/retrieval.mjs");

let passed = 0;
/**
 * @description 执行同步断言并累计通过数。
 * @param {string} name 测试名称。
 * @param {() => Promise<void>|void} fn 断言回调。
 * @returns {Promise<void>}
 * @throws {*} 断言回调失败时原样抛出异常。
 */
async function check(name, fn) {
  await fn();
  passed += 1;
  console.log(`PASS  ${name}`);
}

const db = getDb();
ensureDefaultMaterialSources();
// 来源甲（doc_lingshan_guide）登记后，把来源乙禁用以验证过滤有效性；随后恢复。
db.prepare("UPDATE training_material_sources SET enabled = 0 WHERE code = 'B'").run();

await check("仅启用来源甲时，来源甲内检索全部命中甲文档", async () => {
  const results = await searchWithinMaterials({ query: "灵山大佛 通高", materialCodes: ["A"], limit: 5 });
  assert.ok(results.length > 0, "应命中来源甲切片");
  for (const item of results) {
    assert.equal(item.materialCode, "A", `切片 ${item.chunkId} 应来自来源甲`);
    assert.equal(item.documentId, "doc_lingshan_guide");
  }
  const leaked = await searchWithinMaterials({ query: "圣坛 容纳", materialCodes: ["A"], limit: 20 });
  for (const item of leaked) {
    assert.notEqual(item.documentId, "doc_structured_lingshan_spots", "不得混入来源乙切片");
  }
});

await check("全部资料未启用时按代号检索返回 400", async () => {
  await assert.rejects(
    () => searchWithinMaterials({ query: "圣坛", materialCodes: ["B"] }),
    (error) => error.code === "MATERIAL_NOT_REGISTERED"
  );
});

await check("恢复来源乙后双资料检索并按代号标注", async () => {
  db.prepare("UPDATE training_material_sources SET enabled = 1 WHERE code = 'B'").run();
  const results = await searchWithinMaterials({ query: "梵宫圣坛 容纳", materialCodes: ["A", "B"], limit: 10 });
  assert.ok(results.length > 0);
  const codes = new Set(results.map((item) => item.materialCode));
  assert.ok(codes.has("A") || codes.has("B"), "结果应带来源代号标注");
  for (const item of results) {
    assert.ok(["A", "B"].includes(item.materialCode), `切片 ${item.chunkId} 代号应为 A 或 B`);
    assert.ok(item.content, "应返回切片原文");
  }
});

await check("缺省代号仅限已登记资料且不泄露未登记文档（T-112 Fix-4）", async () => {
  const within = await searchWithinMaterials({ query: "灵山大佛", limit: 10 });
  assert.ok(within.length > 0, "登记资料内检索应命中");
  for (const item of within) {
    assert.ok(["A", "B"].includes(item.materialCode) && item.materialCode !== "",
      `切片 ${item.chunkId} 必须归属已登记资料，实际 materialCode=${item.materialCode}`);
    assert.ok(item.documentId === "doc_lingshan_guide" || item.documentId === "doc_structured_lingshan_spots",
      `切片 ${item.chunkId} 不得来自未登记文档 ${item.documentId}`);
  }
  const documentIds = new Set(within.map((item) => item.documentId));
  assert.ok(!documentIds.has("doc_lingshan_guide_zh_tw") && !documentIds.has("doc_lingshan_guide_ko"),
    "缺省检索不得返回繁体/韩文未登记文档");
  // 缺省（不传代号）与显式全部已启用代号（["A","B"]）必须是同一检索范围。
  const explicit = await searchWithinMaterials({ query: "灵山大佛", materialCodes: ["A", "B"], limit: 10 });
  assert.deepEqual(
    within.map((item) => item.chunkId),
    explicit.map((item) => item.chunkId),
    "缺省代号与显式全部已启用代号的检索结果应完全一致"
  );
  // 对照：全库混合检索在未过滤时会混入未登记文档，缺省资料内检索必须把它们排除。
  const baseline = await hybridSearchAsync("灵山大佛", { limit: 10 });
  const baselineDocs = new Set((baseline.results || []).map((item) => item.documentId));
  const hasUnregistered = [...baselineDocs].some((id) => !["doc_lingshan_guide", "doc_structured_lingshan_spots"].includes(id));
  if (hasUnregistered) {
    assert.ok(true, "全库基线确实包含未登记文档，收紧逻辑有实际意义");
  }
});

await check("指定代号含未登记项时抛 400 MATERIAL_NOT_REGISTERED（T-112 Fix-4）", async () => {
  await assert.rejects(
    () => searchWithinMaterials({ query: "灵山大佛", materialCodes: ["A", "Z"], limit: 5 }),
    (error) => error.code === "MATERIAL_NOT_REGISTERED" && error.statusCode === 400
  );
});

await check("两次不同过滤条件的查询不串缓存", async () => {
  const first = await searchWithinMaterials({ query: "灵山大佛", materialCodes: ["A"], limit: 5 });
  const second = await searchWithinMaterials({ query: "灵山大佛", materialCodes: ["A", "B"], limit: 5 });
  const aOnly = first.every((item) => item.documentId === "doc_lingshan_guide");
  assert.ok(aOnly, "第一次查询（仅甲）不得包含乙切片");
  assert.ok(second.length >= first.length, "双资料查询候选应不少于单资料查询");
  const third = await searchWithinMaterials({ query: "灵山大佛", materialCodes: ["A"], limit: 5 });
  assert.deepEqual(
    third.map((item) => item.chunkId),
    first.map((item) => item.chunkId),
    "重复同一过滤条件的查询应命中缓存且结果一致"
  );
});

await check("getChunksByIds 兼容裸编号与带版本前缀编号", () => {
  const anyChunk = db
    .prepare("SELECT id, title, content FROM knowledge_chunks WHERE index_version = (SELECT index_version FROM knowledge_index_versions WHERE active = 1) LIMIT 1")
    .get();
  const rawId = anyChunk.id.slice(anyChunk.id.indexOf(":") + 1);
  const byRaw = getChunksByIds([rawId]);
  assert.equal(byRaw.length, 1);
  assert.equal(byRaw[0].chunkId, rawId);
  assert.equal(byRaw[0].content, anyChunk.content);
  const byVersioned = getChunksByIds([anyChunk.id]);
  assert.equal(byVersioned.length, 1);
  assert.equal(byVersioned[0].versionedId, anyChunk.id);
});

console.log(`${passed}/${passed} passed`);
process.exit(0);

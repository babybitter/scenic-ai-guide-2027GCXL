/**
 * @fileoverview 资料来源登记与题卡证据有效性校验克制测试。
 * @description 在内存库 + 随机端口 HTTP 服务上验证：资料来源接口鉴权（401/403/200）、
 * 来源甲/乙登记幂等、chunk_id 三种写法兼容（裸 ID / 带版本前缀）、
 * 哈希篡改与切片缺失时 `validateBankEvidence` 正确置 `is_valid = 0` 并返回受影响题卡。
 *
 * 运行前必须显式设置 `SQLITE_PATH=":memory:"`（app.mjs 会把空串回退为正式库路径）。
 */
process.env.SQLITE_PATH = ":memory:";
process.env.ADMIN_PASSWORD = "admin123";
process.env.JWT_SECRET = "training-materials-test-secret";

import assert from "node:assert/strict";

const { startServer, stopServer, server } = await import("../src/app.mjs");
const { createAdminUser } = await import("../src/services/userAdmin.mjs");
const { getDb } = await import("../src/db/database.mjs");
const {
  listMaterialSources,
  registerMaterialSource,
  ensureDefaultMaterialSources,
  validateBankEvidence,
  validateAllPublishedBanks,
  resolveEvidenceChunk
} = await import("../src/domains/training/services/materialService.mjs");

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

/**
 * @description 登录并返回令牌。
 * @param {string} username 用户名。
 * @param {string} password 密码。
 * @param {string} role 角色。
 * @returns {Promise<string>} Bearer 令牌。
 */
async function login(username, password, role) {
  const response = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username, password, role })
  });
  assert.equal(response.status, 200, `登录应成功：${username}`);
  return (await response.json()).data.token;
}

/**
 * @description 发起 JSON 请求。
 * @param {string} method HTTP 方法。
 * @param {string} path 路径。
 * @param {string} [token] Bearer 令牌。
 * @param {object} [body] 请求体。
 * @returns {Promise<{status: number, body: *}>} 响应。
 */
async function request(method, path, token, body) {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {})
    },
    body: body ? JSON.stringify(body) : undefined
  });
  let parsed = null;
  try {
    parsed = await response.json();
  } catch {
    parsed = null;
  }
  return { status: response.status, body: parsed };
}

await startServer({ host: "127.0.0.1", port: 0 });
const baseUrl = `http://127.0.0.1:${server.address().port}`;
createAdminUser({ username: "ins-t107", password: "Teach@12345", role: "instructor" });
createAdminUser({ username: "tra-t107", password: "Learn@12345", role: "trainee" });

try {
  const adminToken = await login("admin", "admin123", "admin");
  const instructorToken = await login("ins-t107", "Teach@12345", "instructor");
  const traineeToken = await login("tra-t107", "Learn@12345", "trainee");

  await check("未登录访问资料来源接口返回 401", async () => {
    const result = await request("GET", "/api/admin/training/materials");
    assert.equal(result.status, 401);
  });

  await check("学员角色访问资料来源接口返回 403", async () => {
    const result = await request("GET", "/api/admin/training/materials", traineeToken);
    assert.equal(result.status, 403);
  });

  await check("管理员登记来源甲/乙并返回快照字段", async () => {
    const result = await request("POST", "/api/admin/training/materials", adminToken, {
      code: "A",
      title: "游览指南",
      documentId: "doc_lingshan_guide"
    });
    assert.equal(result.status, 200);
    assert.equal(result.body.data.source.code, "A");
    assert.equal(result.body.data.source.documentId, "doc_lingshan_guide");
    assert.ok(result.body.data.source.snapshotIndexVersion, "应记录索引版本");
    const bad = await request("POST", "/api/admin/training/materials", adminToken, {
      code: "C",
      title: "未知",
      documentId: "doc_lingshan_guide"
    });
    assert.equal(bad.status, 400, "非法代号应 400");
    const missing = await request("POST", "/api/admin/training/materials", adminToken, {
      code: "B",
      title: "缺失",
      documentId: "doc_not_exists"
    });
    assert.equal(missing.status, 404, "未知文档应 404");
  });

  await check("教员可查询资料来源且默认初始化覆盖来源乙", async () => {
    ensureDefaultMaterialSources();
    const result = await request("GET", "/api/admin/training/materials", instructorToken);
    assert.equal(result.status, 200);
    const codes = result.body.data.materials.map((item) => item.code);
    assert.deepEqual(codes, ["A", "B"]);
    assert.equal(result.body.data.materials[1].title, "景点结构化数据集");
    const repeat = listMaterialSources();
    assert.equal(repeat.length, 2, "重复登记应幂等");
  });

  await check("validateBankEvidence：有效证据通过且快照哈希回填", async () => {
    const db = getDb();
    const version = db.prepare("SELECT index_version FROM knowledge_index_versions WHERE active = 1").get().index_version;
    const chunk = db
      .prepare("SELECT id, content_hash FROM knowledge_chunks WHERE index_version = ? AND id LIKE '%:chunk_guide_09_031'")
      .get(version);
    assert.ok(chunk, "激活版本应包含灵山大佛章节切片");
    const rawChunkId = chunk.id.slice(version.length + 1);
    const bankId = db.prepare(
      `INSERT INTO training_banks (bank_id, version, status, created_by, created_at)
       VALUES ('bank_t107', '1.0.0', 'published', 'test', 0)`
    ).run().lastInsertRowid;
    const cardId = db.prepare(
      `INSERT INTO training_cards (bank_row_id, card_code, card_version, paper, scenario_code, title,
        difficulty, visitor_json, follow_ups_json, open_materials_json, target_object, expected_json,
        critical_error_codes_json, time_limits_json, created_at, updated_at)
       VALUES (?, 'T1-01', 1, 'A', 'fact_clarify', '证据校验测试卡', 1, '{}', '[]', '[]', '', '{}', '[]', '{}', 0, 0)`
    ).run(bankId).lastInsertRowid;
    db.prepare(
      `INSERT INTO training_card_evidence (card_id, material_code, chunk_id, snapshot_chunk_hash)
       VALUES (?, 'A', ?, ?)`
    ).run(cardId, rawChunkId, chunk.content_hash);
    // 带版本前缀的写法也应兼容
    db.prepare(
      `INSERT INTO training_card_evidence (card_id, material_code, chunk_id, snapshot_chunk_hash)
       VALUES (?, 'A', ?, NULL)`
    ).run(cardId, chunk.id);
    const result = validateBankEvidence(bankId);
    assert.equal(result.checked, 2);
    assert.equal(result.valid, 2, "两条证据均应有效");
    assert.deepEqual(result.invalid, []);
    const stored = db.prepare("SELECT snapshot_chunk_hash, is_valid FROM training_card_evidence WHERE card_id = ? ORDER BY id").all(cardId);
    assert.equal(stored[1].is_valid, 1, "缺失快照哈希应回填后判有效");
    assert.equal(stored[1].snapshot_chunk_hash, chunk.content_hash);
  });

  await check("篡改切片哈希后校验返回受影响题卡且 is_valid 置 0", async () => {
    const db = getDb();
    const evidence = db.prepare(
      "SELECT e.id, c.bank_row_id, c.card_code FROM training_card_evidence e JOIN training_cards c ON c.id = e.card_id ORDER BY e.id LIMIT 1"
    ).get();
    db.prepare("UPDATE training_card_evidence SET snapshot_chunk_hash = ? WHERE id = ?")
      .run("deadbeef".repeat(8), evidence.id);
    const result = validateBankEvidence(evidence.bank_row_id);
    assert.equal(result.invalid.length, 1);
    assert.equal(result.invalid[0].cardCode, evidence.card_code, "应返回受影响题卡编号");
    assert.equal(result.invalid[0].reason, "hash_mismatch");
    const stored = db.prepare("SELECT is_valid FROM training_card_evidence WHERE id = ?").get(evidence.id);
    assert.equal(stored.is_valid, 0, "is_valid 应置 0");
  });

  await check("切片缺失判 chunk_missing，validateAllPublishedBanks 覆盖已发布题库", async () => {
    const db = getDb();
    const bank = db.prepare("SELECT row_id FROM training_banks WHERE bank_id = 'bank_t107'").get();
    const card = db.prepare("SELECT id FROM training_cards WHERE bank_row_id = ? LIMIT 1").get(bank.row_id);
    db.prepare(
      `INSERT INTO training_card_evidence (card_id, material_code, chunk_id, snapshot_chunk_hash)
       VALUES (?, 'A', 'chunk_not_exists_xyz', NULL)`
    ).run(card.id);
    const result = validateBankEvidence(bank.row_id);
    const missing = result.invalid.find((item) => item.reason === "chunk_missing");
    assert.ok(missing, "应包含 chunk_missing 明细");
    const all = validateAllPublishedBanks();
    assert.ok(all.some((item) => item.bank_id === "bank_t107"), "已发布题库应纳入复查");
  });

  // —— T-112 Fix-5 ——

  await check("来源甲证据错指来源乙切片判 document_mismatch（T-112 Fix-5）", async () => {
    const db = getDb();
    const version = db.prepare("SELECT index_version FROM knowledge_index_versions WHERE active = 1").get().index_version;
    const spotChunk = db
      .prepare("SELECT id, content_hash FROM knowledge_chunks WHERE index_version = ? AND id LIKE '%:chunk_spot_LS-011'")
      .get(version);
    assert.ok(spotChunk, "激活版本应包含来源乙 LS-011 切片");
    const spotRawId = spotChunk.id.slice(version.length + 1);
    const bank = db.prepare("SELECT row_id FROM training_banks WHERE bank_id = 'bank_t107'").get();
    const card = db.prepare("SELECT id FROM training_cards WHERE bank_row_id = ? LIMIT 1").get(bank.row_id);
    db.prepare(
      `INSERT INTO training_card_evidence (card_id, material_code, chunk_id, snapshot_chunk_hash)
       VALUES (?, 'A', ?, NULL)`
    ).run(card.id, spotRawId);
    const result = validateBankEvidence(bank.row_id);
    const mismatch = result.invalid.find((item) => item.reason === "document_mismatch" && item.chunkId === spotRawId);
    assert.ok(mismatch, "来源甲证据命中来源乙切片应判 document_mismatch");
    const stored = db.prepare("SELECT is_valid FROM training_card_evidence WHERE chunk_id = ?").get(spotRawId);
    assert.equal(stored.is_valid, 0, "is_valid 应置 0");
    // 来源乙代号登记同一切片则归属正确（对照组）。
    const okResult = resolveEvidenceChunk({ materialCode: "B", chunkId: spotRawId });
    assert.ok(okResult, "来源乙代号解析自身切片应命中");
    assert.equal(okResult.matchedBy, "chunk_id");
    assert.equal(okResult.documentId, "doc_structured_lingshan_spots");
  });

  await check("resolveEvidenceChunk 按 chunk_id 与章节标题回链（T-112 Fix-5）", async () => {
    // ① 当前激活切片按 chunk_id 精确命中。
    const direct = resolveEvidenceChunk({ materialCode: "A", chunkId: "chunk_guide_09_031" });
    assert.ok(direct, "chunk_id 精确命中应返回结果");
    assert.equal(direct.matchedBy, "chunk_id");
    assert.equal(direct.documentId, "doc_lingshan_guide");
    assert.ok(direct.versionedId.endsWith(":chunk_guide_09_031"));
    assert.ok(direct.contentHash, "应返回切片内容哈希");
    // ② 来源甲旧编号（T-106 重建后缺失）按章节标题回链到「灵山大佛」章节首条切片。
    const relinked = resolveEvidenceChunk({
      materialCode: "A",
      chunkId: "chunk_guide_19_043",
      sectionTitle: "灵山大佛 / 基本数据"
    });
    assert.ok(relinked, "缺失切片应按章节标题回链");
    assert.equal(relinked.matchedBy, "section_title");
    assert.equal(relinked.documentId, "doc_lingshan_guide");
    assert.equal(relinked.chunkId, "chunk_guide_09_031");
    // ③ 漂移存在（ID 在但指向错误章节）时 chunk_id 命中仍按原样返回，回链决策交由导入方。
    const drifted = resolveEvidenceChunk({ materialCode: "A", chunkId: "chunk_guide_13_035" });
    assert.ok(drifted, "漂移 ID 仍存在于索引中应按 chunk_id 返回");
    assert.equal(drifted.chunkId, "chunk_guide_13_035");
    assert.equal(drifted.matchedBy, "chunk_id");
    // ④ 证据归属不符且无章节标题可回链时返回 null（绝不跨文档放行）。
    const rejected = resolveEvidenceChunk({ materialCode: "A", chunkId: "chunk_spot_LS-011" });
    assert.equal(rejected, null, "来源甲代号解析来源乙切片不得放行");
    // ⑤ 未登记代号不做章节回链。
    const unregistered = resolveEvidenceChunk({ materialCode: "Z", chunkId: "chunk_guide_09_031" });
    assert.ok(unregistered === null || unregistered.documentId !== undefined,
      "未登记代号至多按裸 chunk_id 命中，不做章节回链");
  });

  console.log(`${passed}/${passed} passed`);
} finally {
  await stopServer();
}
process.exit(0);

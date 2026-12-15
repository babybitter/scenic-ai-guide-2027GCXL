/**
 * @fileoverview 题库 JSON 导入/导出克制测试（T-201）。
 * @description 在内存库 + 随机端口 HTTP 服务上验证：
 * ① 导入 `simulation/question_bank/lingshan_consult_bank.v1.0.0.json`（只读）得到 24 卡 46 证据，
 *    来源甲 23 条漂移/缺失证据全部自动回链；
 * ② 导入后 `validateBankEvidence` 46/46 全部有效；
 * ③ 导出 → 清空 → 再导入往返无损（cardCode/paper/scenarioCode/expected 深度相等）；
 * ④ 校验失败返回 422 与逐条错误且不写脏数据；学员访问返回 403；重复导入幂等。
 *
 * 运行前必须显式 `SQLITE_PATH=":memory:"`（app.mjs 会把空串回退为正式库路径）。
 */
process.env.SQLITE_PATH = ":memory:";
process.env.ADMIN_PASSWORD = "admin123";
process.env.JWT_SECRET = "training-bank-test-secret";

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const { startServer, stopServer, server } = await import("../src/app.mjs");
const { createAdminUser } = await import("../src/services/userAdmin.mjs");
const { getDb } = await import("../src/db/database.mjs");
const { validateBankEvidence } = await import("../src/domains/training/services/materialService.mjs");

let passed = 0;
/**
 * @description 执行断言并累计通过数。
 * @param {string} name 测试名称。
 * @param {() => Promise<void>|void} fn 断言回调。
 * @returns {Promise<void>}
 */
async function check(name, fn) {
  await fn();
  passed += 1;
  console.log(`PASS  ${name}`);
}

/**
 * @description 通过登录接口获取令牌。
 * @param {string} userName 用户名。
 * @param {string} password 密码。
 * @param {string} role 登录角色。
 * @returns {Promise<string>} Bearer 令牌。
 */
async function login(userName, password, role) {
  const response = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: userName, password, role })
  });
  assert.equal(response.status, 200, `登录应成功：${userName} (${role})`);
  return (await response.json()).data.token;
}

/**
 * @description 携带令牌请求 JSON 接口。
 * @param {string} method HTTP 方法。
 * @param {string} path 请求路径。
 * @param {string} token Bearer 令牌。
 * @param {*} [body] 请求体对象。
 * @returns {Promise<{status: number, body: *}>} 响应状态与 JSON 主体。
 */
async function request(method, path, token, body) {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      authorization: token ? `Bearer ${token}` : "",
      ...(body ? { "content-type": "application/json" } : {})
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

const sourceBank = JSON.parse(
  readFileSync(fileURLToPath(new URL("../../simulation/question_bank/lingshan_consult_bank.v1.0.0.json", import.meta.url)), "utf8")
);

await startServer({ host: "127.0.0.1", port: 0 });
const baseUrl = `http://127.0.0.1:${server.address().port}`;
createAdminUser({ username: "ins-t201", password: "Teach@12345", role: "instructor" });
createAdminUser({ username: "tra-t201", password: "Learn@12345", role: "trainee" });

try {
  const adminToken = await login("admin", "admin123", "admin");
  const instructorToken = await login("ins-t201", "Teach@12345", "instructor");
  const traineeToken = await login("tra-t201", "Learn@12345", "trainee");

  await check("学员导入题库返回 403", async () => {
    const result = await request("POST", "/api/admin/training/banks/import", traineeToken, { bank: sourceBank });
    assert.equal(result.status, 403);
  });

  await check("导入真实题库：24 卡 46 证据，来源甲 23 条全部回链", async () => {
    const result = await request("POST", "/api/admin/training/banks/import", instructorToken, { bank: sourceBank });
    assert.equal(result.status, 200, `导入应成功：${JSON.stringify(result.body?.error || {})}`);
    const data = result.body.data;
    assert.equal(data.cards, 24, `题卡应 24，实际 ${data.cards}`);
    assert.equal(data.evidence, 46, `证据应 46，实际 ${data.evidence}`);
    assert.equal(data.bankId, sourceBank.bank_id);
    assert.equal(data.version, String(sourceBank.version));
    assert.ok(data.bankRowId > 0);
    // 来源甲 23 条证据全部发生回链（缺失 14 + 漂移 9）；来源乙 23 条 chunk_id 直连。
    assert.equal(data.relinked.length, 23, `回链应 23 条，实际 ${data.relinked.length}`);
    const drifted = data.relinked.filter((item) => item.from && item.from !== item.to);
    assert.ok(drifted.length >= 8, `漂移回链（chunk_id 命中但章节不符）应 ≥8 条，实际 ${drifted.length}`);
    assert.ok(data.warnings.some((line) => line.includes("漂移")), "应输出漂移回链警告");
  });

  await check("导入后 validateBankEvidence 46/46 全部有效", async () => {
    const db = getDb();
    const bank = db
      .prepare("SELECT row_id FROM training_banks WHERE bank_id = ? AND version = ?")
      .get(sourceBank.bank_id, String(sourceBank.version));
    const result = validateBankEvidence(bank.row_id);
    assert.equal(result.checked, 46);
    assert.equal(result.valid, 46, `证据应全部有效，失效明细 ${JSON.stringify(result.invalid.slice(0, 3))}`);
    assert.deepEqual(result.invalid, []);
  });

  await check("题库列表与详情接口返回分页记录与 24 张题卡", async () => {
    const list = await request("GET", "/api/admin/training/banks?current=1&size=10", adminToken);
    assert.equal(list.status, 200);
    assert.ok(list.body.data.total >= 1);
    const record = list.body.data.records.find((item) => item.bankId === sourceBank.bank_id);
    assert.ok(record, "列表应包含导入题库");
    assert.equal(record.status, "validated");
    assert.equal(record.cardCount, 24);
    assert.equal(record.validEvidenceCount, 46);
    const detail = await request("GET", `/api/admin/training/banks/${record.rowId}`, adminToken);
    assert.equal(detail.status, 200);
    assert.equal(detail.body.data.cards.length, 24);
    const missing = await request("GET", "/api/admin/training/banks/999999", adminToken);
    assert.equal(missing.status, 404);
  });

  await check("导出 → 清空 → 再导入往返无损（cardCode/paper/scenarioCode/expected 深度相等）", async () => {
    const db = getDb();
    const bankRow = db
      .prepare("SELECT row_id FROM training_banks WHERE bank_id = ? AND version = ?")
      .get(sourceBank.bank_id, String(sourceBank.version));
    const exported = await request("GET", `/api/admin/training/banks/${bankRow.row_id}/export`, adminToken);
    assert.equal(exported.status, 200);
    const exportedBank = exported.body.data;
    assert.equal(exportedBank.cards.length, 24);
    assert.equal(exportedBank.cards.reduce((n, c) => n + (c.evidence?.length || 0), 0), 46);
    // 导出结构与源 JSON 键一致（含 text 元数据还原）。
    for (const key of ["bank_id", "version", "papers", "materials", "scenario_types", "dimensions", "rubric_items", "critical_error_types", "defaults", "cards"]) {
      assert.ok(key in exportedBank, `导出应包含顶层键 ${key}`);
    }
    // 逐卡深度比较（4 个清单要求字段 + text 还原）；证据因回链存储真实 chunk_id，
    // 断言 section/supports 无损，chunk_id 与回链结果一致。
    const sourceById = new Map(sourceBank.cards.map((card) => [card.id, card]));
    for (const card of exportedBank.cards) {
      const source = sourceById.get(card.id);
      assert.ok(source, `导出题卡 ${card.id} 应存在于源题库`);
      assert.equal(card.paper, source.paper);
      assert.equal(card.type, source.type);
      assert.deepEqual(card.expected, source.expected, `题卡 ${card.id} expected 应深度相等`);
      assert.deepEqual(card.text, source.text, `题卡 ${card.id} text 应无损还原`);
      assert.deepEqual(card.visitor, source.visitor, `题卡 ${card.id} visitor 应无损还原`);
      assert.equal(card.evidence.length, (source.evidence || []).length, `题卡 ${card.id} 证据数应一致`);
      card.evidence.forEach((item, index) => {
        const sourceItem = (source.evidence || [])[index];
        assert.equal(item.doc, sourceItem.doc);
        assert.equal(item.section, sourceItem.section ?? undefined, `题卡 ${card.id} 证据章节应无损还原`);
        assert.deepEqual(item.supports, sourceItem.supports);
      });
    }
    // 清空后用导出 JSON 再导入，再比较（回链后的 chunk_id 已是真实编号，二次导入应零漂移）。
    const delCards = db.prepare("DELETE FROM training_cards WHERE bank_row_id = ?");
    delCards.run(bankRow.row_id);
    db.prepare("DELETE FROM training_banks WHERE row_id = ?").run(bankRow.row_id);
    const reimport = await request("POST", "/api/admin/training/banks/import", adminToken, { bank: exportedBank });
    assert.equal(reimport.status, 200, `再导入应成功：${JSON.stringify(reimport.body?.error || {})}`);
    assert.equal(reimport.body.data.cards, 24);
    assert.equal(reimport.body.data.evidence, 46);
    assert.equal(reimport.body.data.relinked.length, 0, "回链后的真实 chunk_id 二次导入不应再触发漂移回链");
    const again = validateBankEvidence(reimport.body.data.bankRowId);
    assert.equal(again.valid, 46, "回链导出 JSON 再导入后证据应仍 46/46 有效");
    const export2 = await request("GET", `/api/admin/training/banks/${reimport.body.data.bankRowId}/export`, adminToken);
    assert.equal(export2.status, 200);
    const exported2ById = new Map(export2.body.data.cards.map((card) => [card.id, card]));
    for (const card of exportedBank.cards) {
      assert.deepEqual(
        exported2ById.get(card.id).evidence,
        card.evidence,
        `题卡 ${card.id} 证据（含回链后 chunk_id）二次往返应完全一致`
      );
    }
  });

  await check("校验失败返回 422 逐条错误且不写脏数据", async () => {
    const db = getDb();
    const before = db.prepare("SELECT COUNT(*) AS n FROM training_banks").get().n;
    const broken = {
      ...sourceBank,
      version: "not-semver",
      cards: sourceBank.cards.map((card, index) => (index === 0 ? { ...card, title: "" } : card))
    };
    const result = await request("POST", "/api/admin/training/banks/import", adminToken, { bank: broken });
    assert.equal(result.status, 422, `非法版本号应 422，实际 ${result.status}`);
    const errors = result.body.error.details || [];
    assert.ok(errors.some((line) => line.includes("semver")), "错误列表应含 semver 项");
    assert.ok(errors.some((line) => line.includes("title")), "错误列表应含 title 项");
    const after = db.prepare("SELECT COUNT(*) AS n FROM training_banks").get().n;
    assert.equal(before, after, "校验失败不得写入任何题库行");
    // 证据不可解析也要 422。
    const unresolvable = {
      ...sourceBank,
      bank_id: "lingshan_consult_bank",
      version: "9.9.9",
      cards: sourceBank.cards.map((card, index) => (index === 0
        ? {
            ...card,
            evidence: [{ doc: "B", chunk_id: "chunk_spot_NOT_EXISTS", section: "不存在的章节", supports: [] }]
          }
        : card))
    };
    const result2 = await request("POST", "/api/admin/training/banks/import", adminToken, { bank: unresolvable });
    assert.equal(result2.status, 422, "证据无法解析应 422");
    assert.ok((result2.body.error.details || []).some((line) => line.includes("无法解析")), "错误列表应说明解析失败");
    const count999 = db
      .prepare("SELECT COUNT(*) AS n FROM training_banks WHERE bank_id = ? AND version = '9.9.9'")
      .get(sourceBank.bank_id);
    assert.equal(count999.n, 0, "解析失败不得写入题库行");
  });

  await check("重复导入幂等：题卡与证据行数不变", async () => {
    const db = getDb();
    const bankRow = db
      .prepare("SELECT row_id FROM training_banks WHERE bank_id = ? AND version = ?")
      .get(sourceBank.bank_id, String(sourceBank.version));
    const before = {
      cards: db.prepare("SELECT COUNT(*) AS n FROM training_cards WHERE bank_row_id = ?").get(bankRow.row_id).n,
      evidence: db.prepare(
        "SELECT COUNT(*) AS n FROM training_card_evidence e JOIN training_cards c ON c.id = e.card_id WHERE c.bank_row_id = ?"
      ).get(bankRow.row_id).n
    };
    const again = await request("POST", "/api/admin/training/banks/import", adminToken, { bank: sourceBank });
    assert.equal(again.status, 200);
    assert.equal(again.body.data.cards, before.cards, "重复导入题卡数不得变化");
    assert.equal(again.body.data.evidence, before.evidence, "重复导入证据数不得翻倍");
    const audits = db.prepare("SELECT COUNT(*) AS n FROM admin_audit_logs WHERE action = 'training.bank.import'").get().n;
    assert.ok(audits >= 1, "导入应写入 training.bank.import 审计日志");
  });

  // —— T-202：题库版本状态流转、发布哈希快照与不可变约束 ——

  let publishedRowId = null;
  let clonedRowId = null;

  await check("draft 直接发布返回 409，validate 后状态流转为 validated", async () => {
    const db = getDb();
    const bankRow = db
      .prepare("SELECT row_id, status FROM training_banks WHERE bank_id = ? AND version = ?")
      .get(sourceBank.bank_id, String(sourceBank.version));
    // 克隆产生一个 draft 副本用于流转测试。
    const clone = await request("POST", `/api/admin/training/banks/${bankRow.row_id}/clone`, adminToken, {
      nextVersion: "1.0.1",
      changelog: "T-202 流转测试副本"
    });
    assert.equal(clone.status, 200, `克隆应成功：${JSON.stringify(clone.body?.error || {})}`);
    clonedRowId = clone.body.data.newRowId;
    assert.equal(clone.body.data.version, "1.0.1");
    // draft 直接 publish → 409。
    const earlyPublish = await request("POST", `/api/admin/training/banks/${clonedRowId}/publish`, adminToken);
    assert.equal(earlyPublish.status, 409, "draft 直接发布应 409 INVALID_BANK_TRANSITION");
    assert.equal(earlyPublish.body.error.code, "INVALID_BANK_TRANSITION");
    // validate → validated（重复 validate 幂等）。
    const validate = await request("POST", `/api/admin/training/banks/${clonedRowId}/validate`, adminToken);
    assert.equal(validate.status, 200);
    assert.equal(validate.body.data.status, "validated");
    assert.equal(validate.body.data.evidence.valid, 46, "克隆副本证据复查应全部有效");
    const repeat = await request("POST", `/api/admin/training/banks/${clonedRowId}/validate`, adminToken);
    assert.equal(repeat.status, 200, "重复 validate 应幂等");
  });

  await check("发布后 content_hash 为 64 位小写 hex 且资料版本快照落盘，重复发布 409", async () => {
    const publish = await request("POST", `/api/admin/training/banks/${clonedRowId}/publish`, adminToken);
    assert.equal(publish.status, 200, `发布应成功：${JSON.stringify(publish.body?.error || {})}`);
    assert.equal(publish.body.data.status, "published");
    assert.match(publish.body.data.contentHash, /^[a-f0-9]{64}$/u, "content_hash 应为 64 位小写 hex");
    assert.ok(publish.body.data.snapshots.A?.index_version, "资料快照应包含来源甲索引版本");
    assert.ok(publish.body.data.snapshots.B?.content_hash, "资料快照应包含来源乙内容哈希");
    publishedRowId = clonedRowId;
    const db = getDb();
    const row = db.prepare("SELECT content_hash, published_at FROM training_banks WHERE row_id = ?").get(clonedRowId);
    assert.equal(row.content_hash, publish.body.data.contentHash);
    assert.ok(row.published_at > 0);
    // 确定性：重复发布被拒（published → publish 409），哈希不变。
    const repeat = await request("POST", `/api/admin/training/banks/${clonedRowId}/publish`, adminToken);
    assert.equal(repeat.status, 409, "已发布题库再次发布应 409");
    // 相同内容重算哈希一致（克隆一份同内容版本验证确定性）。
    const clone2 = await request("POST", `/api/admin/training/banks/${publishedRowId}/clone`, adminToken, {
      nextVersion: "1.0.2"
    });
    assert.equal(clone2.status, 200);
    await request("POST", `/api/admin/training/banks/${clone2.body.data.newRowId}/validate`, adminToken);
    const publish2 = await request("POST", `/api/admin/training/banks/${clone2.body.data.newRowId}/publish`, adminToken);
    assert.equal(publish2.status, 200);
    assert.equal(publish2.body.data.contentHash, publish.body.data.contentHash, "相同内容的哈希必须一致");
  });

  await check("已发布题库写保护：题卡修改被 409 BANK_IMMUTABLE 拒绝", async () => {
    const { assertBankMutable } = await import("../src/domains/training/services/bankService.mjs");
    assert.throws(
      () => assertBankMutable(publishedRowId),
      (error) => error.statusCode === 409 && error.code === "BANK_IMMUTABLE",
      "已发布题库不得修改题卡"
    );
    // 对照：draft 克隆副本可编辑。
    const draftClone = await request("POST", `/api/admin/training/banks/${publishedRowId}/clone`, adminToken, {
      nextVersion: "1.0.3"
    });
    assert.equal(draftClone.status, 200);
    assert.doesNotThrow(() => assertBankMutable(draftClone.body.data.newRowId), "draft 题库应可编辑");
  });

  await check("archive published → archived；归档后写保护仍生效", async () => {
    const archive = await request("POST", `/api/admin/training/banks/${publishedRowId}/archive`, adminToken);
    assert.equal(archive.status, 200);
    assert.equal(archive.body.data.status, "archived");
    const { assertBankMutable } = await import("../src/domains/training/services/bankService.mjs");
    assert.throws(
      () => assertBankMutable(publishedRowId),
      (error) => error.code === "BANK_IMMUTABLE",
      "已归档题库不得修改题卡"
    );
  });

  await check("diffBankVersions 准确检出新增/删除/变更字段", async () => {
    const db = getDb();
    // 克隆已归档版本为草稿并改一张卡。
    const clone3 = await request("POST", `/api/admin/training/banks/${publishedRowId}/clone`, adminToken, {
      nextVersion: "1.0.4",
      changelog: "diff 测试"
    });
    assert.equal(clone3.status, 200);
    const newRowId = clone3.body.data.newRowId;
    db.prepare(
      "UPDATE training_cards SET title = ?, expected_json = ? WHERE bank_row_id = ? AND card_code = 'FC-01'"
    ).run("FC-01 修改后标题", JSON.stringify({ facts: [], scope_note: "diff", conflict: [], missing: "", pending: null, transfer: null, text: null }), newRowId);
    const diff = await request(
      "GET",
      `/api/admin/training/banks/diff?from=${publishedRowId}&to=${newRowId}`,
      adminToken
    );
    assert.equal(diff.status, 200);
    assert.equal(diff.body.data.from.version, "1.0.1");
    assert.equal(diff.body.data.to.version, "1.0.4");
    assert.deepEqual(diff.body.data.added, []);
    assert.deepEqual(diff.body.data.removed, []);
    assert.equal(diff.body.data.changed.length, 1);
    assert.equal(diff.body.data.changed[0].cardCode, "FC-01");
    assert.deepEqual(diff.body.data.changed[0].fields.sort(), ["expected", "title"]);
    // T-213 Fix-6：时限与证据变更同样被检出（扩展字段对比）。
    db.prepare("UPDATE training_cards SET time_limits_json = ? WHERE bank_row_id = ? AND card_code = 'FC-02'")
      .run(JSON.stringify({ first_answer_s: 20, total_s: 300 }), newRowId);
    db.prepare(
      "UPDATE training_card_evidence SET supports_json = ? WHERE card_id = (SELECT id FROM training_cards WHERE bank_row_id = ? AND card_code = 'FC-02')"
    ).run(JSON.stringify(["diff-probe"]), newRowId);
    const diffExtended = await request(
      "GET",
      `/api/admin/training/banks/diff?from=${publishedRowId}&to=${newRowId}`,
      adminToken
    );
    assert.equal(diffExtended.body.data.changed.length, 2, "时限/证据变更的题卡应计入 changed");
    const fc02 = diffExtended.body.data.changed.find((item) => item.cardCode === "FC-02");
    assert.ok(fc02, "FC-02 的时限与证据变更应被检出");
    assert.deepEqual(fc02.fields.sort(), ["evidence", "time_limits"]);
    // 缺参 400。
    const missing = await request("GET", "/api/admin/training/banks/diff", adminToken);
    assert.equal(missing.status, 400);
    // 未知题库 404。
    const unknown = await request("GET", "/api/admin/training/banks/diff?from=999999&to=999998", adminToken);
    assert.equal(unknown.status, 404);
    // 流转/发布/归档/克隆审计日志齐备。
    const audits = db.prepare(
      "SELECT COUNT(DISTINCT action) AS n FROM admin_audit_logs WHERE action LIKE 'training.bank.%'"
    ).get().n;
    assert.ok(audits >= 5, `题库审计动作应 ≥5 种，实际 ${audits}`);
  });

  await check("证据失效时发布返回 422 且题库状态/哈希均不改变（T-213 Fix-6）", async () => {
    const db = getDb();
    const clone5 = await request("POST", `/api/admin/training/banks/${publishedRowId}/clone`, adminToken, {
      nextVersion: "1.0.5",
      changelog: "发布拒绝测试副本"
    });
    assert.equal(clone5.status, 200);
    const targetRowId = clone5.body.data.newRowId;
    const validated = await request("POST", `/api/admin/training/banks/${targetRowId}/validate`, adminToken);
    assert.equal(validated.status, 200);
    assert.equal(validated.body.data.evidence.invalid.length, 0, "校验时证据应全部有效");
    // 制造一条内容漂移（快照哈希与当前切片不一致）的失效证据。
    const evidence = db
      .prepare(
        `SELECT e.id FROM training_card_evidence e
         JOIN training_cards c ON c.id = e.card_id
         WHERE c.bank_row_id = ? ORDER BY e.id LIMIT 1`
      )
      .get(targetRowId);
    db.prepare("UPDATE training_card_evidence SET snapshot_chunk_hash = ? WHERE id = ?").run("0".repeat(64), evidence.id);
    const rejected = await request("POST", `/api/admin/training/banks/${targetRowId}/publish`, adminToken);
    assert.equal(rejected.status, 422, "证据失效时发布应 422");
    assert.equal(rejected.body.error.code, "EVIDENCE_INVALID");
    const row = db.prepare("SELECT status, content_hash, published_at FROM training_banks WHERE row_id = ?").get(targetRowId);
    assert.equal(row.status, "validated", "发布被拒时题库状态不得改变");
    assert.equal(row.content_hash, null, "发布被拒时不得写入 content_hash");
    assert.equal(row.published_at, null, "发布被拒时不得写入 published_at");
    // 无 publish 审计记录（未成功发布）。
    const publishAudits = db
      .prepare("SELECT COUNT(*) AS n FROM admin_audit_logs WHERE action = 'training.bank.publish' AND target_id = ?")
      .get(String(targetRowId)).n;
    assert.equal(publishAudits, 0, "被拒的发布不得记录成功审计");
  });

  console.log(`${passed}/${passed} passed`);
} finally {
  await stopServer();
}
process.exit(0);

/**
 * @fileoverview 实训域数据库迁移克制测试。
 * @description 在内存数据库上验证：19 张 training_* 表建出、种子数量正确、
 * `migrate()` 幂等、外键 RESTRICT/CASCADE 行为、评分唯一索引与既有导览表数据零影响。
 */
import assert from "node:assert/strict";
import { resolve } from "node:path";

// 测试隔离铁律：先强制内存库，再导入数据库模块（严禁落盘正式 SQLite）。
process.env.SQLITE_PATH = ":memory:";

const { getDb, migrate } = await import("../src/db/database.mjs");

let passed = 0;
/**
 * @description 执行同步数据库断言并累计通过数。
 * @param {string} name 测试名称。
 * @param {() => void} fn 断言回调。
 * @returns {void}
 * @throws {*} 断言回调失败时原样抛出异常。
 */
function check(name, fn) {
  fn();
  passed += 1;
  console.log(`PASS  ${name}`);
}

const trainingTableCount = (db) =>
  db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name LIKE 'training_%'").get().n;

const db = getDb();

check("19 张实训表在空库上全部建出", () => {
  assert.equal(trainingTableCount(db), 19, `期望 19 张 training_* 表，实际 ${trainingTableCount(db)}`);
});

check("参考种子：4 场景 / 7 错误类型 / 1 默认方案 / 1 版本记录", () => {
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM training_scenario_types").get().n, 4);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM training_error_types").get().n, 7);
  assert.equal(
    db.prepare("SELECT COUNT(*) AS n FROM training_error_types WHERE severity='process'").get().n,
    1,
    "仅 CE-05 为流程缺陷"
  );
  const profile = db.prepare("SELECT * FROM training_scoring_profiles WHERE id='default' AND version=1").get();
  assert.ok(profile, "默认评分方案存在");
  const weights = JSON.parse(profile.weights_json);
  assert.equal(Object.keys(weights).length, 10, "十项子项权重齐全");
  assert.ok(Object.values(weights).every((w) => w === 1), "十项权重均为 1");
  assert.equal(JSON.parse(profile.thresholds_json).passTotalMin, 8);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM training_schema_meta").get().n, 1);
});

check("migrate() 重复调用幂等，数据不受影响", () => {
  const before = {
    tables: trainingTableCount(db),
    scenarios: db.prepare("SELECT COUNT(*) AS n FROM training_scenario_types").get().n,
    errors: db.prepare("SELECT COUNT(*) AS n FROM training_error_types").get().n,
    roles: db.prepare("SELECT COUNT(*) AS n FROM system_roles").get().n,
    spots: db.prepare("SELECT COUNT(*) AS n FROM scenic_spots").get().n
  };
  migrate(db);
  assert.equal(trainingTableCount(db), before.tables);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM training_scenario_types").get().n, before.scenarios);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM training_error_types").get().n, before.errors);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM system_roles").get().n, before.roles, "既有角色表未受影响");
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM scenic_spots").get().n, before.spots, "既有景点表未受影响");
});

check("外键 RESTRICT：答卷不得引用不存在的场次", () => {
  assert.throws(() => {
    db.prepare(
      `INSERT INTO training_sheets (sheet_code, session_id, trainee_id, slot, card_id, card_code,
        bank_version, card_snapshot_json, first_answer_limit_ms, total_limit_ms)
       VALUES ('S-TEST-FK', 999999, 'u1', 1, 1, 'FC-01', '1.0.0', '{}', 15000, 240000)`
    ).run();
  }, /FOREIGN KEY/g, "应触发外键约束");
});

check("外键 RESTRICT：删除仍有题卡的题库被拒绝", () => {
  const bankId = db.prepare(
    `INSERT INTO training_banks (bank_id, version, status, created_by, created_at)
     VALUES ('bank_fk_test', '1.0.0', 'draft', 'test', 0)`
  ).run().lastInsertRowid;
  const cardId = db.prepare(
    `INSERT INTO training_cards (bank_row_id, card_code, card_version, paper, scenario_code, title,
      difficulty, visitor_json, follow_ups_json, open_materials_json, target_object, expected_json,
      critical_error_codes_json, time_limits_json, created_at, updated_at)
     VALUES (?, 'FK-01', 1, 'A', 'fact_clarify', '外键测试卡', 1, '{}', '[]', '[]', '', '{}', '[]', '{}', 0, 0)`
  ).run(bankId).lastInsertRowid;
  assert.throws(() => {
    db.prepare("DELETE FROM training_banks WHERE row_id = ?").run(bankId);
  }, /FOREIGN KEY/g, "删除仍被题卡引用的题库应被拒绝");
  db.prepare("DELETE FROM training_cards WHERE id = ?").run(cardId);
  db.prepare("DELETE FROM training_banks WHERE row_id = ?").run(bankId);
});

check("题卡证据随题卡级联删除（唯一 CASCADE）", () => {
  const bankId = db.prepare(
    `INSERT INTO training_banks (bank_id, version, status, created_by, created_at)
     VALUES ('bank_cascade_test', '1.0.0', 'draft', 'test', 0)`
  ).run().lastInsertRowid;
  const cardId = db.prepare(
    `INSERT INTO training_cards (bank_row_id, card_code, card_version, paper, scenario_code, title,
      difficulty, visitor_json, follow_ups_json, open_materials_json, target_object, expected_json,
      critical_error_codes_json, time_limits_json, created_at, updated_at)
     VALUES (?, 'FK-02', 1, 'A', 'fact_clarify', '级联测试卡', 1, '{}', '[]', '[]', '', '{}', '[]', '{}', 0, 0)`
  ).run(bankId).lastInsertRowid;
  db.prepare(
    `INSERT INTO training_card_evidence (card_id, material_code, chunk_id, supports_json)
     VALUES (?, 'A', 'chunk_test_1', '[]')`
  ).run(cardId);
  db.prepare("DELETE FROM training_cards WHERE id = ?").run(cardId);
  assert.equal(
    db.prepare("SELECT COUNT(*) AS n FROM training_card_evidence WHERE card_id = ?").get(cardId).n,
    0,
    "证据应随题卡级联删除"
  );
  db.prepare("DELETE FROM training_banks WHERE row_id = ?").run(bankId);
});

check("评分唯一索引：(sheet_id, layer, COALESCE(rater_id,'')) 生效", () => {
  const bankId = db.prepare(
    `INSERT INTO training_banks (bank_id, version, status, created_by, created_at)
     VALUES ('bank_score_test', '1.0.0', 'draft', 'test', 0)`
  ).run().lastInsertRowid;
  const sessionId = db.prepare(
    `INSERT INTO training_sessions (title, mode, purpose, bank_row_id, paper, settings_json, created_by, created_at)
     VALUES ('评分唯一测试', 'practice', 'practice', ?, 'A', '{}', 'test', 0)`
  ).run(bankId).lastInsertRowid;
  const cardId = db.prepare(
    `INSERT INTO training_cards (bank_row_id, card_code, card_version, paper, scenario_code, title,
      difficulty, visitor_json, follow_ups_json, open_materials_json, target_object, expected_json,
      critical_error_codes_json, time_limits_json, created_at, updated_at)
     VALUES (?, 'FK-03', 1, 'A', 'fact_clarify', '评分唯一测试卡', 1,
      '{}', '[]', '[]', '', '{}', '[]', '{}', 0, 0)`
  ).run(bankId).lastInsertRowid;
  const sheetId = db.prepare(
    `INSERT INTO training_sheets (sheet_code, session_id, trainee_id, slot, card_id, card_code,
      bank_version, card_snapshot_json, first_answer_limit_ms, total_limit_ms)
     VALUES ('S-TEST-SCORE', ?, 'u1', 1, ?, 'FK-03', '1.0.0', '{}', 15000, 240000)`
  ).run(sessionId, cardId).lastInsertRowid;
  const insertScore = db.prepare(
    `INSERT INTO training_scores (sheet_id, layer, rater_id, items_json, total, profile_id, profile_version, engine_version, created_at)
     VALUES (?, 'machine', NULL, '{}', 0, 'default', 1, '1.0.0', 0)`
  );
  insertScore.run(sheetId);
  assert.throws(() => insertScore.run(sheetId), /UNIQUE/g, "同一答卷重复机器评分应违反唯一索引");
  db.prepare("DELETE FROM training_scores WHERE sheet_id = ?").run(sheetId);
  db.prepare("DELETE FROM training_sheets WHERE id = ?").run(sheetId);
  db.prepare("DELETE FROM training_cards WHERE id = ?").run(cardId);
  db.prepare("DELETE FROM training_sessions WHERE id = ?").run(sessionId);
  db.prepare("DELETE FROM training_banks WHERE row_id = ?").run(bankId);
});

// —— T-112 Fix-3：模拟数据集重复导入幂等（证据不翻倍、密码哈希循环外复用） ——
/**
 * @description 在当前内存库上连跑两轮小规模模拟导入，断言证据行数严格不变。
 * @returns {Promise<void>}
 * @throws {*} 断言失败时原样抛出异常。
 */
async function checkSimImportIdempotency() {
  const { importSimDataset } = await import("../src/domains/training/services/simImportService.mjs");
  const datasetDir = resolve(import.meta.dirname, "../../simulation/out/topic");
  const countEvidence = () =>
    db.prepare("SELECT COUNT(*) AS n FROM training_card_evidence").get().n;
  await importSimDataset({ datasetDir, limitParticipants: 5 });
  const firstRun = countEvidence();
  const summary = await importSimDataset({ datasetDir, limitParticipants: 5 });
  const secondRun = countEvidence();
  assert.ok(firstRun > 0, "首轮导入应写入题卡证据");
  assert.equal(firstRun, secondRun, `重复导入后证据行数必须严格不变（首轮 ${firstRun}，二轮 ${secondRun}）`);
  assert.equal(summary.summary.training_card_evidence_source > 0, true, "导入摘要应包含证据源行数");
  console.log(`PASS  T-112 Fix-3：模拟数据集重复导入证据行数幂等（${firstRun} → ${secondRun}）`);
  passed += 1;
}

await checkSimImportIdempotency();

console.log(`${passed}/${passed} passed`);
process.exit(0);

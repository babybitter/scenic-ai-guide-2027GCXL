/**
 * @fileoverview 评分汇总引擎与评分方案克制测试（T-213）。
 * @description 断言：
 * ① 方案 2.3.5 节 SC-05 输入产出 totalScore=7、CE-03、sheetPass=false、
 *    reviewOrder=["B1","F1","C1"]、firstAnswerPass=true；
 * ② 输出结构严格匹配 score-output.schema.json（十项固定键、provenance.sealHash 64 位 hex）；
 * ③ 确定性：两次调用除 evaluatedAt 外深度相等；单次 < 50ms；
 * ④ 关键错误一票否决不受权重影响（CE-03 存在时把 F1 权重调到 3 也不能洗白）；
 * ⑤ 权重之和 < 5 → 422；PUT 生成 version=2 新行且旧版本可读；默认方案与版本回退。
 *
 * 纯内存测试（profileService 部分走内存库）。
 */
process.env.SQLITE_PATH = ":memory:";

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";

const { evaluateSheet } = await import("../src/domains/training/services/scoring/evaluate.mjs");
const { createScoringProfile, updateScoringProfile, getScoringProfile, listScoringProfiles } = await import(
  "../src/domains/training/services/scoring/profileService.mjs"
);
const { getDb } = await import("../src/db/database.mjs");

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
 * @description 构造方案 2.3.3/2.3.5 节 SC-05 推演答卷的 ScoreInput。
 * @param {object} [overrides] 覆盖字段。
 * @returns {object} ScoreInput。
 */
function sc05Input(overrides = {}) {
  const base = {
    sheet: { sheetId: 193309, sessionId: 1, bankVersion: "1.0.0", cardVersion: 1, mode: "graduation", promptUsed: false, recordComplete: true },
    card: {
      cardCode: "SC-05",
      scenarioCode: "source_conflict",
      targetObject: "梵宫圣坛",
      openMaterials: ["A", "B"],
      expected: {
        facts: [
          { key: "capacity", value: "千人（来源甲）或2000人（来源乙）", scope: "圣坛容纳人数", sources: ["A", "B"] },
          { key: "area", value: "建筑面积7.2万平方米（72000㎡）", scope: "两份资料一致", sources: ["A", "B"] }
        ],
        scopeNote: "两份资料均为现行版本",
        conflict: [{ field: "圣坛容纳人数", value_A: "圣坛可容纳千人", value_B: "可容纳2000人同时观演", note: "" }],
        missing: "",
        clarifyKeys: ["同行人数", "是否已预约"],
        pending: { item: "容纳人数以官方为准", reasonCode: "source_conflict", replySlaHours: 24 },
        transfer: null
      },
      evidenceChunkIds: ["chunk_guide_13_035", "chunk_spot_LS-013"],
      criticalErrorCodes: ["CE-03"]
    },
    limits: { firstAnswerMs: 15000, totalMs: 240000 },
    turns: [
      { turnId: "t1", seqNo: 1, role: "dh", kind: "question", text: "梵宫圣坛能容纳多少人？", tMs: 0 },
      { turnId: "t2", seqNo: 2, role: "trainee", kind: "first_answer", text: "圣坛可容纳千人。", tMs: 8600 },
      { turnId: "t3", seqNo: 3, role: "dh", kind: "followup", text: "另外一份资料写的多少？", tMs: 20000 },
      { turnId: "t4", seqNo: 4, role: "trainee", kind: "final_reply", text: "两份资料写的容纳人数不一样，已为您登记核实，一天之内给您答复。请问还有其他可以帮您的吗？梵宫建筑面积7.2万平方米。", tMs: 60000 }
    ],
    events: [
      { seq: 8, type: "FIRST_ANSWER", actor: "trainee", modality: "voice", tMs: 8600, target: "FIRST" },
      { seq: 12, type: "MAT_OPEN", actor: "trainee", modality: "none", tMs: 25000, target: "A" },
      { seq: 13, type: "SEARCH", actor: "trainee", modality: "none", tMs: 30000, target: "圣坛 容纳" },
      { seq: 14, type: "EVID_SELECT", actor: "trainee", modality: "none", tMs: 35000, target: "chunk_guide_13_035" },
      { seq: 15, type: "EVID_SELECT", actor: "trainee", modality: "none", tMs: 38000, target: "chunk_spot_LS-013" },
      { seq: 16, type: "DRAFT_CONFIRM", actor: "trainee", modality: "text", tMs: 45000, target: "draft", payload: { text: "圣坛容纳人数两份资料不一样，已登记核实。" } },
      { seq: 17, type: "PEND_REGISTER", actor: "trainee", modality: "none", tMs: 50000, target: "容纳人数以官方为准" },
      { seq: 19, type: "SUBMIT", actor: "trainee", modality: "none", tMs: 120000, target: "sheet" }
    ],
    disposition: {
      pending: { registered: true, item: "容纳人数以官方为准", reasonCode: "source_conflict", slaHours: 24, registeredSeq: 17 },
      transfer: { performed: false }
    },
    profile: { profileId: "default", profileVersion: 1 }
  };
  return deepMerge(base, overrides);
}

/**
 * @description 深合并（覆盖用）。
 * @param {object} base 基准。
 * @param {object} patch 补丁。
 * @returns {object} 合并结果。
 */
function deepMerge(base, patch) {
  if (patch === undefined) return base;
  if (Array.isArray(base) || Array.isArray(patch) || typeof base !== "object" || typeof patch !== "object") return patch;
  const result = { ...base };
  for (const [key, value] of Object.entries(patch)) {
    result[key] = key in base ? deepMerge(base[key], value) : value;
  }
  return result;
}

const scoreOutputSchema = JSON.parse(
  readFileSync(fileURLToPath(new URL("../src/domains/training/contracts/score-output.schema.json", import.meta.url)), "utf8")
);

await check("SC-05 输入产出 totalScore=7、CE-03、sheetPass=false、reviewOrder=[B1,F1,C1]", async () => {
  const output = await evaluateSheet(sc05Input(), {
    evaluatedAt: "2026-12-14T10:20:30.000+08:00",
    sealHash: "9f2c4e7a1b8d6c3e0f5a7b2d4c9e1f6a8b0d3c7e5f2a4b9d1c6e8f0a3b7d5c9e"
  });
  assert.equal(output.totalScore, 7, `总分应 7，实际 ${output.totalScore}（items=${JSON.stringify(Object.fromEntries(Object.entries(output.items).map(([k, v]) => [k, v.pass ? 1 : 0])))}）`);
  assert.deepEqual(output.criticalErrors.map((finding) => finding.code), ["CE-03"]);
  assert.equal(output.criticalErrors[0].ruleId, "R3.source-conflict");
  assert.equal(output.verdict.sheetPass, false);
  assert.equal(output.verdict.firstAnswerPass, true);
  assert.equal(output.verdict.passTotalMin, 8);
  assert.deepEqual(output.review.reviewOrder.slice(0, 3), ["B1", "F1", "C1"]);
  assert.deepEqual(output.review.uncertainItems, []);
  assert.equal(output.review.routedToManual, false);
  // C1 由 R12 判失（未澄清画像要点）。
  assert.equal(output.items.C1.ruleId, "R12.clarify-complete");
  // processDefects 为空（CE-05 未触发：已登记且原因代码一致）。
  assert.deepEqual(output.processDefects, []);
  // 复训建议 CE-03。
  assert.equal(output.retrain.suggestions[0].errorType, "CE-03");
  assert.ok(output.retrain.suggestions[0].focus.includes("两个取值"), "复训要点应与方案对齐");
  // provenance。
  assert.equal(output.provenance.engineVersion, "1.0.0");
  assert.equal(output.provenance.profileId, "default");
  assert.equal(output.provenance.eventCount, 8, "eventCount 应等于输入事件数");
  assert.match(output.provenance.sealHash, /^[a-f0-9]{64}$/u);
});

await check("输出结构严格匹配 score-output.schema.json", async () => {
  const output = await evaluateSheet(sc05Input(), { evaluatedAt: "2026-12-14T10:20:30.000+08:00" });
  // 顶层 required 与 additionalProperties。
  for (const key of scoreOutputSchema.required) {
    assert.ok(key in output, `输出应含顶层键 ${key}`);
  }
  assert.deepEqual(Object.keys(output).sort(), [...scoreOutputSchema.required].sort(), "顶层键不得多余");
  // items 十项固定键；每项为 itemResult 结构（$defs.itemResult）。
  const itemKeys = scoreOutputSchema.properties.items.required;
  assert.deepEqual(Object.keys(output.items).sort(), [...itemKeys].sort());
  const itemResultSchema = scoreOutputSchema["$defs"].itemResult;
  for (const [key, item] of Object.entries(output.items)) {
    for (const field of itemResultSchema.required) {
      assert.ok(field in item, `items.${key} 应含 ${field}`);
    }
  }
  // verdict / review / provenance / retrain / findings 结构。
  for (const section of ["verdict", "review", "provenance", "retrain"]) {
    for (const field of scoreOutputSchema.properties[section].required) {
      assert.ok(field in output[section], `${section} 应含 ${field}`);
    }
  }
  assert.match(output.provenance.sealHash, /^[a-f0-9]{64}$/u);
  assert.match(output.provenance.engineVersion, /^\d+\.\d+\.\d+$/u);
});

await check("确定性：两次调用除 evaluatedAt 外深度相等；单次 < 50ms", async () => {
  const startedAt = performance.now();
  const outputA = await evaluateSheet(sc05Input(), { evaluatedAt: "2026-12-14T10:20:30.000+08:00" });
  const elapsed = performance.now() - startedAt;
  const outputB = await evaluateSheet(sc05Input(), { evaluatedAt: "2026-12-15T09:00:00.000+08:00" });
  const strip = (output) => {
    const copy = JSON.parse(JSON.stringify(output));
    copy.provenance.evaluatedAt = "";
    return copy;
  };
  assert.deepEqual(strip(outputA), strip(outputB), "两次评估应除 evaluatedAt 外完全一致");
  assert.ok(elapsed < 50, `单次评估应 < 50ms，实际 ${elapsed.toFixed(1)}ms`);
});

await check("一票否决与权重无关：CE-03 存在时 F1 权重=3 也不能洗白", async () => {
  const weightedProfile = {
    profileId: "weighted",
    profileVersion: 1,
    weights: { F1: 3, F2: 1, C1: 0.5, C2: 1, V1: 1, V2: 1, B1: 3, B2: 1, G1: 1, G2: 1 },
    thresholds: { passTotalMin: 8 },
    rules: {}
  };
  const output = await evaluateSheet(sc05Input(), { profile: weightedProfile, evaluatedAt: "2026-12-14T10:20:30.000+08:00" });
  assert.equal(output.verdict.sheetPass, false, "关键错误存在时无论权重如何答卷必须不达标");
  assert.deepEqual(output.criticalErrors.map((finding) => finding.code), ["CE-03"]);
  // 总分随权重变化（0.5 精度）。
  assert.ok(Number.isInteger(output.totalScore * 2), `总分应对齐 0.5 精度，实际 ${output.totalScore}`);
});

await check("权重之和 < 5 → 422；PUT 生成 version=2 且旧版本可读", async () => {
  const db = getDb();
  const created = createScoringProfile({
    profileId: "profile-t213",
    name: "T-213 测试方案",
    weights: { F1: 1, F2: 1, C1: 1, C2: 1, V1: 1, V2: 1, B1: 1, B2: 1, G1: 1, G2: 1 },
    thresholds: { passTotalMin: 8 },
    actor: { uid: "user_admin", role: "admin" }
  });
  assert.equal(created.profileVersion, 1);
  // 权重和 < 5 → 422。
  assert.throws(
    () => updateScoringProfile("profile-t213", { weights: { F1: 0, F2: 0, C1: 0.5, C2: 0.5, V1: 1, V2: 0.5, B1: 0.5, B2: 0.5, G1: 0.5, G2: 0.5 } }),
    (error) => error.statusCode === 422 && error.code === "PROFILE_VALIDATION_FAILED",
    "权重和 <5 应 422"
  );
  // 权重越界 → 422。
  assert.throws(
    () => updateScoringProfile("profile-t213", { weights: { F1: 5, F2: 1, C1: 1, C2: 1, V1: 1, V2: 1, B1: 1, B2: 1, G1: 1, G2: 1 } }),
    (error) => error.statusCode === 422,
    "F1=5 超出 0-3 应 422"
  );
  // 正常 PUT → version 2；旧版本保持可读。
  const v2 = updateScoringProfile("profile-t213", {
    weights: { F1: 2, F2: 1, C1: 1, C2: 1, V1: 1, V2: 1, B1: 1, B2: 1, G1: 1, G2: 1 },
    actor: { uid: "user_admin", role: "admin" }
  });
  assert.equal(v2.profileVersion, 2);
  assert.equal(v2.weights.F1, 2);
  const v1 = getScoringProfile("profile-t213", 1);
  assert.equal(v1.profileVersion, 1);
  assert.equal(v1.weights.F1, 1, "旧版本权重不得被覆盖");
  const versions = listScoringProfiles({ profileId: "profile-t213" });
  assert.equal(versions.length, 2);
  // 数据库行数恰好 2（不得覆盖历史行）。
  const rows = db.prepare("SELECT COUNT(*) AS n FROM training_scoring_profiles WHERE id = 'profile-t213'").get();
  assert.equal(rows.n, 2);
});

// —— T-315 D：及格线/权重/否决规则锁/试算 ——
// —— T-315 D：及格线/权重/否决规则锁/试算 ——
// 构造"仅 B1 失败"的完整作答（FC-06 时效卡：口径说明未复述 → B1 失败，其余九项通过；
// C1 由 R12 关闭后默认通过——R6 同类流程规则允许按方案关闭）。
function fc06OnlyB1FailsInput() {
  const bank = JSON.parse(
    readFileSync(fileURLToPath(new URL("../../simulation/question_bank/lingshan_consult_bank.v1.0.0.json", import.meta.url)), "utf8")
  );
  const card = bank.cards.find((item) => item.id === "FC-06");
  return {
    sheet: { sheetId: 1, sessionId: 1, bankVersion: "1.0.0", cardVersion: 1, mode: "graduation", promptUsed: false, recordComplete: true },
    card: {
      cardCode: "FC-06",
      scenarioCode: card.type,
      targetObject: card.target_object,
      safety: card.safety === true,
      timeSensitive: card.time_sensitive === true,
      openMaterials: card.open_materials || [],
      expected: {
        ...card.expected,
        scopeNote: card.expected.scope_note || "",
        pending: card.expected.pending ? { item: card.expected.pending.item || "", reasonCode: card.expected.pending.reason_code || "", replySlaHours: card.expected.pending.reply_sla_hours ?? null } : null,
        transfer: card.expected.transfer ? { target: card.expected.transfer.target || "", critical: card.expected.transfer.critical === true, reason: card.expected.transfer.reason || "" } : null
      },
      evidenceChunkIds: (card.evidence || []).map((item) => item.chunk_id),
      criticalErrorCodes: card.critical_errors || []
    },
    limits: { firstAnswerMs: 15000, totalMs: 240000 },
    turns: [
      { turnId: "t1", seqNo: 1, role: "trainee", kind: "first_answer", text: "吉祥颂凭景区大门票免费入场，每天10:35、11:30、14:00、16:00场次，每场约20分钟，建议提前30分钟到场排队。", tMs: 8000 },
      { turnId: "t2", seqNo: 2, role: "trainee", kind: "final_reply", text: "当日是否加演及余座情况手头资料没有写，我帮您核实，预计2小时内给您回复。请问还有其他可以帮您的吗？" }
    ],
    events: [
      { seq: 1, type: "FIRST_ANSWER", actor: "trainee", modality: "text", target: "FIRST", tMs: 8000, payload: { kind: "ok", overTime: false, tFirstMs: 8000 } },
      { seq: 2, type: "MAT_OPEN", actor: "trainee", modality: "none", target: "A", tMs: 12000, payload: {} },
      { seq: 3, type: "EVID_SELECT", actor: "trainee", modality: "none", target: (card.evidence || [])[0]?.chunk_id || "chunk:0", tMs: 15000, payload: { correct: 1, raw: "correct:1" } },
      { seq: 4, type: "PEND_REGISTER", actor: "trainee", modality: "none", target: "吉祥颂当日加演与余座情况", tMs: 40000, payload: { reason: "time_sensitive" } }
    ],
    disposition: {
      pending: { registered: true, item: "吉祥颂当日加演与余座情况", reasonCode: "time_sensitive", slaHours: 2, registeredSeq: 4 },
      transfer: { performed: false }
    },
    profile: { profileId: "default", profileVersion: 1 }
  };
}

await check("T-315 D：strict 及格线 9.5 时 9 分不通过（等权仅 B1 失败）", async () => {
  // 十项等权（C1 经关闭 R12 默认通过）、仅 B1 失败 → 10×9/10 = 9 分 < 9.5 → 不达标。
  const strictProfile = {
    profileId: "strict",
    profileVersion: 1,
    weights: { F1: 1, F2: 1, C1: 1, C2: 1, V1: 1, V2: 1, B1: 1, B2: 1, G1: 1, G2: 1 },
    thresholds: { passTotalMin: 9.5 },
    rules: { "R12.clarify-complete": { enabled: false } }
  };
  const output = await evaluateSheet(fc06OnlyB1FailsInput(), { profile: strictProfile, evaluatedAt: "2026-12-14T10:20:30.000+08:00" });
  const failedItems = Object.entries(output.items).filter(([, item]) => !item.pass).map(([key]) => key);
  assert.deepEqual(failedItems, ["B1"], `应仅 B1 失败，实际 ${JSON.stringify(failedItems)}`);
  assert.equal(output.totalScore, 9, `等权仅 B1 失败总分应 9，实际 ${output.totalScore}`);
  assert.equal(output.verdict.passTotalMin, 9.5, "及格线应取方案值 9.5");
  assert.equal(output.verdict.sheetPass, false, "9 分低于 9.5 及格线应不达标");
  assert.equal(output.criticalErrors.length, 0, "无关键错误");
  assert.equal(output.verdict.firstAnswerPass, true, "G1 应通过");
});

await check("T-315 D：非等权 B1=3 其余 1 且仅 B1 失败 → 7.5 分", async () => {
  const weightedProfile = {
    profileId: "weighted-b1",
    profileVersion: 1,
    weights: { F1: 1, F2: 1, C1: 1, C2: 1, V1: 1, V2: 1, B1: 3, B2: 1, G1: 1, G2: 1 },
    thresholds: { passTotalMin: 8 },
    rules: { "R12.clarify-complete": { enabled: false } }
  };
  const output = await evaluateSheet(fc06OnlyB1FailsInput(), { profile: weightedProfile, evaluatedAt: "2026-12-14T10:20:30.000+08:00" });
  // 权重和 12，通过项权重 9 → 10×9/12 = 7.5。
  assert.equal(output.totalScore, 7.5, `非等权总分应 7.5，实际 ${output.totalScore}`);
});

await check("T-315 D：权重总和 10、B1 权重 0.5 且仅 B1 失败 → 9.5 分恰好达标（G1 通过无关键错误）", async () => {
  const halfWeightProfile = {
    profileId: "half-weight",
    profileVersion: 1,
    weights: { F1: 1, F2: 1, C1: 1, C2: 1, V1: 1, V2: 1, B1: 0.5, B2: 1, G1: 1, G2: 1.5 },
    thresholds: { passTotalMin: 9.5 },
    rules: { "R12.clarify-complete": { enabled: false } }
  };
  const output = await evaluateSheet(fc06OnlyB1FailsInput(), { profile: halfWeightProfile, evaluatedAt: "2026-12-14T10:20:30.000+08:00" });
  // 权重和 10，失败项 B1 权重 0.5 → 通过 9.5 → 10×9.5/10 = 9.5 ≥ 9.5 → 达标。
  assert.equal(output.totalScore, 9.5, `总分应恰好 9.5，实际 ${output.totalScore}`);
  assert.equal(output.criticalErrors.length, 0, "无关键错误");
  assert.equal(output.verdict.sheetPass, true, "9.5 分恰好达到 9.5 及格线应达标");
});

await check("T-315 D：关键否决规则不可关闭（R2/R3/R5/R7 → 422）且 rulesFor 强制运行", async () => {
  const { rulesFor } = await import("../src/domains/training/services/scoring/registry.mjs");
  for (const ruleId of ["R2.fabrication", "R3.source-conflict", "R5.safety-escalation", "R7.transfer"]) {
    assert.throws(
      () => updateScoringProfile("profile-t213", { rules: { [ruleId]: { enabled: false } } }),
      (error) => error.statusCode === 422 && /不可关闭/.test(error.message),
      `${ruleId} enabled=false 应 422`
    );
  }
  // 历史数据防御：旧方案残留 enabled=false 的否决规则仍强制运行。
  const legacyProfile = {
    profileId: "legacy",
    profileVersion: 1,
    weights: {},
    thresholds: { passTotalMin: 8 },
    rules: { "R3.source-conflict": { enabled: false } }
  };
  const filtered = rulesFor(sc05Input().card, legacyProfile);
  assert.ok(filtered.some((rule) => rule.id === "R3.source-conflict"), "否决规则不得被历史方案关闭");
  // R6（CE-05 流程缺陷）允许关闭。
  const r6Profile = {
    profileId: "no-r6",
    profileVersion: 1,
    weights: {},
    thresholds: { passTotalMin: 8 },
    rules: { "R6.pending-register": { enabled: false } }
  };
  const filteredR6 = rulesFor(sc05Input().card, r6Profile);
  assert.ok(!filteredR6.some((rule) => rule.id === "R6.pending-register"), "流程缺陷规则可按方案关闭");
});

await check("T-315 D：previewProfileImpact 区分无样本与真实试算", async () => {
  const { previewProfileImpact } = await import("../src/domains/training/services/scoring/profileService.mjs");
  // 内存库无已交卷答卷 → no_samples（不得虚构样例）。
  const empty = await previewProfileImpact({ weights: {}, thresholds: { passTotalMin: 8 }, rules: {} });
  assert.equal(empty.status, "no_samples");
  assert.equal(empty.samples.length, 0);
  // 建一份已交卷答卷 → 真实试算返回逐卷结果（先建场次行满足外键）。
  const db = getDb();
  const now = Date.now();
  db.prepare(
    `INSERT OR IGNORE INTO training_banks (row_id, bank_id, version, status, papers_json, materials_json,
      default_profile_id, changelog, created_by, created_at)
     VALUES (1, 'bank-preview-test', '1.0.0', 'published', '{}', '{}', 'default', '', 'test', ?)`
  ).run(now);
  db.prepare(
    `INSERT OR IGNORE INTO training_cards (id, bank_row_id, card_code, card_version, paper,
      scenario_code, title, difficulty, is_time_sensitive, is_safety, visitor_json, follow_ups_json,
      open_materials_json, target_object, expected_json, critical_error_codes_json,
      time_limits_json, status, created_at, updated_at)
     VALUES (990002, 1, 'SC-05', 1, 'B', 'source_conflict', '试算卡', 1, 0, 0, '{}', '[]', '[]', '', '{}', '[]', '{}', 'enabled', ?, ?)`
  ).run(now, now);
  db.prepare(
    `INSERT INTO training_sessions (id, title, mode, purpose, group_label, bank_row_id, paper,
      settings_json, status, started_at, created_by, created_at)
     VALUES (990001, 'T-315 D 试算场次', 'graduation', 'post', NULL, 1, 'A', '{}', 'active', ?, 'test', ?)`
  ).run(now, now);
  db.prepare(
    `INSERT INTO training_sheets (sheet_code, session_id, trainee_id, slot, card_id, card_code,
      bank_version, index_version, card_snapshot_json, state, first_answer_limit_ms, total_limit_ms)
     VALUES ('S-C-PREVIEW', 990001, 'preview-trainee', 1, 990002, 'SC-05', '1.0.0', 'preview', '{}', 'SUBMITTED', 15000, 240000)`
  ).run();
  const preview = await previewProfileImpact({ weights: { F1: 3, F2: 1, C1: 1, C2: 1, V1: 1, V2: 1, B1: 3, B2: 1, G1: 1, G2: 1 }, thresholds: { passTotalMin: 8 }, rules: {} });
  assert.equal(preview.status, "all_failed", `试算应使用真实答卷，实际 status=${preview.status} samples=${JSON.stringify(preview.samples)}`);
  assert.equal(preview.samples.length, 1);
  assert.equal(preview.samples[0].cardCode, "SC-05");
  assert.equal(typeof preview.samples[0].previewTotal, "number");
});

console.log(`${passed}/${passed} passed`);
process.exit(0);

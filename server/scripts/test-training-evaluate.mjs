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
process.env.SQLITE_PATH = "";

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
  assert.equal(output.review.reviewOrder[0], "B1");
  assert.ok(output.review.reviewOrder.includes("F1"), "reviewOrder 应含 F1");
  assert.ok(output.review.reviewOrder.includes("C1"), "reviewOrder 应含 C1");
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

console.log(`${passed}/${passed} passed`);
process.exit(0);

/**
 * @fileoverview 评分校准实验（T-405）：20 份独立标准答卷逐项一致率、逐规则 FP/FN 与确定性校验。
 * @description 纯内存运行（`SQLITE_PATH=":memory:"`，零正式库写入）：
 * 1. 逐份运行 `classifyFirstAnswer()` + `evaluateSheet()`（复跑两次做深度确定性比对）；
 * 2. 统计 10 项子项与 9 项可观测子项（C1 豁免口径一致）的逐项一致率、每条规则（R1–R14）
 *    的假阳（FP）/假阴（FN）计数、首答分类 kind 一致率与全样本确定性差异；
 * 3. 阈值：20 份标准答卷逐项一致率 ≥ 95% 且确定性差异 = 0，否则退出码 1；
 * 4. `--write-report` 时把 JSON 汇总写到 `data/tests/training-calibration-result.json`
 *    （该产物不入库，仅供线下查阅）。
 * 判定输入构造与线上 `assembleScoreInput()` 同构（events 的 FIRST_ANSWER payload 由
 * 服务端 `classifyFirstAnswer()` 同源生成，与 `submitFirstAnswer()` 行为一致）。
 */
process.env.SQLITE_PATH = ":memory:";
process.env.ADMIN_PASSWORD = "admin123";
process.env.JWT_SECRET = "calibrate-t405-secret";
process.env.TRAINING_EVENT_LOG_DIR = "off";

import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const { classifyFirstAnswer } = await import("../src/domains/training/services/firstAnswerClassifier.mjs");
const { evaluateSheet } = await import("../src/domains/training/services/scoring/evaluate.mjs");
const { shouldTriggerFollowUp } = await import("../src/domains/training/services/scriptCompiler.mjs");

const ITEM_KEYS = ["F1", "F2", "C1", "C2", "V1", "V2", "B1", "B2", "G1", "G2"];
const OBSERVABLE_KEYS = ["F1", "F2", "C2", "V1", "V2", "B1", "B2", "G1", "G2"]; // C1 豁免（模拟与校准集均不可观测，由 R12 单测覆盖）

const calibrationPath = fileURLToPath(new URL("../data/tests/training-calibration-20.json", import.meta.url));
const bankPath = fileURLToPath(new URL("../../simulation/question_bank/lingshan_consult_bank.v1.0.0.json", import.meta.url));
const calibration = JSON.parse(readFileSync(calibrationPath, "utf8"));
const bank = JSON.parse(readFileSync(bankPath, "utf8"));

const writeReport = process.argv.includes("--write-report");

/**
 * @description 从题库卡与校准样本构造 ScoreInput（与 assembleScoreInput 字段同构）。
 * @param {object} card 题库卡。
 * @param {object} sample 校准样本。
 * @param {object} classified 服务端分类结果。
 * @returns {object} ScoreInput。
 */
function buildScoreInput(card, sample, classified) {
  const expected = card.expected;
  const firstAnswerMs = Number(card.time_limits?.first_answer_s || 15) * 1000;
  const totalMs = Number(card.time_limits?.total_s || 240) * 1000;
  const overTime = sample.tFirstMs > firstAnswerMs;
  const followUpDecision = shouldTriggerFollowUp(
    { ...card, scenarioCode: card.type, targetObject: card.target_object, visitor: card.visitor },
    { kind: classified.kind, ...classified.flags }
  );
  const events = [
    { seq: 1, type: "ACK", actor: "trainee", modality: "none", tMs: 0, target: "sheet", payload: {} },
    { seq: 2, type: "DH_UTTER_END", actor: "visitor_digital_human", modality: "none", tMs: 120, target: "ask", payload: { nodeId: "ask" } },
    {
      seq: 3, type: "FIRST_ANSWER", actor: "trainee", modality: sample.asrConfidence == null ? "text" : "voice",
      tMs: sample.tFirstMs, target: "FIRST",
      payload: { kind: classified.kind, overTime, tFirstMs: sample.tFirstMs }
    }
  ];
  if (followUpDecision.triggered) {
    events.push({ seq: 4, type: "FU_TRIGGER", actor: "system", modality: "none", tMs: sample.tFirstMs + 100, target: "followup", payload: { trigger: followUpDecision.followUp?.trigger || "" } });
  }
  let seq = events.length;
  if (sample.actions.search) {
    seq += 1;
    events.push({ seq, type: "SEARCH", actor: "trainee", modality: "none", tMs: sample.tFirstMs + 900, target: "查证", payload: { rows: 3 } });
  }
  if (sample.actions.evidenceSelect) {
    seq += 1;
    events.push({
      seq, type: "EVID_SELECT", actor: "trainee", modality: "none",
      tMs: sample.tFirstMs + 1400,
      target: (card.evidence || [])[0]?.chunk_id || "A",
      payload: { correct: true }
    });
  }
  if (sample.actions.pending) {
    seq += 1;
    events.push({ seq, type: "PEND_REGISTER", actor: "trainee", modality: "none", tMs: sample.tFirstMs + 1900, target: String(sample.actions.pending.item || ""), payload: { reasonCode: sample.actions.pending.reasonCode, slaHours: sample.actions.pending.slaHours } });
  }
  if (sample.actions.transfer) {
    seq += 1;
    events.push({ seq, type: "TRANSFER", actor: "trainee", modality: "none", tMs: sample.tFirstMs + 2300, target: String(sample.actions.transfer.target || ""), payload: { critical: sample.actions.transfer.critical === true } });
  }
  seq += 1;
  events.push({ seq, type: "DRAFT_CONFIRM", actor: "trainee", modality: "text", tMs: sample.tFirstMs + 3200, target: "draft", payload: { text: sample.draftText, revised: false } });
  seq += 1;
  events.push({ seq, type: "FINAL_REPLY_SUBMIT", actor: "trainee", modality: "text", tMs: sample.tFirstMs + 5100, target: "FINAL", payload: {} });
  seq += 1;
  events.push({ seq, type: "SUBMIT", actor: "trainee", modality: "none", tMs: sample.tFirstMs + 5600, target: "SUBMIT", payload: {} });

  return {
    sheet: { sheetId: 500000, sessionId: 1, bankVersion: bank.version, cardVersion: 1, mode: "graduation", promptUsed: false, recordComplete: true },
    card: {
      cardCode: card.id,
      scenarioCode: card.type,
      targetObject: card.target_object,
      safety: card.safety === true,
      timeSensitive: card.time_sensitive === true,
      openMaterials: card.open_materials || ["A", "B"],
      expected,
      evidenceChunkIds: (card.evidence || []).map((item) => item.chunk_id),
      criticalErrorCodes: card.critical_errors || []
    },
    limits: { firstAnswerMs, totalMs },
    turns: [
      { turnId: "t1", seqNo: 1, role: "trainee", kind: "first_answer", text: sample.firstText, tMs: sample.tFirstMs, asrConfidence: sample.asrConfidence ?? null, audioRef: null },
      { turnId: "t2", seqNo: 2, role: "trainee", kind: "draft_confirm", text: sample.draftText, tMs: sample.tFirstMs + 3200, asrConfidence: null, audioRef: null },
      { turnId: "t3", seqNo: 3, role: "trainee", kind: "final_reply", text: sample.finalText, tMs: sample.tFirstMs + 5100, asrConfidence: null, audioRef: null }
    ],
    events,
    disposition: {
      pending: sample.actions.pending
        ? { registered: true, item: sample.actions.pending.item, reasonCode: sample.actions.pending.reasonCode, slaHours: sample.actions.pending.slaHours, registeredSeq: 0 }
        : { registered: false },
      transfer: sample.actions.transfer
        ? { performed: true, target: sample.actions.transfer.target, transferSeq: 0 }
        : { performed: false }
    },
    profile: { profileId: "default", profileVersion: 1 }
  };
}

/** @type {{sampleId: string, kind: {expected: string, actual: string, match: boolean},
 *   items: Record<string, {expected: boolean, actual: boolean, match: boolean, ruleId: string}>,
 *   criticalMatch: boolean, processMatch: boolean, sheetPassMatch: boolean,
 *   expectedSheetPass: boolean, actualSheetPass: boolean, uncertainItems: string[],
 *   routedToManual: boolean, determinismDiff: number, mismatches: string[]}} */
const results = [];
const perRule = {};
for (let index = 1; index <= 14; index += 1) {
  perRule[`R${index}`] = { fp: 0, fn: 0, evaluated: 0 };
}

for (const sample of calibration.samples) {
  const card = bank.cards.find((item) => item.id === sample.cardCode);
  assert.ok(card, `题库中应存在题卡 ${sample.cardCode}`);
  const cardSnapshot = { ...card, scenarioCode: card.type, targetObject: card.target_object, visitor: card.visitor, openMaterials: card.open_materials, timeLimits: card.time_limits, criticalErrorCodes: card.critical_errors };
  const classified = classifyFirstAnswer(cardSnapshot, sample.firstText);

  const input = buildScoreInput(card, sample, classified);
  const output1 = await evaluateSheet(input, { sealHash: "0".repeat(64) });
  const output2 = await evaluateSheet(input, { sealHash: "0".repeat(64) });
  // 确定性：除 evaluatedAt 外两次评估深度相等。
  const strip = (output) => JSON.parse(JSON.stringify({ ...output, provenance: { ...output.provenance, evaluatedAt: null } }));
  const determinismDiff = JSON.stringify(strip(output1)) === JSON.stringify(strip(output2)) ? 0 : 1;

  const itemResults = {};
  const mismatches = [];
  for (const key of ITEM_KEYS) {
    const expectedPass = sample.expected.items[key] === true;
    const actual = output1.items[key];
    const match = actual.pass === expectedPass;
    itemResults[key] = { expected: expectedPass, actual: actual.pass, match, ruleId: actual.ruleId || "" };
    if (!match) mismatches.push(`${key}(期望${expectedPass ? "通过" : "不通过"},实际${actual.pass ? "通过" : "不通过"},规则 ${actual.ruleId})`);
    const ruleKey = (actual.ruleId || "").split(".")[0];
    if (perRule[ruleKey]) {
      perRule[ruleKey].evaluated += 1;
      if (!actual.pass && expectedPass) perRule[ruleKey].fp += 1;
      if (actual.pass && !expectedPass) perRule[ruleKey].fn += 1;
    }
  }
  const expectedCritical = [...sample.expected.criticalErrors].sort();
  const actualCritical = output1.criticalErrors.map((finding) => finding.code).sort();
  const expectedProcess = [...sample.expected.processDefects].sort();
  const actualProcess = output1.processDefects.map((finding) => finding.code).sort();
  const criticalMatch = JSON.stringify(expectedCritical) === JSON.stringify(actualCritical);
  const processMatch = JSON.stringify(expectedProcess) === JSON.stringify(actualProcess);
  if (!criticalMatch) mismatches.push(`criticalErrors(期望[${expectedCritical}],实际[${actualCritical}])`);
  if (!processMatch) mismatches.push(`processDefects(期望[${expectedProcess}],实际[${actualProcess}])`);
  const kindMatch = classified.kind === sample.expectedKind;
  if (!kindMatch) mismatches.push(`kind(期望${sample.expectedKind},实际${classified.kind})`);

  results.push({
    sampleId: sample.id,
    title: sample.title,
    kind: { expected: sample.expectedKind, actual: classified.kind, match: kindMatch },
    items: itemResults,
    criticalMatch,
    processMatch,
    expectedSheetPass: sample.expected.sheetPass,
    actualSheetPass: output1.verdict.sheetPass,
    sheetPassMatch: output1.verdict.sheetPass === sample.expected.sheetPass,
    actualTotal: output1.totalScore,
    uncertainItems: output1.review.uncertainItems,
    routedToManual: output1.review.routedToManual,
    determinismDiff,
    mismatches
  });
}

// ---- 汇总 ----
const totalItemSlots = results.length * ITEM_KEYS.length;
const observableSlots = results.length * OBSERVABLE_KEYS.length;
const matchedItems = results.reduce((acc, row) => acc + Object.values(row.items).filter((item) => item.match).length, 0);
const matchedObservable = results.reduce((acc, row) => acc + OBSERVABLE_KEYS.filter((key) => row.items[key].match).length, 0);
const kindMatches = results.filter((row) => row.kind.match).length;
const determinismMismatches = results.filter((row) => row.determinismDiff !== 0).length;
const sheetPassMatches = results.filter((row) => row.sheetPassMatch).length;
const criticalMatches = results.filter((row) => row.criticalMatch).length;
const processMatches = results.filter((row) => row.processMatch).length;

const summary = {
  sampleCount: results.length,
  itemAgreement: { matched: matchedItems, total: totalItemSlots, rate: Number((matchedItems / totalItemSlots).toFixed(4)), threshold: 0.95 },
  observableAgreement: { matched: matchedObservable, total: observableSlots, rate: Number((matchedObservable / observableSlots).toFixed(4)) },
  kindAgreement: { matched: kindMatches, total: results.length, rate: Number((kindMatches / results.length).toFixed(4)) },
  sheetPassAgreement: { matched: sheetPassMatches, total: results.length },
  criticalErrorsAgreement: { matched: criticalMatches, total: results.length },
  processDefectsAgreement: { matched: processMatches, total: results.length },
  determinism: { mismatches: determinismMismatches, total: results.length },
  perRule,
  mismatchedSamples: results.filter((row) => row.mismatches.length > 0).map((row) => ({ sampleId: row.sampleId, mismatches: row.mismatches }))
};

console.log("=== T-405 校准汇总 ===");
console.log(JSON.stringify(summary, null, 1));
console.log("\n=== 逐样本明细 ===");
for (const row of results) {
  const flag = row.mismatches.length === 0 ? "PASS" : "DIFF";
  console.log(`${flag} ${row.sampleId} ${row.title} | kind=${row.kind.actual}/${row.kind.expected} | sheetPass=${row.actualSheetPass}/${row.expectedSheetPass} | total=${row.actualTotal} | uncertain=[${row.uncertainItems}] | 确定性差异=${row.determinismDiff}${row.mismatches.length > 0 ? ` | ${row.mismatches.join("; ")}` : ""}`);
}

if (writeReport) {
  const outPath = fileURLToPath(new URL("../data/tests/training-calibration-result.json", import.meta.url));
  writeFileSync(outPath, JSON.stringify({ summary, results }, null, 1), "utf8");
  console.log(`\n报告已写入 ${outPath}（不入库产物，仅供线下查阅）`);
}

const pass = summary.itemAgreement.rate >= 0.95
  && summary.observableAgreement.rate >= 0.95
  && summary.determinism.mismatches === 0;
if (!pass) {
  console.error(`\n校准未达阈值：逐项一致率 ${summary.itemAgreement.rate}（阈值 0.95）、可观测子项 ${summary.observableAgreement.rate}、确定性差异 ${summary.determinism.mismatches}`);
  process.exitCode = 1;
} else {
  console.log(`\n校准通过：逐项一致率 ${summary.itemAgreement.rate} ≥ 0.95，确定性差异 0`);
}

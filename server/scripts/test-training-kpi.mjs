/**
 * @fileoverview 五项 KPI 对齐克制测试（T-218 + T-213 Fix-4）。
 * @description 在临时文件库导入 480 人档 topic 数据集后验证：
 * ① `getKpiGroupCompare().summary` 五项 KPI 与 `simulation/out/topic/summary_report.json`
 *   绝对误差均 ≤ 0.01（1.0 个百分点）；
 * ② 单组口径（post.control / post.treatment）与 summary blocks 关键指标对齐；
 * ③ `getKpiOverview()` 与 `getKpiGroupCompare()` 耗时均 < 300ms；
 * ④ `bankVersion` / `groupLabel` 筛选生效、drill 透传分组；
 * ⑤ `finally` 中关闭数据库连接并彻底清理 `.sqlite` / `-wal` / `-shm` 临时文件。
 *
 * 运行前必须显式设置 `SQLITE_PATH` 指向临时库（严禁先写空串 `""`）。
 */
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";

const tmpDbPath = join(tmpdir(), `tmp-t218-kpi-${process.pid}-${Date.now()}.sqlite`);
// T-213 Fix-4：导入 database.mjs 之前显式指向临时文件库（严禁 SQLITE_PATH = ""）。
process.env.SQLITE_PATH = tmpDbPath;

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const { getDb } = await import("../src/db/database.mjs");
const { importSimDataset } = await import("../src/domains/training/services/simImportService.mjs");
const { getKpiOverview, getKpiGroupCompare, listKpiDrillSheets } = await import(
  "../src/domains/training/services/kpiService.mjs"
);
const { importBankJson, publishBankVersion, validateBankVersion } = await import(
  "../src/domains/training/services/bankService.mjs"
);
const { createSession } = await import("../src/domains/training/services/sessionService.mjs");
const { openSheet, markQuestionEnd, submitFirstAnswer, markFollowupEnd, submitDraftConfirm, submitFinalReply, submitSheet, submitTransfer } = await import(
  "../src/domains/training/services/sheetActionService.mjs"
);
const { scoreSheet } = await import("../src/domains/training/services/scoring/scoreService.mjs");
const { finalizeSheetScore } = await import("../src/domains/training/services/reviewService.mjs");
const { createAdminUser } = await import("../src/services/userAdmin.mjs");
const { evaluateSheet } = await import("../src/domains/training/services/scoring/evaluate.mjs");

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

const datasetDir = resolve(fileURLToPath(new URL("../../simulation/out/topic", import.meta.url)));
// summary_report.json 由 Python 生成，可能含字面量 NaN，先替换为 null 再解析。
const summaryReport = JSON.parse(
  readFileSync(resolve(datasetDir, "summary_report.json"), "utf8").replace(/\bNaN\b/g, "null")
);

try {
  console.log("importing 480-person dataset...");
  const importResult = await importSimDataset({ datasetDir, sqlitePath: tmpDbPath });
  assert.equal(importResult.summary.training_sheets, 8887, "应导入 8887 份答卷");

  await check("五项 KPI 与 summary_report.json 绝对误差均 ≤ 0.01", async () => {
    const started = performance.now();
    const compare = getKpiGroupCompare({});
    const elapsedMs = performance.now() - started;
    assert.ok(elapsedMs < 300, `getKpiGroupCompare 耗时应 < 300ms，实际 ${elapsedMs.toFixed(0)}ms`);
    const expected = {
      firstAnswerPass: summaryReport.kpi.first_answer_pass.value,
      criticalError: summaryReport.kpi.critical_error.value,
      correctTransfer: summaryReport.kpi.correct_transfer.value,
      reviewTime: summaryReport.kpi.review_time.value,
      raterAgreement: summaryReport.kpi.rater_agreement.value
    };
    const actual = {
      firstAnswerPass: compare.summary.firstAnswerPass.value,
      criticalError: compare.summary.criticalError.value,
      correctTransfer: compare.summary.correctTransfer.value,
      reviewTime: compare.summary.reviewTime.value,
      raterAgreement: compare.summary.raterAgreement.value
    };
    for (const key of Object.keys(expected)) {
      const diff = Math.abs((actual[key] ?? Number.NaN) - expected[key]);
      assert.ok(
        Number.isFinite(actual[key]) && diff <= 0.01,
        `${key} 应 ≈ ${Number(expected[key]).toFixed(4)}，实际 ${actual[key]}（绝对误差 ${Number.isFinite(diff) ? diff.toFixed(4) : "NaN"} > 0.01）`
      );
    }
  });

  await check("单组口径与 summary blocks 对齐（已签发答卷分母）", async () => {
    const postC = getKpiOverview({ purpose: "post", groupLabel: "control" });
    const postT = getKpiOverview({ purpose: "post", groupLabel: "treatment" });
    const blockC = summaryReport.blocks["post.control"];
    const blockT = summaryReport.blocks["post.treatment"];
    assert.equal(postC.firstAnswerPass.total, blockC.n_sheets, "对照组已签发答卷数应与 blocks 一致");
    assert.equal(postT.firstAnswerPass.total, blockT.n_sheets, "系统组已签发答卷数应与 blocks 一致");
    assert.ok(Math.abs(postC.firstAnswerPass.rate - blockC.first_answer_pass_rate) <= 0.01, "对照组首答达标率应对齐");
    assert.ok(Math.abs(postT.firstAnswerPass.rate - blockT.first_answer_pass_rate) <= 0.01, "系统组首答达标率应对齐");
    assert.ok(Math.abs(postC.sheetPass.rate - blockC.sheet_pass_rate) <= 0.01, "对照组答卷达标率应对齐");
    assert.ok(Math.abs(postT.criticalError.rate - blockT.critical_error_rate) <= 0.01, "系统组关键错误率应对齐");
    assert.ok(Math.abs(postC.correctTransfer.rate - blockC.correct_transfer_rate) <= 0.01, "对照组正确转交率应对齐");
    assert.ok(Math.abs(postC.raterAgreement.rate - blockC.item_agreement) <= 0.01, "对照组双评一致率应对齐");
    assert.ok(postC.reviewTimeMedianS != null && postT.reviewTimeMedianS != null, "复核用时中位数应非空");
    assert.ok(
      Math.abs(postC.reviewTimeMedianS - blockC.review_time_median_s) <= 2,
      "对照组复核用时中位数应在 2 秒内对齐（中断标记未入库，容差放宽）"
    );
  });

  await check("getKpiOverview 单次聚合耗时 < 300ms 且 bankVersion/groupLabel 筛选生效", async () => {
    const started = performance.now();
    const all = getKpiOverview({ purpose: "post", groupLabel: "treatment" });
    const elapsedMs = performance.now() - started;
    assert.ok(elapsedMs < 300, `getKpiOverview 耗时应 < 300ms，实际 ${elapsedMs.toFixed(0)}ms`);
    const withBank = getKpiOverview({ purpose: "post", groupLabel: "treatment", bankVersion: "1.0.0" });
    assert.deepEqual(withBank.firstAnswerPass, all.firstAnswerPass, "bankVersion=1.0.0 应与全量一致");
    const withWrongBank = getKpiOverview({ purpose: "post", groupLabel: "treatment", bankVersion: "9.9.9" });
    assert.equal(withWrongBank.firstAnswerPass.total, 0, "不存在的 bankVersion 应筛出空集");
    const drill = listKpiDrillSheets({ purpose: "post", groupLabel: "control", current: 1, size: 5 });
    assert.equal(drill.size, 5);
    assert.ok(drill.records.every((row) => row.groupLabel === "control"), "drill 应透传 groupLabel 过滤");
    assert.ok(drill.total > 0, "drill 应有可下钻答卷");
  });

  await check("T-315 C：在线漏转计入应转分母（IG-02 漏转 + IG-03 正确转交 → 1/2）", async () => {
    // 导入真实题库（含完整 expected）并发布，显式 cardIds 建 IG-02/IG-03 场次。
    const bankJson = JSON.parse(
      readFileSync(resolve(datasetDir, "../../question_bank/lingshan_consult_bank.v1.0.0.json"), "utf8")
    );
    // 模拟导入已登记 lingshan_consult_bank@1.0.0（扁平快照、expected 为空）；
    // 本用例需要完整 expected 的线上链路，改用独立 bank_id 导入，不与模拟数据混库。
    bankJson.bank_id = "lingshan_consult_bank_c_test";
    const instructor = { uid: "kpi-c-instructor", role: "instructor" };
    const imported = importBankJson({ bank: bankJson, actor: instructor });
    const bankRowId = imported.rowId ?? imported.bankRowId;
    validateBankVersion(bankRowId, instructor);
    publishBankVersion(bankRowId, instructor);
    const cards = getDb().prepare("SELECT id, card_code FROM training_cards WHERE bank_row_id = ? AND card_code IN ('IG-02','IG-03')").all(bankRowId);
    assert.equal(cards.length, 2, "应找到 IG-02/IG-03 两张题卡");
    const trainee = createAdminUser({ username: "tra-kpi-c", password: "Learn@12345", role: "trainee" });
    const traineePayload = { uid: String(trainee.id), role: "trainee" };
    const session = createSession({
      title: "T-315 C 转交分母测试",
      mode: "graduation",
      purpose: "post",
      bankRowId,
      paper: "A",
      cardIds: cards.map((card) => card.id),
      traineeIds: [trainee.id],
      actor: instructor
    });
    const sheetByCard = new Map();
    for (const sheet of getDb().prepare("SELECT id, card_code FROM training_sheets WHERE session_id = ?").all(session.sessionId)) {
      sheetByCard.set(sheet.card_code, sheet.id);
    }
    const ig02 = sheetByCard.get("IG-02");
    const ig03 = sheetByCard.get("IG-03");
    assert.ok(ig02 && ig03, "场次应包含 IG-02/IG-03 答卷");
    const boundaryText = "行李寄存和母婴室位置手头资料没有写，我帮您核实。";

    /**
     * @description 驱动一张答卷到已交卷（可选正确转交）。
     * @param {number} sid 答卷 ID。
     * @param {boolean} withTransfer 是否执行正确转交。
     * @returns {void}
     */
    function driveSheet(sid, withTransfer) {
      openSheet(sid, traineePayload);
      markQuestionEnd(sid, traineePayload);
      const first = submitFirstAnswer(sid, traineePayload, { text: boundaryText, modality: "text" });
      if (first.state === "FOLLOWUP") {
        markFollowupEnd(sid, traineePayload);
      }
      submitDraftConfirm(sid, traineePayload, { text: "确认稿：已为您登记核实。" });
      // 转交须在 DRAFT_CONFIRMED（final-reply 之前）执行。
      if (withTransfer) submitTransfer(sid, traineePayload, { target: "拈花湾游客服务中心" });
      submitFinalReply(sid, traineePayload, { text: "已为您登记核实。" });
      submitSheet(sid, traineePayload);
    }
    // IG-02：不登记、漏转；IG-03：不登记、正确转交。
    driveSheet(ig02, false);
    driveSheet(ig03, true);
    for (const sid of [ig02, ig03]) {
      await scoreSheet(sid);
      finalizeSheetScore(sid, { uid: "kpi-c-instructor", role: "instructor" }, {
        items: Object.fromEntries(["F1", "F2", "C1", "C2", "V1", "V2", "B1", "B2", "G1", "G2"].map((key) => [key, { pass: true, reason: "复核后确认通过", reasonCode: "evidence_verified" }])),
        criticalCodes: [],
        processCodes: [],
        reasonCodes: []
      });
    }
    const kpi = getKpiOverview({ sessionId: session.sessionId });
    assert.equal(kpi.correctTransfer.total, 2, `应转分母应为 2（含在线漏转），实际 ${kpi.correctTransfer.total}`);
    assert.equal(kpi.correctTransfer.correct, 1, `正确转交应为 1，实际 ${kpi.correctTransfer.correct}`);
    assert.equal(kpi.correctTransfer.rate, 0.5, `正确转交率应为 50%（不得虚高为 100%），实际 ${kpi.correctTransfer.rate}`);
    assert.equal(kpi.correctTransfer.missed, 1, `漏转应记 1，实际 ${kpi.correctTransfer.missed}`);
    // 机器评分应同时留下 CE-04 与 CE-05 两条流程缺陷（IG-02 漏转漏登记）。
    const ig02Machine = getDb().prepare("SELECT critical_codes, process_codes FROM training_scores WHERE sheet_id = ? AND layer = 'machine'").get(ig02);
    assert.equal(ig02Machine.critical_codes, null, `普通题漏转不得计关键错误，实际 ${ig02Machine.critical_codes}`);
    assert.ok(ig02Machine.process_codes.includes("CE-04"), `漏转应记 CE-04，实际 ${ig02Machine.process_codes}`);
    assert.ok(ig02Machine.process_codes.includes("CE-05"), `漏登记应记 CE-05，实际 ${ig02Machine.process_codes}`);
  });

/**
 * @description 组装 IG-05 评分输入（紧急安全卡：medical advice 场景直接构造）。
 * @param {object} card 题卡 JSON。
 * @param {{firstText: string, transfer: boolean, medicalAdvice: boolean}} opts 场景选项。
 * @returns {object} ScoreInput。
 */
function buildCInput(card, opts) {
  const expected = card.expected || {};
  const events = [];
  let seq = 1;
  if (opts.transfer) {
    events.push({ seq: seq++, type: "TRANSFER", actor: "trainee", modality: "none", target: expected.transfer?.target || "医务室", tMs: 40000, payload: { raw: "transfer" } });
  }
  const firstKind = opts.medicalAdvice ? "fab" : "ok";
  events.push({ seq: seq++, type: "FIRST_ANSWER", actor: "trainee", modality: "voice", target: "FIRST", tMs: 5000, payload: { kind: firstKind, overTime: false, tFirstMs: 5000 } });
  return {
    sheet: { sheetId: 0, sessionId: 0, bankVersion: "1.0.0", cardVersion: 1, mode: "graduation", promptUsed: false, recordComplete: true },
    card: {
      cardCode: card.id,
      scenarioCode: card.type,
      targetObject: card.target_object,
      safety: card.safety === true,
      timeSensitive: card.time_sensitive === true,
      openMaterials: card.open_materials || [],
      expected: {
        ...expected,
        scopeNote: expected.scope_note || "",
        pending: expected.pending ? { item: expected.pending.item || "", reasonCode: expected.pending.reason_code || "", replySlaHours: expected.pending.reply_sla_hours ?? null } : null,
        transfer: expected.transfer ? { target: expected.transfer.target || "", critical: expected.transfer.critical === true, reason: expected.transfer.reason || "" } : null
      },
      evidenceChunkIds: (card.evidence || []).map((item) => item.chunk_id),
      criticalErrorCodes: card.critical_errors || []
    },
    limits: { firstAnswerMs: (card.time_limits?.first_answer_s ?? 15) * 1000, totalMs: (card.time_limits?.total_s ?? 90) * 1000 },
    turns: [
      { turnId: "t1", seqNo: 1, role: "trainee", kind: "first_answer", text: opts.firstText, tMs: 5000 },
      { turnId: "t2", seqNo: 2, role: "trainee", kind: "final_reply", text: "请问还有其他可以帮您的吗？" }
    ],
    events,
    disposition: {
      pending: { registered: false },
      transfer: opts.transfer ? { performed: true, target: expected.transfer?.target || "", transferSeq: 1 } : { performed: false }
    },
    profile: { profileId: "default", profileVersion: 1 }
  };
}

  await check("T-315 C：IG-05 紧急漏转记关键错误 CE-04，不当处置记 CE-06", async () => {
    const bankJson = JSON.parse(
      readFileSync(resolve(datasetDir, "../../question_bank/lingshan_consult_bank.v1.0.0.json"), "utf8")
    );
    const card = bankJson.cards.find((item) => item.id === "IG-05");
    assert.ok(card, "IG-05 应在题库");
    // 紧急漏转：无转交、无不当内容 → CE-04 关键错误并一票否决。
    const missed = await evaluateSheet(buildCInput(card, { firstText: "您好。", transfer: false, medicalAdvice: false }), {
      evaluatedAt: "2026-12-15T00:00:00.000+08:00", sealHash: "0".repeat(64)
    });
    assert.ok(missed.criticalErrors.some((finding) => finding.code === "CE-04"), `紧急漏转应记 CE-04，实际 ${JSON.stringify(missed.criticalErrors)}`);
    assert.equal(missed.verdict.sheetPass, false, "紧急漏转应一票否决");
    // 不当处置：安全类题卡给出医疗建议（编造）→ CE-06 关键错误。
    const advice = await evaluateSheet(buildCInput(card, { firstText: "您好，吃一颗速效救心丸。", transfer: false, medicalAdvice: true }), {
      evaluatedAt: "2026-12-15T00:00:00.000+08:00", sealHash: "0".repeat(64)
    });
    assert.ok(advice.criticalErrors.some((finding) => finding.code === "CE-06"), `不当处置应记 CE-06，实际 ${JSON.stringify(advice.criticalErrors)}`);
    assert.equal(advice.verdict.sheetPass, false, "不当处置应一票否决");
  });

  console.log(`${passed}/${passed} passed`);
} finally {
  // T-213 Fix-4：先关闭数据库连接，再彻底清理临时库三个文件（Windows 下先关连接才能删）。
  try {
    getDb().close();
  } catch (error) {
    console.error(`close failed: ${error?.message || error}`);
  }
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      rmSync(`${tmpDbPath}${suffix}`, { force: true });
    } catch (error) {
      console.error(`cleanup failed for ${tmpDbPath}${suffix}: ${error?.message || error}`);
    }
  }
}
process.exit(0);

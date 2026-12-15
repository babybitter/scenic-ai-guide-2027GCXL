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

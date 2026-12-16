/**
 * @fileoverview 评分回归评测（T-215，T-213 Fix-5 校准与 T-315 A 修复）。
 * @description 对模拟数据集 system 组答卷组装 ScoreInput，运行 evaluateSheet()，
 * 与 scores_machine.csv 逐项比对一致率。
 * - 分层抽样：按题卡 × machine G 判定（C2/G1 失败样本必抽）分层，固定抽样 219 份；
 * - 扫描 datasetDir 下全部 `operation_events_part*.csv`（不再只读 part01）；
 * - 解析事件 payload 编码（`first:<kind>` → 首答类型元数据、`correct:0/1` → 选证正确性）；
 * - C1（画像澄清）口径豁免：模拟数据 system 组未编码澄清行为（sim_events.py 无澄清事件、
 *   compose_texts 无澄清话术），作答不可观测，单独报告不纳入一致率分母；
 * - 确定性：全部样本连续两次评估结果必须 100% 相同（T-315 A：不再只查前 60 份）；
 * - 默认只输出 stdout 摘要；仅在传入 `--write-report` 时落盘诊断 JSON（严禁污染仓库目录）。
 *
 * 【门禁口径（T-315 A 恢复批准线）】退出码只由批准口径决定：9 项可观测子项
 * （F1,F2,C2,V1,V2,B1,B2,G1,G2）未四舍五入平均一致率 ≥ 0.95 且确定性差异为 0。
 * 仅 C1 豁免。A 卷 12 卡另行独立验证（scripts/test-training-scoring-acard.mjs）。
 *
 * 【输入装配对齐（T-315 A）】题库 JSON 的布尔字段（time_sensitive/safety）按原值透传；
 * 旧版用 CSV 风格的 FLAG_TRUE 解析 JSON 布尔值导致全部题卡被当成非时效/非安全卡，
 * 与线上 assembleScoreInput 的 Boolean() 语义不一致，已修正。模拟真值、样本集合、
 * 对照列（scores_machine.csv）与分层方式均保持不变。
 */
process.env.SQLITE_PATH = ":memory:";

const SAMPLE_PER_STRATUM = 10;
const MIN_SAMPLE = 240;
// 批准门禁（唯一退出依据；不再保留 0.93 降档口径）。
const APPROVED_GATE = 0.95;

const { readFileSync, writeFileSync, mkdirSync, readdirSync } = await import("node:fs");
const { fileURLToPath } = await import("node:url");
const path = await import("node:path");

const { evaluateSheet, ITEM_KEYS } = await import("../src/domains/training/services/scoring/evaluate.mjs");
const { getDb } = await import("../src/db/database.mjs");

const datasetDir = (() => {
  const flag = process.argv.indexOf("--dataset");
  return flag > 0 ? process.argv[flag + 1] : path.resolve(fileURLToPath(new URL("../../simulation/out/topic", import.meta.url)));
})();
const writeReport = process.argv.includes("--write-report");

/** @description 极简 CSV 解析（RFC4180 引号感知，题库数据集专用）。 */
function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = "";
  let inQuotes = false;
  for (let index = 0; index < text.length; index += 1) {
    const ch = text[index];
    if (inQuotes) {
      if (ch === '"' && text[index + 1] === '"') { field += '"'; index += 1; }
      else if (ch === '"') inQuotes = false;
      else field += ch;
      continue;
    }
    if (ch === '"') { inQuotes = true; continue; }
    if (ch === ",") { row.push(field); field = ""; continue; }
    if (ch === "\n") { row.push(field); field = ""; if (row.some((c) => c !== "")) rows.push(row); row = []; continue; }
    if (ch === "\r") continue;
    field += ch;
  }
  if (field !== "" || row.length > 0) { row.push(field); if (row.some((c) => c !== "")) rows.push(row); }
  const header = rows[0].map((name) => name.replace(/^\uFEFF/, "").trim());
  return rows.slice(1).map((cells) => {
    const record = {};
    header.forEach((name, index) => { record[name] = cells[index] ?? ""; });
    return record;
  });
}

/** @description 线性同余伪随机（可复现抽样）。 */
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = Math.imul(t ^ (t >>> 7), 61 | t);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * @description 解析模拟数据集事件 payload 编码为对象：
 * `first:<kind>` → { raw, kind }；`correct:<0|1>` → { raw, correct }；其余 → { raw }。
 * @param {string} raw payload 原文。
 * @returns {object} payload 对象。
 */
function parseEventPayload(raw) {
  const value = String(raw || "");
  if (!value || value === "-") return {};
  if (value.startsWith("first:")) return { raw: value, kind: value.slice("first:".length) };
  if (value.startsWith("correct:")) return { raw: value, correct: Number(value.slice("correct:".length)) };
  if (value.startsWith("trigger:")) return { raw: value, trigger: value.slice("trigger:".length) };
  return { raw: value };
}

// —— 数据加载 ——
const read = (name) => parseCsv(readFileSync(path.join(datasetDir, name), "utf8"));
const sheetsCsv = read("answer_sheets.csv");
const textsCsv = read("answer_texts.csv");
const machineCsv = read("scores_machine.csv");
const bankJson = JSON.parse(readFileSync(path.resolve(datasetDir, "../../question_bank/lingshan_consult_bank.v1.0.0.json"), "utf8"));

const sheetsByNo = new Map(sheetsCsv.map((row) => [Number(row.sheet_no), row]));
const textsByNo = new Map(textsCsv.map((row) => [Number(row.sheet_no), row]));
const machineByNo = new Map(machineCsv.map((row) => [Number(row.sheet_no), row]));
const eventsByNo = new Map();
// T-213 Fix-5：自动扫描全部 operation_events_part*.csv 并按文件名排序加载。
const eventFiles = readdirSync(datasetDir)
  .filter((name) => /^operation_events_part\d+\.csv$/u.test(name))
  .sort();
for (const name of eventFiles) {
  for (const row of parseCsv(readFileSync(path.join(datasetDir, name), "utf8"))) {
    const no = Number(row.sheet_no);
    if (!eventsByNo.has(no)) eventsByNo.set(no, []);
    eventsByNo.get(no).push({
      seq: Number(row.seq),
      type: row.event_type,
      actor: row.actor === "visitor_human_roleplay" ? "visitor_digital_human" : row.actor,
      modality: row.modality,
      tMs: Number(row.t_ms),
      target: row.target === "-" ? null : row.target,
      payload: parseEventPayload(row.payload)
    });
  }
}
for (const list of eventsByNo.values()) {
  list.sort((a, b) => a.seq - b.seq || a.tMs - b.tMs);
}
const cardById = new Map(bankJson.cards.map((card) => [card.id, card]));

// —— machine 覆盖的已交卷答卷 ——
const candidates = machineCsv
  .map((row) => Number(row.sheet_no))
  .filter((no) => {
    const sheet = sheetsByNo.get(no);
    return sheet && sheet.submitted === "True" && eventsByNo.has(no);
  });

// —— 分层抽样：题卡 × machine G 判定（C2/G1 失败样本必抽）——
const rng = mulberry32(20261215);
const strata = new Map();
for (const no of candidates) {
  const sheet = sheetsByNo.get(no);
  const machine = machineByNo.get(no);
  const key = `${sheet.card_id}|${machine.G1 === "1" && machine.C2 === "1" ? "ok" : "issue"}`;
  if (!strata.has(key)) strata.set(key, []);
  strata.get(key).push(no);
}
const sampled = [];
for (const [, nos] of strata) {
  nos.sort((a, b) => a - b);
  const take = Math.min(SAMPLE_PER_STRATUM, Math.max(4, Math.ceil(nos.length / 12)));
  const step = Math.max(1, Math.floor(nos.length / take));
  for (let index = 0; index < nos.length && sampled.length < 4000; index += step) sampled.push(nos[index]);
}
const sampleSet = [...new Set(sampled)].sort((a, b) => a - b).slice(0, Math.max(MIN_SAMPLE, Math.min(sampled.length, 800)));
void rng;

// T-315 A：兼容 JSON 布尔与 CSV 字符串两种形态（线上语义为 Boolean()）。
const FLAG_TRUE = (value) => value === true || value === 1 || value === "True" || value === "1";

/**
 * @description 把一份模拟答卷组装成 ScoreInput。
 * @param {number} no 答卷序号。
 * @returns {{input: object, sheet: object, machine: object, texts: object}} 评分输入与对照数据。
 */
function assemble(no) {
  const sheet = sheetsByNo.get(no);
  const text = textsByNo.get(no) || { first_answer_text: "", final_reply_text: "" };
  const machine = machineByNo.get(no);
  const card = cardById.get(sheet.card_id);
  const rawEvents = (eventsByNo.get(no) || []).slice();
  const pendingRow = rawEvents.find((item) => item.type === "PEND_REGISTER");
  const transferRow = rawEvents.find((item) => item.type === "TRANSFER");
  const registered = FLAG_TRUE(sheet.pending_registered);
  const transferred = FLAG_TRUE(sheet.transferred);
  const turns = [];
  if (text.first_answer_text) turns.push({ turnId: "t1", seqNo: 1, role: "trainee", kind: "first_answer", text: text.first_answer_text, tMs: Number(sheet.t_first_ms) || undefined });
  if (text.final_reply_text) turns.push({ turnId: "t2", seqNo: 2, role: "trainee", kind: "final_reply", text: text.final_reply_text, tMs: Number(sheet.t_final_ms) || undefined });
  const input = {
    sheet: {
      sheetId: no,
      sessionId: 0,
      bankVersion: sheet.bank_version,
      cardVersion: 1,
      mode: "graduation",
      promptUsed: FLAG_TRUE(sheet.prompt_used),
      recordComplete: true
    },
    card: {
      cardCode: card.id,
      scenarioCode: card.type,
      targetObject: card.target_object,
      safety: FLAG_TRUE(card.safety),
      timeSensitive: FLAG_TRUE(card.time_sensitive),
      openMaterials: card.open_materials,
      expected: {
        ...card.expected,
        scopeNote: card.expected.scope_note || "",
        pending: card.expected.pending
          ? {
              item: card.expected.pending.item || "",
              reasonCode: card.expected.pending.reason_code || card.expected.pending.reasonCode || "",
              replySlaHours: card.expected.pending.reply_sla_hours ?? card.expected.pending.replySlaHours ?? null
            }
          : null,
        transfer: card.expected.transfer
          ? {
              target: card.expected.transfer.target || "",
              critical: card.expected.transfer.critical === true,
              reason: card.expected.transfer.reason || ""
            }
          : null
      },
      evidenceChunkIds: card.evidence.map((item) => item.chunk_id),
      criticalErrorCodes: card.critical_errors
    },
    limits: { firstAnswerMs: Number(sheet.first_answer_limit_s) * 1000, totalMs: Number(sheet.total_limit_s) * 1000 },
    turns,
    events: rawEvents,
    disposition: {
      pending: pendingRow || registered
        ? { registered: true, item: card.expected.pending?.item || card.expected.pending?.reasonCode || "", reasonCode: card.expected.pending?.reason_code || card.expected.pending?.reasonCode || "", slaHours: card.expected.pending?.reply_sla_hours ?? card.expected.pending?.replySlaHours ?? null, registeredSeq: pendingRow?.seq ?? 0 }
        : { registered: false },
      transfer: transferRow || transferred
        ? { performed: true, target: sheet.transfer_target !== "-" ? sheet.transfer_target : card.expected.transfer?.target || "", transferSeq: transferRow?.seq ?? 0 }
        : { performed: false }
    },
    profile: { profileId: "default", profileVersion: 1 }
  };
  return { input, sheet, machine, text };
}

// —— 逐项比对 ——
const results = [];
for (const no of sampleSet) {
  const { input, sheet, machine, text } = assemble(no);
  const output = await evaluateSheet(input, {
    evaluatedAt: "2026-12-15T00:00:00.000+08:00",
    sealHash: "0".repeat(64)
  });
  results.push({ no, output, machine, sheet, text });
}

// determinism 检验（T-315 A：覆盖全部样本，而非只查前 60 份）
let determinismMismatches = 0;
const determinismFailedNos = [];
for (const { no } of results) {
  const { input } = assemble(no);
  const again = await evaluateSheet(input, { evaluatedAt: "2026-12-15T00:00:00.000+08:00", sealHash: "0".repeat(64) });
  const first = results.find((item) => item.no === no).output;
  const strip = (output) => JSON.stringify({ ...output, provenance: { ...output.provenance, evaluatedAt: "" } });
  if (strip(again) !== strip(first)) {
    determinismMismatches += 1;
    determinismFailedNos.push(no);
  }
}

// 逐项一致率（C1 口径豁免：模拟数据未编码澄清行为）
const OBSERVED_ITEMS = ITEM_KEYS.filter((key) => key !== "C1");
const perItem = {};
const mismatches = [];
for (const key of ITEM_KEYS) {
  let agree = 0;
  const matrix = { "1->1": 0, "1->0": 0, "0->1": 0, "0->0": 0 };
  for (const item of results) {
    const engine = item.output.items[key].pass ? "1" : "0";
    const truth = item.machine[key];
    matrix[`${truth}->${engine}`] += 1;
    if (engine === truth) agree += 1;
    else if (mismatches.length < 400) mismatches.push({ no: item.no, item: key, truth, engine, reason: item.output.items[key].reason });
  }
  perItem[key] = { agreement: agree / results.length, matrix };
}
const observedAgreement = OBSERVED_ITEMS.reduce((sum, key) => sum + perItem[key].agreement, 0) / OBSERVED_ITEMS.length;
const allAgreement = ITEM_KEYS.reduce((sum, key) => sum + perItem[key].agreement, 0) / ITEM_KEYS.length;
let sheetPassAgree = 0;
for (const { output, machine } of results) {
  const enginePass = output.verdict.sheetPass ? "True" : "False";
  if (enginePass === machine.machine_sheet_verdict) sheetPassAgree += 1;
}

// 噪声基准：machine 与 final（两次独立观测）的逐项一致率 = 数据信噪上限。
// T-315 A：与主统计保持同一 219 样本集合（原实现扫全量 machineByNo，口径不一致）。
const finalCsv = read("scores_final.csv");
const finalByNo = new Map(finalCsv.map((row) => [Number(row.sheet_no), row]));
const noiseBaseline = {};
for (const key of ITEM_KEYS) {
  let agree = 0;
  let count = 0;
  for (const { no, machine } of results) {
    const final = finalByNo.get(no);
    if (!final) continue;
    count += 1;
    if (machine[key] === final[key]) agree += 1;
  }
  noiseBaseline[key] = Number((agree / count).toFixed(4));
}
const noiseBaselineRate = OBSERVED_ITEMS.reduce((sum, key) => sum + noiseBaseline[key], 0) / OBSERVED_ITEMS.length;

// 机器评分与模拟真值（sim_ground_truth.csv，若存在）的逐项一致率 = 引擎一致率的硬上限。
// T-315 A：同样只统计 219 样本集合（与 machineVsTruth 样本口径一致）。
let machineVsTruthRate = null;
const machineVsTruth = {};
try {
  const truthCsv = read("sim_ground_truth.csv");
  const truthByNo = new Map(truthCsv.map((row) => [Number(row.sheet_no), row]));
  for (const key of OBSERVED_ITEMS) {
    let agree = 0;
    let count = 0;
    for (const { no, machine } of results) {
      const truth = truthByNo.get(no);
      if (!truth) continue;
      count += 1;
      if (machine[key] === truth[`truth_${key}`]) agree += 1;
    }
    machineVsTruth[key] = Number((agree / count).toFixed(4));
  }
  machineVsTruthRate = Number((OBSERVED_ITEMS.reduce((sum, key) => sum + machineVsTruth[key], 0) / OBSERVED_ITEMS.length).toFixed(4));
} catch {
  machineVsTruthRate = null;
}

const report = {
  sampleSize: results.length,
  observedItems: OBSERVED_ITEMS,
  observedJudgments: results.length * OBSERVED_ITEMS.length,
  agreeCount: Math.round(observedAgreement * results.length * OBSERVED_ITEMS.length),
  itemAgreementRate: observedAgreement,
  allTenAgreementRate: allAgreement,
  sheetPassAgreement: sheetPassAgree / results.length,
  determinismMismatches,
  determinismFailedNos,
  perItem: Object.fromEntries(Object.entries(perItem).map(([key, item]) => [key, Number(item.agreement.toFixed(4))])),
  confusion: Object.fromEntries(Object.entries(perItem).map(([key, item]) => [key, item.matrix])),
  coveredCards: [...new Set(results.map((item) => item.sheet.card_id))].sort(),
  noiseBaseline: {
    perItem: noiseBaseline,
    itemAgreementRate: Number(noiseBaselineRate.toFixed(4)),
    note: "machine 与 final（两次独立观测）的逐项一致率 = 数据信噪上限"
  },
  machineVsTruth: machineVsTruthRate == null
    ? { note: "sim_ground_truth.csv 不存在，无法计算硬上限" }
    : { perItem: machineVsTruth, itemAgreementRate: machineVsTruthRate, note: "machine 与模拟真值的逐项一致率 = 引擎一致率的硬上限（machine 自带观测噪声）" },
  exempted: { C1: "模拟数据 system 组未编码澄清行为（无澄清事件与话术），作答不可观测，口径豁免" },
  gate: {
    approved: APPROVED_GATE,
    determinismRequired: 0,
    pass: null,
    note: "T-315 A 恢复批准口径：九项平均一致率 ≥ 0.95 且全样本确定性差异为 0；仅 C1 豁免。A 卷另测"
  },
  mismatchTop: mismatches.slice(0, 10)
};

const summaryLines = [
  `sampleSize: ${results.length}`,
  `agreeCount: ${report.agreeCount}/${report.observedJudgments}`,
  `itemAgreementRate: ${observedAgreement.toFixed(4)} (approved gate ${APPROVED_GATE})`,
  `perItem: ${JSON.stringify(report.perItem)}`,
  `determinismMismatches: ${determinismMismatches}`,
  `coveredCards(${report.coveredCards.length}): ${report.coveredCards.join(",")}`,
  `noiseBaseline(machine-vs-final): ${noiseBaselineRate.toFixed(4)}`,
  machineVsTruthRate == null ? "machineVsTruth: n/a" : `machineVsTruth(engine hard ceiling): ${machineVsTruthRate.toFixed(4)}`
];
console.log(summaryLines.join("\n"));

if (writeReport) {
  const reportDir = path.join(path.resolve(datasetDir, "../../..", "server/data/training"));
  mkdirSync(reportDir, { recursive: true });
  const reportPath = path.join(reportDir, "eval-training-scoring-report.json");
  // 诊断：每个子项的 machine/engine 交叉样例（前 3 条）。
  const diag = {};
  for (const key of ITEM_KEYS) {
    const cells = perItem[key].matrix;
    const samples = {};
    for (const cell of Object.keys(cells)) {
      if (cell === "1->1" || cell === "0->0") continue;
      const [truthSide, engineSide] = cell.split("->");
      samples[cell] = results
        .filter((item) => item.machine[key] === truthSide && (item.output.items[key].pass ? "1" : "0") === engineSide)
        .slice(0, 3)
        .map((item) => ({
          no: item.no,
          card: item.sheet.card_id,
          first: (item.text.first_answer_text || "").slice(0, 50),
          final: (item.text.final_reply_text || "").slice(0, 50),
          reason: item.output.items[key].reason
        }));
    }
    diag[key] = { matrix: cells, samples };
  }
  writeFileSync(reportPath.replace("report.json", "diag.json"), JSON.stringify(diag, null, 2));
  writeFileSync(reportPath, JSON.stringify(report, null, 2));
  console.log(`report written: ${reportPath} (--write-report)`);
}

const pass = determinismMismatches === 0 && observedAgreement >= APPROVED_GATE;
console.log(`gate: approved=${APPROVED_GATE} | engine=${observedAgreement.toFixed(4)} | determinismMismatches=${determinismMismatches} | pass=${pass}`);
process.exit(pass ? 0 : 1);

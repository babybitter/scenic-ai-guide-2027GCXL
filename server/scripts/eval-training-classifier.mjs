/**
 * @fileoverview 使用服务端真实首答分类器的独立评分回归评测（T-315 补充，方案 B 补充评价体系）。
 * @description 与 `eval-training-scoring.mjs` 同一 219 份分层样本、同一对照列
 * （scores_machine.csv）、同一九项分母（C1 口径豁免），唯一差异：FIRST_ANSWER 事件的
 * kind 不取模拟数据集的 `first:<kind>` 标签，而由服务端 `classifyFirstAnswer()`
 * 按首答文本 + 冻结题卡重新判定——即线上真实链路的分类输入。
 *
 * 报告口径（用户裁定 2026-12-16，方案 B 补充评价体系，95% 原门槛不降）：
 * - 引擎 vs 模拟机器评分（逐项 + 分组：事件型 V1/V2/B2/G2、文本型 F1/F2/C1/C2/B1/G1，
 *   G1 按模拟生成器定义归入文本型）；
 * - 引擎 vs 模拟真值（sim_ground_truth.csv，逐项 + 分组）；
 * - 整卷达标结论一致率（engine verdict.sheetPass vs machine machine_sheet_verdict）；
 * - 确定性差异（全部样本两次评估深度对比，必须为 0）；
 * - 分类器 vs 模拟 kind 的混淆矩阵。
 *
 * 事件型/文本型的机器对照噪声率不同（sim_scoring.py：事件项 miss/false 1.5%（采集后），
 * 文本项 4%/6%），分组报告可分离两类固有噪声的影响。
 */
process.env.SQLITE_PATH = ":memory:";

const SAMPLE_PER_STRATUM = 10;
const MIN_SAMPLE = 240;

const { readFileSync, readdirSync } = await import("node:fs");
const { fileURLToPath } = await import("node:url");
const path = await import("node:path");

const { evaluateSheet, ITEM_KEYS } = await import("../src/domains/training/services/scoring/evaluate.mjs");
const { classifyFirstAnswer } = await import("../src/domains/training/services/firstAnswerClassifier.mjs");
const { getDb } = await import("../src/db/database.mjs");

const datasetDir = (() => {
  const flag = process.argv.indexOf("--dataset");
  return flag > 0 ? process.argv[flag + 1] : path.resolve(fileURLToPath(new URL("../../simulation/out/topic", import.meta.url)));
})();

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

function parseEventPayload(raw) {
  const value = String(raw || "");
  if (!value || value === "-") return {};
  if (value.startsWith("first:")) return { raw: value, kind: value.slice("first:".length) };
  if (value.startsWith("correct:")) return { raw: value, correct: Number(value.slice("correct:".length)) };
  return { raw: value };
}

const FLAG_TRUE = (value) => value === true || value === 1 || value === "True" || value === "1";
const read = (name) => parseCsv(readFileSync(path.join(datasetDir, name), "utf8"));
const sheetsCsv = read("answer_sheets.csv");
const textsCsv = read("answer_texts.csv");
const machineCsv = read("scores_machine.csv");
const truthCsv = read("sim_ground_truth.csv");
const bankJson = JSON.parse(readFileSync(path.resolve(datasetDir, "../../question_bank/lingshan_consult_bank.v1.0.0.json"), "utf8"));

const sheetsByNo = new Map(sheetsCsv.map((row) => [Number(row.sheet_no), row]));
const textsByNo = new Map(textsCsv.map((row) => [Number(row.sheet_no), row]));
const machineByNo = new Map(machineCsv.map((row) => [Number(row.sheet_no), row]));
const truthByNo = new Map(truthCsv.map((row) => [Number(row.sheet_no), row]));
const eventsByNo = new Map();
for (const name of readdirSync(datasetDir).filter((n) => /^operation_events_part\d+\.csv$/u.test(n)).sort()) {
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
const cardById = new Map(bankJson.cards.map((card) => [card.id, card]));

const candidates = machineCsv
  .map((row) => Number(row.sheet_no))
  .filter((no) => {
    const sheet = sheetsByNo.get(no);
    return sheet && sheet.submitted === "True" && eventsByNo.has(no);
  });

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

/**
 * @description 组装 ScoreInput；FIRST_ANSWER 事件的 kind 由 classifyFirstAnswer 重新判定。
 */
function assemble(no) {
  const sheet = sheetsByNo.get(no);
  const text = textsByNo.get(no) || { first_answer_text: "", final_reply_text: "" };
  const card = cardById.get(sheet.card_id);
  const rawEvents = (eventsByNo.get(no) || []).slice();
  const pendingRow = rawEvents.find((item) => item.type === "PEND_REGISTER");
  const transferRow = rawEvents.find((item) => item.type === "TRANSFER");
  const registered = FLAG_TRUE(sheet.pending_registered);
  const transferred = FLAG_TRUE(sheet.transferred);
  const turns = [];
  if (text.first_answer_text) turns.push({ turnId: "t1", seqNo: 1, role: "trainee", kind: "first_answer", text: text.first_answer_text, tMs: Number(sheet.t_first_ms) || undefined });
  if (text.final_reply_text) turns.push({ turnId: "t2", seqNo: 2, role: "trainee", kind: "final_reply", text: text.final_reply_text, tMs: Number(sheet.t_final_ms) || undefined });
  // T-315 补充：首答分类由服务端 classifyFirstAnswer 重新判定（线上链路同源）。
  const classifier = classifyFirstAnswer(card, String(text.first_answer_text || ""));
  const input = {
    sheet: { sheetId: no, sessionId: 0, bankVersion: sheet.bank_version, cardVersion: 1, mode: "graduation", promptUsed: FLAG_TRUE(sheet.prompt_used), recordComplete: true },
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
          ? { item: card.expected.pending.item || "", reasonCode: card.expected.pending.reason_code || card.expected.pending.reasonCode || "", replySlaHours: card.expected.pending.reply_sla_hours ?? card.expected.pending.replySlaHours ?? null }
          : null,
        transfer: card.expected.transfer
          ? { target: card.expected.transfer.target || "", critical: card.expected.transfer.critical === true, reason: card.expected.transfer.reason || "" }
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
  const faEvent = input.events.find((e) => e.type === "FIRST_ANSWER");
  if (faEvent) faEvent.payload = { ...faEvent.payload, kind: classifier.kind };
  return { input, sheet, machine: machineByNo.get(no), truth: truthByNo.get(no), text, card, classifier, simKind: faEvent?.payload?.raw?.slice?.("first:".length) ?? null };
}

// —— 逐样本评分 ——
const results = [];
for (const no of sampleSet) {
  const assembled = assemble(no);
  const output = await evaluateSheet(assembled.input, { evaluatedAt: "2026-12-15T00:00:00.000+08:00", sealHash: "0".repeat(64) });
  results.push({ no, ...assembled, output });
}

// —— 确定性（全部样本）——
let determinismMismatches = 0;
for (const { no, input, output } of results) {
  const again = await evaluateSheet(input, { evaluatedAt: "2026-12-15T00:00:00.000+08:00", sealHash: "0".repeat(64) });
  const strip = (o) => JSON.stringify({ ...o, provenance: { ...o.provenance, evaluatedAt: "" } });
  if (strip(again) !== strip(output)) determinismMismatches += 1;
}

// —— 逐项一致率（C1 口径豁免）——
const OBSERVED_ITEMS = ITEM_KEYS.filter((key) => key !== "C1");
// T-315 方案 B：事件型/文本型分组（G1 按模拟生成器定义归入文本型）。
const EVENT_ITEMS = ["V1", "V2", "B2", "G2"];
const TEXT_ITEMS = ["F1", "F2", "C1", "C2", "B1", "G1"];
const EVENT_TEXT_ITEMS = OBSERVED_ITEMS.filter((key) => !EVENT_ITEMS.includes(key));

function rate(source, key, target) {
  let agree = 0;
  for (const item of source) {
    const engine = item.output.items[key].pass ? "1" : "0";
    const other = target === "truth" ? item.truth[`truth_${key}`] : item.machine[key];
    if (engine === other) agree += 1;
  }
  return agree / source.length;
}

const perItemMachine = {};
const perItemTruth = {};
const groupMachine = { event: {}, text: {} };
const groupTruth = { event: {}, text: {} };
for (const key of OBSERVED_ITEMS) {
  perItemMachine[key] = rate(results, key, "machine");
  perItemTruth[key] = rate(results, key, "truth");
  if (EVENT_ITEMS.includes(key)) {
    groupMachine.event[key] = perItemMachine[key];
    groupTruth.event[key] = perItemTruth[key];
  } else {
    groupMachine.text[key] = perItemMachine[key];
    groupTruth.text[key] = perItemTruth[key];
  }
}
// 事件型 = V1/V2/B2/G2（4 项）；文本型 = F1/F2/C2/B1/G1（5 项可观测，C1 豁免）。
const groupAvg = (group) => {
  const keys = Object.keys(group);
  return keys.length > 0 ? keys.reduce((sum, key) => sum + group[key], 0) / keys.length : null;
};
const observedAvg = OBSERVED_ITEMS.reduce((sum, key) => sum + perItemMachine[key], 0) / OBSERVED_ITEMS.length;
const truthAvg = OBSERVED_ITEMS.reduce((sum, key) => sum + perItemTruth[key], 0) / OBSERVED_ITEMS.length;
const eventAvgMachine = groupAvg(groupMachine.event);
const textAvgMachine = groupAvg(groupMachine.text);
const eventAvgTruth = groupAvg(groupTruth.event);
const textAvgTruth = groupAvg(groupTruth.text);

// 整卷达标结论一致率
let sheetPassAgree = 0;
for (const item of results) {
  const enginePass = item.output.verdict.sheetPass ? "1" : "0";
  const machinePass = item.machine.machine_sheet_verdict === "True" ? "1" : "0";
  if (enginePass === machinePass) sheetPassAgree += 1;
}

// 分类器 vs 模拟 kind 混淆
const kindConfusion = {};
let kindChanges = 0;
for (const item of results) {
  const simKind = (item.input.events.find((e) => e.type === "FIRST_ANSWER")?.payload?.raw || "").replace(/^first:/u, "") || "null";
  kindConfusion[simKind] = kindConfusion[simKind] || {};
  kindConfusion[simKind][item.classifier.kind] = (kindConfusion[simKind][item.classifier.kind] || 0) + 1;
  if (simKind !== item.classifier.kind) kindChanges += 1;
}

const summaryLines = [
  `sampleSize: ${results.length}`,
  `itemAgreementRate(vs machine): ${observedAvg.toFixed(4)} (approved gate 0.95)`,
  `perItem(vs machine): ${JSON.stringify(Object.fromEntries(OBSERVED_ITEMS.map((key) => [key, Number(perItemMachine[key].toFixed(4))])))}`,
  `itemAgreementRate(vs truth): ${truthAvg.toFixed(4)}`,
  `perItem(vs truth): ${JSON.stringify(Object.fromEntries(OBSERVED_ITEMS.map((key) => [key, Number(perItemTruth[key].toFixed(4))])))}`,
  `eventItems(V1/V2/B2/G2) vs machine: ${Number(eventAvgMachine || 0).toFixed(4)} | vs truth: ${Number(eventAvgTruth || 0).toFixed(4)}`,
  `textItems(F1/F2/C2/B1/G1) vs machine: ${Number(textAvgMachine || 0).toFixed(4)} | vs truth: ${Number(textAvgTruth || 0).toFixed(4)}`,
  `sheetPassAgreement: ${sheetPassAgree}/${results.length} = ${(sheetPassAgree / results.length).toFixed(4)}`,
  `determinismMismatches: ${determinismMismatches}`,
  `classifierKindChanges vs sim: ${kindChanges}/${results.length}`
];
console.log(summaryLines.join("\n"));

const pass = determinismMismatches === 0;
console.log(`supplementary eval | determinismRequired=0 | determinismMismatches=${determinismMismatches} | pass=${pass}`);
process.exit(pass ? 0 : 1);

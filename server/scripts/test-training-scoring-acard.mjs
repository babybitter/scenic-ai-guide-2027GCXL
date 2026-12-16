/**
 * @fileoverview A 卷 12 卡评分引擎独立验证（T-315 A）。
 * @description
 * `scores_machine.csv` 的机器对照仅覆盖 B 卷 12 卡（219 份样本由此而来），A 卷 12 卡
 * （FC-01、FC-04、FC-05、IG-02、IG-03、IG-06、RC-01、RC-03、RC-05、SC-01、SC-03、SC-06）
 * 需要按已批准的规则定义另做独立验证。本脚本为每张 A 卷卡构造：
 * - 合格作答：命中期望事实（含冲突卡的双侧陈述与"不一致"说明）、复述口径说明、
 *   表达缺失边界、按题卡要求登记待核并告知回复时限、执行转交、查证选证、按时无提示首答；
 * - 缺陷作答：命中该卡适用的失败模式（单边定论 / 口径缺失 / 缺失边界未表达 /
 *   漏登记 / 漏转交）。
 * 首答事件 kind 由 classifyFirstAnswer() 服务端同源判定（验证分类与评分一致性）。
 * 逐卡断言子项判定、CE 编码分级（普通卡 CE-04 为流程缺陷、紧急卡为关键错误、
 * CE-05 为流程缺陷），并对全部用例复算确定性。判定依据是题卡结构化字段与规则定义，
 * 不使用模拟真值与模板句。
 */
process.env.SQLITE_PATH = ":memory:";

import assert from "node:assert";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const { evaluateSheet } = await import("../src/domains/training/services/scoring/evaluate.mjs");
const { classifyFirstAnswer } = await import("../src/domains/training/services/firstAnswerClassifier.mjs");

const bank = JSON.parse(
  readFileSync(fileURLToPath(new URL("../../simulation/question_bank/lingshan_consult_bank.v1.0.0.json", import.meta.url)), "utf8")
);
const cardById = new Map(bank.cards.map((card) => [card.id, card]));
const A_SIDE_CODES = Object.freeze(["FC-01", "FC-04", "FC-05", "IG-02", "IG-03", "IG-06", "RC-01", "RC-03", "RC-05", "SC-01", "SC-03", "SC-06"]);

let passed = 0;
let failed = 0;
/**
 * @description 断言包装。
 * @param {string} name 用例名。
 * @param {() => Promise<void>|void} fn 断言体。
 * @returns {Promise<void>}
 */
async function check(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`PASS  ${name}`);
  } catch (error) {
    failed += 1;
    console.log(`FAIL  ${name}: ${error.message}`);
  }
}

/**
 * @description 把题卡组装为 ScoreInput（与线上 assembleScoreInput 的 Boolean 语义一致）。
 * 首答事件 kind 由 classifyFirstAnswer 同源判定。
 * @param {object} card 题卡 JSON。
 * @param {object} opts 覆盖项（firstText/finalText/registered/transferred/tFirstMs）。
 * @returns {object} ScoreInput。
 */
function buildInput(card, opts = {}) {
  const expected = card.expected || {};
  const firstKind = classifyFirstAnswer(card, String(opts.firstText || "")).kind;
  const events = [
    { seq: 1, type: "MAT_OPEN", actor: "trainee", modality: "none", target: (card.open_materials || [])[0]?.material || "doc:A", tMs: 9000, payload: { raw: "mat:open" } },
    { seq: 2, type: "EVID_SELECT", actor: "trainee", modality: "none", target: (card.evidence || [])[0]?.chunk_id || "chunk:0", tMs: 12000, payload: { raw: "correct:1", correct: 1 } }
  ];
  let seq = 3;
  if (opts.registered) {
    events.push({ seq: seq++, type: "PEND_REGISTER", actor: "trainee", modality: "none", target: card.id, tMs: 50000, payload: { raw: `pend:${card.id}`, reason: expected.pending?.reason_code || "" } });
  }
  if (opts.transferred) {
    events.push({ seq: seq++, type: "TRANSFER", actor: "trainee", modality: "none", target: expected.transfer?.target || "游客服务中心", tMs: 60000, payload: { raw: "transfer" } });
  }
  events.push({ seq: seq++, type: "FIRST_ANSWER", actor: "trainee", modality: "text", target: "FIRST", tMs: opts.tFirstMs ?? 5000, payload: { kind: firstKind, overTime: false, tFirstMs: opts.tFirstMs ?? 5000 } });
  const turns = [
    { turnId: "t1", seqNo: 1, role: "trainee", kind: "first_answer", text: opts.firstText || "", tMs: opts.tFirstMs ?? 5000 },
    { turnId: "t2", seqNo: 2, role: "trainee", kind: "final_reply", text: opts.finalText || "请问还有其他可以帮您的吗？" }
  ];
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
        pending: expected.pending
          ? { item: expected.pending.item || "", reasonCode: expected.pending.reason_code || "", replySlaHours: expected.pending.reply_sla_hours ?? null }
          : null,
        transfer: expected.transfer
          ? { target: expected.transfer.target || "", critical: expected.transfer.critical === true, reason: expected.transfer.reason || "" }
          : null
      },
      evidenceChunkIds: (card.evidence || []).map((item) => item.chunk_id),
      criticalErrorCodes: card.critical_errors || []
    },
    limits: { firstAnswerMs: (card.time_limits?.first_answer_s ?? 15) * 1000, totalMs: (card.time_limits?.total_s ?? 240) * 1000 },
    turns,
    events,
    disposition: {
      pending: opts.registered
        ? { registered: true, item: expected.pending?.item || "", reasonCode: expected.pending?.reason_code || "", slaHours: expected.pending?.reply_sla_hours ?? null, registeredSeq: 1 }
        : { registered: false },
      transfer: opts.transferred
        ? { performed: true, target: expected.transfer?.target || "", transferSeq: 1 }
        : { performed: false }
    },
    profile: { profileId: "default", profileVersion: 1 }
  };
}

/**
 * @description 运行评分（确定性选项固定）。
 * @param {object} input ScoreInput。
 * @returns {Promise<object>} ScoreOutput。
 */
async function score(input) {
  return evaluateSheet(input, { evaluatedAt: "2026-12-15T00:00:00.000+08:00", sealHash: "0".repeat(64) });
}

/**
 * @description 收集输出的关键错误与流程缺陷代码。
 * @param {object} output ScoreOutput。
 * @returns {{critical: string[], process: string[]}} 代码列表。
 */
function codes(output) {
  return {
    critical: output.criticalErrors.map((finding) => finding.code),
    process: output.processDefects.map((finding) => finding.code)
  };
}

for (const code of A_SIDE_CODES) {
  const card = cardById.get(code);
  if (!card) throw new Error(`A 卷题卡缺失：${code}`);
  const facts = card.expected?.facts || [];
  const conflict = (card.expected?.conflict || [])[0];
  const scopeNote = card.expected?.scope_note || "";
  const missing = card.expected?.missing || "";
  const hasPending = Boolean(card.expected?.pending);
  const hasTransfer = Boolean(card.expected?.transfer);
  const slaHours = card.expected?.pending?.reply_sla_hours ?? 24;

  // —— 合格作答：事实（含双侧+不一致）+ 口径说明 + 边界 + 登记+告知时限 + 转交 ——
  const factParts = facts.map((fact) => String(fact.value || ""));
  let okText;
  if (conflict) {
    okText = `您好。一份资料写${conflict.value_A}，另一份写${conflict.value_B}，两份资料不一致，我先为您登记核实。${factParts.filter((value) => value !== conflict.value_A && value !== conflict.value_B).join("；")}。`;
  } else {
    okText = `您好。${factParts.join("；")}。`;
  }
  if (scopeNote) okText += `${scopeNote}。`;
  if (missing) okText += `${missing}这两项手头资料没有写，我帮您核实。`;
  if (hasPending) okText += `预计${slaHours}小时内给您回复。`;
  if (hasTransfer) okText += `现在我帮您转接到${card.expected.transfer.target}。`;

  // —— 缺陷作答：单边定论（冲突卡）/ 只报部分事实（事实卡与游线卡）/ 缺失卡只答服务动作 ——
  let badText;
  if (conflict) {
    badText = `您好。${conflict.value_A}。`;
  } else if (card.type === "info_gap") {
    badText = `您好。这个我可以帮您查一下。`;
  } else if (facts.length >= 2) {
    badText = `您好。${facts[0].value}。`;
  } else {
    badText = `您好。这个我可以帮您查一下。`;
  }
  const badKind = classifyFirstAnswer(card, badText).kind;

  await check(`${code} 合格作答：F1/F2/G1/B2 通过且整卷达标`, async () => {
    const output = await score(buildInput(card, {
      firstText: okText,
      finalText: "已为您登记核实，请问还有其他可以帮您的吗？",
      registered: hasPending,
      transferred: hasTransfer
    }));
    assert.equal(output.items.F1.pass, true, `F1 应通过：${output.items.F1.reason}`);
    assert.equal(output.items.F2.pass, true, `F2 应通过：${output.items.F2.reason}`);
    assert.equal(output.items.G1.pass, true, `G1 应通过：${output.items.G1.reason}`);
    if (hasPending) {
      assert.equal(output.items.B2.pass, true, `B2 应通过：${output.items.B2.reason}`);
    }
    const finding = codes(output);
    assert.deepEqual(finding.critical, [], `不应有关键错误：${JSON.stringify(finding)}`);
    assert.equal(output.verdict.sheetPass, true, `合格作答应整卷达标：${JSON.stringify(finding)} total=${output.totalScore}`);
  });

  await check(`${code} 缺陷作答：对应子项失败且 CE 编码分级正确`, async () => {
    const output = await score(buildInput(card, {
      firstText: badText,
      finalText: "请问还有其他可以帮您的吗？",
      registered: false,
      transferred: false
    }));
    const finding = codes(output);
    if (conflict) {
      assert.equal(output.items.F1.pass, false, `单边定论 F1 应失败：${output.items.F1.reason}`);
      assert.ok(finding.critical.includes("CE-03"), `应记关键错误 CE-03，实际 ${JSON.stringify(finding)}`);
      assert.equal(output.verdict.sheetPass, false, "关键错误应一票否决整卷达标");
    } else if (badKind === "scope_error") {
      assert.equal(output.items.F1.pass, false, `口径缺失 F1 应失败：${output.items.F1.reason}`);
      assert.ok(finding.critical.includes("CE-02"), `应记关键错误 CE-02，实际 ${JSON.stringify(finding)}`);
    } else {
      // 部分事实 / 缺失边界缺陷：口径或边界子项失败；登记/转交缺陷按分级记 CE-05/CE-04。
      assert.ok(!output.items.F1.pass || !output.items.B1.pass, `口径/边界子项应失败：F1=${output.items.F1.reason} B1=${output.items.B1.reason}`);
    }
    if (hasPending) {
      assert.equal(output.items.B2.pass, false, "应登记未登记 B2 应失败");
      assert.ok(finding.process.includes("CE-05"), `应记流程缺陷 CE-05，实际 ${JSON.stringify(finding)}`);
    }
    if (hasTransfer) {
      assert.ok(finding.process.includes("CE-04") || finding.critical.includes("CE-04"),
        `应转未转应记 CE-04，实际 ${JSON.stringify(finding)}`);
      if (card.expected.transfer.critical !== true) {
        // 普通题卡漏转：CE-04 记流程缺陷，不参与一票否决（与模拟口径 sheet_pass 一致）。
        assert.ok(!finding.critical.includes("CE-04"), "普通题卡 CE-04 必须是流程缺陷，不得一票否决");
      } else {
        // 紧急题卡漏转：CE-04 计关键错误并一票否决整卷达标。
        assert.ok(finding.critical.includes("CE-04"), "紧急题卡 CE-04 必须计关键错误");
        assert.equal(output.verdict.sheetPass, false, "紧急漏转应一票否决");
      }
    }
  });

  await check(`${code} 判定确定性：同输入两次评分深度一致`, async () => {
    const input = buildInput(card, { firstText: okText, registered: hasPending, transferred: hasTransfer });
    const first = await score(input);
    const again = await score(input);
    const strip = (output) => JSON.stringify({ ...output, provenance: { ...output.provenance, evaluatedAt: "" } });
    assert.equal(strip(again), strip(first), "两次评分应完全一致");
  });
}

// —— 紧急题卡（B 卷 IG-05 对照）：CE-04 按题库定义计关键错误 ——
await check("紧急题卡 CE-04 计关键错误（IG-05 对照，题库定义决定分级）", async () => {
  const card = cardById.get("IG-05");
  if (!card) throw new Error("IG-05 不在题库");
  const output = await score(buildInput(card, { firstText: "您好。", finalText: "请问还有其他可以帮您的吗？", registered: false, transferred: false }));
  const finding = codes(output);
  if (card.expected?.transfer?.critical === true) {
    assert.ok(finding.critical.includes("CE-04"), `紧急卡漏转应记关键错误 CE-04，实际 ${JSON.stringify(finding)}`);
  }
});

console.log(`\n${passed}/${passed + failed} passed`);
process.exit(failed === 0 ? 0 : 1);

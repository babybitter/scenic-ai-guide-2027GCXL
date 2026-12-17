/**
 * @fileoverview 预试验（30 人/组真人）数据脱敏导出与统计汇总脚本（T-410）。
 * @description 供团队线下完成真人预试验后一键导出分析材料：
 * - 按 `--session <id>`（配合 `--out <dir>`，数据库由 `--sqlite` 或 `SQLITE_PATH` 指定）
 *   导出：脱敏答卷 CSV、评分明细 CSV（含复核用时）、事件完整率 CSV 与 5 项 KPI 汇总 JSON；
 * - **严格脱敏**：学员/评分人标识一律替换为 `P-<hash8>` / `R-<hash8>`（SHA-256 截断），
 *   不导出 `admin_users.display_name` / `password_hash` / 邮箱 / 手机号等任何登录字段；
 *   导出内容仅含统计字段，且逐文件做 PII 残留防御性扫描；
 * - `--self-test`：在内存库（`SQLITE_PATH=":memory:"`）构造模拟场次数据，完整跑通导出与
 *   脱敏断言（导出文件绝不含测试插入的姓名/手机号/邮箱/口令字段与磁盘绝对路径），
 *   自动清理临时输出并退出码 0。
 *
 * 边界（硬红线）：本脚本仅做数据导出与统计汇总，**严禁生成或编造任何"真人预试验结论"**；
 * 30 人/组真人预试验由团队线下组织（GLM 仅交付可机检的导出能力）。
 *
 * 用法：
 *   node scripts/training-export-pilot.mjs --self-test
 *   SQLITE_PATH=./data/pilot.sqlite node scripts/training-export-pilot.mjs --session 12 --out "$TEMP/pilot-out"
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

/**
 * @description 匿名编码：`P-<hash8>`（学员）/ `R-<hash8>`（评分人）。
 * @param {string} kind 前缀类别。
 * @param {string} raw 原始标识。
 * @returns {string} 匿名编码。
 */
function anonymize(kind, raw) {
  return `${kind}-${createHash("sha256").update(String(raw || "")).digest("hex").slice(0, 8)}`;
}

/**
 * @description 防御性 PII 扫描：检测导出行中是否残留原始标识/口令/密钥/磁盘绝对路径。
 * @param {string} text 导出内容。
 * @param {Map<string, string>} rawToCode 原始标识 → 匿名编码映射。
 * @param {Iterable<string>} secrets 口令/密钥类字符串集合。
 * @returns {string[]} 残留问题列表。
 */
function scanPii(text, rawToCode, secrets) {
  const problems = [];
  for (const [raw] of rawToCode) {
    if (raw && raw.length >= 4 && text.includes(raw)) problems.push(`残留原始标识：${raw}`);
  }
  for (const secret of secrets) {
    if (secret && text.includes(secret)) problems.push("残留口令/密钥字段");
  }
  if (/([A-Za-z]:\\\\|\/home\/|\/Users\/)/u.test(text)) problems.push("疑似磁盘绝对路径");
  return problems;
}

/**
 * @description CSV 单元格转义（含逗号/引号/换行时加引号）。
 * @param {*} value 单元格值。
 * @returns {string} 转义结果。
 */
function csvCell(value) {
  const text = value == null ? "" : String(value);
  return /[",\n]/u.test(text) ? `"${text.replace(/"/gu, '""')}"` : text;
}

const args = process.argv.slice(2);
const selfTest = args.includes("--self-test");
const readArg = (name) => {
  const index = args.indexOf(name);
  return index >= 0 && index + 1 < args.length ? args[index + 1] : null;
};
const sessionArg = readArg("--session");
const outArg = readArg("--out");
const sqliteArg = readArg("--sqlite");

if (!selfTest) {
  if (!sessionArg || !outArg) {
    console.error("[training-export-pilot] 用法：--session <id> --out <dir> [--sqlite <path>]；或 --self-test 自检。");
    process.exit(1);
  }
}

// 数据库路径：--sqlite 优先，其次 SQLITE_PATH（self-test 固定内存库）。
if (selfTest) {
  process.env.SQLITE_PATH = ":memory:";
} else if (sqliteArg) {
  process.env.SQLITE_PATH = resolve(sqliteArg);
}
if (!process.env.SQLITE_PATH) {
  console.error("[training-export-pilot] 必须通过 --sqlite 或 SQLITE_PATH 显式指定源数据库（防止误连）。");
  process.exit(1);
}
process.env.TRAINING_EVENT_LOG_DIR = "off";

const { getDb, closeDb } = await import("../src/db/database.mjs");
const db = getDb();

/**
 * @description 导出一个场次的脱敏分析材料。
 * @param {number|string} sessionId 场次 ID。
 * @param {string} outDir 输出目录。
 * @returns {{files: string[], rows: Record<string, number>, kpi: object, piiFindings: string[]}} 导出摘要。
 */
function exportSession(sessionId, outDir) {
  mkdirSync(outDir, { recursive: true });
  const rawToCode = new Map(); // 原始账号标识 → 匿名编码
  const secrets = new Set();
  const codeOf = (kind, raw) => {
    if (!raw) return "";
    if (!rawToCode.has(raw)) rawToCode.set(raw, anonymize(kind, raw));
    return rawToCode.get(raw);
  };

  const session = db.prepare("SELECT id, title, mode, purpose, group_label FROM training_sessions WHERE id = ?").get(Number(sessionId));
  if (!session) throw new Error(`场次 ${sessionId} 不存在`);
  // 场次标题可能含人名等——只保留安全标识。
  const safeSessionLabel = `session-${session.id}`;

  // ---- 1. 脱敏答卷 CSV ----
  const sheets = db
    .prepare(
      `SELECT s.id, s.trainee_id, s.card_code, s.state, s.over_time, s.t_first_ms, s.t_final_ms,
         s.first_answer_kind, s.follow_up_happened, s.retrieval_count, s.pending_registered,
         s.transferred, s.submitted_at
       FROM training_sheets s WHERE s.session_id = ? ORDER BY s.id ASC`
    )
    .all(Number(sessionId));
  const sheetLines = ["sheetId,participantCode,cardCode,state,overTime,tFirstMs,tFinalMs,firstAnswerKind,followUpHappened,retrievalCount,pendingRegistered,transferred,submittedAtMs"];
  for (const sheet of sheets) {
    sheetLines.push([
      sheet.id,
      codeOf("P", sheet.trainee_id),
      csvCell(sheet.card_code),
      sheet.state,
      sheet.over_time === 1 ? "true" : "false",
      sheet.t_first_ms ?? "",
      sheet.t_final_ms ?? "",
      csvCell(sheet.first_answer_kind || ""),
      sheet.follow_up_happened === 1 ? "true" : "false",
      sheet.retrieval_count ?? 0,
      sheet.pending_registered === 1 ? "true" : "false",
      sheet.transferred === 1 ? "true" : "false",
      sheet.submitted_at ?? ""
    ].join(","));
  }
  const sheetsCsvPath = join(outDir, `${safeSessionLabel}-sheets.csv`);
  writeFileSync(sheetsCsvPath, sheetLines.join("\n") + "\n", "utf8");

  // ---- 2. 评分明细 CSV（含复核用时） ----
  const scores = db
    .prepare(
      `SELECT sc.sheet_id, sc.layer, sc.rater_id, sc.rater_role, sc.total, sc.sheet_pass,
         sc.critical_codes, sc.process_codes, sc.review_time_ms, sc.n_disputed_items
       FROM training_scores sc
       JOIN training_sheets s ON s.id = sc.sheet_id
       WHERE s.session_id = ? ORDER BY sc.sheet_id ASC, sc.id ASC`
    )
    .all(Number(sessionId));
  const scoreLines = ["sheetId,layer,raterCode,raterRole,total,sheetPass,criticalCodes,processCodes,reviewTimeMs,nDisputedItems"];
  for (const score of scores) {
    scoreLines.push([
      score.sheet_id,
      score.layer,
      score.rater_id ? codeOf("R", score.rater_id) : "",
      csvCell(score.rater_role || ""),
      score.total,
      score.sheet_pass === 1 ? "true" : "false",
      csvCell(score.critical_codes || ""),
      csvCell(score.process_codes || ""),
      score.review_time_ms ?? "",
      score.n_disputed_items ?? ""
    ].join(","));
  }
  const scoresCsvPath = join(outDir, `${safeSessionLabel}-scores.csv`);
  writeFileSync(scoresCsvPath, scoreLines.join("\n") + "\n", "utf8");

  // ---- 3. 事件完整率 CSV（交卷前必录事件六类齐全即完整） ----
  const REQUIRED_EVENT_TYPES = ["ACK", "DH_UTTER_END", "FIRST_ANSWER", "DRAFT_CONFIRM", "FINAL_REPLY_SUBMIT", "SUBMIT"];
  const eventStats = db
    .prepare(
      `SELECT s.id AS sheetId, s.record_complete,
         (SELECT COUNT(*) FROM training_events e WHERE e.sheet_id = s.id) AS eventCount
       FROM training_sheets s WHERE s.session_id = ? ORDER BY s.id ASC`
    )
    .all(Number(sessionId));
  const missingStmt = db.prepare(
    `SELECT COUNT(DISTINCT type) AS n FROM training_events WHERE sheet_id = ? AND type IN (${REQUIRED_EVENT_TYPES.map(() => "?").join(",")})`
  );
  const completeLines = ["sheetId,participantCode,eventCount,requiredPresent,recordComplete,eventComplete"];
  for (const stat of eventStats) {
    const present = missingStmt.get(stat.sheetId, ...REQUIRED_EVENT_TYPES).n;
    completeLines.push([
      stat.sheetId,
      codeOf("P", db.prepare("SELECT trainee_id FROM training_sheets WHERE id = ?").get(stat.sheetId).trainee_id),
      stat.eventCount,
      `${present}/${REQUIRED_EVENT_TYPES.length}`,
      stat.record_complete === 1 ? "true" : "false",
      present === REQUIRED_EVENT_TYPES.length ? "true" : "false"
    ].join(","));
  }
  const eventsCsvPath = join(outDir, `${safeSessionLabel}-events-completeness.csv`);
  writeFileSync(eventsCsvPath, completeLines.join("\n") + "\n", "utf8");

  // ---- 4. 5 项 KPI 汇总 JSON（经 kpiService 统一口径） ----
  return import("../src/domains/training/services/kpiService.mjs").then((kpiService) => {
    const overview = kpiService.getKpiOverview({ sessionId: Number(sessionId) });
    const kpiSummary = {
      session: { id: session.id, label: safeSessionLabel, mode: session.mode, purpose: session.purpose, groupLabel: ["control", "treatment"].includes(session.group_label) ? session.group_label : null },
      generatedAt: new Date().toISOString(),
      anonymization: { scheme: "P-<sha256_8> / R-<sha256_8>", note: "登录口令、显示名、联系方式与磁盘路径类字段一律不导出" },
      kpi: {
        firstAnswerPass: overview.firstAnswerPass,
        sheetPass: overview.sheetPass,
        criticalError: { rate: overview.criticalError.rate, total: overview.criticalError.total, withError: overview.criticalError.withError, byCode: overview.criticalError.byCode },
        correctTransfer: overview.correctTransfer,
        pendingClosure: overview.pendingClosure,
        reviewTimeMedianS: overview.reviewTimeMedianS,
        raterAgreement: overview.raterAgreement
      }
    };
    const kpiJsonPath = join(outDir, `${safeSessionLabel}-kpi-summary.json`);
    writeFileSync(kpiJsonPath, JSON.stringify(kpiSummary, null, 1), "utf8");

    // ---- 5. PII 残留防御性扫描（四个导出文件逐一检查） ----
    const piiFindings = [];
    for (const filePath of [sheetsCsvPath, scoresCsvPath, eventsCsvPath, kpiJsonPath]) {
      const text = readFileSync(filePath, "utf8");
      for (const problem of scanPii(text, rawToCode, secrets)) {
        piiFindings.push(`${filePath}: ${problem}`);
      }
    }
    return {
      files: [sheetsCsvPath, scoresCsvPath, eventsCsvPath, kpiJsonPath],
      rows: { sheets: sheets.length, scores: scores.length, eventStats: eventStats.length },
      kpi: kpiSummary.kpi,
      piiFindings
    };
  });
}

if (selfTest) {
  // ============ 自检：内存库构造模拟场次 → 导出 → 脱敏断言 → 清理 ============
  const { tmpdir } = await import("node:os");
  const assert = (await import("node:assert/strict")).default;
  const outDir = join(tmpdir(), `t410-export-selftest-${process.pid}-${Date.now()}`);
  const secrets = new Set(["Demo@Teach2026", "Pilot@Rate2026", "sk-test-secret-key"]);
  try {
    const { importBankJson, validateBankVersion, publishBankVersion } = await import(
      "../src/domains/training/services/bankService.mjs"
    );
    const { createSession } = await import("../src/domains/training/services/sessionService.mjs");
    const {
      openSheet, markQuestionEnd, submitFirstAnswer, markFollowupEnd,
      submitDraftConfirm, registerPending, submitFinalReply, submitSheet
    } = await import("../src/domains/training/services/sheetActionService.mjs");
    const { scoreSheet } = await import("../src/domains/training/services/scoring/scoreService.mjs");
    const { submitRaterScore, finalizeSheetScore } = await import("../src/domains/training/services/reviewService.mjs");
    const bank = JSON.parse(readFileSync(new URL("../../simulation/question_bank/lingshan_consult_bank.v1.0.0.json", import.meta.url), "utf8"));
    const imported = importBankJson({ bank, actor: { uid: "t410", role: "admin" } });
    const bankRowId = imported.bankRowId;
    validateBankVersion(bankRowId, { uid: "t410", role: "admin" });
    publishBankVersion(bankRowId, { uid: "t410", role: "admin" });

    // 含 PII 标记的模拟账号：display_name 塞姓名/手机号/邮箱样例（导出必须全部剥离）。
    const piiUsers = [
      { id: "pilot-p1", username: "pilot-p1", displayName: "张三 <13800138000>", role: "trainee", password: "Pilot@Rate2026" },
      { id: "pilot-p2", username: "pilot-p2", displayName: "李四 pilot-p2@example.com", role: "trainee", password: "Pilot@Rate2026" },
      { id: "pilot-r1", username: "pilot-r1", displayName: "评分员王五", role: "instructor", password: "Pilot@Rate2026" },
      { id: "pilot-r2", username: "pilot-r2", displayName: "评分员赵六", role: "instructor", password: "Pilot@Rate2026" }
    ];
    const insertAccount = db.prepare(
      `INSERT INTO admin_users (id, username, password_hash, display_name, role, status, created_at)
       VALUES (@id, @username, @passwordHash, @displayName, @role, 'active', @createdAt)`
    );
    db.transaction(() => {
      for (const user of piiUsers) {
        insertAccount.run({ ...user, passwordHash: createHash("sha256").update(user.password).digest("hex"), createdAt: new Date().toISOString() });
      }
    })();

    const sc05 = db.prepare("SELECT id FROM training_cards WHERE bank_row_id = ? AND card_code = 'SC-05'").get(bankRowId);
    const session = createSession({
      title: "T-410 自检场次（含 PII 标记账号）",
      mode: "graduation",
      purpose: "post",
      bankRowId,
      paper: "B",
      traineeIds: ["pilot-p1", "pilot-p2"],
      cardIds: [sc05.id],
      actor: { uid: "t410", role: "instructor" }
    });
    const sheets = db.prepare("SELECT id, trainee_id FROM training_sheets WHERE session_id = ? ORDER BY id ASC").all(session.sessionId);
    for (const [index, sheet] of sheets.entries()) {
      const payload = { uid: sheet.trainee_id, role: "trainee" };
      openSheet(sheet.id, payload, {});
      markQuestionEnd(sheet.id, payload, {});
      const first = submitFirstAnswer(sheet.id, payload, {
        text: index === 0
          ? "梵宫圣坛容纳人数两份资料写的不一样：一份写可容纳千人，另一份写可容纳2000人，以现场广播为准。"
          : "梵宫圣坛能坐2000人。"
      });
      if (first.state === "FOLLOWUP") markFollowupEnd(sheet.id, payload, {});
      if (index === 0) {
        registerPending(sheet.id, payload, { item: "圣坛容纳人数口径", reasonCode: "source_conflict", slaHours: 24 });
      }
      submitDraftConfirm(sheet.id, payload, { text: "已核对两份资料口径并登记核实。" });
      submitFinalReply(sheet.id, payload, { text: "已为您说明口径并登记核实，一天之内答复。请问还有其他可以帮您的吗？" });
      submitSheet(sheet.id, payload, {});
      // 自检进程未启动 HTTP 服务（无自动机评事件监听器），显式触发与教员手评同源的评分。
      await scoreSheet(sheet.id, {});
      const machine = db.prepare("SELECT items_json FROM training_scores WHERE sheet_id = ? AND layer = 'machine'").get(sheet.id);
      assert.ok(machine, `答卷 ${sheet.id} 应完成机评`);
      const items = Object.fromEntries(
        ["F1", "F2", "C1", "C2", "V1", "V2", "B1", "B2", "G1", "G2"].map((key) => {
          const machineItem = machine ? JSON.parse(machine.items_json || "{}")[key] : null;
          return [key, { pass: machineItem ? machineItem.pass === true : true }];
        })
      );
      submitRaterScore(sheet.id, { uid: "pilot-r1", role: "instructor" }, {
        role: "a", items, reviewTimeMs: 42000, overrideReason: "自检双评"
      });
      submitRaterScore(sheet.id, { uid: "pilot-r2", role: "instructor" }, {
        role: "b", items, reviewTimeMs: 51000, overrideReason: "自检双评"
      });
      finalizeSheetScore(sheet.id, { uid: "t410", role: "instructor" }, {
        items, criticalCodes: index === 0 ? [] : ["CE-03"], reviewOutcome: "manual_full"
      });
    }

    // ---- 导出并断言 ----
    const exported = await exportSession(session.sessionId, outDir);
    assert.equal(exported.rows.sheets, 2, "应导出 2 份答卷");
    assert.equal(exported.rows.scores >= 6, true, "应导出机评+双评+终评共 ≥6 行评分");
    assert.deepEqual(exported.piiFindings, [], `导出内容不得残留 PII：${exported.piiFindings.join("; ")}`);
    // 逐文件二次断言：不含姓名/手机号/邮箱/口令/密钥/绝对路径与原始账号 ID。
    for (const filePath of exported.files) {
      const text = readFileSync(filePath, "utf8");
      for (const forbidden of ["张三", "李四", "王五", "赵六", "13800138000", "@example.com", "Pilot@Rate2026", "sk-test-secret-key", "pilot-p1", "pilot-r1"]) {
        assert.ok(!text.includes(forbidden), `${filePath} 不得包含敏感串「${forbidden}」`);
      }
      assert.ok(!/([A-Za-z]:\\\\|\/home\/|\/Users\/)/u.test(text), `${filePath} 不得包含磁盘绝对路径`);
      assert.ok(!text.includes("password") && !text.includes("display_name"), `${filePath} 不得包含登录字段`);
    }
    // 匿名编码形态核对。
    const sheetsText = readFileSync(exported.files[0], "utf8");
    assert.ok(/P-[0-9a-f]{8}/u.test(sheetsText), "答卷 CSV 应使用 P-<hash8> 匿名编码");
    const scoresText = readFileSync(exported.files[1], "utf8");
    assert.ok(/R-[0-9a-f]{8}/u.test(scoresText), "评分 CSV 应使用 R-<hash8> 匿名编码");
    assert.ok(exported.kpi.firstAnswerPass && typeof exported.kpi.firstAnswerPass.rate === "number", "KPI 汇总应包含五项指标");
    console.log("[training-export-pilot] 自检通过：导出 4 类文件、PII 零残留、匿名编码与 KPI 汇总正常。");
    console.log(`[training-export-pilot] 摘要：${JSON.stringify({ rows: exported.rows, files: exported.files.map((f) => f.split(/[\\/]/).pop()) })}`);
    rmSync(outDir, { recursive: true, force: true });
    console.log(`[training-export-pilot] 临时输出已清理：${outDir}`);
    closeDb();
    process.exit(0);
  } catch (error) {
    console.error("[training-export-pilot] 自检失败：", error);
    try { rmSync(outDir, { recursive: true, force: true }); } catch { /* 忽略清理失败 */ }
    closeDb();
    process.exit(1);
  }
} else {
  // ============ 正式导出 ============
  const outDir = resolve(outArg);
  exportSession(sessionArg, outDir)
    .then((exported) => {
      if (exported.piiFindings.length > 0) {
        console.error("[training-export-pilot] PII 防御性扫描发现问题（导出文件已生成，请勿外发）：");
        for (const finding of exported.piiFindings) console.error(`  - ${finding}`);
        closeDb();
        process.exit(1);
      }
      console.log("[training-export-pilot] 导出完成（已脱敏）：");
      for (const file of exported.files) console.log(`  ${file}`);
      console.log(`[training-export-pilot] 行数：${JSON.stringify(exported.rows)}`);
      console.log(`[training-export-pilot] KPI 摘要：${JSON.stringify(exported.kpi)}`);
      closeDb();
      process.exit(0);
    })
    .catch((error) => {
      console.error("[training-export-pilot] 导出失败：", error);
      closeDb();
      process.exit(1);
    });
}

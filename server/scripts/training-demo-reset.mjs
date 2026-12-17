/**
 * @fileoverview 实训考核域一键演示重置脚本（T-409）。
 * @description 在**独立演示库**上一键恢复到"可立即演示"的干净状态（目标 30 秒内完成）：
 * ① 清空并重建全部 `training_*` 表与参考种子（导览域表零触碰）；
 * ② 导入并校验、发布正式题库 `simulation/question_bank/lingshan_consult_bank.v1.0.0.json`
 *    （24 卡 / 46 证据）；
 * ③ 幂等确保演示账号可用：教员 `demo-ins`、主评 `demo-rater-a`、副评 `demo-rater-b`、
 *    演示学员 `demo-trainee`；
 * ④ 预置一份 SC-05 冲突题卡样例答卷（双侧陈述 + 登记待核 → 交卷封存 → 自动机评 →
 *    双盲双评 → 终评签发达标），供复核三栏与 KPI 看板演示直接使用；
 * ⑤ 输出重置耗时与初始化摘要。重复运行幂等：两次运行均退出码 0 且终态一致。
 *
 * 防误删硬保护（T-409）：
 * - 未显式设置 `SQLITE_PATH` → 拒绝执行并给出安全用法提示；
 * - `SQLITE_PATH=":memory:"` → 拒绝（无持久化演示价值）；
 * - 解析后指向正式库 `server/data/scenic.sqlite` → **无条件拒绝**（演示库绝不指向正式库）；
 * - 指向仓库 `server/data/` 目录下的其他文件 → 须显式追加 `--yes` 确认；
 * - 仅接受新文件或本脚本已标记的演示库。
 *
 * 用法（在 `server/` 下执行）：
 *   SQLITE_PATH="$TEMP/demo-t409.sqlite" npm run training:demo:reset
 *   SQLITE_PATH=./data/demo.sqlite npm run training:demo:reset -- --yes
 */
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const serverRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const formalDbPath = resolve(serverRoot, "data", "scenic.sqlite");
const rawPath = process.env.SQLITE_PATH || "";
const confirmed = process.argv.includes("--yes");

const USAGE =
  "安全用法（二选一）：\n" +
  "  PowerShell: $env:SQLITE_PATH = Join-Path ([IO.Path]::GetTempPath()) 'demo-training.sqlite'; npm run training:demo:reset\n" +
  "  Bash:       SQLITE_PATH=\"$TEMP/demo-training.sqlite\" npm run training:demo:reset\n" +
  "  演示库必须是不含正式业务数据的独立文件库。";

if (!rawPath || !rawPath.trim()) {
  console.error("[training-demo-reset] 未设置 SQLITE_PATH，拒绝执行（防误删保护）。\n" + USAGE);
  process.exit(1);
}
if (rawPath === ":memory:") {
  console.error('[training-demo-reset] SQLITE_PATH=":memory:" 为内存库，不具备演示持久化价值，已拒绝。');
  process.exit(1);
}
const sqlitePath = resolve(rawPath);
const canonical = (path) => {
  const full = existsSync(path) ? realpathSync.native(path) : resolve(path);
  return process.platform === "win32" ? full.toLowerCase() : full;
};
if (canonical(sqlitePath) === canonical(formalDbPath)) {
  console.error(
    "[training-demo-reset] 目标路径解析为正式库 server/data/scenic.sqlite，无条件拒绝执行。\n" + USAGE
  );
  process.exit(1);
}
const serverDataDir = resolve(serverRoot, "data") + sep;
if (canonical(sqlitePath).startsWith(canonical(serverDataDir) + sep) && !confirmed) {
  console.error(
    `[training-demo-reset] 目标路径位于仓库数据目录（${sqlitePath}），如确认非正式库请追加 --yes 重新执行。`
  );
  process.exit(1);
}

// 只允许复用由本脚本初始化的独立演示库。检查在业务迁移和任何写入之前完成。
const fresh = !existsSync(sqlitePath);
if (!fresh) {
  const Database = createRequire(import.meta.url)("better-sqlite3");
  const source = new Database(sqlitePath, { readonly: true, fileMustExist: true });
  try {
    const marker = source.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='demo_reset_owner'").get();
    if (statSync(sqlitePath).nlink !== 1 || !marker ||
        !source.prepare("SELECT 1 FROM demo_reset_owner WHERE owner = 'training-demo-v1'").get()) {
      throw new Error("该文件不是脚本创建的独立演示库，拒绝重置。请指定新文件。");
    }
  } finally {
    source.close();
  }
}
const startedAt = Date.now();
process.env.TRAINING_EVENT_LOG_DIR = process.env.TRAINING_EVENT_LOG_DIR || "off";

const { getDb, closeDb } = await import("../src/db/database.mjs");
const {
  TRAINING_DDL,
  seedTrainingReferenceData
} = await import("../src/domains/training/schema.mjs");
const { importBankJson, validateBankVersion, publishBankVersion } = await import(
  "../src/domains/training/services/bankService.mjs"
);
const { createSession } = await import("../src/domains/training/services/sessionService.mjs");
const {
  openSheet,
  markQuestionEnd,
  submitFirstAnswer,
  markFollowupEnd,
  submitDraftConfirm,
  registerPending,
  submitFinalReply,
  submitSheet
} = await import("../src/domains/training/services/sheetActionService.mjs");
const { scoreSheet } = await import("../src/domains/training/services/scoring/scoreService.mjs");
const { submitRaterScore, finalizeSheetScore } = await import("../src/domains/training/services/reviewService.mjs");

const db = getDb(); // 打开（或创建）演示库并完成常规迁移

// ---- ① 清空并重建 training_* 表（外键逆序 DROP → DDL → 种子） ----
const dropOrder = [
  "training_card_evidence",
  "training_scores",
  "training_events",
  "training_turns",
  "training_recordings",
  "training_pending_items",
  "training_transfers",
  "training_retrain_tasks",
  "training_cohort_members",
  "training_sheets",
  "training_sessions",
  "training_cards",
  "training_banks",
  "training_scoring_profiles",
  "training_scenario_types",
  "training_error_types",
  "training_material_sources",
  "training_cohorts",
  "training_schema_meta"
];
db.exec("BEGIN");
try {
  if (fresh) db.exec("CREATE TABLE demo_reset_owner(owner TEXT PRIMARY KEY); INSERT INTO demo_reset_owner VALUES ('training-demo-v1')");
  for (const table of dropOrder) db.exec(`DROP TABLE IF EXISTS ${table}`);
  db.exec(TRAINING_DDL);
  db.exec("COMMIT");
} catch (error) {
  db.exec("ROLLBACK");
  console.error("[training-demo-reset] training_* 重建失败，已回滚：", error.message);
  closeDb();
  process.exit(1);
}
seedTrainingReferenceData(db);

// ---- ② 导入并校验、发布两分钟默认题库 v1.1.0，并保留只读旧版 v1.0.0 供历史兼容对照 ----
const bankV100Json = JSON.parse(
  readFileSync(resolve(serverRoot, "..", "simulation", "question_bank", "lingshan_consult_bank.v1.0.0.json"), "utf8")
);
const bankV100Imported = importBankJson({ bank: bankV100Json, actor: { uid: "demo-reset", role: "admin" } });
const bankV100RowId = bankV100Imported.bankRowId ?? bankV100Imported.rowId;
const validatedV100 = validateBankVersion(bankV100RowId, { uid: "demo-reset", role: "admin" });
if (validatedV100.evidence.invalid.length > 0) {
  console.error("[training-demo-reset] v1.0.0 旧版题库证据校验失败：", validatedV100.evidence.invalid.slice(0, 3));
  closeDb();
  process.exit(1);
}
const publishedV100 = publishBankVersion(bankV100RowId, { uid: "demo-reset", role: "admin" });

const bankJson = JSON.parse(
  readFileSync(resolve(serverRoot, "..", "simulation", "question_bank", "lingshan_consult_bank.v1.1.0.json"), "utf8")
);
const importedBank = importBankJson({ bank: bankJson, actor: { uid: "demo-reset", role: "admin" } });
const bankRowId = importedBank.bankRowId ?? importedBank.rowId;
const validated = validateBankVersion(bankRowId, { uid: "demo-reset", role: "admin" });
if (validated.evidence.invalid.length > 0) {
  console.error("[training-demo-reset] v1.1.0 题库证据校验失败：", validated.evidence.invalid.slice(0, 3));
  closeDb();
  process.exit(1);
}
const published = publishBankVersion(bankRowId, { uid: "demo-reset", role: "admin" });
if (published.status !== "published") {
  console.error(`[training-demo-reset] 题库发布失败：${published.status}`);
  closeDb();
  process.exit(1);
}

// ---- ③ 幂等确保演示账号（用户名唯一键，存在即沿用并刷新口令/角色） ----
const { hashPassword } = await import("../src/db/password.mjs");
const demoAccounts = [
  { id: "demo-operator", username: "demo-operator", displayName: "演示运营", role: "operator", password: "Demo@Ops2026" },
  { id: "demo-visitor", username: "demo-visitor", displayName: "演示游客", role: "visitor", password: "Demo@Visit2026" },
  { id: "demo-ins", username: "demo-ins", displayName: "演示教员", role: "instructor", password: "Demo@Teach2026" },
  { id: "demo-rater-a", username: "demo-rater-a", displayName: "演示主评", role: "instructor", password: "Demo@Rate2026" },
  { id: "demo-rater-b", username: "demo-rater-b", displayName: "演示副评", role: "instructor", password: "Demo@Rate2026" },
  { id: "demo-trainee", username: "demo-trainee", displayName: "演示学员", role: "trainee", password: "Demo@Learn2026" }
];
const insertAccount = db.prepare(
  `INSERT OR IGNORE INTO admin_users (id, username, password_hash, display_name, role, status, created_at)
   VALUES (@id, @username, @passwordHash, @displayName, @role, 'active', @createdAt)`
);
db.transaction(() => {
  for (const account of demoAccounts) {
    insertAccount.run({
      id: account.id,
      username: account.username,
      passwordHash: hashPassword(account.password),
      displayName: account.displayName,
      role: account.role,
      createdAt: new Date().toISOString()
    });
  }
})();
for (const account of demoAccounts) {
  db.prepare("UPDATE admin_users SET password_hash = ?, display_name = ?, role = ?, status = 'active' WHERE username = ?")
    .run(hashPassword(account.password), account.displayName, account.role, account.username);
}

// ---- ④ 预置 SC-05 冲突样例答卷（建场 → 演练 → 封存 → 机评 → 双盲双评 → 签发达标） ----
const sc05 = db.prepare("SELECT id FROM training_cards WHERE bank_row_id = ? AND card_code = 'SC-05'").get(bankRowId);
if (!sc05) {
  console.error("[training-demo-reset] 题库中未找到 SC-05 题卡。");
  closeDb();
  process.exit(1);
}
const session = createSession({
  title: "演示场 · SC-05 冲突题卡（预置样例）",
  mode: "graduation",
  purpose: "post",
  groupLabel: "treatment",
  bankRowId,
  paper: "B",
  traineeIds: ["demo-trainee"],
  cardIds: [sc05.id],
  actor: { uid: "demo-ins", role: "instructor" }
});
const sheetId = db
  .prepare("SELECT id FROM training_sheets WHERE session_id = ? ORDER BY slot ASC LIMIT 1")
  .get(session.sessionId).id;
const traineePayload = { uid: "demo-trainee", role: "trainee" };
openSheet(sheetId, traineePayload, {});
markQuestionEnd(sheetId, traineePayload, {});
const first = submitFirstAnswer(sheetId, traineePayload, {
  text: "梵宫圣坛容纳人数两份资料写的不一样：一份资料写圣坛可容纳千人，另一份资料写可容纳2000人同时观演，具体以现场广播为准。",
  modality: "text"
});
if (first.state === "FOLLOWUP") markFollowupEnd(sheetId, traineePayload, {});
registerPending(sheetId, traineePayload, {
  item: "梵宫圣坛容纳人数口径（千人/2000人）",
  reasonCode: "source_conflict",
  slaHours: 24
});
// 查证动作（检索 + 选证，事件幂等入桶），使样例答卷 V1/V2 达标、机评满分。
const { ingestEvents } = await import("../src/domains/training/services/eventService.mjs");
const evidence = db.prepare(
  "SELECT chunk_id, material_code FROM training_card_evidence WHERE card_id = ? AND is_valid = 1 ORDER BY id LIMIT 1"
).get(sc05.id);
if (!evidence) throw new Error("SC-05 缺少已验证证据，无法生成演示样卷。");
await ingestEvents(sheetId, traineePayload, [
  { eventId: `demo-mat-${sheetId}`, type: "MAT_OPEN", actor: "trainee", modality: "none", target: "A" },
  { eventId: `demo-search-${sheetId}`, type: "SEARCH", actor: "trainee", modality: "none", target: "圣坛 容纳人数" },
  { eventId: `demo-evid-${sheetId}`, type: "EVID_SELECT", actor: "trainee", modality: "none", target: evidence.chunk_id, payload: { materialCode: evidence.material_code } }
]);
submitDraftConfirm(sheetId, traineePayload, {
  text: "两份资料对圣坛容纳人数的记载不一致，一份写可容纳千人，另一份写可容纳2000人同时观演，我先按此口径为您登记核实。"
});
submitFinalReply(sheetId, traineePayload, {
  text: "两份资料对圣坛容纳人数记载不一致，已为您登记核实，一天之内给您确切口径。请问还有其他可以帮您的吗？"
});
submitSheet(sheetId, traineePayload, {});
// 脚本进程未启动 HTTP 服务（无自动机评事件监听器），显式触发与教员手评同源的评分。
await scoreSheet(sheetId, {});
const machineScore = db
  .prepare("SELECT id, items_json, total, sheet_pass FROM training_scores WHERE sheet_id = ? AND layer = 'machine'")
  .get(sheetId);
if (!machineScore) {
  console.error("[training-demo-reset] 样例答卷机评缺失。");
  closeDb();
  process.exit(1);
}
const machineItems = JSON.parse(machineScore.items_json || "{}");
const raterItems = Object.fromEntries(
  ["F1", "F2", "C1", "C2", "V1", "V2", "B1", "B2", "G1", "G2"].map((key) => [
    key,
    { pass: machineItems[key]?.pass === true }
  ])
);
submitRaterScore(sheetId, { uid: "demo-rater-a", role: "instructor" }, {
  role: "a", items: raterItems, reviewTimeMs: 48000, overrideReason: "演示样例：与机评一致"
});
submitRaterScore(sheetId, { uid: "demo-rater-b", role: "instructor" }, {
  role: "b", items: raterItems, reviewTimeMs: 56000, overrideReason: "演示样例：与机评一致"
});
const final = finalizeSheetScore(sheetId, { uid: "demo-ins", role: "instructor" }, {
  items: raterItems, criticalCodes: [], reviewOutcome: "manual_full"
});

// 已签发的样卷只供回放，另备一份未开始的现场答卷。
const live = createSession({
  title: "现场演练 · SC-05 冲突题卡",
  mode: "graduation", purpose: "post", groupLabel: "treatment",
  bankRowId, paper: "B", traineeIds: ["demo-trainee"], cardIds: [sc05.id],
  actor: { uid: "demo-ins", role: "instructor" }
});
// ---- ⑤ 摘要输出 ----
const elapsedMs = Date.now() - startedAt;
const summary = {
  sqlitePath,
  bank: { rowId: bankRowId, version: published.version ?? bankJson.version, status: published.status },
  legacyBank: { rowId: bankV100RowId, version: publishedV100.version ?? bankV100Json.version, status: publishedV100.status },
  cards: db.prepare("SELECT COUNT(*) AS n FROM training_cards").get().n,
  evidence: db.prepare("SELECT COUNT(*) AS n FROM training_card_evidence").get().n,
  accounts: demoAccounts.map((account) => `${account.username}(${account.role})`),
  demoSessionId: session.sessionId,
  demoSheetId: sheetId,
  liveSessionId: live.sessionId,
  liveSheetId: db.prepare("SELECT id FROM training_sheets WHERE session_id = ?").get(live.sessionId).id,
  machineTotal: machineScore.total,
  finalTotal: final.total,
  finalSheetPass: final.sheetPass,
  sealValid: null
};
// 封存校验（与 T-206 / eventSeal.mjs 同一规范化格式）。
const { verifySealHash } = await import("../src/domains/training/services/sheetStateMachine.mjs");
{
  const sheet = db.prepare("SELECT seal_hash FROM training_sheets WHERE id = ?").get(sheetId);
  const rows = db
    .prepare("SELECT seq, event_uid, type, actor, modality, target, payload_json, client_t_ms, server_ts FROM training_events WHERE sheet_id = ? ORDER BY seq ASC")
    .all(sheetId);
  summary.sealValid = verifySealHash({ seal_hash: sheet.seal_hash }, rows);
}

console.log("[training-demo-reset] 演示库重置完成：");
console.log(JSON.stringify(summary, null, 1));
console.log(`[training-demo-reset] 总耗时 ${elapsedMs} ms（目标 < 30000 ms）`);
if (elapsedMs >= 30000) {
  console.error("[training-demo-reset] 重置耗时超过 30 秒目标。");
  closeDb();
  process.exit(1);
}
if (!summary.sealValid || summary.finalTotal !== 10 || summary.finalSheetPass !== true) {
  console.error("[training-demo-reset] 预置样例终态不符合演示要求（sealValid/total/sheetPass）。");
  closeDb();
  process.exit(1);
}
closeDb();
process.exit(0);

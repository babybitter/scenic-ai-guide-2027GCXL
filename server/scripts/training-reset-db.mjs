/**
 * @fileoverview 实训域数据表调试重建脚本。
 * @description 仅删除并重建 `training_*` 表（外键逆序 DROP 后重跑 TRAINING_DDL 与参考种子），
 * 不触碰导览域任何表与数据。
 *
 * 安全约束：
 * - 必须显式设置 `SQLITE_PATH` 且指向文件数据库（`:memory:` 无持久化意义，直接拒绝）；
 * - 必须显式传 `--yes` 确认，防止误清正式库。
 *
 * 用法：
 *   SQLITE_PATH=./data/scenic.sqlite npm run training:db:reset          # 会拒绝（缺少 --yes）
 *   SQLITE_PATH=./data/scenic.sqlite npm run training:db:reset -- --yes # 确认后执行
 */
import { resolve } from "node:path";
import { getDb } from "../src/db/database.mjs";
import {
  TRAINING_DDL,
  TRAINING_SCHEMA_VERSION,
  seedTrainingReferenceData
} from "../src/domains/training/schema.mjs";

const rawPath = process.env.SQLITE_PATH || "";
const confirmed = process.argv.includes("--yes");

if (!rawPath) {
  console.error("[training-reset] 必须通过 SQLITE_PATH 显式指定目标数据库文件。");
  process.exit(1);
}
if (rawPath === ":memory:") {
  console.error("[training-reset] SQLITE_PATH=\":memory:\" 为内存库，无需重建，已拒绝执行。");
  process.exit(1);
}
if (!confirmed) {
  console.error(
    "[training-reset] 该操作会删除并重建全部 training_* 表（导览表不受影响）。" +
      "确认无误请追加 --yes 重新执行。"
  );
  process.exit(1);
}

const sqlitePath = resolve(rawPath);
const db = getDb(); // 先按 SQLITE_PATH 打开并完成常规迁移，再重建实训域表

const trainingTables = db
  .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'training_%' ORDER BY name")
  .all()
  .map((row) => row.name);

// 外键逆序删除：先子表后父表，避免 ON DELETE RESTRICT 拦截。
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

console.log(`[training-reset] 目标库：${sqlitePath}`);
console.log(`[training-reset] 待删除的 training_* 表：${trainingTables.join(", ") || "(无)"}`);

db.exec("BEGIN");
try {
  for (const table of dropOrder) {
    db.exec(`DROP TABLE IF EXISTS ${table}`);
  }
  db.exec(TRAINING_DDL);
  db.exec("COMMIT");
} catch (error) {
  db.exec("ROLLBACK");
  console.error("[training-reset] 重建失败，已回滚：", error.message);
  db.close();
  process.exit(1);
}

seedTrainingReferenceData(db);

const summary = {
  tables: db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name LIKE 'training_%'").get().n,
  scenarioTypes: db.prepare("SELECT COUNT(*) AS n FROM training_scenario_types").get().n,
  errorTypes: db.prepare("SELECT COUNT(*) AS n FROM training_error_types").get().n,
  defaultProfiles: db.prepare("SELECT COUNT(*) AS n FROM training_scoring_profiles WHERE id='default'").get().n,
  schemaMeta: db.prepare("SELECT COUNT(*) AS n FROM training_schema_meta").get().n
};
console.log(`[training-reset] 重建完成（DDL 版本 ${TRAINING_SCHEMA_VERSION}）：`, summary);
db.close();

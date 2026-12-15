/**
 * @fileoverview 模拟数据集导入命令行入口。
 * @description 把 `simulation/out/<档位>/` 的题库扁平表与样例数据导入实训域表，
 * 用作前端开发与接口联调的初始数据；不得在界面或文档中把导入数值表述为真实成效。
 *
 * 用法（在 `server/` 下执行）：
 *   SQLITE_PATH=/tmp/sim-t104.sqlite node scripts/training-import-sim.mjs --dataset ../simulation/out/topic
 *   node scripts/training-import-sim.mjs --dataset ../simulation/out/topic --participants 20   # 快速试跑
 *
 * 说明：
 * - 目标数据库由 `SQLITE_PATH` 决定（不设置时使用 `server/data/scenic.sqlite`）；
 *   首次导入前建议先执行 `npm run db:init` 完成建库。
 * - 重复执行安全：账号/题库/答卷/事件/评分按唯一键幂等，场次/待核/转交按业务键去重。
 * - 不修改 `simulation/` 目录下的任何文件。
 */
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { importSimDataset } from "../src/domains/training/services/simImportService.mjs";

function readArgValue(name) {
  const index = process.argv.indexOf(name);
  if (index === -1 || index + 1 >= process.argv.length) return null;
  return process.argv[index + 1];
}

const datasetArg = readArgValue("--dataset") || "../simulation/out/topic";
const participantsArg = readArgValue("--participants");
const sqliteArg = readArgValue("--sqlite");
const datasetDir = resolve(datasetArg);

if (!existsSync(resolve(datasetDir, "answer_sheets.csv"))) {
  console.error(`[training-import-sim] 数据集目录无效（未找到 answer_sheets.csv）：${datasetDir}`);
  process.exit(1);
}

const startedAt = Date.now();
const { summary, warnings } = await importSimDataset({
  datasetDir,
  sqlitePath: sqliteArg || process.env.SQLITE_PATH,
  limitParticipants: participantsArg ? Number(participantsArg) : undefined
});

console.log(`[training-import-sim] 数据集：${datasetDir}`);
console.log(`[training-import-sim] 耗时：${((Date.now() - startedAt) / 1000).toFixed(1)}s`);
console.log("[training-import-sim] 行数摘要（db 实际行数 ← 源文件行数）：");
for (const [key, value] of Object.entries(summary)) {
  console.log(`  ${key.padEnd(34)} ${value}`);
}
if (warnings.length) {
  console.log("[training-import-sim] 警告：");
  for (const warning of warnings) console.log(`  - ${warning}`);
}

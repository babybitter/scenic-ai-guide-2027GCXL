/**
 * @fileoverview 生成并发布可复现的两分钟默认题库 v1.1.0（T-506）。
 * @description
 * - 严格只读原始题库 `simulation/question_bank/lingshan_consult_bank.v1.0.0.json`；
 * - 仅将原采用 15 秒默认时限的 18 张普通题卡调整为 120 秒，并同步顶层 `defaults.first_answer_limit_s = 120`；
 * - 保留原具有独立业务要求的 5 张路线题（RC-01/02/03/05/06，30 秒）与 1 张紧急安全题（IG-05，10 秒 / 总 90 秒），
 *   并为每张特殊题补充 `time_limit_reason` 说明；
 * - 各题总时限保持原值；输出预览差异并生成 `simulation/question_bank/lingshan_consult_bank.v1.1.0.json`。
 *
 * 用法（在仓库根目录或 server/ 目录执行）：
 *   node server/scripts/generate-bank-v1.1.mjs
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_FIRST_ANSWER_LIMIT_S,
  SPECIAL_TIME_LIMIT_EXPLANATIONS,
  validateAndNormalizeTimeLimits
} from "../src/domains/training/services/timeLimits.mjs";

const serverRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const sourcePath = resolve(serverRoot, "..", "simulation", "question_bank", "lingshan_consult_bank.v1.0.0.json");
const targetPath = resolve(serverRoot, "..", "simulation", "question_bank", "lingshan_consult_bank.v1.1.0.json");

const source = JSON.parse(readFileSync(sourcePath, "utf8"));
const next = structuredClone(source);

next.version = "1.1.0";
next.status = "published";
next.created_at = "2026-12-18";
next.defaults = {
  ...(next.defaults || {}),
  first_answer_limit_s: DEFAULT_FIRST_ANSWER_LIMIT_S,
  total_limit_s: 240
};

let upgradedTo120 = 0;
let kept30 = 0;
let kept10 = 0;
let keptOther = 0;
const changes = [];

for (const card of next.cards || []) {
  const prevFirst = Number(card.time_limits?.first_answer_s);
  const prevTotal = Number(card.time_limits?.total_s);
  const special = SPECIAL_TIME_LIMIT_EXPLANATIONS[card.id];

  if (prevFirst === 15) {
    card.time_limits = { first_answer_s: DEFAULT_FIRST_ANSWER_LIMIT_S, total_s: prevTotal };
    upgradedTo120 += 1;
    changes.push({ id: card.id, title: card.title, beforeS: prevFirst, afterS: DEFAULT_FIRST_ANSWER_LIMIT_S, totalS: prevTotal, reason: "普通题默认首答时限由 15 秒升级为 120 秒" });
  } else if (special && prevFirst === special.firstAnswerS) {
    card.time_limit_reason = special.reason;
    card.time_limits = { first_answer_s: prevFirst, total_s: prevTotal, time_limit_reason: special.reason };
    if (prevFirst === 30) kept30 += 1;
    else if (prevFirst === 10) kept10 += 1;
    else keptOther += 1;
    changes.push({ id: card.id, title: card.title, beforeS: prevFirst, afterS: prevFirst, totalS: prevTotal, reason: special.reason });
  } else {
    keptOther += 1;
    changes.push({ id: card.id, title: card.title, beforeS: prevFirst, afterS: prevFirst, totalS: prevTotal, reason: "保留原独立时限" });
  }

  const check = validateAndNormalizeTimeLimits(card.time_limits, { allowDefault: false, prefix: `${card.id}: ` });
  if (check.errors.length > 0) {
    throw new Error(`v1.1.0 题卡时限校验失败：${check.errors.join("；")}`);
  }
}

writeFileSync(targetPath, `${JSON.stringify(next, null, 2)}\n`, "utf8");

console.log(`[generate-bank-v1.1] 已生成 ${targetPath}`);
console.log(
  JSON.stringify(
    {
      sourceVersion: source.version,
      targetVersion: next.version,
      totalCards: next.cards.length,
      upgradedTo120,
      kept30,
      kept10,
      keptOther,
      sampleChanges: changes.filter((c) => c.beforeS !== c.afterS || c.beforeS !== 120)
    },
    null,
    2
  )
);

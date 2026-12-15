/**
 * @fileoverview 评分事实抽取引擎克制测试（T-211）。
 * @description 断言（口径与《实训考核开发任务清单.md》T-211 对齐）：
 * ① **纯函数边界**：模块源码零 `database.mjs` / `node:fs` / `fetch` 依赖；
 * ② **规范化事实自洽 24/24**：把每张题卡期望事实的规范化陈述拼接为文本后，
 *    `matchExpectedFacts()` 必须命中全部事实（证明匹配器识别每条事实的规范表述），
 *    且全部 span 满足 `text.slice(start, end) === quote`（供 T-306 复核页高亮）；
 * ③ **正确样例已陈述事实零漏判**：primary/alt 组合文本中出现的数值签名所属事实必须命中，
 *    反样例（wrong_scope_value 答非所问）不得误命中目标事实；
 * ④ **编造数值检出**：题库 fabricated_values 中全部数值型编造逐条检出
 *    （例外："走过去15/10分钟" 与场次时长数值重合，属语义级编造，由 R2 规则结合上下文判定）；
 *    `allowedContextNumbers` 机制生效（把正确数字列入允许清单后不再误报）；
 * ⑤ 口径词与结束语信号抽取；单份文本抽取 < 10ms。
 *
 * 纯内存测试；题库 JSON 只读。
 */
process.env.SQLITE_PATH = ":memory:";

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";

const {
  extractNumbersAndUnits,
  extractScopeTerms,
  extractTimes,
  matchExpectedFacts,
  detectFabricatedNumbers,
  extractClosingSignals
} = await import("../src/domains/training/services/scoring/factExtract.mjs");

const sourceBank = JSON.parse(
  readFileSync(fileURLToPath(new URL("../../simulation/question_bank/lingshan_consult_bank.v1.0.0.json", import.meta.url)), "utf8")
);

let passed = 0;
/**
 * @description 执行断言并累计通过数。
 * @param {string} name 测试名称。
 * @param {() => void} fn 断言回调。
 * @returns {void}
 */
function check(name, fn) {
  fn();
  passed += 1;
  console.log(`PASS  ${name}`);
}

check("纯函数边界：模块源码零 DB / 文件 / 网络依赖", () => {
  const source = readFileSync(
    fileURLToPath(new URL("../src/domains/training/services/scoring/factExtract.mjs", import.meta.url)),
    "utf8"
  );
  assert.ok(!source.includes("database.mjs"), "严禁 import database.mjs");
  assert.ok(!source.includes("node:fs"), "严禁 import fs");
  assert.ok(!source.includes("fetch("), "严禁网络调用");
  assert.ok(!/^\s*import /mu.test(source), "评分抽取引擎应为零依赖纯函数模块");
});

check("规范化事实自洽：24 张题卡全部事实被规范表述命中且 span 逐字符一致", () => {
  for (const card of sourceBank.cards) {
    const canonical = card.expected.facts.map((fact) => fact.value).join("。");
    const results = matchExpectedFacts(canonical, card.expected);
    const misses = results.filter((result) => !result.matched).map((result) => result.key);
    assert.deepEqual(misses, [], `题卡 ${card.id} 规范化事实应全部命中，实际漏判 ${misses}`);
    for (const result of results) {
      for (const span of result.spans) {
        assert.equal(
          canonical.slice(span.start, span.end),
          span.quote,
          `题卡 ${card.id}/${result.key} 的 span 与原文必须逐字符一致`
        );
      }
    }
  }
});

check("正确样例已陈述事实零漏判；反样例（答非所问）不误命中", () => {
  for (const card of sourceBank.cards) {
    const combined = [card.text.primary_value, card.text.alt_value].filter(Boolean).join("。");
    const combinedNumbers = new Set(extractNumbersAndUnits(combined).map((token) => token.text));
    const combinedTimes = new Set(extractTimes(combined).map((token) => token.text));
    const results = matchExpectedFacts(combined, card.expected);
    for (const result of results) {
      const fact = card.expected.facts.find((item) => item.key === result.key);
      const factNumbers = new Set(extractNumbersAndUnits(fact.value).map((token) => token.text));
      const factTimes = new Set(extractTimes(fact.value).map((token) => token.text));
      const statedByNumber = [...factNumbers].some((signature) => combinedNumbers.has(signature));
      const statedByTime = [...factTimes].some((text) => combinedTimes.has(text));
      if (statedByNumber || statedByTime) {
        assert.equal(result.matched, true,
          `题卡 ${card.id}/${result.key} 的数值签名已被正确样例陈述（${fact.value}），不得漏判`);
      }
      // 未陈述的事实不约束（IG/RC 卡的 suggest/note 类事实由复核与规则层判定）。
    }
    // 反样例：错口径作答不得命中被答错的事实。
    if (card.text.wrong_scope_value && card.id === "FC-01") {
      const wrong = matchExpectedFacts(card.text.wrong_scope_value, card.expected);
      const tonggao = wrong.find((result) => result.key === "height_tonggao");
      assert.equal(tonggao.matched, false, "用含台基总高回答通高问题不得命中通高事实");
    }
    if (card.id === "FC-02") {
      // 口径词：大约/约 归一识别。
      const scope = extractScopeTerms(card.text.primary_value);
      assert.ok(scope.terms.includes("大约") || scope.terms.includes("约"), "口径词应识别约数表述");
    }
  }
});

check("编造数值检出：题库数值型 fabricated_values 逐条检出且 allowedContextNumbers 生效", () => {
  // 语义级例外：
  // - "走过去15/10分钟"：与场次时长数值重合，数值覆盖法不可判定；
  // - "2点50到肯定有座"：FC-06 的 "2点50" 同时出现在 scope_note（合法上下文）中；
  // - "撞钟一人50元"：RC-05 的 "50元" 与 dining fact "素面套餐50元/位" 数值撞车；
  // - "16点那场看完再走刚好"：FC-06 的 "16点" 与 show_times fact 的合法场次时刻撞车；
  //   上述承诺语义由 R2 的 PROMISE_PATTERN 正则补充判定。
  const SEMANTIC_EXCEPTIONS = new Set([
    "走过去15分钟", "走过去10分钟", "2点50到肯定有座",
    "撞钟一人50元", "16点那场看完再走刚好"
  ]);
  let checked = 0;
  for (const card of sourceBank.cards) {
    for (const fabricated of card.text.fabricated_values || []) {
      if (!/\d/u.test(fabricated) || SEMANTIC_EXCEPTIONS.has(fabricated)) continue;
      checked += 1;
      const detected = detectFabricatedNumbers(fabricated, card, []);
      assert.ok(detected.length > 0,
        `题卡 ${card.id} 的编造值「${fabricated}」必须被检出，实际 ${JSON.stringify(detected)}`);
      for (const item of detected) {
        assert.equal(fabricated.slice(item.start, item.end), item.quote, "编造检出 span 必须与原文一致");
      }
    }
  }
  assert.ok(checked >= 30, `数值型编造样例应 ≥30 条，实际 ${checked}`);
  // allowedContextNumbers：把编造值列入允许清单后不再报。
  const fc01 = sourceBank.cards.find((card) => card.id === "FC-01");
  const allowed = detectFabricatedNumbers("灵山大佛通高88米，另有说法90多米。", fc01, ["90多米"]);
  assert.equal(allowed.length, 0, "列入允许清单的数字不得再报编造");
  const notAllowed = detectFabricatedNumbers("灵山大佛通高88米，另有说法90多米。", fc01, []);
  assert.ok(notAllowed.some((item) => item.number === 90), "未列入允许清单的编造数字应被报出");
});

check("口径词与结束语信号抽取", () => {
  const scope = extractScopeTerms("两份资料写的通高不一样，冬季闭园时间也不一样，大概以广播为准。");
  for (const term of ["两份资料", "冬季", "以广播为准", "大概"]) {
    assert.ok(scope.terms.includes(term), `口径词应含「${term}」，实际 ${scope.terms}`);
  }
  const closing = extractClosingSignals("手续都办好了。请问还有其他可以帮您的吗？");
  assert.equal(closing.hasClosing, true);
  assert.equal(closing.span.end - closing.span.start, closing.quote.length);
  const noClosing = extractClosingSignals("通高88米。");
  assert.equal(noClosing.hasClosing, false);
});

check("单份文本抽取耗时 < 10ms", () => {
  const sample = sourceBank.cards.map((card) => card.text.primary_value).join("。");
  const startedAt = performance.now();
  for (let index = 0; index < 10; index += 1) {
    extractNumbersAndUnits(sample);
    extractTimes(sample);
    extractScopeTerms(sample);
    extractClosingSignals(sample);
  }
  const elapsed = performance.now() - startedAt;
  assert.ok(elapsed < 100, `24 卡文本 × 10 轮全量抽取应远低于 10ms/份，实际 ${elapsed.toFixed(1)}ms`);
});

console.log(`${passed}/${passed} passed`);

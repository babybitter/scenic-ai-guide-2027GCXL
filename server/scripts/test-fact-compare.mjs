/**
 * @fileoverview factCompare 事实冲突比对克制测试。
 * @description 用双来源真实片段断言 6 处已知冲突（总高、用铜量、铜壁板块数、照壁材质、
 * 圣坛容纳人数、撞钟规则）全部识别，且同值同口径、不同对象、不同口径词条不误报；
 * 同时验证原 4 类导览冲突（时间/票价/开放状态）行为兼容、compareMaterialFacts 全 10 类
 * 并排比较（含同侧多值）以及真实导览检索零误报（T-112 Fix-1 回归）。
 * 运行前必须显式 `SQLITE_PATH=":memory:"`（导览检索回归会触发知识库加载）。
 */
process.env.SQLITE_PATH = ":memory:";

import assert from "node:assert/strict";

const { detectFactConflicts, compareMaterialFacts, extractFactsFromResults } = await import("../src/services/factCompare.mjs");
const { detectConflictingFacts } = await import("../src/services/retrieval.mjs");

let passed = 0;
/**
 * @description 执行断言并累计通过数（支持异步断言回调）。
 * @param {string} name 测试名称。
 * @param {() => Promise<void>|void} fn 断言回调。
 * @returns {Promise<void>}
 * @throws {*} 断言回调失败时原样抛出异常。
 */
async function check(name, fn) {
  await fn();
  passed += 1;
  console.log(`PASS  ${name}`);
}

/**
 * @description 构造一个最小检索候选。
 * @param {string} id 候选编号。
 * @param {string} content 正文。
 * @param {string} [scenicSpotId] 景点 ID。
 * @returns {object} 检索候选。
 */
function result(id, content, scenicSpotId) {
  return {
    id,
    content,
    title: id,
    scenicSpotId: scenicSpotId || null,
    scenicArea: "灵山胜境",
    citation: { citationId: id, documentName: id.startsWith("A") ? "游览指南" : "景点结构化数据集" }
  };
}

await check("冲突1：九龙灌浴整组总高 27.5米 vs 27.2m", () => {
  const a = result("A-jiulong-height", "九龙灌浴整组景观总高27.5米，由莲花座与太子佛像组成。", "LS-006");
  const b = result("B-jiulong-height", "九龙灌浴整组总高27.2m，中央为太子佛像。", "LS-006");
  const conflicts = detectFactConflicts([a, b], [], { spotMatches: [] }, { includeExtended: true });
  const height = conflicts.find((item) => item.field.startsWith("height"));
  assert.ok(height, "应检出高度冲突");
  assert.ok(height.values.includes("27.5米") && height.values.includes("27.2m"), `取值应为 27.5米/27.2m，实际 ${height.values}`);
});

await check("冲突2：用铜量 260吨 vs 180吨，且不与太子佛重量混淆", () => {
  const a = result("A-copper", "九龙灌浴青铜重量260吨。", "LS-006");
  const b = result("B-copper", "九龙灌浴整体耗铜量达180吨；其中太子佛重12吨。", "LS-006");
  const conflicts = detectFactConflicts([a, b], [], { spotMatches: [] }, { includeExtended: true });
  const weight = conflicts.find((item) => item.field === "weight:用铜量");
  assert.ok(weight, "应检出用铜量冲突");
  assert.deepEqual(weight.values.sort(), ["180吨", "260吨"]);
  const prince = conflicts.find((item) => item.field.startsWith("weight:太子佛"));
  assert.equal(prince, undefined, "太子佛重量单值不得误报为冲突");
});

await check("冲突3：铜壁板块数 1560块 vs 2000块；用铜量 725吨 同值不误报", () => {
  const a = result("A-panels", "灵山大佛佛体由1560块铜壁板构成，用铜量725吨。", "LS-011");
  const b = result("B-panels", "大佛由2000块铸铜面板拼接而成，用铜量725吨。", "LS-011");
  const conflicts = detectFactConflicts([a, b], [], { spotMatches: [] }, { includeExtended: true });
  const count = conflicts.find((item) => item.field === "count:板块数");
  assert.ok(count, "应检出板块数冲突");
  assert.deepEqual(count.values.sort(), ["1560块", "2000块"]);
  assert.equal(conflicts.find((item) => item.field.startsWith("weight")), undefined, "725吨同值不得误报");
});

await check("冲突4：大照壁材质 花岗石 vs 青石；不同对象不混淆", () => {
  const a = result("A-wall", "灵山大照壁由深浮雕花岗石拼块贴面而成。", "LS-001");
  const b = result("B-wall", "大照壁采用优质青石雕刻而成；五智门使用汉白玉。", "LS-001");
  const conflicts = detectFactConflicts([a, b], [], { spotMatches: [] }, { includeExtended: true });
  const material = conflicts.find((item) => item.field.startsWith("material"));
  assert.ok(material, "应检出材质冲突");
  assert.ok(material.values.includes("花岗石") && material.values.includes("青石"), `取值应为 花岗石/青石，实际 ${material.values}`);
  assert.equal(
    conflicts.filter((item) => item.field.startsWith("material")).length,
    1,
    "五智门汉白玉属另一对象，不得并入照壁冲突"
  );
});

await check("冲突5：圣坛容纳人数 千人 vs 2000人（千人不得换算为 1000）", () => {
  const a = result("A-altar", "灵山梵宫圣坛可容纳千人。", "LS-013");
  const b = result("B-altar", "圣坛为曼陀罗形态，可容纳2000人同时观演；建筑面积7.2万平方米。", "LS-013");
  const conflicts = detectFactConflicts([a, b], [], { spotMatches: [] }, { includeExtended: true });
  const capacity = conflicts.find((item) => item.field.startsWith("capacity"));
  assert.ok(capacity, "应检出容纳人数冲突");
  assert.ok(capacity.values.includes("千人"), `"千人"应保留原文口径，实际 ${capacity.values}`);
  assert.ok(capacity.values.includes("2000人"));
  assert.equal(conflicts.find((item) => item.field.startsWith("height")), undefined, "面积 7.2万平方米不得误报为高度冲突");
});

await check("冲突6：撞钟规则 游客可参与 vs 定时钟声表演", () => {
  const a = result("A-bell", "祥符禅寺游客可参与撞钟活动。", "LS-010");
  const b = result("B-bell", "钟楼定时有钟声表演，具体时间以景区广播通知为准。", "LS-010");
  const conflicts = detectFactConflicts([a, b], [], { spotMatches: [] }, { includeExtended: true });
  const rule = conflicts.find((item) => item.field.startsWith("rule"));
  assert.ok(rule, "应检出撞钟规则冲突");
  assert.equal(rule.values.length, 2);
});

await check("同值同口径不误报：通高88米 双来源一致", () => {
  const a = result("A-buddha", "灵山大佛通高88米（佛体79米，莲花瓣9米）。", "LS-011");
  const b = result("B-buddha", "大佛通高88米，含台基总高101.5米。", "LS-011");
  const conflicts = detectFactConflicts([a, b], [], { spotMatches: [] }, { includeExtended: true });
  assert.equal(conflicts.filter((item) => item.field.startsWith("height")).length, 0,
    "通高88米一致不构成冲突；总高101.5米仅单来源单值也不构成冲突");
});

await check("不同口径不误报：通高88米 vs 含台基总高101.5米", () => {
  const a = result("A-scope", "灵山大佛通高88米。", "LS-011");
  const b = result("B-scope", "灵山大佛含台基总高101.5米。", "LS-011");
  const conflicts = detectFactConflicts([a, b], [], { spotMatches: [] }, { includeExtended: true });
  assert.equal(conflicts.filter((item) => item.field.startsWith("height")).length, 0,
    "通高与总高属不同作用域，不得误报冲突");
});

await check("原 4 类兼容：票价与开放状态冲突行为不变", () => {
  const a = result("A-ticket", "成人票210元\n老人免票", "LS-001");
  const b = result("B-ticket", "成人票230元\n老人半价票105元", "LS-001");
  const conflicts = detectConflictingFacts([a, b], [{ intent: "ticket" }], { spotMatches: [] });
  const price = conflicts.find((item) => item.field === "price" && item.values.some((value) => value.includes("210")));
  assert.ok(price, "票价冲突应保持原行为");
  assert.equal(detectConflictingFacts([a, b], [], { spotMatches: [] }).find((item) => item.field === "price"), undefined,
    "无 ticket 意图时不检出票价冲突（保持原意图门控）");
  const closed = result("C-status", "景区因天气原因临时闭园。", "LS-001");
  const status = detectConflictingFacts([closed, result("D-status", "景区正常开放。", "LS-001")], [], { spotMatches: [] });
  assert.ok(status.some((item) => item.field === "opening_status"), "开放状态冲突应保持原行为");
});

await check("compareMaterialFacts：输出并排比较明细与冲突标记", () => {
  const resultsA = [result("A-altar", "灵山梵宫圣坛可容纳千人。", "LS-013")];
  const resultsB = [result("B-altar", "圣坛可容纳2000人同时观演。", "LS-013")];
  const comparison = compareMaterialFacts(resultsA, resultsB);
  assert.ok(comparison.factsA.length >= 1 && comparison.factsB.length >= 1);
  const row = comparison.comparison.find((item) => item.field.startsWith("capacity"));
  assert.ok(row, "并排结果应包含容纳人数");
  assert.equal(row.conflict, true);
  assert.equal(row.valueA, "千人");
  assert.equal(row.valueB, "2000人");
  assert.ok(comparison.conflicts.length >= 1, "冲突汇总应非空");
});

await check("extractFactsFromResults：sourceLabel 与属性过滤生效", () => {
  const facts = extractFactsFromResults(
    [result("A-x", "大佛通高88米。", "LS-011")],
    { attributes: ["height"], sourceLabel: "来源甲" }
  );
  assert.equal(facts.length, 1);
  assert.equal(facts[0].attribute, "height");
  assert.equal(facts[0].normalizedValue, "88");
  assert.equal(facts[0].source, "来源甲");
});

// —— T-112 Fix-1 回归断言 ——

await check("T-112①：compareMaterialFacts 对原4类全部检出冲突且事实结构完整", () => {
  const resultsA = [
    result("A-cls", "成人票210元\n开放时间7:30-17:30。\n九龙灌浴演出场次10:00。\n景区临时闭园。", "LS-001")
  ];
  const resultsB = [
    result("B-cls", "成人票230元\n开放时间8:00-17:30。\n九龙灌浴演出场次11:30。\n景区正常开放。", "LS-001")
  ];
  const { comparison, conflicts, factsA } = compareMaterialFacts(resultsA, resultsB);
  for (const attribute of ["ticket", "open_time", "performance_time", "opening_status"]) {
    const row = comparison.find((item) => item.field.startsWith(attribute));
    assert.ok(row, `并排结果应包含 ${attribute}`);
    assert.equal(row.conflict, true, `${attribute} 两侧取值不同应判冲突，实际 ${JSON.stringify(row)}`);
    assert.ok(conflicts.some((item) => item.field.startsWith(attribute)), `冲突汇总应包含 ${attribute}`);
  }
  // 原 4 类事实结构统一后必须带全字段（否则 compareFacts key 坍缩为 undefined）。
  for (const fact of factsA) {
    for (const key of ["entity", "attribute", "refinement", "value", "unit", "normalizedValue", "citation", "source", "clause"]) {
      assert.ok(key in fact, `${fact.attribute} 事实缺少字段 ${key}`);
    }
  }
});

await check("T-112②：同侧多值 [88米,79米] vs [88米] 在 comparison 与 conflicts 中一致标冲突", () => {
  const resultsA = [result("A-multi", "莲花瓣高88米。莲花瓣另有79米的记载。", "LS-011")];
  const resultsB = [result("B-multi", "莲花瓣高88米。", "LS-011")];
  const { comparison, conflicts } = compareMaterialFacts(resultsA, resultsB);
  const row = comparison.find((item) => item.field === "height:莲花瓣高度");
  assert.ok(row, "应存在莲花瓣高度并排行");
  assert.equal(row.conflict, true, "一侧多出 79米 应判冲突");
  assert.ok(row.valuesA.includes("88米") && row.valuesA.includes("79米"), `valuesA 应聚合两个取值，实际 ${row.valuesA}`);
  assert.deepEqual(row.valuesB, ["88米"]);
  const conflict = conflicts.find((item) => item.field === "height:莲花瓣高度");
  assert.ok(conflict, "冲突汇总应包含莲花瓣高度");
  assert.deepEqual(conflict.values.sort(), ["79米", "88米"]);
  // 写法差异不得误报：88米 与 88m 归一化同值。
  const unit = compareMaterialFacts(
    [result("A-unit", "莲花瓣高88米。", "LS-011")],
    [result("B-unit", "莲花瓣高88m。", "LS-011")]
  );
  const unitRow = unit.comparison.find((item) => item.field === "height:莲花瓣高度");
  assert.equal(unitRow.conflict, false, "88米 与 88m 归一化后同值，不得误报");
  // 维度词排除：宽/直径/长/厚紧随的数值不得抽成高度。
  const excluded = compareMaterialFacts(
    [result("A-dim", "塔高88米，宽35米，直径10米。", "LS-011")],
    [result("B-dim", "塔高88米，长50米，厚3米。", "LS-011")]
  );
  const dimRow = excluded.comparison.find((item) => item.field === "height:高度");
  assert.equal(dimRow.conflict, false, "仅塔高88米参与比较，宽/直径/长/厚数值应被排除");
  assert.ok(excluded.factsA.every((fact) => fact.attribute !== "height" || fact.normalizedValue === "88"),
    "高度事实只能包含 88");
});

await check("T-112③：真实导览检索不误报扩充属性冲突", async () => {
  const { hybridSearchAsync } = await import("../src/services/retrieval.mjs");
  for (const query of ["灵山大佛有多高？", "灵山梵宫圣坛能坐多少人？"]) {
    const response = await hybridSearchAsync(query, { limit: 8 });
    const conflicts = response.conflicts || [];
    const leaked = conflicts.filter((item) => /^(height|capacity|weight|count|material|rule):/u.test(item.field));
    assert.equal(leaked.length, 0, `导览问答「${query}」不得误报扩充属性冲突，实际 ${JSON.stringify(leaked)}`);
  }
});

console.log(`${passed}/${passed} passed`);

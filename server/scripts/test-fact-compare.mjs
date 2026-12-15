/**
 * @fileoverview factCompare 事实冲突比对克制测试。
 * @description 用双来源真实片段断言 6 处已知冲突（总高、用铜量、铜壁板块数、照壁材质、
 * 圣坛容纳人数、撞钟规则）全部识别，且同值同口径、不同对象、不同口径词条不误报；
 * 同时验证原 4 类导览冲突（时间/票价/开放状态）行为兼容。
 */
import assert from "node:assert/strict";

const { detectFactConflicts, compareMaterialFacts, extractFactsFromResults } = await import("../src/services/factCompare.mjs");
const { detectConflictingFacts } = await import("../src/services/retrieval.mjs");

let passed = 0;
/**
 * @description 执行同步断言并累计通过数。
 * @param {string} name 测试名称。
 * @param {() => void} fn 断言回调。
 * @returns {void}
 * @throws {*} 断言回调失败时原样抛出异常。
 */
function check(name, fn) {
  fn();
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

check("冲突1：九龙灌浴整组总高 27.5米 vs 27.2m", () => {
  const a = result("A-jiulong-height", "九龙灌浴整组景观总高27.5米，由莲花座与太子佛像组成。", "LS-006");
  const b = result("B-jiulong-height", "九龙灌浴整组总高27.2m，中央为太子佛像。", "LS-006");
  const conflicts = detectFactConflicts([a, b], [], { spotMatches: [] });
  const height = conflicts.find((item) => item.field.startsWith("height"));
  assert.ok(height, "应检出高度冲突");
  assert.ok(height.values.includes("27.5米") && height.values.includes("27.2m"), `取值应为 27.5米/27.2m，实际 ${height.values}`);
});

check("冲突2：用铜量 260吨 vs 180吨，且不与太子佛重量混淆", () => {
  const a = result("A-copper", "九龙灌浴青铜重量260吨。", "LS-006");
  const b = result("B-copper", "九龙灌浴整体耗铜量达180吨；其中太子佛重12吨。", "LS-006");
  const conflicts = detectFactConflicts([a, b], [], { spotMatches: [] });
  const weight = conflicts.find((item) => item.field === "weight:用铜量");
  assert.ok(weight, "应检出用铜量冲突");
  assert.deepEqual(weight.values.sort(), ["180吨", "260吨"]);
  const prince = conflicts.find((item) => item.field.startsWith("weight:太子佛"));
  assert.equal(prince, undefined, "太子佛重量单值不得误报为冲突");
});

check("冲突3：铜壁板块数 1560块 vs 2000块；用铜量 725吨 同值不误报", () => {
  const a = result("A-panels", "灵山大佛佛体由1560块铜壁板构成，用铜量725吨。", "LS-011");
  const b = result("B-panels", "大佛由2000块铸铜面板拼接而成，用铜量725吨。", "LS-011");
  const conflicts = detectFactConflicts([a, b], [], { spotMatches: [] });
  const count = conflicts.find((item) => item.field === "count:板块数");
  assert.ok(count, "应检出板块数冲突");
  assert.deepEqual(count.values.sort(), ["1560块", "2000块"]);
  assert.equal(conflicts.find((item) => item.field.startsWith("weight")), undefined, "725吨同值不得误报");
});

check("冲突4：大照壁材质 花岗石 vs 青石；不同对象不混淆", () => {
  const a = result("A-wall", "灵山大照壁由深浮雕花岗石拼块贴面而成。", "LS-001");
  const b = result("B-wall", "大照壁采用优质青石雕刻而成；五智门使用汉白玉。", "LS-001");
  const conflicts = detectFactConflicts([a, b], [], { spotMatches: [] });
  const material = conflicts.find((item) => item.field.startsWith("material"));
  assert.ok(material, "应检出材质冲突");
  assert.ok(material.values.includes("花岗石") && material.values.includes("青石"), `取值应为 花岗石/青石，实际 ${material.values}`);
  assert.equal(
    conflicts.filter((item) => item.field.startsWith("material")).length,
    1,
    "五智门汉白玉属另一对象，不得并入照壁冲突"
  );
});

check("冲突5：圣坛容纳人数 千人 vs 2000人（千人不得换算为 1000）", () => {
  const a = result("A-altar", "灵山梵宫圣坛可容纳千人。", "LS-013");
  const b = result("B-altar", "圣坛为曼陀罗形态，可容纳2000人同时观演；建筑面积7.2万平方米。", "LS-013");
  const conflicts = detectFactConflicts([a, b], [], { spotMatches: [] });
  const capacity = conflicts.find((item) => item.field.startsWith("capacity"));
  assert.ok(capacity, "应检出容纳人数冲突");
  assert.ok(capacity.values.includes("千人"), `"千人"应保留原文口径，实际 ${capacity.values}`);
  assert.ok(capacity.values.includes("2000人"));
  assert.equal(conflicts.find((item) => item.field.startsWith("height")), undefined, "面积 7.2万平方米不得误报为高度冲突");
});

check("冲突6：撞钟规则 游客可参与 vs 定时钟声表演", () => {
  const a = result("A-bell", "祥符禅寺游客可参与撞钟活动。", "LS-010");
  const b = result("B-bell", "钟楼定时有钟声表演，具体时间以景区广播通知为准。", "LS-010");
  const conflicts = detectFactConflicts([a, b], [], { spotMatches: [] });
  const rule = conflicts.find((item) => item.field.startsWith("rule"));
  assert.ok(rule, "应检出撞钟规则冲突");
  assert.equal(rule.values.length, 2);
});

check("同值同口径不误报：通高88米 双来源一致", () => {
  const a = result("A-buddha", "灵山大佛通高88米（佛体79米，莲花瓣9米）。", "LS-011");
  const b = result("B-buddha", "大佛通高88米，含台基总高101.5米。", "LS-011");
  const conflicts = detectFactConflicts([a, b], [], { spotMatches: [] });
  assert.equal(conflicts.filter((item) => item.field.startsWith("height")).length, 0,
    "通高88米一致不构成冲突；总高101.5米仅单来源单值也不构成冲突");
});

check("不同口径不误报：通高88米 vs 含台基总高101.5米", () => {
  const a = result("A-scope", "灵山大佛通高88米。", "LS-011");
  const b = result("B-scope", "灵山大佛含台基总高101.5米。", "LS-011");
  const conflicts = detectFactConflicts([a, b], [], { spotMatches: [] });
  assert.equal(conflicts.filter((item) => item.field.startsWith("height")).length, 0,
    "通高与总高属不同作用域，不得误报冲突");
});

check("原 4 类兼容：票价与开放状态冲突行为不变", () => {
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

check("compareMaterialFacts：输出并排比较明细与冲突标记", () => {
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

check("extractFactsFromResults：sourceLabel 与属性过滤生效", () => {
  const facts = extractFactsFromResults(
    [result("A-x", "大佛通高88米。", "LS-011")],
    { attributes: ["height"], sourceLabel: "来源甲" }
  );
  assert.equal(facts.length, 1);
  assert.equal(facts[0].attribute, "height");
  assert.equal(facts[0].normalizedValue, "88");
  assert.equal(facts[0].source, "来源甲");
});

console.log(`${passed}/${passed} passed`);

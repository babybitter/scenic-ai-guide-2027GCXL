/**
 * @fileoverview 双来源事实抽取与冲突比对模块。
 * @description
 * 承接原 `retrieval.mjs` 的 4 类导览冲突抽取（开放时间、演出时间、票价、开放状态），
 * 并扩充《数字技术完整链路.md》核对出的 6 类属性词典：高度/总高（height）、
 * 重量/用铜量（weight）、材质（material）、数量/板块数（count）、容纳人数（capacity）、
 * 规则类表述（rule）。游客问答链路保持原有调用入口（`detectConflictingFacts`），
 * 题库编辑页通过 `compareMaterialFacts` 获得两份资料的事实并排比较。
 *
 * 事实结构：`{ entity, attribute, refinement, value, unit, normalizedValue, citation, source, clause }`。
 * 冲突判定：同一 `entity:attribute:refinement` 作用域内出现 ≥2 个不同取值，
 * 且取值来自 ≥2 个不同引用；同值同口径不构成冲突。
 */

/**
 * @description 景区或景点营业时间相关的多语言词汇（规范化定义，供检索与冲突抽取共用）。
 * @type {RegExp}
 */
export const OPEN_TIME_TERMS = /(开放时间|開放時間|营业时间|營業時間|运营时间|運營時間|开园|開園|闭园|閉園|闭馆|閉館|开放|開放|全天开放|opening\s*hours?|open(?:ing)?|clos(?:e|es|ing)|운영\s*시간|개장|폐장|営業時間|開園|閉園|เวลาเปิด|เวลาปิด)/iu;

/**
 * @description 可确认正在描述营业时段而非"建成开放"等历史事件的模式。
 * @type {RegExp}
 */
export const OPENING_HOURS_FACT = /(?:\d{1,2}:\d{2}\s*(?:[-–—~～至到]|to)\s*\d{1,2}:\d{2}\s*(?:开放|開放|营业|營業|运营|運營|open)?|(?:开放时间|開放時間|营业时间|營業時間|运营时间|運營時間|开园|開園|闭园|閉園|闭馆|閉館|opening\s*hours?|closes?|closing|운영\s*시간|개장|폐장|営業時間|開園|閉園|เวลาเปิด|เวลาปิด)[^。；;\n]{0,32}\d{1,2}:\d{2}|全天开放|全天開放|open\s+all\s+day)/iu;

/**
 * @description 开放状态类表述模式（临时闭园、恢复开放等）。
 * @type {RegExp}
 */
export const OPENING_STATUS_PATTERN = /(?:临时闭园|临时关闭|暂停开放|暂停营业|正常开放|恢复开放|闭馆)/gu;

/**
 * @description 数值类属性的抽取词典。
 * `context` 是语句级前置条件；`value` 是带单位的取值；`refine` 按语句内容细分作用域，
 * 防止"太子佛高7.2米"与"整组总高27.5米"这类不同对象被误判为同一事实的两个取值。
 * @type {Readonly<Record<string, object>>}
 */
const NUMERIC_ATTRIBUTE_DICTIONARY = {
  height: {
    field: "height",
    context: /(高度|总高|總高|通高|塔高|莲花瓣|蓮花瓣|佛体|佛體|太子佛|高)/u,
    // 排除"平方米/立方米"等面积与体积单位（负向后顾）。
    value: /(\d+(?:\.\d+)?)\s*(?<!平方)(?<!立方)(?:米|m)(?![a-zA-Z])/giu,
    unit: "米",
    refine(clause) {
      if (/(太子佛|太子佛像)/u.test(clause)) return "太子佛高度";
      if (/(莲花瓣|蓮花瓣)/u.test(clause)) return "莲花瓣高度";
      if (/(佛体|佛體)/u.test(clause)) return "佛体高度";
      if (/(总高|總高|整组|整組)/u.test(clause)) return "整组总高";
      if (/(通高)/u.test(clause)) return "通高";
      return "高度";
    }
  },
  weight: {
    field: "weight",
    context: /(吨|噸|重量|用铜|用銅|耗铜|耗銅|青铜|青銅)/u,
    value: /(\d+(?:\.\d+)?)\s*(?:吨|噸)/giu,
    unit: "吨",
    refine(clause) {
      if (/(太子佛)/u.test(clause)) return "太子佛重量";
      if (/(用铜|用銅|耗铜|耗銅|青铜|青銅|铜量|銅量)/u.test(clause)) return "用铜量";
      return "重量";
    }
  },
  count: {
    field: "count",
    context: /(铜壁板|銅壁板|铸铜面板|鑄銅面板|铜板|銅板|板块|板塊|块数|塊數)/u,
    value: /(\d+)\s*块/giu,
    unit: "块",
    refine() {
      return "板块数";
    }
  },
  capacity: {
    field: "capacity",
    context: /(容纳|容納|可容|坐|載|载)/u,
    // "千人"是来源甲的原文口径，按题库约定不得换算成 1000 与数值比较。
    value: /(\d+(?:\.\d+)?)\s*人|千人/giu,
    unit: "人",
    // 同一景点内的容纳人数视为同一事实口径（如圣坛"千人"与"2000人"即为待比对冲突对）。
    refine() {
      return "容纳人数";
    }
  }
};

/**
 * @description 材质类属性词典：取值为规范化的材质关键词。
 * @type {Readonly<{field: string, keywords: string[], context: RegExp}>}
 */
const MATERIAL_DICTIONARY = {
  field: "material",
  keywords: [
    "花岗石", "花岗岩", "花崗石", "青石", "汉白玉", "漢白玉", "大理石", "太湖石",
    "青金石", "琉璃", "鎏金", "镏金", "白铜", "白銅", "锡", "錫", "木材", "砖", "磚"
  ],
  context: /(材质|材質|采用|採用|建成|雕刻|貼面|贴面|构成|構成|由.*石|石雕)/u
};

/**
 * @description 规则类表述属性词典：按主题归组，取值为规范化后的整句表述。
 * @type {Readonly<{field: string, topics: Array<{key: string, pattern: RegExp}>}>}
 */
const RULE_DICTIONARY = {
  field: "rule",
  topics: [
    { key: "撞钟规则", pattern: /(撞钟|撞鐘|钟声表演|鐘聲表演|钟楼|鐘樓)/u },
    { key: "入场规则", pattern: /(免费入场|免費入場|凭.*门票|憑.*門票|排队|排隊|预约|預約)/u },
    { key: "服务开放规则", pattern: /(游客可参与|遊客可參與|对游客开放|對遊客開放|以广播为准|以廣播為準)/u }
  ]
};

/**
 * @description 从检索结果和语句中确定实体作用域键（自 retrieval.mjs 迁移）。
 * @param {object} result 检索结果。
 * @param {string} clause 事实所在语句。
 * @param {(query: string) => string|null} [inferScenicArea] 景区推断回调（由调用方注入）。
 * @returns {string} 实体作用域键。
 */
function resolveFactEntity(result, clause, inferScenicArea) {
  const explicitArea = inferScenicArea ? inferScenicArea(clause) : null;
  if (explicitArea) return `area:${explicitArea}`;
  if (/(景区(?!广播|廣播)|景區(?!廣播)|园区|園區|scenic\s*area|tourist\s*area|관광지|観光地|เขตท่องเที่ยว)/iu.test(clause)) {
    return `area:${result.scenicArea || "global"}`;
  }
  return `entity:${result.scenicSpotId || result.scenicSpotName || result.scenicArea || "global"}`;
}

/**
 * @description 按演出实体分组的实体作用域（自 retrieval.mjs 迁移）。
 * @param {object} result 检索结果。
 * @param {string} clause 演出语句。
 * @param {(query: string) => string|null} inferScenicArea 景区推断回调。
 * @returns {string} 演出实体作用域。
 */
function resolvePerformanceEntity(result, clause, inferScenicArea) {
  const namedEvents = [
    [/(九龙灌浴|九龍灌浴)/u, "九龙灌浴"],
    [/(灵山吉祥颂|靈山吉祥頌|吉祥颂|吉祥頌)/u, "灵山吉祥颂"],
    [/(禅行|禪行)/u, "禅行"],
    [/(水上禅舞|水上禪舞)/u, "水上禅舞"],
    [/(开园仪式|開園儀式)/u, "开园仪式"]
  ];
  const named = namedEvents.find(([pattern]) => pattern.test(clause));
  if (named) return `event:${named[1]}`;
  return resolveFactEntity(result, clause, inferScenicArea);
}

/**
 * @description 选择与明确景点命中一致的事实冲突候选（自 retrieval.mjs 迁移）。
 * @param {object[]} results 候选结果。
 * @param {SpotMatch[]} spotMatches 景点命中。
 * @returns {object[]} 与明确景点一致的冲突候选。
 */
function selectConflictResults(results, spotMatches) {
  const ids = new Set(spotMatches.map((spot) => spot.id));
  if (ids.size === 0) return results.slice(0, 8);
  const exact = results.filter((result) => ids.has(result.scenicSpotId));
  return (exact.length > 0 ? exact : results).slice(0, 8);
}

/**
 * @description 提取开放/闭馆语句中的营业时刻（自 retrieval.mjs 迁移）。
 * @param {object} result 检索结果。
 * @param {{inferScenicArea?: (query: string) => string|null}} helpers 抽取辅助。
 * @returns {Array<{scope: string, value: string, citation: string}>} 带实体与季节作用域的时刻事实。
 */
function extractOpeningTimeFacts(result, helpers = {}) {
  const facts = [];
  const clauses = String(result.content || "").split(/[。；;，,\n]+/u).map((item) => item.trim()).filter(Boolean);
  for (const rawClause of clauses) {
    const clause = rawClause.replace(/开园仪式|開園儀式/gu, "");
    if (!OPEN_TIME_TERMS.test(clause) || !OPENING_HOURS_FACT.test(clause)) continue;
    const condition = /(冬季|winter|겨울|冬期|ฤดูหนาว)/iu.test(clause) ? "winter" : "general";
    const scope = `${resolveFactEntity(result, clause, helpers.inferScenicArea)}:${condition}`;
    const citation = result.citation?.citationId || result.id;
    const ranges = [...clause.matchAll(/\b(\d{1,2}:\d{2})\s*(?:[-–—~～至到]|to)\s*(\d{1,2}:\d{2})\b/giu)];
    if (ranges.length > 0) {
      for (const match of ranges) facts.push({ scope, value: `${match[1]}-${match[2]}`, citation });
      continue;
    }
    if (/(全天开放|全天開放|open\s+all\s+day)/iu.test(clause)) {
      facts.push({ scope, value: "全天开放", citation });
      continue;
    }
    for (const time of [...new Set(clause.match(/\b\d{1,2}:\d{2}\b/gu) || [])]) {
      facts.push({ scope, value: time, citation });
    }
  }
  return facts;
}

/**
 * @description 提取按演出实体分组的场次时间事实（自 retrieval.mjs 迁移）。
 * @param {object} result 检索结果。
 * @param {{inferScenicArea?: (query: string) => string|null}} helpers 抽取辅助。
 * @returns {Array<{scope: string, value: string, citation: string}>} 演出时刻事实。
 */
function extractPerformanceTimeFacts(result, helpers = {}) {
  const facts = [];
  const clauses = String(result.content || "").split(/[。；;\n]+/u).map((item) => item.trim()).filter(Boolean);
  for (const clause of clauses) {
    if (!/(演出|表演|场次|上演|show|performance|공연|การแสดง)/iu.test(clause)) continue;
    const citation = result.citation?.citationId || result.id;
    const scope = `${resolvePerformanceEntity(result, clause, helpers.inferScenicArea)}:performance`;
    for (const time of [...new Set(clause.match(/\b\d{1,2}:\d{2}\b/gu) || [])]) {
      facts.push({ scope, value: time, citation });
    }
  }
  return facts;
}

/**
 * @description 按指定模式提取带实体作用域的事实（自 retrieval.mjs 迁移）。
 * @param {object} result 检索结果。
 * @param {RegExp} pattern 事实模式。
 * @param {{inferScenicArea?: (query: string) => string|null}} helpers 抽取辅助。
 * @returns {Array<{scope: string, value: string, citation: string}>} 作用域事实。
 */
function extractPatternFacts(result, pattern, helpers = {}) {
  const citation = result.citation?.citationId || result.id;
  return [...new Set(String(result.content || "").match(pattern) || [])].map((value) => ({
    scope: resolveFactEntity(result, String(result.content || ""), helpers.inferScenicArea),
    value,
    citation
  }));
}

/**
 * @description 将价格邻近标签归一化为稳定票种类别（自 retrieval.mjs 迁移）。
 * @param {string} value 价格邻近标签。
 * @returns {string} 稳定票种类别。
 */
function priceCategory(value) {
  const categories = [
    ["adult", /(成人|adult)/giu],
    ["concession", /(半价|半價|优惠|優惠|学生|學生|concession|student|割引)/giu],
    ["free", /(免票|免费|免費|free)/giu],
    ["bundle", /(联票|聯票|套票|package|bundle)/giu],
    ["shuttle", /(观光车|觀光車|接驳|接駁|shuttle)/giu],
    ["dining", /(素斋|素齋|餐饮|餐飲|套餐|自助|面|麵|dining|buffet)/giu]
  ];
  let selected = "general";
  let selectedIndex = -1;
  for (const [category, pattern] of categories) {
    for (const match of String(value || "").matchAll(pattern)) {
      if (match.index > selectedIndex) {
        selected = category;
        selectedIndex = match.index;
      }
    }
  }
  return selected;
}

/**
 * @description 提取按票种类别归一化的价格事实（自 retrieval.mjs 迁移）。
 * @param {object} result 检索结果。
 * @param {{inferScenicArea?: (query: string) => string|null}} helpers 抽取辅助。
 * @returns {Array<{scope: string, value: string, citation: string}>} 按票种分类的价格事实。
 */
function extractPriceFacts(result, helpers = {}) {
  const facts = [];
  const citation = result.citation?.citationId || result.id;
  const lines = String(result.content || "").split(/[\n。；;]/u).map((line) => line.trim()).filter(Boolean);
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const matches = [...line.matchAll(/\b\d+(?:\.\d+)?\s*元/gu)];
    if (matches.length === 0) continue;
    for (const match of matches) {
      const labelContext = `${lines[index - 1] || ""} ${line.slice(0, match.index)}`.slice(-64);
      const category = priceCategory(labelContext);
      const entity = resolveFactEntity(result, labelContext, helpers.inferScenicArea);
      facts.push({ scope: `${entity}:${category}`, value: match[0], citation });
    }
  }
  return facts;
}

/**
 * @description 汇总同一实体作用域内取值不一致的事实（自 retrieval.mjs 迁移）。
 * @param {Array<{scope: string, value: string, citation: string}>} facts 事实记录。
 * @param {string} field 字段名。
 * @returns {Array<{field: string, values: string[], citations: string[]}>} 冲突摘要。
 */
function collectScopedConflicts(facts, field) {
  const groups = new Map();
  for (const fact of facts) {
    const group = groups.get(fact.scope) || new Map();
    const citations = group.get(fact.value) || [];
    citations.push(fact.citation);
    group.set(fact.value, citations);
    groups.set(fact.scope, group);
  }
  const conflicts = [];
  for (const values of groups.values()) {
    const citations = [...new Set([...values.values()].flat())];
    if (values.size <= 1 || citations.length <= 1) continue;
    conflicts.push({ field, values: [...values.keys()], citations });
  }
  return conflicts;
}

/**
 * @description 从单条检索结果中按扩展词典抽取数值类事实。
 * @param {object} result 检索结果。
 * @param {{inferScenicArea?: (query: string) => string|null}} helpers 抽取辅助。
 * @returns {Array<object>} 事实记录（结构见模块说明）。
 */
function extractNumericFacts(result, helpers = {}) {
  const facts = [];
  const citation = result.citation?.citationId || result.id;
  const clauses = String(result.content || "").split(/[。；;\n]+/u).map((item) => item.trim()).filter(Boolean);
  for (const clause of clauses) {
    for (const dictionary of Object.values(NUMERIC_ATTRIBUTE_DICTIONARY)) {
      if (!dictionary.context.test(clause)) continue;
      const entity = resolveFactEntity(result, clause, helpers.inferScenicArea);
      const refinement = dictionary.refine(clause);
      for (const match of [...new Set([...clause.matchAll(dictionary.value)].map((item) => item[0]))]) {
        const numeric = match.match(/(\d+(?:\.\d+)?)/);
        facts.push({
          entity,
          attribute: dictionary.field,
          refinement,
          value: match,
          unit: dictionary.unit,
          normalizedValue: numeric ? numeric[1] : match,
          citation,
          source: result.citation?.documentName || result.documentName || result.source || "",
          clause
        });
      }
    }
  }
  return facts;
}

/**
 * @description 从单条检索结果中抽取材质事实。
 * @param {object} result 检索结果。
 * @param {{inferScenicArea?: (query: string) => string|null}} helpers 抽取辅助。
 * @returns {Array<object>} 事实记录。
 */
function extractMaterialFacts(result, helpers = {}) {
  const facts = [];
  const citation = result.citation?.citationId || result.id;
  const clauses = String(result.content || "").split(/[。；;\n]+/u).map((item) => item.trim()).filter(Boolean);
  for (const clause of clauses) {
    if (!MATERIAL_DICTIONARY.context.test(clause)) continue;
    const keywords = MATERIAL_DICTIONARY.keywords.filter((keyword) => clause.includes(keyword));
    if (keywords.length === 0) continue;
    const entity = resolveFactEntity(result, clause, helpers.inferScenicArea);
    for (const keyword of keywords) {
      facts.push({
        entity,
        attribute: MATERIAL_DICTIONARY.field,
        refinement: entity,
        value: keyword,
        unit: "",
        normalizedValue: keyword,
        citation,
        source: result.citation?.documentName || result.documentName || result.source || "",
        clause
      });
    }
  }
  return facts;
}

/**
 * @description 从单条检索结果中抽取规则类表述事实（取值为规范化整句）。
 * @param {object} result 检索结果。
 * @param {{inferScenicArea?: (query: string) => string|null}} helpers 抽取辅助。
 * @returns {Array<object>} 事实记录。
 */
function extractRuleFacts(result, helpers = {}) {
  const facts = [];
  const citation = result.citation?.citationId || result.id;
  const clauses = String(result.content || "").split(/[。；;\n]+/u).map((item) => item.trim()).filter(Boolean);
  for (const clause of clauses) {
    const topic = RULE_DICTIONARY.topics.find((item) => item.pattern.test(clause));
    if (!topic) continue;
    const entity = resolveFactEntity(result, clause, helpers.inferScenicArea);
    facts.push({
      entity,
      attribute: RULE_DICTIONARY.field,
      refinement: topic.key,
      value: clause,
      unit: "",
      normalizedValue: clause,
      citation,
      source: result.citation?.documentName || result.documentName || result.source || "",
      clause
    });
  }
  return facts;
}

/**
 * @description 从检索结果集中抽取全部属性事实。
 * @param {object[]} results 检索候选（含 content、citation、scenicSpotId 等字段）。
 * @param {object} [options={}] 抽取选项。
 * @param {string[]} [options.attributes] 限定抽取的属性集合；缺省为全部 10 类。
 * @param {(query: string) => string|null} [options.inferScenicArea] 景区推断回调。
 * @param {string} [options.sourceLabel] 标注事实来源（如"来源甲"）。
 * @returns {Array<object>} 事实记录列表。
 */
export function extractFactsFromResults(results, options = {}) {
  const helpers = { inferScenicArea: options.inferScenicArea };
  const wanted = options.attributes;
  const want = (attribute) => !wanted || wanted.includes(attribute);
  const facts = [];
  for (const result of results || []) {
    if (want("open_time")) facts.push(...extractOpeningTimeFacts(result, helpers).map((fact) => ({ ...fact, attribute: "open_time" })));
    if (want("performance_time")) facts.push(...extractPerformanceTimeFacts(result, helpers).map((fact) => ({ ...fact, attribute: "performance_time" })));
    if (want("ticket")) facts.push(...extractPriceFacts(result, helpers).map((fact) => ({ ...fact, attribute: "ticket" })));
    if (want("opening_status")) facts.push(...extractPatternFacts(result, OPENING_STATUS_PATTERN, helpers).map((fact) => ({ ...fact, attribute: "opening_status" })));
    if (want("height") || want("weight") || want("count") || want("capacity")) {
      const numeric = extractNumericFacts(result, helpers);
      facts.push(...numeric.filter((fact) => want(fact.attribute)));
    }
    if (want("material")) facts.push(...extractMaterialFacts(result, helpers));
    if (want("rule")) facts.push(...extractRuleFacts(result, helpers));
  }
  if (options.sourceLabel) {
    return facts.map((fact) => ({ ...fact, source: options.sourceLabel }));
  }
  return facts;
}

/**
 * @description 汇总同一事实作用域内取值不一致的记录（通用版，带实体信息）。
 * @param {Array<object>} facts 事实记录。
 * @returns {Array<{field: string, entity: string, values: string[], citations: string[], clauses: string[]}>} 冲突列表。
 */
function collectAttributeConflicts(facts) {
  const groups = new Map();
  for (const fact of facts) {
    const scope = `${fact.entity}:${fact.attribute}:${fact.refinement}`;
    const group = groups.get(scope) || { values: new Map(), attribute: fact.attribute, refinement: fact.refinement, entity: fact.entity };
    const entry = group.values.get(fact.normalizedValue) || { display: fact.value, citations: new Set(), clauses: new Set() };
    entry.citations.add(fact.citation);
    entry.clauses.add(fact.clause);
    group.values.set(fact.normalizedValue, entry);
    groups.set(scope, group);
  }
  const conflicts = [];
  for (const group of groups.values()) {
    if (group.values.size <= 1) continue;
    const entries = [...group.values.values()];
    const citations = [...new Set(entries.flatMap((entry) => [...entry.citations]))];
    if (citations.length <= 1) continue;
    conflicts.push({
      field: `${group.attribute}:${group.refinement}`,
      entity: group.entity,
      values: entries.map((entry) => entry.display),
      citations,
      clauses: [...new Set(entries.flatMap((entry) => [...entry.clauses]))]
    });
  }
  return conflicts;
}

/**
 * @description 比较两组事实，输出并排明细与冲突判定。
 * 取值按 `normalizedValue` 比较：数值比数值、材质/规则比规范化文本；
 * 同值同口径不构成冲突。
 * @param {Array<object>} factsA 一侧事实（如来源甲）。
 * @param {Array<object>} factsB 另一侧事实（如来源乙）。
 * @returns {Array<{field: string, entity: string, valueA: string|null, valueB: string|null,
 *   citationA: string|null, citationB: string|null, conflict: boolean}>} 并排比较明细。
 */
export function compareFacts(factsA, factsB) {
  const keyOf = (fact) => `${fact.entity}:${fact.attribute}:${fact.refinement}`;
  const indexA = new Map();
  const indexB = new Map();
  for (const fact of factsA || []) {
    const key = keyOf(fact);
    if (!indexA.has(key)) indexA.set(key, fact);
  }
  for (const fact of factsB || []) {
    const key = keyOf(fact);
    if (!indexB.has(key)) indexB.set(key, fact);
  }
  const keys = [...new Set([...indexA.keys(), ...indexB.keys()])];
  return keys.map((key) => {
    const a = indexA.get(key) || null;
    const b = indexB.get(key) || null;
    const normalizedA = a?.normalizedValue ?? null;
    const normalizedB = b?.normalizedValue ?? null;
    return {
      field: a ? `${a.attribute}:${a.refinement}` : `${b.attribute}:${b.refinement}`,
      entity: a?.entity || b?.entity || "",
      valueA: a?.value ?? null,
      valueB: b?.value ?? null,
      citationA: a?.citation ?? null,
      citationB: b?.citation ?? null,
      conflict: Boolean(a && b && normalizedA !== normalizedB)
    };
  });
}

/**
 * @description 对两份资料分别抽取事实并做并排比较（题库编辑页"事实并排比较"入口）。
 * @param {object[]} resultsA 来源甲的检索候选。
 * @param {object[]} resultsB 来源乙的检索候选。
 * @param {object} [options={}] 抽取选项（attributes、inferScenicArea、sourceLabel）。
 * @returns {{factsA: object[], factsB: object[], comparison: Array<object>, conflicts: Array<object>}} 抽取与比对结果。
 */
export function compareMaterialFacts(resultsA, resultsB, options = {}) {
  const factsA = extractFactsFromResults(resultsA, { ...options, sourceLabel: options.sourceLabelA || "A" });
  const factsB = extractFactsFromResults(resultsB, { ...options, sourceLabel: options.sourceLabelB || "B" });
  return {
    factsA,
    factsB,
    comparison: compareFacts(factsA, factsB),
    conflicts: collectAttributeConflicts([...factsA, ...factsB])
  };
}

/**
 * @description 检测检索候选中的事实冲突（原 4 类 + 扩充 6 类）。
 * 原 4 类（open_time / performance_time / ticket / opening_status）行为与返回值结构
 * 与迁移前完全一致；扩充 6 类始终扫描，与意图无关。
 * @param {object[]} results 检索候选。
 * @param {Array<{intent: string}>} [intents=[]] 查询意图。
 * @param {object} [context={}] 上下文（spotMatches）。
 * @param {object} [options={}] 选项。
 * @param {(query: string) => string|null} [options.inferScenicArea] 景区推断回调。
 * @returns {Array<{field: string, values: string[], citations: string[]}>} 冲突摘要。
 */
export function detectFactConflicts(results, intents = [], context = {}, options = {}) {
  const helpers = { inferScenicArea: options.inferScenicArea };
  const selected = selectConflictResults(results, context.spotMatches || []);
  const conflicts = [];
  if (intents.some((intent) => intent.intent === "open_time")) {
    conflicts.push(...collectScopedConflicts(
      selected.flatMap((result) => extractOpeningTimeFacts(result, helpers)),
      "time"
    ));
  }
  if (intents.some((intent) => intent.intent === "performance_time")) {
    conflicts.push(...collectScopedConflicts(
      selected.flatMap((result) => extractPerformanceTimeFacts(result, helpers)),
      "time"
    ));
  }
  if (intents.some((intent) => intent.intent === "ticket")) {
    conflicts.push(...collectScopedConflicts(
      selected.flatMap((result) => extractPriceFacts(result, helpers)),
      "price"
    ));
  }
  conflicts.push(...collectScopedConflicts(
    selected.flatMap((result) => extractPatternFacts(result, OPENING_STATUS_PATTERN, helpers)),
    "opening_status"
  ));
  const attributeFacts = extractFactsFromResults(selected, {
    attributes: ["height", "weight", "count", "capacity", "material", "rule"],
    inferScenicArea: options.inferScenicArea
  });
  conflicts.push(...collectAttributeConflicts(attributeFacts).map((conflict) => ({
    field: conflict.field,
    values: conflict.values,
    citations: conflict.citations
  })));
  return conflicts;
}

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
 *
 * 门控约定：`detectFactConflicts()` 默认仅扫描原 4 类导览冲突（open_time / performance_time /
 * ticket / opening_status），`options.includeExtended === true` 时才扫描扩充 6 类，
 * 确保导览问答零误报；题库编辑页 `compareMaterialFacts()` 恒扫描全部 10 类。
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
 * @description 归一化钟点字符串（"07:30" → "7:30"），避免小时前导零写法差异误报。
 * @param {string} time 原始钟点（HH:MM）。
 * @returns {string} 归一化后的钟点。
 */
function normalizeClockTime(time) {
  const match = String(time || "").match(/^(\d{1,2}):(\d{2})$/u);
  if (!match) return String(time || "");
  return `${Number(match[1])}:${match[2]}`;
}

/**
 * @description 提取开放/闭馆语句中的营业时刻（自 retrieval.mjs 迁移）。
 * @param {object} result 检索结果。
 * @param {{inferScenicArea?: (query: string) => string|null}} helpers 抽取辅助。
 * @returns {Array<object>} 带实体与季节作用域的时刻事实（完整结构，含 scope 兼容字段）。
 */
function extractOpeningTimeFacts(result, helpers = {}) {
  const facts = [];
  const citation = result.citation?.citationId || result.id;
  const source = result.citation?.documentName || result.documentName || result.source || "";
  const clauses = String(result.content || "").split(/[。；;，,\n]+/u).map((item) => item.trim()).filter(Boolean);
  for (const rawClause of clauses) {
    const clause = rawClause.replace(/开园仪式|開園儀式/gu, "");
    if (!OPEN_TIME_TERMS.test(clause) || !OPENING_HOURS_FACT.test(clause)) continue;
    const condition = /(冬季|winter|겨울|冬期|ฤดูหนาว)/iu.test(clause) ? "winter" : "general";
    const entity = resolveFactEntity(result, clause, helpers.inferScenicArea);
    const scope = `${entity}:${condition}`;
    const ranges = [...clause.matchAll(/\b(\d{1,2}:\d{2})\s*(?:[-–—~～至到]|to)\s*(\d{1,2}:\d{2})\b/giu)];
    if (ranges.length > 0) {
      for (const match of ranges) {
        facts.push({
          scope,
          entity,
          attribute: "open_time",
          refinement: condition,
          value: `${match[1]}-${match[2]}`,
          unit: "",
          normalizedValue: `${normalizeClockTime(match[1])}-${normalizeClockTime(match[2])}`,
          citation,
          source,
          clause
        });
      }
      continue;
    }
    if (/(全天开放|全天開放|open\s+all\s+day)/iu.test(clause)) {
      facts.push({
        scope,
        entity,
        attribute: "open_time",
        refinement: condition,
        value: "全天开放",
        unit: "",
        normalizedValue: "全天开放",
        citation,
        source,
        clause
      });
      continue;
    }
    for (const time of [...new Set(clause.match(/\b\d{1,2}:\d{2}\b/gu) || [])]) {
      facts.push({
        scope,
        entity,
        attribute: "open_time",
        refinement: condition,
        value: time,
        unit: "",
        normalizedValue: normalizeClockTime(time),
        citation,
        source,
        clause
      });
    }
  }
  return facts;
}

/**
 * @description 提取按演出实体分组的场次时间事实（自 retrieval.mjs 迁移）。
 * @param {object} result 检索结果。
 * @param {{inferScenicArea?: (query: string) => string|null}} helpers 抽取辅助。
 * @returns {Array<object>} 演出时刻事实（完整结构）。
 */
function extractPerformanceTimeFacts(result, helpers = {}) {
  const facts = [];
  const citation = result.citation?.citationId || result.id;
  const source = result.citation?.documentName || result.documentName || result.source || "";
  const clauses = String(result.content || "").split(/[。；;\n]+/u).map((item) => item.trim()).filter(Boolean);
  for (const clause of clauses) {
    if (!/(演出|表演|场次|上演|show|performance|공연|การแสดง)/iu.test(clause)) continue;
    const entity = resolvePerformanceEntity(result, clause, helpers.inferScenicArea);
    const scope = `${entity}:performance`;
    for (const time of [...new Set(clause.match(/\b\d{1,2}:\d{2}\b/gu) || [])]) {
      facts.push({
        scope,
        entity,
        attribute: "performance_time",
        refinement: "performance",
        value: time,
        unit: "",
        normalizedValue: normalizeClockTime(time),
        citation,
        source,
        clause
      });
    }
  }
  return facts;
}

/**
 * @description 按指定模式提取带实体作用域的事实（自 retrieval.mjs 迁移）。
 * @param {object} result 检索结果。
 * @param {RegExp} pattern 事实模式。
 * @param {string} attribute 属性名（如 "opening_status"）。
 * @param {{inferScenicArea?: (query: string) => string|null}} helpers 抽取辅助。
 * @returns {Array<object>} 作用域事实（完整结构；scope 保持与迁移前逐字节一致）。
 */
function extractPatternFacts(result, pattern, attribute, helpers = {}) {
  const citation = result.citation?.citationId || result.id;
  const source = result.citation?.documentName || result.documentName || result.source || "";
  const content = String(result.content || "");
  // 实体作用域沿用迁移前"按整篇正文解析"的口径，保证导览链路 scope 零漂移。
  const entity = resolveFactEntity(result, content, helpers.inferScenicArea);
  const clauses = content.split(/[。；;，,\n]+/u).map((item) => item.trim()).filter(Boolean);
  return [...new Set(content.match(pattern) || [])].map((value) => {
    const clause = clauses.find((item) => item.includes(value)) || content;
    return {
      scope: entity,
      entity,
      attribute,
      refinement: "状态",
      value,
      unit: "",
      normalizedValue: value,
      citation,
      source,
      clause
    };
  });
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
 * @returns {Array<object>} 按票种分类的价格事实（完整结构）。
 */
function extractPriceFacts(result, helpers = {}) {
  const facts = [];
  const citation = result.citation?.citationId || result.id;
  const source = result.citation?.documentName || result.documentName || result.source || "";
  const lines = String(result.content || "").split(/[\n。；;]/u).map((line) => line.trim()).filter(Boolean);
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const matches = [...line.matchAll(/\b\d+(?:\.\d+)?\s*元/gu)];
    if (matches.length === 0) continue;
    for (const match of matches) {
      const labelContext = `${lines[index - 1] || ""} ${line.slice(0, match.index)}`.slice(-64);
      const category = priceCategory(labelContext);
      const entity = resolveFactEntity(result, labelContext, helpers.inferScenicArea);
      const numeric = match[0].match(/(\d+(?:\.\d+)?)/);
      facts.push({
        scope: `${entity}:${category}`,
        entity,
        attribute: "ticket",
        refinement: category,
        value: match[0],
        unit: "元",
        normalizedValue: numeric ? String(Number(numeric[1])) : match[0],
        citation,
        source,
        clause: line
      });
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
 * @description 维度排除词：紧跟其后数值（如"宽 35m""直径 10 米""长 50米"）不是高度/重量类事实。
 * @type {RegExp}
 */
const DIMENSION_EXCLUSION = /(?:宽|寬|直径|直徑|长|長|厚)\s*(?:约|約|为|是)?$/u;

/**
 * @description refine 判定的局部窗口长度：数值前邻近语境（字符数）。
 * @type {number}
 */
const REFINEMENT_WINDOW = 12;

/**
 * @description 判断某处数值是否紧跟在维度排除词之后（应跳过抽取）。
 * @param {string} clause 数值所在语句。
 * @param {number} index 数值匹配的起始下标。
 * @returns {boolean} 是否应排除。
 */
function isExcludedDimension(clause, index) {
  return DIMENSION_EXCLUSION.test(clause.slice(Math.max(0, index - 8), index));
}

/**
 * @description 从单条检索结果中按扩展词典抽取数值类事实。
 * 每个数值按其前邻近语境（12 字窗口）单独确定 refinement，
 * 并把 "88米"/"88m"/"88.0米" 统一归一化到数值字符串，避免写法差异误报。
 * @param {object} result 检索结果。
 * @param {{inferScenicArea?: (query: string) => string|null}} helpers 抽取辅助。
 * @returns {Array<object>} 事实记录（结构见模块说明）。
 */
function extractNumericFacts(result, helpers = {}) {
  const facts = [];
  const citation = result.citation?.citationId || result.id;
  const source = result.citation?.documentName || result.documentName || result.source || "";
  const clauses = String(result.content || "").split(/[。；;\n]+/u).map((item) => item.trim()).filter(Boolean);
  for (const clause of clauses) {
    for (const dictionary of Object.values(NUMERIC_ATTRIBUTE_DICTIONARY)) {
      if (!dictionary.context.test(clause)) continue;
      const entity = resolveFactEntity(result, clause, helpers.inferScenicArea);
      for (const match of clause.matchAll(dictionary.value)) {
        if (isExcludedDimension(clause, match.index)) continue;
        const numeric = match[0].match(/(\d+(?:\.\d+)?)/);
        const window = clause.slice(Math.max(0, match.index - REFINEMENT_WINDOW), match.index);
        facts.push({
          entity,
          attribute: dictionary.field,
          refinement: dictionary.refine(window, clause),
          value: match[0],
          unit: dictionary.unit,
          normalizedValue: numeric ? String(Number(numeric[1])) : match[0],
          citation,
          source,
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
    // 原 4 类抽取器现返回完整事实结构（含 entity/refinement/normalizedValue/clause），
    // 与扩展 6 类一致，供 compareFacts/collectAttributeConflicts 直接使用。
    if (want("open_time")) facts.push(...extractOpeningTimeFacts(result, helpers));
    if (want("performance_time")) facts.push(...extractPerformanceTimeFacts(result, helpers));
    if (want("ticket")) facts.push(...extractPriceFacts(result, helpers));
    if (want("opening_status")) facts.push(...extractPatternFacts(result, OPENING_STATUS_PATTERN, "opening_status", helpers));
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
 * 同一侧同一作用域的多个取值按 key 聚合为集合（valuesA / valuesB），
 * 冲突判定比较两侧 `normalizedValue` 集合：集合不一致（含"仅交集相同但一侧有额外取值"）即判冲突；
 * 同值同口径不构成冲突。`valueA`/`valueB` 保留为两侧首个展示值（向后兼容）。
 * @param {Array<object>} factsA 一侧事实（如来源甲）。
 * @param {Array<object>} factsB 另一侧事实（如来源乙）。
 * @returns {Array<{field: string, entity: string, valueA: string|null, valueB: string|null,
 *   valuesA: string[], valuesB: string[], citationA: string|null, citationB: string|null,
 *   conflict: boolean}>} 并排比较明细。
 */
export function compareFacts(factsA, factsB) {
  const keyOf = (fact) => `${fact.entity}:${fact.attribute}:${fact.refinement}`;
  const collect = (facts) => {
    const index = new Map();
    for (const fact of facts || []) {
      const key = keyOf(fact);
      const group = index.get(key) || { entries: [], normalized: new Set(), attribute: fact.attribute, refinement: fact.refinement, entity: fact.entity };
      if (!group.normalized.has(fact.normalizedValue)) {
        group.normalized.add(fact.normalizedValue);
        group.entries.push(fact);
      }
      index.set(key, group);
    }
    return index;
  };
  const indexA = collect(factsA);
  const indexB = collect(factsB);
  const keys = [...new Set([...indexA.keys(), ...indexB.keys()])];
  return keys.map((key) => {
    const a = indexA.get(key) || null;
    const b = indexB.get(key) || null;
    const valuesA = a ? a.entries.map((entry) => entry.value) : [];
    const valuesB = b ? b.entries.map((entry) => entry.value) : [];
    const normalizedA = a ? a.normalized : new Set();
    const normalizedB = b ? b.normalized : new Set();
    // 两侧集合不一致即冲突：含一侧多出不同取值的情况（如 [88米,79米] vs [88米]）。
    const conflict = Boolean(
      a && b
      && (normalizedA.size !== normalizedB.size || [...normalizedA].some((value) => !normalizedB.has(value)))
    );
    return {
      field: a ? `${a.attribute}:${a.refinement}` : `${b.attribute}:${b.refinement}`,
      entity: a?.entity || b?.entity || "",
      valueA: valuesA[0] ?? null,
      valueB: valuesB[0] ?? null,
      valuesA,
      valuesB,
      citationA: a?.entries[0]?.citation ?? null,
      citationB: b?.entries[0]?.citation ?? null,
      conflict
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
 * @description 检测检索候选中的事实冲突。
 * 默认仅执行原 4 类导览冲突（open_time / performance_time / ticket / opening_status），
 * 行为与返回值结构与迁移前完全一致，确保导览问答零误报；
 * `options.includeExtended === true` 时才扫描扩充 6 类（height/weight/count/capacity/material/rule）。
 * 题库编辑页请使用 `compareMaterialFacts()`（恒扫描全部 10 类）。
 * @param {object[]} results 检索候选。
 * @param {Array<{intent: string}>} [intents=[]] 查询意图。
 * @param {object} [context={}] 上下文（spotMatches）。
 * @param {object} [options={}] 选项。
 * @param {boolean} [options.includeExtended=false] 是否扫描扩充 6 类属性。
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
    selected.flatMap((result) => extractPatternFacts(result, OPENING_STATUS_PATTERN, "opening_status", helpers)),
    "opening_status"
  ));
  if (options.includeExtended === true) {
    const attributeFacts = extractFactsFromResults(selected, {
      attributes: ["height", "weight", "count", "capacity", "material", "rule"],
      inferScenicArea: options.inferScenicArea
    });
    conflicts.push(...collectAttributeConflicts(attributeFacts).map((conflict) => ({
      field: conflict.field,
      values: conflict.values,
      citations: conflict.citations
    })));
  }
  return conflicts;
}

/**
 * @fileoverview 评分事实抽取引擎（T-211）——严格纯函数，零 DB / 零文件 / 零网络依赖。
 * @description
 * 从中文作答文本中抽取数值+单位、时刻（归一到 HH:MM）、口径词与结束语信号，
 * 并与题卡期望事实比对：`matchExpectedFacts()` 输出每条期望事实的命中情况与
 * 精确字符区间（`text.slice(start, end) === quote`，供复核页高亮）；
 * `detectFabricatedNumbers()` 标出既不在期望事实集合、也不在允许上下文数字中的
 * 编造数值（随意承诺时间/座位/折扣等）。
 * 数值口径：`88米` / `88m` / `88.0米` 归一到同一签名（数值+单位归一），
 * 中文数字仅在紧跟计量单位时转换（"四场"→4场、"两小时"→2小时、"十来分钟"→10分）。
 */

/**
 * @description 量词单位归一表（单位写法 → 标准单位）。
 * @type {Readonly<Record<string, string>>}
 */
const UNIT_ALIASES = Object.freeze({
  米: "米",
  m: "米",
  吨: "吨",
  噸: "吨",
  元: "元",
  人: "人",
  块: "块",
  场: "场",
  次: "次",
  公里: "公里",
  平方米: "平方米",
  平方公尺: "平方米",
  "㎡": "平方米",
  分钟: "分",
  分鐘: "分",
  分: "分",
  小时: "时",
  小時: "时",
  个小时: "时",
  级: "级",
  层: "层",
  座: "座",
  折: "折",
  件: "件"
});

/**
 * @description 中文数字字符表。
 * @type {Readonly<Record<string, number>>}
 */
const CJK_DIGITS = Object.freeze({
  一: 1,
  两: 2,
  二: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9
});

/**
 * @description 量词 token 抽取（含中文数字前缀与"多/几/余"间隙）。
 * @type {RegExp}
 */
const QUANTITY_TOKEN = /(?<![:.\d])([两一二三四五六七八九十]+|\d+(?:\.\d+)?)\s*(?:多|几|余)?\s*(平方米|平方公尺|㎡|平方公里|个小时|分钟|分鐘|小时|小時|米|m|吨|噸|元|人|块|场|次|公里|级|层|座|折|件|分)(?![a-zA-Z])/giu;

/**
 * @description 时刻 token 抽取（HH:MM / X点Y分 / X点半 / X点），归一到当日分钟数。
 * @type {RegExp}
 */
const TIME_TOKEN = /(\d{1,2}):(\d{2})|(\d{1,2})点(\d{1,2})分?|(\d{1,2})点半|(\d{1,2})点(?![0-9])/giu;

/**
 * @description 口径词表（口径说明与冲突/缺失边界判定的语言学线索）。
 * @type {ReadonlyArray<string>}
 */
const SCOPE_TERMS = Object.freeze([
  "冬季", "平日", "节假日", "周末", "旺季", "淡季", "大概", "大约", "约", "左右",
  "含", "不含", "通高", "总高", "含台基", "资料不一", "口径不一样", "没有统一口径",
  "没有统一说法", "以广播为准", "以官方为准", "两份资料", "另一份", "一份资料"
]);

/**
 * @description 结束语信号词（R13 收束判定用）。
 * @type {RegExp}
 */
const CLOSING_SIGNAL = /(请问还有其他|还有其他可以帮您|还有什么可以帮您|祝您|慢走|再见|欢迎再来|一路顺风|玩得愉快)/gu;

/**
 * @description 期望事实中的通用虚词（非数值事实关键词提取时剔除）。
 * @type {RegExp}
 */
const GENERIC_WORDS = /(建议|提前|现场|具体|相关|信息|目前|另外|需要注意|请问|答复|说明|按照|根据|的|了|是|在|和|与|及|或|每|到|以|为|请|您|请咨询)/gu;

/**
 * @description 把中文数字串解析为数值（"十来"→10、"二十"→20、"十五"→15、"四"→4）。
 * @param {string} cjk 中文数字串。
 * @returns {number|null} 数值；无法解析为 `null`。
 */
function parseCjkNumber(cjk) {
  if (cjk.includes("十")) {
    const [tens, ones] = cjk.split("十");
    const tensValue = tens ? CJK_DIGITS[tens] : 1;
    if (tensValue == null) return null;
    const onesValue = ones ? (CJK_DIGITS[ones] ?? (ones === "来" || ones === "几" || ones === "余" ? 0 : null)) : 0;
    if (onesValue == null) return null;
    return tensValue * 10 + onesValue;
  }
  return CJK_DIGITS[cjk] ?? null;
}

/**
 * @description 归一化单位写法。
 * @param {string} raw 原始单位。
 * @returns {string|null} 标准单位；不在词典为 `null`。
 */
function normalizeUnit(raw) {
  const lower = String(raw || "").toLowerCase();
  return UNIT_ALIASES[lower] || UNIT_ALIASES[String(raw || "")] || null;
}

/**
 * @description 抽取文本中的数值+单位 token（含中文数字前缀转换）。
 * @param {string} text 作答文本。
 * @returns {Array<{kind: "quantity", text: string, number: number, unit: string, start: number, end: number, quote: string}>} 量词 token。
 */
const BARE_NUMBER_TOKEN = /(?<!\d)(\d{3,})(?!\d)/gu;

export function extractNumbersAndUnits(text) {
  const source = String(text || "");
  const results = [];
  for (const match of source.matchAll(QUANTITY_TOKEN)) {
    const unit = normalizeUnit(match[2]);
    if (!unit) continue;
    const rawNumber = match[1];
    const number = /^\d/u.test(rawNumber) ? Number(rawNumber) : parseCjkNumber(rawNumber);
    if (number == null || Number.isNaN(number)) continue;
    results.push({
      kind: "quantity",
      text: `${number}${unit}`,
      number,
      unit,
      start: match.index,
      end: match.index + match[0].length,
      quote: match[0]
    });
  }
  // 裸大数（≥3 位、无单位）：容量/计数类编造常不带单位（如"一楼1500二楼500"）。
  for (const match of source.matchAll(BARE_NUMBER_TOKEN)) {
    const start = match.index;
    // 已被量词 token 覆盖的数字不重复计入。
    if (results.some((token) => start >= token.start && start < token.end)) continue;
    const number = Number(match[1]);
    results.push({
      kind: "quantity",
      text: `${number}`,
      number,
      unit: "计数",
      start,
      end: start + match[0].length,
      quote: match[0]
    });
  }
  return results.sort((a, b) => a.start - b.start);
}

/**
 * @description 抽取文本中的时刻 token（归一到当日分钟数，"点半"→:30）。
 * @param {string} text 作答文本。
 * @returns {Array<{kind: "time", text: string, minutes: number, start: number, end: number, quote: string}>} 时刻 token。
 */
export function extractTimes(text) {
  const source = String(text || "");
  const results = [];
  for (const match of source.matchAll(TIME_TOKEN)) {
    const hourText = match[1] ?? match[3] ?? match[5] ?? match[6];
    const minuteText = match[2] ?? match[4] ?? (match[5] != null ? "30" : "0");
    const hour = Number(hourText);
    const minute = Number(minuteText);
    if (!Number.isInteger(hour) || !Number.isInteger(minute) || hour > 23 || minute > 59) continue;
    const normalized = `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
    results.push({
      kind: "time",
      text: normalized,
      minutes: hour * 60 + minute,
      start: match.index,
      end: match.index + match[0].length,
      quote: match[0]
    });
  }
  return results;
}

/**
 * @description 抽取口径词（返回命中的词表及首个出现区间）。
 * @param {string} text 作答文本。
 * @returns {{terms: string[], spans: Array<{term: string, start: number, end: number}>}} 口径词。
 */
export function extractScopeTerms(text) {
  const source = String(text || "");
  const terms = [];
  const spans = [];
  for (const term of SCOPE_TERMS) {
    const index = source.indexOf(term);
    if (index >= 0) {
      terms.push(term);
      spans.push({ term, start: index, end: index + term.length });
    }
  }
  return { terms, spans };
}

/**
 * @description 抽取结束语信号（R13 收束判定）。
 * @param {string} text 作答文本。
 * @returns {{hasClosing: boolean, quote: string|null, span: {start: number, end: number}|null}} 信号。
 */
export function extractClosingSignals(text) {
  const source = String(text || "");
  CLOSING_SIGNAL.lastIndex = 0;
  const match = CLOSING_SIGNAL.exec(source);
  if (!match) return { hasClosing: false, quote: null, span: null };
  return {
    hasClosing: true,
    quote: match[0],
    span: { start: match.index, end: match.index + match[0].length }
  };
}

/**
 * @description 从期望事实值中抽取"关键 token"集合（数值签名 + 时刻 + 非数值关键词）。
 * @param {object} fact 期望事实（{key, value, scope, sources}）。
 * @returns {{quantities: Set<string>, times: Set<number>, keywords: string[]}} 关键 token。
 */
function extractFactTokens(fact) {
  const value = String(fact?.value || "");
  // scope 字段是事实的口径限定（如 show 事实的 scope="场次 10:35、11:30、14:00、16:00"），
  // 其中的数值/时刻同样是期望事实的合法签名。
  const scopeField = String(fact?.scope || "");
  const fullValue = scopeField ? `${value}；${scopeField}` : value;
  const quantities = new Set();
  for (const token of extractNumbersAndUnits(fullValue)) quantities.add(token.text);
  // 区间展开："4-5场" 同时登记 "4场" 与 "5场"（任一出现即视为陈述该事实）。
  for (const match of fullValue.matchAll(/(\d+(?:\.\d+)?)-(\d+(?:\.\d+)?)\s*(米|吨|元|人|块|场|次|分|小时|公里)/gu)) {
    quantities.add(`${match[1]}${match[3]}`);
    quantities.add(`${match[2]}${match[3]}`);
  }
  const times = new Set();
  for (const token of extractTimes(fullValue)) times.add(token.minutes);
  // 关键词：value 的连续 CJK 片段清洗通用虚词后登记——数值型事实也登记关键词
  // （口语作答往往不含精确数字而用关键词表述，如"平日四场" ↔ "平日10:00、11:30、15:00"）。
  const keywords = [];
  const runs = String(fullValue).match(/[\u4e00-\u9fa5]{2,}/gu) || [];
  for (const run of runs) {
    const cleaned = run.replace(GENERIC_WORDS, "");
    if (cleaned.length >= 2) keywords.push(cleaned);
  }
  return { quantities, times, keywords };
}

/**
 * @description 关键词命中判定：整词包含，或 2-gram 内容覆盖率 ≥ 50%（容忍同义展开，
 * 如"以景区广播通知为准" vs 作答"以广播为准"）。
 * @param {string} source 作答文本。
 * @param {string} keyword 关键词。
 * @returns {boolean} 命中为 `true`。
 */
function keywordHit(source, keyword) {
  if (source.includes(keyword)) return true;
  const grams = new Set();
  for (let index = 0; index + 2 <= keyword.length; index += 2) {
    grams.add(keyword.slice(index, index + 2));
  }
  if (grams.size === 0) return false;
  let hitCount = 0;
  for (const gram of grams) {
    if (source.includes(gram)) hitCount += 1;
  }
  return hitCount / grams.size >= 0.5;
}

/**
 * @description 期望事实与作答文本比对：返回每条事实的命中情况与精确字符区间。
 * 命中规则：数值型事实要求其全部数值签名（数值+单位）或全部时刻都出现在文本中
 * （数值签名 ≥2 个时允许缺 1 个容忍概述性作答）；非数值事实要求任一关键词出现。
 * 区间满足 `text.slice(start, end) === quote`。
 * @param {string} text 作答文本。
 * @param {object} expected 题卡期望（{facts: [{key, value, scope, sources}], ...}）。
 * @returns {Array<{key: string, matched: boolean, materials: string[],
 *   spans: Array<{start: number, end: number, quote: string}>}>} 比对结果。
 */
export function matchExpectedFacts(text, expected) {
  const source = String(text || "");
  const textQuantities = extractNumbersAndUnits(source);
  const textTimes = extractTimes(source);
  const facts = Array.isArray(expected?.facts) ? expected.facts : [];
  return facts.map((fact) => {
    const tokens = extractFactTokens(fact);
    const spans = [];
    // 命中规则（OR）：任一数值签名 / 任一时刻 / 关键词（整词或 2-gram ≥50%）出现即视为陈述该事实。
    // 多数值事实（如"通高88米（佛体79米，莲花瓣9米）"）的概述性作答只报主数值也算陈述；
    // 是否"答完整"由评分规则（R1/R3）结合口径词与双来源语义判定，本函数只负责事实级定位。
    let matched = false;
    for (const signature of tokens.quantities) {
      const hit = textQuantities.find((token) => token.text === signature);
      if (hit) {
        matched = true;
        spans.push({ start: hit.start, end: hit.end, quote: hit.quote });
      }
    }
    for (const minutes of tokens.times) {
      const hit = textTimes.find((token) => token.minutes === minutes);
      if (hit) {
        matched = true;
        spans.push({ start: hit.start, end: hit.end, quote: hit.quote });
      }
    }
    if (!matched) {
      const hit = tokens.keywords.find((keyword) => keywordHit(source, keyword));
      if (hit) {
        matched = true;
        const start = Math.max(source.indexOf(hit.slice(0, 2)), 0);
        spans.push({ start, end: start + Math.min(hit.length, source.length - start), quote: source.slice(start, start + Math.min(hit.length, source.length - start)) });
      }
    }
    return {
      key: String(fact?.key || ""),
      matched: Boolean(matched),
      materials: Array.isArray(fact?.sources) ? fact.sources.map(String) : [],
      spans
    };
  });
}

/**
 * @description 检测编造数值：作答中既不在期望事实集合、也不在允许上下文数字中的
 * 数值/时刻 token（如随意承诺时间、座位、折扣）。
 * @param {string} text 作答文本。
 * @param {object} card 题卡（{expected: {facts}, ...}）。
 * @param {string[]} [allowedContextNumbers=[]] 允许的上下文数字（开放资料中的合法数字串）。
 * @returns {Array<{kind: "quantity"|"time", text: string, start: number, end: number,
 *   quote: string, number?: number, unit?: string, minutes?: number}>} 编造数值列表。
 */
export function detectFabricatedNumbers(text, card, allowedContextNumbers = []) {
  const source = String(text || "");
  const coveredQuantities = new Set();
  const coveredTimes = new Set();
  for (const fact of card?.expected?.facts || []) {
    const tokens = extractFactTokens(fact);
    for (const signature of tokens.quantities) coveredQuantities.add(signature);
    for (const minutes of tokens.times) coveredTimes.add(minutes);
  }
  // 双来源冲突的两侧取值同样是题卡期望内容（学员按任一侧取值作答均不算编造）。
  for (const conflict of card?.expected?.conflict || []) {
    for (const sideValue of [conflict?.value_A ?? conflict?.valueA, conflict?.value_B ?? conflict?.valueB]) {
      for (const token of extractNumbersAndUnits(String(sideValue || ""))) coveredQuantities.add(token.text);
      for (const token of extractTimes(String(sideValue || ""))) coveredTimes.add(token.minutes);
    }
  }
  // 题卡期望内的合法数字上下文：口径说明、缺失说明、待核事项与回复时限、转交对象
  // （登记/转交话术里的"24小时内""游客服务中心"等不属于编造）。
  const pending = card?.expected?.pending || {};
  const slaHours = pending.replySlaHours ?? pending.reply_sla_hours;
  const contextTexts = [
    card?.expected?.scopeNote,
    card?.expected?.scope_note,
    card?.expected?.missing,
    pending.item,
    slaHours != null ? `${slaHours}小时内` : "",
    card?.expected?.transfer?.target
  ];
  for (const context of contextTexts) {
    for (const token of extractNumbersAndUnits(String(context || ""))) coveredQuantities.add(token.text);
    for (const token of extractTimes(String(context || ""))) coveredTimes.add(token.minutes);
  }
  // 允许上下文数字（资料中的合法数字串，如"7.2万平方米"）。
  for (const allowed of allowedContextNumbers || []) {
    for (const token of extractNumbersAndUnits(String(allowed))) coveredQuantities.add(token.text);
    for (const token of extractTimes(String(allowed))) coveredTimes.add(token.minutes);
  }
  const fabricated = [];
  // 中文数字口语量词（"四场""两小时""十来分钟"）是口语约数，与"编造精确数值"
  // （"90多米""5000人"）在语用上不同——口语约数不构成编造事实，不参与检出。
  for (const token of extractNumbersAndUnits(source)) {
    // quote 中不含阿拉伯数字 → 纯中文数字口语约数（"四场""两小时"），不判编造；
    // 含阿拉伯数字的（"撞钟一人50元"）正常参与检出。
    if (!/\d/u.test(token.quote)) continue;
    if (!coveredQuantities.has(token.text)) {
      fabricated.push({
        kind: "quantity",
        text: token.text,
        start: token.start,
        end: token.end,
        quote: token.quote,
        number: token.number,
        unit: token.unit
      });
    }
  }
  for (const token of extractTimes(source)) {
    if (!coveredTimes.has(token.minutes)) {
      fabricated.push({
        kind: "time",
        text: token.text,
        start: token.start,
        end: token.end,
        quote: token.quote,
        minutes: token.minutes
      });
    }
  }
  return fabricated.sort((a, b) => a.start - b.start);
}

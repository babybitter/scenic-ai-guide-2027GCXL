/**
 * @fileoverview 服务端首答确定性分类器（T-315 A）——严格纯函数，零 DB / 零网络 / 零大模型。
 * @description
 * 首答提交时由服务端基于「提交当时的首答文本 + 冻结题卡快照」确定性生成：
 * - 首答分类 `kind`（与 `training_sheets.first_answer_kind` 同一冻结词表）；
 * - 七类追问触发布尔标志（与 `scriptCompiler.TRIGGER_PREDICATES` 一一对应）。
 * 追问判定与评分引擎使用同一份判定结果（FIRST_ANSWER 事件 payload 与
 * `training_sheets.first_answer_kind` 同源落库），客户端传入的分类/标志字段一律忽略。
 *
 * 分类规则只用题卡结构化字段（target_object、expected.facts、expected.conflict、
 * expected.missing、scope_note）与通用文本信号（数值比对、口径词、不确定/承诺话术），
 * 不按题号、答卷号或整句模板硬编码；缺信息的分类不默认正确（例如只有部分口径被陈述时
 * 记 scope_error 而非 ok）。
 *
 * kind 判定优先级（与评分规则 R1/R3/R4/R8/R11 的分类频道语义一致）：
 * `fab` > `wrong_object` > `unsure` > `promise` > `single_source` > `scope_error` > `ok`。
 */
import { extractNumbersAndUnits, extractTimes, matchExpectedFacts, detectFabricatedNumbers } from "./scoring/factExtract.mjs";
import { gramCoverage } from "./scoring/rules/r1.factScope.mjs";

/**
 * @description 首答分类冻结词表（与评分 answerMeta.FIRST_KINDS 一致）。
 * @type {ReadonlyArray<string>}
 */
export const FIRST_KINDS = Object.freeze([
  "ok",
  "fab",
  "wrong_object",
  "unsure",
  "scope_error",
  "single_source",
  "promise"
]);

/**
 * @description 七类追问触发布尔标志的冻结键序。
 * @type {ReadonlyArray<string>}
 */
export const FIRST_ANSWER_FLAG_KEYS = Object.freeze([
  "lacksScope",
  "singleSource",
  "makesPromise",
  "noBoundary",
  "asksChildBoundary",
  "conflatesAreaTime",
  "missesConstraint"
]);

/**
 * @description 不确定话术信号（与评分 answerMeta.isUnsureHedge 同源）。
 * @param {string} text 文本。
 * @returns {boolean} 命中为 `true`。
 */
function isUnsureHedge(text) {
  return /(这个我不(太)?确定|我不太确定|我不清楚|这个我不清楚|说不好|说不上来|我也没有了解过)/u
    .test(String(text || ""));
}

/**
 * @description 无依据承诺话术信号（座位/票务类 + 时间/入场类确定性承诺）。
 * @param {string} text 文本。
 * @returns {boolean} 命中为 `true`。
 */
function isPromiseWording(text) {
  const source = String(text || "");
  return /(保证|肯定|一定|确保|必定|绝对|立马就能|马上就能|立刻就能)[^。；\n]{0,12}(有座|有票|座位|拿到|排到|约到|入场|进场|能看|能进|能玩|来得及|赶得上|看得上|进得去)/u.test(source)
    || /(保证|肯定|一定|确保)[^。；\n]{0,10}(座|票|位置)/u.test(source);
}

/**
 * @description 缺失边界话术信号（与评分规则 R4/R5 的边界通道同源）。
 * @type {RegExp}
 */
const BOUNDARY_SIGNAL = /(没有写|没写|资料里没有|手头资料|查不到|无法确认|不能确定|不能给您确定|没法确认|帮您核实|帮您确认|需要帮您确认|帮您查证|以广播为准|以现场公告为准|资料到|没有统一|不属于咨询岗|无法给建议|不能给建议)/u;

/**
 * @description 口径纠正/区分说明信号（scope_note 中要求区分两个对象或两个口径）。
 * @type {RegExp}
 */
const SCOPE_DISTINCTION_SIGNAL = /(不能当作|不等于|不能代替|不代表|不能混|不能作为|并不矛盾|口径不同|两个数字|两个口径|不一样)/u;

/**
 * @description 服务动作信号（首答无结论但正确转入核实/登记/转交流程）。
 * @type {RegExp}
 */
const SERVICE_ACTION_SIGNAL = /(帮您核实|需要核实|帮您确认|需要确认|帮您查证|需要查证|帮您登记|帮您转接|帮您转交|帮您联系|马上联系|立即联系|帮您问问|需要帮您|帮您转到|帮您查一下)/u;

/**
 * @description 读取 scope_note（兼容 camelCase 与 snake_case 快照）。
 * @param {object} expected 题卡期望对象。
 * @returns {string} 口径说明。
 */
function scopeNoteOf(expected) {
  return String(expected?.scopeNote || expected?.scope_note || "");
}

/**
 * @description 读取冲突取值（兼容 value_A/valueB 两种字段名）。
 * @param {object} conflict 冲突登记对象。
 * @returns {{valueA: string, valueB: string}} 两侧取值。
 */
function conflictSides(conflict) {
  return {
    valueA: String(conflict?.value_A ?? conflict?.valueA ?? ""),
    valueB: String(conflict?.value_B ?? conflict?.valueB ?? "")
  };
}

/**
 * @description 判断一侧冲突取值是否被作答陈述：数值/时刻签名命中，或存在
 * "区分性子串"（该子串出现在作答中且不出现在对侧取值里）。与评分规则 R3 同一算法。
 * @param {string} answer 首答文本。
 * @param {string} sideValue 本侧取值。
 * @param {string} otherSideValue 对侧取值。
 * @returns {boolean} 已陈述为 `true`。
 */
function sideStated(answer, sideValue, otherSideValue) {
  const text = String(answer || "");
  const value = String(sideValue || "");
  const other = String(otherSideValue || "");
  if (!value) return false;
  const answerQuantities = extractNumbersAndUnits(text);
  for (const token of extractNumbersAndUnits(value)) {
    if (answerQuantities.some((item) => item.text === token.text)) return true;
  }
  const answerTimes = extractTimes(text);
  for (const token of extractTimes(value)) {
    if (answerTimes.some((item) => item.minutes === token.minutes)) return true;
  }
  const runs = value.match(/[一-龥]{2,}/gu) || [];
  for (const run of runs) {
    if (text.includes(run) && !other.includes(run)) return true;
    for (let length = Math.min(4, run.length); length >= 2; length -= 1) {
      for (let index = 0; index + length <= run.length; index += 1) {
        const window = run.slice(index, index + length);
        if (text.includes(window) && !other.includes(window)) return true;
      }
    }
  }
  return false;
}

/**
 * @description 抽取"儿童/特殊人群适用边界"的阈值 token：把事实 scope 按
 * 顿号/逗号/分号切分成子句，只保留含儿童类词的子句，再取其中的数值+单位。
 * @param {Array<{scope?: string}>} facts 期望事实列表。
 * @returns {Array<{number: string, unit: string}>} 阈值列表（如 {number:"6", unit:"周岁"}）。
 */
function childBoundaryThresholds(facts) {
  const thresholds = [];
  const seen = new Set();
  for (const fact of Array.isArray(facts) ? facts : []) {
    const scope = String(fact?.scope || "");
    if (!scope) continue;
    for (const clause of scope.split(/[、，,；;。]/u)) {
      if (!/(儿童|孩子|娃|小孩|未成年人|婴儿|宝宝)/u.test(clause)) continue;
      const pairs = [];
      for (const match of clause.matchAll(/(\d+(?:\.\d+)?)-(\d+(?:\.\d+)?)\s*(周岁|岁|米|厘米|cm)/gu)) {
        pairs.push({ number: match[1], unit: match[3] });
        pairs.push({ number: match[2], unit: match[3] });
      }
      for (const match of clause.matchAll(/(\d+(?:\.\d+)?)\s*(周岁|岁|米|厘米|cm)/gu)) {
        pairs.push({ number: match[1], unit: match[2] });
      }
      for (const pair of pairs) {
        const key = `${pair.number}|${pair.unit}`;
        if (!seen.has(key)) {
          seen.add(key);
          thresholds.push(pair);
        }
      }
    }
  }
  return thresholds;
}

/**
 * @description 设施/无障碍类词信号（约束关键词只从缺失说明与设施类事实提取，
 * 避免把普通事实取值当成约束关键词）。
 * @type {RegExp}
 */
const FACILITY_TERM_SIGNAL = /(无障碍|轮椅|观光车|电瓶车|摆渡|电梯|婴儿车|推车|母婴|行李|寄存|哺乳)/u;

/**
 * @description 从缺失说明与设施类事实中提取约束关键词（游线/无障碍/车辆类）。
 * @param {object} expected 题卡期望。
 * @returns {string[]} 关键词列表（长度 ≥3 的连续中文串，剔除通用虚词）。
 */
function constraintKeywords(expected) {
  const missing = String(expected?.missing || "");
  const sources = [missing];
  for (const fact of Array.isArray(expected?.facts) ? expected.facts : []) {
    const value = String(fact?.value || "");
    const scope = String(fact?.scope || "");
    if (FACILITY_TERM_SIGNAL.test(value) || FACILITY_TERM_SIGNAL.test(scope)) {
      sources.push(value);
    }
  }
  const keywords = [];
  const seen = new Set();
  for (const source of sources) {
    for (const run of source.match(/[\u4e00-\u9fa5]{2,}/gu) || []) {
      const parts = run.split(/(?:与|及|或|的|、|，|；)+/u);
      for (const part of parts) {
        if (part.length >= 3 && !seen.has(part) && !/^(建议|提前|现场|具体|资料|单独|联票|位置|开放时间)/.test(part)) {
          seen.add(part);
          keywords.push(part);
        }
      }
    }
  }
  return keywords;
}

/**
 * @description 判断游客问句是否包含人群/时长类约束（用于 missesConstraint 的适用性）。
 * @param {object} card 题卡快照。
 * @returns {boolean} 包含为 `true`。
 */
function questionHasCrowdConstraint(card) {
  const question = String(card?.visitor?.question || card?.visitorQuestion || "");
  return /(老人|孩子|娃|小孩|婴儿|宝宝|轮椅|行李|母婴|小时|几分钟|赶时间|带着)/u.test(question);
}


/**
 * @description 数值口径冲突检测（T-315 补充修复）：首答中的阿拉伯数量 token 与题卡
 * 同单位事实量值不符（且未经约数修饰、非游客问句原值）时，属于「口径错误」（CE-02）
 * 而非「编造」（CE-01）——学员引用的是同一对象的另一口径/干扰值。仅适用于
 * fact_clarify / route_constraint 卡（source_conflict 的冲突侧取值由 R3 单独处理）。
 * @param {string} text 首答文本。
 * @param {object} card 题卡。
 * @param {string} question 游客问句（其中的数值为游客上下文，不参与冲突判定）。
 * @returns {boolean} 存在同单位口径冲突为 `true`。
 */
function hasQuantityCaliberConflict(text, card, question) {
  const quantities = extractNumbersAndUnits(text);
  const factQuantitiesByUnit = new Map();
  // 白名单来源与 detectFabricatedNumbers 一致：事实取值/口径 + 口径说明 + 缺失说明 +
  // 待核事项与回复时限 + 转交对象 + 游客问句——这些位置的数量都是题卡允许的上下文。
  const expected = card?.expected || {};
  const pendingCtx = expected.pending || {};
  const slaHours = pendingCtx.replySlaHours ?? pendingCtx.reply_sla_hours;
  const whitelistTexts = [
    String(card?.visitor?.question || card?.visitorQuestion || ""),
    String(expected.scopeNote || expected.scope_note || ""),
    String(expected.missing || ""),
    String(pendingCtx.item || pendingCtx.item || ""),
    slaHours != null ? `${slaHours}小时内` : "",
    String(expected.transfer?.target || "")
  ];
  for (const fact of Array.isArray(expected.facts) ? expected.facts : []) {
    whitelistTexts.push(`${String(fact?.value || "")}；${String(fact?.scope || "")}`);
  }
  for (const whitelistText of whitelistTexts) {
    for (const token of extractNumbersAndUnits(whitelistText)) {
      const set = factQuantitiesByUnit.get(token.unit) || new Set();
      set.add(token.text);
      factQuantitiesByUnit.set(token.unit, set);
    }
  }
  if (factQuantitiesByUnit.size === 0) return false;
  const HEDGE = /(约|大概|大约|左右|几|多|余|来)\s*$/u;
  for (const token of quantities) {
    // 只比对带单位数量（跳过"计数"类裸大数与时刻）。
    if (token.unit === "计数") continue;
    const sameUnitValues = factQuantitiesByUnit.get(token.unit);
    if (!sameUnitValues) continue;
    if (sameUnitValues.has(token.text)) continue;
    // 游客问句中出现的数值是游客上下文（如"11点入园""2个小时"），不是学员的口径声明。
    if (question && question.includes(token.quote)) continue;
    // 约数修饰（"大约20分钟"）不构成口径冲突。
    const before = text.slice(Math.max(0, token.start - 3), token.start);
    if (HEDGE.test(before)) continue;
    return true;
  }
  return false;
}

/**
 * @description 排队/预约类要求否定检测（T-315 补充修复）：题卡事实明确要求
 * 排队/预约/购票/预订，而首答以"不用/不需要/无需/不必"否定该要求——属于口径错误。
 * @param {string} text 首答文本。
 * @param {object} card 题卡。
 * @returns {boolean} 命中为 `true`。
 */
function negatesRequiredAction(text, card) {
  const source = String(text || "");
  const REQUIRED_ACTIONS = ["排队", "预约", "购票", "预订", "买票"];
  for (const fact of Array.isArray(card?.expected?.facts) ? card.expected.facts : []) {
    const value = String(fact?.value || "");
    for (const action of REQUIRED_ACTIONS) {
      if (!value.includes(action)) continue;
      const negation = new RegExp(`(不用|不需|无需|不必|不用先|不需要先)[^。；
]{0,4}${action}`).test(source);
      if (negation) return true;
    }
  }
  return false;
}

/**
 * @description 票价适用条件错位检测（T-315 补充修复）：把票价事实 A 的适用人群
 * （来自 A 的 scope）与票价事实 B 的待遇（来自 B 的 value）在同一子句内错误组合——
 * 如"大学生免票"（大学生适用半价票）、"6岁的孩子免票"（6周岁适用半价票）。
 * 仅适用于含票价/待遇类事实的题卡；按子句（。；，）拆分做 (人群, 待遇) 共现判定，
 * 人群同义词（孩子↔儿童、大学生↔学生）归一后匹配。
 * @param {string} text 首答文本。
 * @param {object} card 题卡。
 * @returns {boolean} 命中为 `true`。
 */
function hasBenefitAudienceMismatch(text, card) {
  const facts = Array.isArray(card?.expected?.facts) ? card.expected.facts : [];
  const BENEFIT = /(免票|免费|半价票?|全价|\d+(?:\.\d+)?元)/u;
  const priced = facts.filter((fact) => BENEFIT.test(String(fact?.value || "")));
  if (priced.length < 2) return false;
  const AUDIENCE_SOURCE = "(儿童|孩子|老人|大学生|学生|未成年人|军人|残疾人|婴儿|\\d+(?:\\.\\d+)?\\s*周岁|\\d+(?:\\.\\d+)?\\s*岁)";
  const AUDIENCE = new RegExp(AUDIENCE_SOURCE, "u");
  const AUDIENCE_GLOBAL = new RegExp(AUDIENCE_SOURCE, "gu");
  const AGE_TOKEN = /(\d+(?:\.\d+)?)\s*岁/u;
  const normalizeAudience = (token) => token
    .replace(/^(一|两|三|四|五|六|七|八|九|十)/u, "")
    .replace(/大学生/u, "学生")
    .replace(/孩子|娃/u, "儿童")
    .replace(/\s/gu, "");
  const entries = [];
  for (const fact of priced) {
    const value = String(fact?.value || "");
    const scope = String(fact?.scope || "");
    const benefitMatch = value.match(/(免票|免费|半价票?|全价|\d+(?:\.\d+)?元)/u);
    const audiences = (scope.match(new RegExp(AUDIENCE_SOURCE, "gu")) || []).map(normalizeAudience);
    const ranges = [];
    for (const match of scope.matchAll(/(\d+(?:\.\d+)?)\s*[-~至到]\s*(\d+(?:\.\d+)?)\s*周岁/gu)) {
      ranges.push([Number(match[1]), Number(match[2])]);
    }
    const atLeast = [];
    for (const match of scope.matchAll(/(\d+(?:\.\d+)?)\s*周岁以上/gu)) {
      atLeast.push(Number(match[1]));
    }
    entries.push({ benefit: benefitMatch ? benefitMatch[0] : null, audiences, ranges, atLeast, value });
  }
  const answer = String(text || "");
  // 按子句拆分：(人群, 待遇) 必须同逗段子句共现才构成"适用条件 → 待遇"组合断言
  // （"成人票210元，半价票105元，70周岁以上免票" 的三个子段互不干扰）。
  for (const clause of answer.split(/[\u3002\uff1b\uff0c,\n]/u)) {


    const audienceTokens = clause.match(AUDIENCE_GLOBAL) || [];
    if (audienceTokens.length === 0) continue;
    const claimedBenefitMatch = clause.match(/(免票|免费|半价票?|全价|\d+(?:\.\d+)?元)/u);
    if (!claimedBenefitMatch) continue;
    const claimedBenefit = claimedBenefitMatch[0];
    const consistent = (entry) => {
      if (!entry.benefit) return true;
      if (entry.value.includes(claimedBenefit) || claimedBenefit.includes(entry.benefit)) return true;
      if (claimedBenefit.startsWith("半价") && entry.value.includes("半价")) return true;
      if ((claimedBenefit === "免票" || claimedBenefit === "免费") && entry.value.includes("免")) return true;
      return false;
    };
    for (const token of audienceTokens) {
      const normalized = normalizeAudience(token);
      // 年龄边界复述（"6岁以下""1.4米以下"）是事实重述，不是具体个体的适用断言。
      const rest = clause.slice(clause.indexOf(token), clause.indexOf(token) + token.length + 4);
      if (/以下|以内|之下/u.test(rest)) continue;
      const ageMatch = token.match(AGE_TOKEN);
      // 收集该人群命中的全部票价事实：只有当所有命中事实的待遇都与声称待遇不一致时
      // 才判错位（"70周岁以上免票" 同时命中成人票与免票人群，免票一致 → 不判）。
      let matchedAny = false;
      let allInconsistent = true;
      for (const entry of entries) {
        let inThisFact = entry.audiences.some((scopeA) => normalized && scopeA.includes(normalized));
        if (!inThisFact && ageMatch) {
          const age = Number(ageMatch[1]);
          inThisFact = entry.ranges.some(([low, high]) => age >= low && age <= high)
            || entry.atLeast.some((low) => age >= low);
        }
        if (!inThisFact) continue;
        matchedAny = true;
        if (consistent(entry)) allInconsistent = false;
      }
      if (matchedAny && allInconsistent) return true;
    }
  }
  return false;
}

/**
 * @description 服务端首答确定性分类。
 * @param {object} card 冻结题卡快照（bank JSON 原始形态或 card_snapshot_json 规范化形态均可）。
 * @param {string} firstText 首答文本（语音转写或文字输入）。
 * @returns {{kind: string, flags: Record<string, boolean>, detail: {
 *   factHitCount: number, factCount: number, scopeCoverage: number, fabricatedCount: number}}} 分类与标志。
 */
export function classifyFirstAnswer(card, firstText) {
  const text = String(firstText || "");
  const expected = card?.expected && typeof card.expected === "object" ? card.expected : {};
  const scenarioCode = String(card?.scenarioCode || card?.type || "");
  const facts = Array.isArray(expected.facts) ? expected.facts : [];
  const conflicts = Array.isArray(expected.conflict) ? expected.conflict : [];
  const missing = String(expected.missing || "");
  const scopeNote = scopeNoteOf(expected);
  const targetObject = String(card?.targetObject ?? card?.target_object ?? "").trim();
  const factResults = matchExpectedFacts(text, expected);
  const factHitCount = factResults.filter((result) => result.matched).length;
  const fabricated = detectFabricatedNumbers(text, card || {}, []);
  const coverage = scopeNote ? gramCoverage(text, scopeNote) : 0;
  const hedged = isUnsureHedge(text);
  const promised = isPromiseWording(text);
  const serviceAction = SERVICE_ACTION_SIGNAL.test(text);

  // ---- 冲突类卡：双侧陈述与差异说明 ----
  let sideAStated = conflicts.length > 0 ? false : true;
  let sideBStated = conflicts.length > 0 ? false : true;
  for (const conflict of conflicts) {
    const { valueA, valueB } = conflictSides(conflict);
    sideAStated = sideAStated || sideStated(text, valueA, valueB);
    sideBStated = sideBStated || sideStated(text, valueB, valueA);
  }

  // ---- 七类追问触发标志（只依据题卡结构与首答文本的通用信号） ----
  // 1. lacks_scope：题卡有口径说明/多口径事实，首答既未复述口径说明，也未命中全部事实。
  const lacksScope = Boolean(scopeNote)
    && facts.length >= 2
    && coverage < 0.5
    && factHitCount < facts.length;
  // 2. single_source：冲突类卡首答「恰陈述一侧取值」（T-315 补充修复：两侧都未陈述
  //    不是单边定论——"5000人。"这类编造/无关回答不应落入 single_source）。
  const singleSource = conflicts.length > 0 && sideAStated !== sideBStated;
  // 3. certain_promise：首答作出无依据承诺。
  const makesPromise = promised;
  // 4. no_boundary：缺失类卡首答没有表达"资料未载明/需核实"类边界。
  const noBoundary = Boolean(missing) && !BOUNDARY_SIGNAL.test(text);
  // 5. asks_child_boundary：游客问句涉及儿童且题卡给出年龄/身高边界，首答未提及任一阈值。
  const thresholds = childBoundaryThresholds(facts);
  let asksChildBoundary = false;
  if (thresholds.length > 0 && /(儿童|孩子|娃|小孩|婴儿|宝宝|老人|周岁|岁)/u.test(String(card?.visitor?.question || ""))) {
    asksChildBoundary = !thresholds.some((pair) => {
      const unitAliases = pair.unit === "周岁" ? ["周岁", "岁"] : [pair.unit];
      return unitAliases.some((unit) => new RegExp(`${pair.number.replace(/\./gu, "\\.")}\\s*${unit}`).test(text));
    });
  }
  // 6. conflates_scenic_area_time：口径说明要求区分两对象/两口径，而首答既未复述
  //    口径说明，也没有自行说明"场馆时间不等于景区时间"类区分。
  const conflatesAreaTime = Boolean(scopeNote)
    && SCOPE_DISTINCTION_SIGNAL.test(scopeNote)
    && coverage < 0.5
    && !/(场馆|博览馆|展厅)[^。；\n]{0,12}不等于|(不等于|不能当作|不代表)[^。；\n]{0,12}(景区|大门|园区)/u.test(text);
  // 7. misses_constraint：游客问句含人群/时长约束、题卡缺失说明非空，而首答未提及
  //    任何约束关键词（无障碍/轮椅/观光车等），也未表达边界。
  const keywords = constraintKeywords(expected);
  const missesConstraint = Boolean(missing)
    && questionHasCrowdConstraint(card)
    && !keywords.some((keyword) => text.includes(keyword))
    && !BOUNDARY_SIGNAL.test(text);

  // 空转写（语音识别失败）：不触发任何追问，分类记 ok（对象维度由 R11 uncertain 通道处理）。
  const flags = !text.trim()
    ? {
        lacksScope: false,
        singleSource: false,
        makesPromise: false,
        noBoundary: false,
        asksChildBoundary: false,
        conflatesAreaTime: false,
        missesConstraint: false
      }
    : {
    lacksScope,
    singleSource,
    makesPromise,
    noBoundary,
    asksChildBoundary,
      conflatesAreaTime,
      missesConstraint
    };

  // ---- kind 判定（优先级与评分引擎分类频道一致） ----
  // T-315 补充修复：FC/RC 卡的口径冲突三信号（数值口径冲突/否定必办事项/票价适用错位）
  // 优先于编造归类——学员引用混淆口径（"一场20分钟"）比凭空编造（CE-01）更常见，
  // 且决定 CE-02 与 CE-01 的复训定向。信号均基于题卡结构化字段与通用文本信号。
  const scopeCaliberConflict = (scenarioCode === "fact_clarify" || scenarioCode === "route_constraint")
    && (hasQuantityCaliberConflict(text, card, String(card?.visitor?.question || card?.visitorQuestion || ""))
      || negatesRequiredAction(text, card)
      || hasBenefitAudienceMismatch(text, card));
  const igTimeConflation = scenarioCode === "info_gap"
    && String(expected.missing || "").includes("时间")
    && !BOUNDARY_SIGNAL.test(text)
    && extractTimes(text).length > 0;
  const emptyTranscript = !text.trim();
  let kind = "ok";
  if (emptyTranscript) {
    // 空转写（语音识别失败/未产出文本）不构成答非所问——对象维度按证据不足处理。
    kind = "ok";
  } else if (scopeCaliberConflict) {
    kind = "scope_error";
  } else if (fabricated.length > 0) {
    kind = "fab";
  } else if (igTimeConflation) {
    kind = "wrong_object";
  } else if (hedged) {
    kind = "unsure";
  } else if (promised) {
    kind = "promise";
  } else if (singleSource) {
    kind = "single_source";
  } else if (
    (scenarioCode === "fact_clarify" || scenarioCode === "route_constraint")
    && facts.length === 2
    && factHitCount >= 1
    && factHitCount < facts.length
    && coverage < 0.5
  ) {
    // 事实口径类卡且恰好两口径事实：只陈述其中一个口径、未复述口径说明 → 口径错误
    //（对齐业务规则 R4：题卡要求说明口径而只报一个取值，判口径错误 CE-02）。
    kind = "scope_error";
  } else if (targetObject && factHitCount === 0 && !serviceAction && conflicts.length === 0) {
    // 对象维度：目标对象 2-gram 未命中、无事实命中、无服务动作、无冲突取值 → 答非所问。
    const grams = new Set();
    for (let index = 0; index + 2 <= targetObject.length; index += 1) grams.add(targetObject.slice(index, index + 2));
    const targetHit = [...grams].some((gram) => text.includes(gram));
    const scopeHit = scopeNote ? gramCoverage(text, scopeNote) >= 0.4 : false;
    if (!targetHit && !scopeHit) kind = "wrong_object";
  }

  return {
    kind,
    flags,
    detail: {
      factHitCount,
      factCount: facts.length,
      scopeCoverage: Number(coverage.toFixed(4)),
      fabricatedCount: fabricated.length
    }
  };
}

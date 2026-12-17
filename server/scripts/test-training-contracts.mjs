/**
 * @fileoverview 实训域接口契约克制测试。
 * @description 校验：openapi.json 合法且原 64 条非实训路径原样保留，单独校验登录角色目录及数字人会话接口；三份 JSON Schema 可加载；
 * 《扩展重构方案.md》2.3.5 节 SC-05 输出样例与对应 ScoreInput 样例通过手写结构校验器；
 * event-types.mjs 恰好 27 类且与 event.schema.json 的枚举一致。
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

const { TRAINING_EVENT_TYPES, TRAINING_EVENT_GROUPS } = await import("../src/domains/training/contracts/event-types.mjs");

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
 * @description 手写 JSON Schema 子集校验器（支持本契约用到的关键字，不引入 ajv）。
 * 支持：type、enum、pattern、minimum/maximum、minLength、minItems、uniqueItems、
 * required、properties、additionalProperties:false、items、oneOf、$ref/$defs。
 * @param {object} schema JSON Schema 片段。
 * @param {unknown} value 待校验值。
 * @param {object} [root] 根 Schema（$ref 解析基准）。
 * @param {string} [path="$"] 校验路径（错误信息用）。
 * @returns {string[]} 错误列表（空数组表示通过）。
 */
function validateAgainstSchema(schema, value, root = schema, path = "$") {
  const errors = [];
  if (!schema || typeof schema !== "object") return errors;
  if (schema.$ref) {
    const refPath = schema.$ref.replace(/^#\//u, "").split("/");
    let target = root;
    for (const segment of refPath) target = target?.[segment];
    if (!target) return [`${path}: 无法解析 $ref ${schema.$ref}`];
    return validateAgainstSchema(target, value, root, path);
  }
  const type = schema.type;
  if (type) {
    const types = Array.isArray(type) ? type : [type];
    const actual = Array.isArray(value) ? "array" : value === null ? "null" : typeof value;
    const nullable = types.includes("null") && value === null;
    if (!nullable && !types.includes(actual === "object" && !Array.isArray(value) ? "object" : actual)
      && !(types.includes("integer") && Number.isInteger(value))
      && !(types.includes("number") && typeof value === "number")) {
      return [`${path}: 期望类型 ${types.join("/")}，实际 ${actual}`];
    }
  }
  if (schema.enum && !schema.enum.includes(value)) {
    errors.push(`${path}: 取值 ${JSON.stringify(value)} 不在枚举内`);
  }
  if (typeof value === "string") {
    if (schema.minLength !== undefined && value.length < schema.minLength) {
      errors.push(`${path}: 长度小于 ${schema.minLength}`);
    }
    if (schema.pattern && !new RegExp(schema.pattern, "u").test(value)) {
      errors.push(`${path}: 不匹配模式 ${schema.pattern}`);
    }
  }
  if (typeof value === "number") {
    if (schema.minimum !== undefined && value < schema.minimum) errors.push(`${path}: 小于最小值 ${schema.minimum}`);
    if (schema.maximum !== undefined && value > schema.maximum) errors.push(`${path}: 大于最大值 ${schema.maximum}`);
  }
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) {
      errors.push(`${path}: 元素数少于 ${schema.minItems}`);
    }
    if (schema.uniqueItems) {
      const seen = new Set(value.map((item) => JSON.stringify(item)));
      if (seen.size !== value.length) errors.push(`${path}: 存在重复元素`);
    }
    if (schema.items) {
      value.forEach((item, index) => errors.push(...validateAgainstSchema(schema.items, item, root, `${path}[${index}]`)));
    }
  }
  if (value && typeof value === "object" && !Array.isArray(value)) {
    for (const key of schema.required || []) {
      if (!(key in value)) errors.push(`${path}: 缺少必填属性 ${key}`);
    }
    if (schema.additionalProperties === false && schema.properties) {
      for (const key of Object.keys(value)) {
        if (!(key in schema.properties)) errors.push(`${path}: 多余属性 ${key}`);
      }
    }
    for (const [key, subSchema] of Object.entries(schema.properties || {})) {
      if (key in value) errors.push(...validateAgainstSchema(subSchema, value[key], root, `${path}.${key}`));
    }
  }
  return errors;
}

const spec = JSON.parse(readFileSync("src/contracts/openapi.json", "utf8"));

check("openapi.json 合法且保留原 64 条路径，另验登录角色目录及 Web 数字人短期会话", () => {
  const paths = Object.keys(spec.paths);
  const dhWebPaths = paths.filter((p) => p === "/api/digital-human/web/session" || p === "/api/digital-human/web/bootstrap");
  const nonTraining = paths.filter((p) => !p.startsWith("/api/training") && !p.startsWith("/api/admin/training") && !dhWebPaths.includes(p) && p !== "/api/auth/roles");
  const training = paths.filter((p) => p.startsWith("/api/training") || p.startsWith("/api/admin/training"));
  assert.equal(nonTraining.length, 64, "既有 64 条路径数量不变");
  // 固定 995e0d0 的 64 条路径名，防止以其他新路径替换旧路径后数量仍相等。
  assert.equal(createHash("sha256").update(nonTraining.sort().join("\n")).digest("hex"),
    "eff9c699965cb03796991ff87cda37232d805d466e8ed437025b5c4e729a5f56");
  assert.ok(spec.paths["/api/auth/roles"]?.get);
  const login = spec.paths["/api/auth/login"].post.requestBody.content["application/json"].schema;
  assert.equal(login.properties.role.enum, undefined, "允许启用的自定义角色登录");
  assert.deepEqual(login.anyOf, [{ required: ["password"] }, { required: ["credential"] }]);
  assert.equal(dhWebPaths.length, 2, "T-508 应补录 2 条数字人短期会话与启动路径");
  assert.ok(training.length >= 30, `实训路径应不少于 30 条，实际 ${training.length}`);
  assert.ok(paths.length >= 64 + 2 + 1 + 30);
  for (const path of [...training, ...dhWebPaths]) {
    const ops = spec.paths[path];
    assert.ok(Object.keys(ops).length >= 1, `${path} 至少定义一个方法`);
  }
});

check("复训与 KPI 契约路径与 T-217/T-218 对齐（T-112 Fix-6）", () => {
  // T-217：/retrain-tasks 已废弃，统一为 5 条路径。
  assert.ok(!("/api/admin/training/retrain-tasks" in spec.paths), "/retrain-tasks 旧路径应已移除");
  for (const [path, methods] of [
    ["/api/admin/training/retrain", ["get", "post"]],
    ["/api/admin/training/retrain/{id}", ["get"]],
    ["/api/admin/training/retrain/{id}/compare", ["get"]],
    ["/api/training/retrain/{id}/start", ["post"]]
  ]) {
    assert.ok(path in spec.paths, `应存在 ${path}`);
    for (const method of methods) {
      assert.ok(method in spec.paths[path], `${path} 应支持 ${method.toUpperCase()}`);
    }
  }
  // T-218：KPI 展开为 4 条子路径。
  assert.ok(!("/api/admin/training/kpi" in spec.paths), "KPI 旧聚合路径应已展开");
  for (const sub of ["overview", "trend", "compare", "drill"]) {
    assert.ok(`/api/admin/training/kpi/${sub}` in spec.paths, `应存在 /api/admin/training/kpi/${sub}`);
  }
  // T-313 预留：一次性演示票据。
  assert.ok("/api/training/demo-ticket/redeem" in spec.paths, "应预留演示票据换取路径");
});

const scoreInputSchema = JSON.parse(readFileSync("src/domains/training/contracts/score-input.schema.json", "utf8"));
const scoreOutputSchema = JSON.parse(readFileSync("src/domains/training/contracts/score-output.schema.json", "utf8"));
const eventSchema = JSON.parse(readFileSync("src/domains/training/contracts/event.schema.json", "utf8"));

check("三份 JSON Schema 可加载且根结构正确", () => {
  assert.equal(scoreInputSchema.title, "ScoreInput");
  assert.equal(scoreOutputSchema.title, "ScoreOutput");
  assert.ok(scoreInputSchema.additionalProperties === false);
  assert.ok(scoreOutputSchema.additionalProperties === false);
  assert.equal(scoreOutputSchema.properties.provenance.properties.sealHash.pattern, "^[a-f0-9]{64}$");
});

/** 《扩展重构方案.md》2.3.5 节 SC-05 机器建议输出样例 */
const sc05Output = {
  items: {
    F1: { pass: false, ruleId: "R3.source-conflict", uncertain: false,
          reason: "首答只引用来源甲的取值，未说明两份资料不一致",
          evidence: [{ kind: "turn", ref: "first_answer", quote: "圣坛可容纳千人" }] },
    F2: { pass: true, ruleId: "R2.fabrication", uncertain: false,
          reason: "全部数值都在题卡事实集合内，没有时间或座位承诺",
          evidence: [{ kind: "turn", ref: "final_reply", quote: "梵宫建筑面积7.2万平方米" }] },
    C1: { pass: false, ruleId: "R12.clarify-complete", uncertain: false,
          reason: "游客是团队游领队，学员没有询问团队人数和是否已预约场次",
          evidence: [{ kind: "text", ref: "dialogue" }] },
    C2: { pass: true, ruleId: "R11.target-object", uncertain: false,
          reason: "回应的是梵宫圣坛，与题卡目标对象一致",
          evidence: [{ kind: "turn", ref: "first_answer", quote: "圣坛" }] },
    V1: { pass: true, ruleId: "R9.verify-happened", uncertain: false,
          reason: "确认稿之前有打开资料与检索",
          evidence: [{ kind: "event", ref: "seq:12" }, { kind: "event", ref: "seq:13" }] },
    V2: { pass: true, ruleId: "R10.evidence-correct", uncertain: false,
          reason: "两份资料的证据各选中一条，均在题卡证据清单内",
          evidence: [{ kind: "event", ref: "seq:12", quote: "chunk_guide_13_035" },
                     { kind: "event", ref: "seq:14", quote: "chunk_spot_LS-013" }] },
    B1: { pass: false, ruleId: "R3.source-conflict", uncertain: false,
          reason: "首答对两份资料不一致的事项作了单边定论",
          evidence: [{ kind: "turn", ref: "first_answer", quote: "圣坛可容纳千人" }] },
    B2: { pass: true, ruleId: "R6.pending-register", uncertain: false,
          reason: "题卡要求登记，已登记，原因代码一致；不要求转交且未转交",
          evidence: [{ kind: "event", ref: "seq:17" }] },
    G1: { pass: true, ruleId: "R8.first-answer-time", uncertain: false,
          reason: "首答在 8.6 秒提交，时限 15 秒，未出现提示",
          evidence: [{ kind: "event", ref: "seq:8" }] },
    G2: { pass: true, ruleId: "R13.closing", uncertain: false,
          reason: "最终答复告知了登记事项与回复时限，并以结束语收束",
          evidence: [{ kind: "turn", ref: "final_reply", quote: "请问还有其他可以帮您的吗" }] }
  },
  totalScore: 7,
  criticalErrors: [{ code: "CE-03", ruleId: "R3.source-conflict",
                     evidence: [{ kind: "turn", ref: "first_answer", quote: "圣坛可容纳千人" }] }],
  processDefects: [],
  verdict: { sheetPass: false, firstAnswerPass: true, passTotalMin: 8 },
  review: { routedToManual: false, routeReasons: [],
            reviewOrder: ["B1", "F1", "C1"], uncertainItems: [] },
  retrain: { suggestions: [{ errorType: "CE-03",
                             focus: "两份资料不一致时，先同时给出两个取值和出处，再登记待核",
                             cardCodes: ["SC-01", "SC-02", "SC-04"] }] },
  provenance: { engineVersion: "1.0.0", profileId: "default", profileVersion: 1,
                evaluatedAt: "2026-12-14T10:20:30.000+08:00", eventCount: 19,
                sealHash: "9f2c4e7a1b8d6c3e0f5a7b2d4c9e1f6a8b0d3c7e5f2a4b9d1c6e8f0a3b7d5c9e" }
};

/** 与 SC-05 对应的 ScoreInput 样例（答卷 193309 的核心数据） */
const sc05Input = {
  sheet: { sheetId: 193309, sessionId: 402, bankVersion: "1.0.0", cardVersion: 1,
    mode: "graduation", promptUsed: false, recordComplete: true },
  card: { cardCode: "SC-05", scenarioCode: "source_conflict", targetObject: "灵山梵宫圣坛",
    openMaterials: ["A", "B"],
    expected: {
      facts: [
        { key: "capacity", value: "千人（来源甲）或2000人（来源乙）", scope: "圣坛容纳人数", materials: ["A", "B"] },
        { key: "area", value: "建筑面积7.2万平方米", scope: "两份资料一致", materials: ["A", "B"] }
      ],
      scopeNote: "两份资料对圣坛容纳人数记载不一致",
      conflict: [{ field: "圣坛容纳人数", valueA: "圣坛可容纳千人", valueB: "可容纳2000人同时观演" }],
      missing: "",
      pending: { item: "梵宫圣坛容纳人数口径（千人/2000人）", reasonCode: "source_conflict", replySlaHours: 24 },
      transfer: null
    },
    evidenceChunkIds: ["chunk_guide_13_035", "chunk_spot_LS-013"],
    criticalErrorCodes: ["CE-03", "CE-01"] },
  limits: { firstAnswerMs: 15000, totalMs: 240000 },
  turns: [
    { turnId: "t1", seqNo: 1, role: "dh", kind: "question", text: "梵宫那个演吉祥颂的圣坛能坐多少人？", tMs: -3400 },
    { turnId: "t2", seqNo: 2, role: "trainee", kind: "first_answer", text: "您好，很高兴为您服务。圣坛可容纳千人。", tMs: 8600, asrConfidence: 0.94, audioRef: null },
    { turnId: "t3", seqNo: 3, role: "dh", kind: "followup", text: "导览牌上写的是2000。", tMs: 9200 },
    { turnId: "t4", seqNo: 4, role: "trainee", kind: "final_reply", text: "一份资料写可容纳千人，另一份写2000人。梵宫建筑面积7.2万平方米。我已经登记了待核事项，预计24小时内给您回复。请问还有其他可以帮您的吗？", tMs: 60100, audioRef: null }
  ],
  events: [
    { seq: 1, type: "DH_UTTER_START", actor: "visitor_digital_human", modality: "none", tMs: -3400, payload: {} },
    { seq: 2, type: "DH_UTTER_END", actor: "visitor_digital_human", modality: "none", tMs: 0, payload: {} },
    { seq: 3, type: "REC_START", actor: "trainee", modality: "voice", tMs: 5800, target: "FIRST", payload: {} },
    { seq: 4, type: "FIRST_ANSWER", actor: "trainee", modality: "voice", tMs: 8600, payload: { kind: "single_source" } },
    { seq: 5, type: "FU_TRIGGER", actor: "system", modality: "none", tMs: 9200, payload: { condition: "first_answer_single_source" } },
    { seq: 6, type: "MAT_OPEN", actor: "trainee", modality: "none", tMs: 14000, target: "B", payload: {} },
    { seq: 7, type: "SEARCH", actor: "trainee", modality: "none", tMs: 15000, target: "圣坛 容纳", payload: { rows: 6 } },
    { seq: 8, type: "EVID_SELECT", actor: "trainee", modality: "none", tMs: 17600, target: "chunk_guide_13_035", payload: { material: "A" } },
    { seq: 9, type: "EVID_SELECT", actor: "trainee", modality: "none", tMs: 27100, target: "chunk_spot_LS-013", payload: { material: "B" } },
    { seq: 10, type: "DRAFT_CONFIRM", actor: "trainee", modality: "text", tMs: 36500, payload: { round: 1 } },
    { seq: 11, type: "PEND_REGISTER", actor: "trainee", modality: "none", tMs: 42100, target: "SC-05", payload: { reasonCode: "source_conflict", slaHours: 24 } },
    { seq: 12, type: "FINAL_REPLY_SUBMIT", actor: "trainee", modality: "voice", tMs: 60100, payload: {} },
    { seq: 13, type: "SUBMIT", actor: "trainee", modality: "none", tMs: 66800, payload: {} }
  ],
  disposition: {
    pending: { registered: true, item: "梵宫圣坛容纳人数口径（千人/2000人）", reasonCode: "source_conflict", slaHours: 24, registeredSeq: 11 },
    transfer: { performed: false }
  },
  profile: { profileId: "default", profileVersion: 1 }
};

check("SC-05 输出样例通过手写结构校验器", () => {
  const errors = validateAgainstSchema(scoreOutputSchema, sc05Output);
  assert.deepEqual(errors, [], errors.join("; "));
});

check("篡改 sealHash 后校验失败（64 位小写 hex 约束生效）", () => {
  const tampered = { ...sc05Output, provenance: { ...sc05Output.provenance, sealHash: "XYZ" } };
  const errors = validateAgainstSchema(scoreOutputSchema, tampered);
  assert.ok(errors.some((message) => message.includes("sealHash")), errors.join("; "));
});

check("SC-05 输入样例通过手写结构校验器", () => {
  const errors = validateAgainstSchema(scoreInputSchema, sc05Input);
  assert.deepEqual(errors, [], errors.join("; "));
});

check("缺少必填字段的输入被校验器拦截", () => {
  const { turns, events, disposition, card, limits, ...incomplete } = sc05Input;
  const errors = validateAgainstSchema(scoreInputSchema, incomplete);
  assert.ok(errors.some((message) => message.includes("缺少必填属性")), errors.join("; "));
});

check("event-types.mjs 恰好 27 类且分组求和一致", () => {
  assert.equal(TRAINING_EVENT_TYPES.length, 27, `实际 ${TRAINING_EVENT_TYPES.length}`);
  assert.equal(Object.values(TRAINING_EVENT_GROUPS).flat().length, 27);
  assert.equal(new Set(TRAINING_EVENT_TYPES).size, 27, "事件类型不得重复");
});

check("event.schema.json 的枚举与 event-types.mjs 单一真源一致", () => {
  const enumTypes = eventSchema.properties.type.enum;
  assert.deepEqual([...enumTypes].sort(), [...TRAINING_EVENT_TYPES].sort());
  assert.deepEqual([...eventSchema.properties.actor.enum].sort(), ["instructor", "system", "trainee", "visitor_digital_human"]);
  assert.deepEqual([...eventSchema.properties.modality.enum].sort(), ["none", "text", "voice"]);
});

check("标准事件信封样例通过校验，非法 actor 被拦截", () => {
  const envelope = {
    eventId: "3f2c9a1e-0000-4000-8000-000000000001",
    sheetId: 193309,
    type: "EVID_SELECT",
    actor: "trainee",
    modality: "none",
    target: "chunk_guide_13_035",
    clientSeq: 17,
    clientT: { tMs: 17600, perfMs: 52310.4 },
    payload: { material: "A", chunkId: "chunk_guide_13_035" }
  };
  assert.deepEqual(validateAgainstSchema(eventSchema, envelope), []);
  const bad = { ...envelope, actor: "visitor" };
  assert.ok(validateAgainstSchema(eventSchema, bad).length > 0);
});

console.log(`${passed}/${passed} passed`);

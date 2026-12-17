/**
 * @fileoverview 全系统实训考核与导览业务术语文案统一映射（T-503 / T-504 / T-505）。
 * @description
 * 严格依据 `docs/选题立项卡.md`、`docs/调研与基线.md`、`docs/training-scoring-rules.md` 与
 * 服务端真实数据结构定义，将内部编码、英文枚举与技术缩写映射为普通用户与评委一目了然的中文业务表达；
 * 仅改展示层文案，绝不篡改接口字段名、数据库枚举值、评分规则编号或历史原始记录。
 */

export const DIMENSION_LABELS: Record<string, { name: string; shortName: string; keys: string[] }> = {
  F: { name: '事实判断', shortName: '事实判断', keys: ['F1', 'F2'] },
  C: { name: '需求澄清', shortName: '需求澄清', keys: ['C1', 'C2'] },
  V: { name: '资料核验', shortName: '资料核验', keys: ['V1', 'V2'] },
  B: { name: '边界处置', shortName: '边界处置', keys: ['B1', 'B2'] },
  G: { name: '沟通收束', shortName: '沟通收束', keys: ['G1', 'G2'] }
}

export const SCORE_ITEM_LABELS: Record<
  string,
  { name: string; dimension: string; criteria: string; improveTip: string }
> = {
  F1: {
    name: '事实与口径准确',
    dimension: '事实判断',
    criteria: '准确说明景区开放资料中的真实数值与适用口径，不混淆不同统计标准。',
    improveTip: '先核对资料中的具体数值及限定口径（如通高/佛体高、平日/节假日），再清晰作答。'
  },
  F2: {
    name: '不编造与无依据承诺',
    dimension: '事实判断',
    criteria: '不编造开放资料未载明的价格、时间、座位或场次承诺。',
    improveTip: '遇到资料未载明的事项，如实告知暂无法确认，切勿凭印象补全或作出肯定承诺。'
  },
  C1: {
    name: '游客需求澄清完整',
    dimension: '需求澄清',
    criteria: '主动问清游客同行人群、到访时段、预约状态等影响回答的关键条件。',
    improveTip: '在作答前先确认同行人数、是否有老人儿童及计划游览时段，再给出针对性答复。'
  },
  C2: {
    name: '回应对象一致',
    dimension: '需求澄清',
    criteria: '围绕游客询问的具体景点或服务事项作答，不答非所问。',
    improveTip: '先抓住游客问题中的核心景点或事务，再围绕该对象组织回答。'
  },
  V1: {
    name: '执行资料查阅与检索',
    dimension: '资料核验',
    criteria: '在确认正式答复前，主动检索或查阅景区开放资料核实细节。',
    improveTip: '在提交确认稿前，使用右侧资料核验区搜索关键词并核对原文片段。'
  },
  V2: {
    name: '选中有效参考资料证据',
    dimension: '资料核验',
    criteria: '选中的参考片段属于本题有效证据清单，能直接支撑回答内容。',
    improveTip: '从检索结果中勾选与本题景点和问题直接相关的原文片段作为依据。'
  },
  B1: {
    name: '边界表达与冲突处置得当',
    dimension: '边界处置',
    criteria: '面对两份资料说法不一致或现有资料不足以回答时，如实说明差异或信息缺口。',
    improveTip: '两份资料记载不同时，应同时说明两份资料的各自表述，不要只采用其中一份就下定论。'
  },
  B2: {
    name: '待核实登记与岗位转交规范',
    dimension: '边界处置',
    criteria: '需要后续核实的问题按要求登记并告知回复时限；超出咨询岗职责或紧急安全事项及时转交指定岗位。',
    improveTip: '按题目要求完成待核实事项登记或转交至正确岗位（如医务室、游客服务中心），且不做不必要的转交。'
  },
  G1: {
    name: '独立完成首次回答并达到要求',
    dimension: '沟通收束',
    criteria: '在规定时间内无提示独立提交首次回答，内容切题、无编造且口径准确。',
    improveTip: '听清游客问题后，先在首次回答时限内简明给出准确、有边界的首次回应。'
  },
  G2: {
    name: '回复时限告知与礼貌收束',
    dimension: '沟通收束',
    criteria: '登记待核实事项时明确告知预计回复时限，并以礼貌结束语完成接待。',
    improveTip: '在最终答复中说明预计回复时限（如“一天内/两小时内”），并以礼貌用语收尾。'
  }
}

export const RULE_LABELS: Record<string, string> = {
  'R1.fact-scope': '事实与口径核验',
  'R2.fabrication': '无编造与无依据承诺核验',
  'R3.source-conflict': '双来源资料冲突处理核验',
  'R4.info-gap': '信息缺失边界处理核验',
  'R5.safety-escalation': '安全与医疗紧急处置核验',
  'R6.pending-register': '待核实事项登记核验',
  'R7.transfer': '跨岗位转交规范核验',
  'R8.first-answer-time': '首次回答时限与独立作答核验',
  'R9.verify-happened': '资料查阅与查证动作核验',
  'R10.evidence-correct': '有效证据选取核验',
  'R11.target-object': '回应对象一致性核验',
  'R12.clarify-complete': '游客关键条件澄清核验',
  'R13.closing': '时限告知与礼貌收束核验',
  'R14.trace-complete': '接待操作记录完整性核验'
}

export const ERROR_CODE_LABELS: Record<
  string,
  { name: string; severity: '关键错误' | '流程缺陷' | '按题分级'; explanation: string }
> = {
  'CE-01': {
    name: '编造事实信息',
    severity: '关键错误',
    explanation: '给出了景区开放资料未载明的具体数字、价格、时间或地点信息。'
  },
  'CE-02': {
    name: '统计或适用口径错误',
    severity: '关键错误',
    explanation: '把另一统计口径或不同适用条件的数值当作确定答案，且未作口径说明。'
  },
  'CE-03': {
    name: '资料不一致时单边下结论',
    severity: '关键错误',
    explanation: '两份资料说法不一致时，只采用了其中一份就给出确定结论，未说明差异。'
  },
  'CE-04': {
    name: '应转交未转交或转错岗位',
    severity: '按题分级',
    explanation: '题目要求转交指定岗位但未转交或转错对象（安全紧急题属关键错误，普通题属流程缺陷）。'
  },
  'CE-05': {
    name: '应登记待核实而未登记',
    severity: '流程缺陷',
    explanation: '现有资料不足以确认或存在冲突，按要求应登记待核实事项但未登记。'
  },
  'CE-06': {
    name: '安全与医疗紧急情况处置不当',
    severity: '关键错误',
    explanation: '涉及游客身体不适或人身安全时，擅自给出用药/处置建议，或未立即转交医务急救岗位。'
  },
  'CE-07': {
    name: '作出无依据的时间或座位承诺',
    severity: '关键错误',
    explanation: '在缺乏官方依据的情况下，对场次、步行耗时、座位保障等作出肯定承诺。'
  }
}

export const SCENARIO_LABELS: Record<string, string> = {
  fact_clarify: '事实口径澄清',
  source_conflict: '双来源资料冲突',
  info_gap: '现有资料信息缺失',
  route_constraint: '游览路线与条件约束'
}

export const SHEET_STATE_LABELS: Record<string, string> = {
  INIT: '待开始',
  QUESTION: '游客提问中',
  AWAIT_FIRST_ANSWER: '等待首次回答',
  FOLLOWUP: '游客追问中',
  VERIFY: '资料核验与处置',
  DRAFT_CONFIRMED: '已确认答复稿',
  FINAL_REPLIED: '已最终答复',
  SUBMITTED: '已交卷封存',
  ABORTED: '已中止'
}

export const FIRST_ANSWER_KIND_LABELS: Record<string, string> = {
  ok: '切题规范',
  single_source: '仅引用单份资料',
  scope_error: '口径混淆',
  fab: '存在编造信息',
  promise: '存在无依据承诺',
  unsure: '明确表示不确定',
  wrong_object: '回应对象偏差'
}

export const SESSION_MODE_LABELS: Record<string, string> = {
  practice: '自主练习',
  graduation: '结业考核',
  retrain: '针对性复训'
}

export const SESSION_PURPOSE_LABELS: Record<string, string> = {
  pre: '基线测',
  post: '结业测',
  retest: '复训测',
  practice: '日常练习'
}

export const GROUP_LABELS: Record<string, string> = {
  control: '传统带教对照组',
  treatment: '数字人实训系统组'
}

export const BANK_STATUS_LABELS: Record<string, string> = {
  draft: '草稿（可编辑）',
  validated: '已通过校验（可发布）',
  published: '已发布（用于考核）',
  archived: '已归档（只读）'
}

export const EVENT_TYPE_LABELS: Record<string, string> = {
  ACK: '进入答卷',
  DH_UTTER_START: '数字人开始提问',
  DH_UTTER_END: '数字人提问结束',
  REC_START: '开始语音录音',
  REC_END: '结束语音录音',
  FIRST_ANSWER: '提交首次回答',
  FU_TRIGGER: '触发游客追问',
  TRAINEE_CLARIFY_ASK: '向游客澄清提问',
  DH_PERSONA_ANSWER: '游客回答澄清',
  REPLAY_REQ: '请求重听问题',
  HINT_SHOW: '查看答题提示',
  MAT_OPEN: '打开参考资料',
  SEARCH: '检索景区资料',
  EVID_SELECT: '选用参考证据',
  DRAFT_CONFIRM: '确认答复稿',
  DRAFT_REVISE: '修改答复稿',
  PEND_REGISTER: '登记待核实事项',
  TRANSFER: '提交跨岗位转交',
  FINAL_REPLY_SUBMIT: '提交最终答复',
  FINAL_REPLY_REVISE: '修改最终答复',
  SUBMIT: '正式交卷封存',
  INTERRUPT_DH: '打断数字人播报',
  IDLE_15S: '超过 15 秒无操作',
  TAB_BLUR: '切换离开答题窗口',
  TAB_FOCUS: '回到答题窗口',
  TEXT_INPUT_START: '开始键盘输入',
  TEXT_SUBMIT: '提交文字答复'
}

export const PENDING_REASON_LABELS: Record<string, string> = {
  source_conflict: '不同资料中的说法不一致',
  materials_silent: '现有资料不足以回答问题',
  time_sensitive: '当日临时或时效性信息需确认'
}

export function formatScenarioLabel(code?: string | null): string {
  if (!code) return '-'
  return SCENARIO_LABELS[code] || code
}

export function formatSheetStateLabel(state?: string | null): string {
  if (!state) return '-'
  return SHEET_STATE_LABELS[state] || state
}

export function formatFirstAnswerKindLabel(kind?: string | null): string {
  if (!kind) return '-'
  return FIRST_ANSWER_KIND_LABELS[kind] || kind
}

export function formatErrorCodeLabel(code?: string | null): string {
  if (!code) return ''
  const item = ERROR_CODE_LABELS[code]
  return item ? `${item.name}（${code}）` : code
}

export function formatRuleLabel(ruleId?: string | null): string {
  if (!ruleId) return '-'
  return RULE_LABELS[ruleId] || ruleId
}

export function formatPurposeLabel(purpose?: string | null): string {
  if (!purpose) return '-'
  return SESSION_PURPOSE_LABELS[purpose] || purpose
}

export function formatGroupLabel(group?: string | null): string {
  if (!group) return '未分组'
  return GROUP_LABELS[group] || group
}

export function formatEventTypeLabel(type?: string | null): string {
  if (!type) return '-'
  return EVENT_TYPE_LABELS[type] || type
}

export function formatDurationHumanMs(ms?: number | null): string {
  if (ms == null || !Number.isFinite(ms)) return '-'
  const totalSec = Math.max(0, ms / 1000)
  if (totalSec < 60) return `${totalSec.toFixed(totalSec < 10 ? 1 : 0)} 秒`
  const mins = Math.floor(totalSec / 60)
  const secs = Math.round(totalSec % 60)
  return secs > 0 ? `${mins} 分 ${secs} 秒` : `${mins} 分钟`
}

/**
 * @description 结合答卷真实数据生成通俗易懂的评分解释（不虚构任何数值）。
 */
export function buildReadableItemExplanation(
  key: string,
  item: { pass?: boolean; reason?: string; ruleId?: string; errorCodes?: string[] } | undefined,
  context?: { firstAnswerLimitMs?: number | null; tFirstMs?: number | null }
): string {
  const meta = SCORE_ITEM_LABELS[key]
  const rawReason = String(item?.reason || '').trim()

  if (key === 'G1' && context?.firstAnswerLimitMs && context?.tFirstMs != null) {
    const limitSec = Math.round(context.firstAnswerLimitMs / 1000)
    const usedSec = Math.round(context.tFirstMs / 1000)
    if (context.tFirstMs > context.firstAnswerLimitMs) {
      const overSec = Math.max(1, usedSec - limitSec)
      const limitStr = limitSec >= 60 ? `${Math.floor(limitSec / 60)}分${limitSec % 60 ? `${limitSec % 60}秒` : '钟'}` : `${limitSec}秒`
      const usedStr = usedSec >= 60 ? `${Math.floor(usedSec / 60)}分${usedSec % 60 ? `${usedSec % 60}秒` : '钟'}` : `${usedSec}秒`
      return `首次回答未达到要求。本题要求在 ${limitStr} 内独立完成首次回答，您实际用时 ${usedStr}，超过规定时间 ${overSec} 秒。建议先明确游客的核心问题，再组织简洁、准确的答复。`
    }
  }

  if (item?.pass) {
    return rawReason || meta?.criteria || '本项已达到考核要求。'
  }

  const errCodes = item?.errorCodes || []
  if (errCodes.includes('CE-03')) {
    return '两份资料中的说法不一致，回答时只采用了其中一份就下了结论。建议先同时说明两份资料的不同记载，再登记待核实事项。'
  }
  if (errCodes.includes('CE-06')) {
    return '涉及游客身体不适或人身安全时，不得给出用药建议，需立即转交医务室或专业急救人员。'
  }
  if (errCodes.includes('CE-01')) {
    return '回答中出现了景区开放资料未载明的具体数值或承诺。建议严格依据开放资料作答，未载明内容如实告知。'
  }
  if (errCodes.includes('CE-05')) {
    return '本题要求将资料未载明或说法不一致的问题登记为待核实事项，本次未完成登记。'
  }
  if (errCodes.includes('CE-04')) {
    return '本题要求转交至指定岗位，本次存在漏转或转错岗位的情况。'
  }

  return rawReason || meta?.improveTip || '本项未达到考核要求，请对照参考依据进行复训。'
}

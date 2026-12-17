/**
 * @fileoverview 实训考核域前端 API 客户端与完整类型定义（T-301）。
 * @description 严格对齐 `server/src/domains/training/routes.mjs` 与 `openapi.json` 契约，
 * 统一经 `@/utils/http` 发送请求（自动注入 Bearer 令牌与解包 `{ success, data }`）。
 */
import request from '@/utils/http'

/** 通用分页响应契约（对齐 Art Design Pro `useTable` 适配器）。 */
export interface PaginatedResult<T> {
  records: T[]
  total: number
  current: number
  size: number
}

export type TrainingScenarioCode =
  | 'fact_clarify'
  | 'source_conflict'
  | 'info_gap'
  | 'route_constraint'
export type TrainingPaperCode = 'A' | 'B'
export type TrainingBankStatus = 'draft' | 'validated' | 'published' | 'archived'
export type TrainingSessionMode = 'practice' | 'graduation' | 'retrain'
export type TrainingSessionPurpose = 'pre' | 'post' | 'retest' | 'practice'
export type TrainingSheetState =
  | 'INIT'
  | 'QUESTION'
  | 'AWAIT_FIRST_ANSWER'
  | 'FOLLOWUP'
  | 'VERIFY'
  | 'DRAFT_CONFIRMED'
  | 'FINAL_REPLIED'
  | 'SUBMITTED'
  | 'ABORTED'

export type TrainingScoreItemKey =
  | 'F1'
  | 'F2'
  | 'C1'
  | 'C2'
  | 'V1'
  | 'V2'
  | 'B1'
  | 'B2'
  | 'G1'
  | 'G2'

export const TRAINING_SCORE_ITEM_KEYS: readonly TrainingScoreItemKey[] = [
  'F1',
  'F2',
  'C1',
  'C2',
  'V1',
  'V2',
  'B1',
  'B2',
  'G1',
  'G2'
] as const

export interface TrainingEvidenceItem {
  id?: number
  doc?: string
  materialCode?: string
  chunkId?: string
  chunk_id?: string
  section?: string
  sectionTitle?: string | null
  supports?: string[]
  snapshotChunkHash?: string | null
  isValid?: boolean
}

export interface TrainingCardExpected {
  facts?: Array<{ key: string; value: string; scope?: string; sources?: string[] }>
  scopeNote?: string
  scope_note?: string
  conflict?: Array<{
    field: string
    value_A?: string
    value_B?: string
    valueA?: string
    valueB?: string
    note?: string
  }>
  missing?: string
  clarifyKeys?: string[]
  pending?: {
    item: string
    reasonCode?: string
    reason_code?: string
    replySlaHours?: number
    reply_sla_hours?: number
  } | null
  transfer?: { target: string; critical?: boolean; reason?: string } | null
  text?: Record<string, unknown> | null
}

export interface TrainingCardTimeLimits {
  first_answer_s?: number
  total_s?: number
  firstAnswerMs?: number
  totalMs?: number
  time_limit_reason?: string
}

export interface TrainingBankRow {
  rowId: number
  bankId: string
  version: string
  status: TrainingBankStatus
  contentHash: string | null
  changelog: string | null
  defaultProfileId: string | null
  createdBy: string | null
  publishedAt: number | null
  createdAt: number
  cardCount?: number
  validEvidenceCount?: number
  evidenceCount?: number
  totalEvidenceCount?: number
}

export interface TrainingMaterialSource {
  code: string
  label: string
  documentId: string
  enabled: boolean
  indexVersion?: string | null
  contentHash?: string | null
  chunkCount?: number
}

export interface TrainingCardRow {
  id: number
  bankRowId: number
  cardCode: string
  cardVersion: number
  paper: TrainingPaperCode
  scenarioCode: TrainingScenarioCode
  title: string
  difficulty: number
  isTimeSensitive: boolean
  isSafety: boolean
  targetObject: string
  status: 'draft' | 'enabled' | 'disabled'
  createdAt: number
  updatedAt: number
  evidenceCount?: number
  validEvidenceCount?: number
  bankStatus?: TrainingBankStatus
}

export interface TrainingCardDetail extends TrainingCardRow {
  bank?: { rowId: number; bankId: string; version: string; status: TrainingBankStatus } | null
  visitor: {
    question: string
    tone?: string
    answers?: Array<{ keywords?: string; forQuestion?: string; text: string }>
  }
  followUps: Array<{ text: string; trigger?: string }>
  openMaterials: string[]
  expected: TrainingCardExpected
  criticalErrorCodes: string[]
  timeLimits: TrainingCardTimeLimits
  instructorNote?: string | null
  evidence: TrainingEvidenceItem[]
}

export interface TrainingBankDiffResult {
  from: { bankId: string; version: string }
  to: { bankId: string; version: string }
  added: Array<{ cardCode: string; paper: string; scenarioCode: string; title: string }>
  removed: Array<{ cardCode: string; paper: string; scenarioCode: string; title: string }>
  changed: Array<{ cardCode: string; fields: string[] }>
}

export interface TrainingFactCompareResult {
  object: string
  materials: Record<
    string,
    {
      chunkCount: number
      chunks: Array<{ chunkId: string; title: string; sectionPath?: string; materialCode: string }>
      factSentences: Array<{ text: string }>
    }
  >
  comparison: Array<{
    attribute: string
    label: string
    left: string[]
    right: string[]
    status: string
  }>
  conflicts: Array<{
    attribute: string
    label: string
    left: string[]
    right: string[]
    reason?: string
  }>
  factsA: unknown[]
  factsB: unknown[]
}

export interface TrainingScoringRuleMeta {
  id: string
  items: TrainingScoreItemKey[]
  errorOnFail: string | null
  description: string
  /** T-315 D：关键否决规则（方案开关锁定）。 */
  veto?: boolean
}

export interface TrainingScoringProfile {
  profileId: string
  profileVersion: number
  name: string
  weights: Record<TrainingScoreItemKey, number>
  thresholds: { passTotalMin: number; [key: string]: unknown }
  rules: Record<string, { enabled?: boolean; [key: string]: unknown }>
  createdBy?: string | null
  createdAt?: number
}

export interface TrainingScoreItemResult {
  pass: boolean
  ruleId?: string
  reason?: string
  uncertain?: boolean
  evidence?: Array<{
    kind: string
    ref: string
    span?: { start: number; end: number }
    quote?: string
  }>
  errorCodes?: string[]
}

export interface TrainingScoreOutput {
  items: Record<TrainingScoreItemKey, TrainingScoreItemResult>
  totalScore: number
  criticalErrors: Array<{ code: string; ruleId?: string; reason?: string }>
  processDefects: Array<{ code: string; ruleId?: string; reason?: string }>
  verdict: { sheetPass: boolean; firstAnswerPass: boolean; passTotalMin: number }
  review: {
    reviewOrder: string[]
    uncertainItems: string[]
    routedToManual: boolean
    routeReasons: string[]
  }
  retrain: { suggestions: Array<{ errorType: string; focus: string }> }
  provenance: {
    engineVersion: string
    profileId: string
    profileVersion: number
    evaluatedAt: string
    eventCount: number
    sealHash: string
  }
}

export interface TrainingSessionRow {
  id: number
  sessionCode?: string
  title: string
  mode: TrainingSessionMode
  purpose: TrainingSessionPurpose
  groupLabel: string
  bankRowId?: number
  bankVersion?: string
  bank?: { bankId: string; version: string } | null
  paper: TrainingPaperCode
  status: string
  settings?: Record<string, unknown>
  createdBy?: string | null
  traineeCount?: number
  startedAt?: number
  createdAt?: number
  sheetCount?: number
  submittedCount?: number
}

export interface TrainingTraineeSessionRow {
  id: number
  title: string
  mode: TrainingSessionMode
  purpose: TrainingSessionPurpose
  paper: TrainingPaperCode
  sessionStatus: string
  bankVersion: string
  mySheetCount: number
  mySubmittedCount: number
  firstSheetId: number
}

export interface TrainingTraineeSheetRow {
  id: number
  sheetCode: string
  sessionId: number
  slot: number
  cardCode: string
  cardTitle?: string | null
  scenarioCode?: string | null
  timeLimitReason?: string | null
  state: TrainingSheetState
  bankVersion: string
  firstAnswerLimitMs: number
  totalLimitMs: number
  submittedAt: number | null
  overTime?: boolean
  finalTotal?: number | null
  finalSheetPass?: boolean | null
  sessionTitle: string
  sessionMode: TrainingSessionMode
  sessionPurpose: TrainingSessionPurpose
}

export interface TrainingSheetSummary {
  id: number
  sheetCode: string
  sessionId: number
  sessionTitle?: string
  traineeId?: string
  mode?: TrainingSessionMode
  purpose?: TrainingSessionPurpose
  slot: number
  cardCode: string
  cardTitle?: string
  scenarioCode?: TrainingScenarioCode
  targetObject?: string
  bankVersion: string
  state: TrainingSheetState
  promptUsed: boolean
  overTime?: boolean
  firstAnswerKind?: string | null
  sealHash?: string | null
  createdAt?: number
  openedAt?: number | null
  questionEndedAt?: number | null
  firstAnswerAt?: number | null
  submittedAt?: number | null
  totalLimitMs?: number
  firstAnswerLimitMs?: number
  machineTotal?: number | null
  finalTotal?: number | null
  sheetPass?: boolean | null
  criticalCodes?: string[]
  finalized?: boolean
}

export interface TrainingScriptNode {
  nodeId: string
  text: string
  emotion?: string
  motion?: string
}

export interface TrainingTraineeScript {
  cardCode: string
  ask: TrainingScriptNode
  followup: (TrainingScriptNode & { trigger?: string }) | null
  personaAnswers: Array<{ nodeId: string; forQuestion: string; text: string }>
  closing: TrainingScriptNode
  /** T-315 H：本卡开放资料范围（查证面板按卡显示标签与分来源检索）。 */
  openMaterials?: string[]
}

export interface TrainingTurnItem {
  id: string
  seqNo: number
  role: string
  kind: string
  text: string
  tMs: number | null
  asrConfidence?: number | null
  recordingId?: number | null
}

export interface TrainingEventItem {
  seq: number
  eventId: string
  type: string
  actor: string
  modality: string
  target: string | null
  payload: Record<string, unknown> | null
  clientTMs: number | null
  serverTs: number
  clientSeq?: number | null
}

export interface TrainingRecordingItem {
  id: number
  kind: string
  mimeType: string
  byteSize: number
  durationMs: number | null
  sha256: string
  url: string
}

export interface TrainingSheetRawTurn {
  id: number
  seq_no?: number
  seqNo?: number
  role: string
  kind: string
  text: string
  t_ms?: number | null
  tMs?: number | null
  asr_confidence?: number | null
  asrConfidence?: number | null
  recording_id?: number | null
  recordingId?: number | null
}

export interface TrainingSheetView {
  sheetId: number
  sheetCode: string
  sessionId: number
  slot: number
  cardCode: string
  cardTitle?: string
  scenarioCode?: string
  timeLimitReason?: string | null
  bankVersion: string
  indexVersion: string
  state: TrainingSheetState
  firstAnswerLimitMs: number
  totalLimitMs: number
  questionEndAt: number | null
  tFirstMs: number | null
  overTime: boolean
  retrievalCount: number
  pendingRegistered: boolean
  transferred: boolean
  submittedAt: number | null
  script: TrainingTraineeScript
  turns: TrainingSheetRawTurn[]
  traineeId?: string
  snapshot?: Record<string, unknown>
  sealHash?: string | null
  recordComplete?: boolean
}

export interface TrainingTimelineResponse {
  sheet: {
    sheetId: number
    sheetCode: string
    state: TrainingSheetState
    cardCode: string
    submittedAt: number | null
    recordComplete: boolean
  }
  events: TrainingEventItem[]
  turns: TrainingTurnItem[]
  recordings: TrainingRecordingItem[]
  sealValid: boolean | null
}

export interface TrainingSearchChunk {
  chunkId: string
  materialCode: string
  documentId: string
  title: string
  sectionPath?: string
  content: string
  score?: number
}

export interface TrainingReviewPack {
  sheet: Record<string, unknown>
  card?: Record<string, unknown>
  turns?: TrainingTurnItem[]
  events: TrainingEventItem[]
  recordings?: TrainingRecordingItem[]
  pendingItems?: Array<Record<string, unknown>>
  transfers?: Array<Record<string, unknown>>
  /** T-315 D：双盲状态与复核视角元数据。 */
  doubleBlindReleased?: boolean
  doubleBlindComplete?: boolean
  isFinalized?: boolean
  myRaterRole?: 'a' | 'b' | null
  hasMySubmission?: boolean
  profile?: {
    profileId: string
    profileVersion: number
    weights: Record<string, number>
    thresholds: { passTotalMin: number }
  }
  machine: {
    id: number
    scoreId?: number
    items: Record<TrainingScoreItemKey, TrainingScoreItemResult>
    total: number
    criticalCodes: string[]
    processCodes: string[]
    sheetPass: boolean
    retrain?: { suggestions?: Array<{ errorType: string; focus: string }> }
    [key: string]: unknown
  } | null
  raters: Array<{
    id: number
    scoreId?: number
    raterId: string
    raterRole: string
    items: Record<TrainingScoreItemKey, TrainingScoreItemResult>
    total: number
    criticalCodes: string[]
    processCodes: string[]
    nMachineChanged: number
    nDisputedItems: number
    reviewTimeMs: number | null
    reviewOutcome: string
    createdAt: number
  }>
  final: {
    id: number
    scoreId?: number
    items: Record<TrainingScoreItemKey, TrainingScoreItemResult>
    total: number
    criticalCodes: string[]
    processCodes: string[]
    sheetPass: boolean
    signedBy: string | null
    signedAt: number | null
    reviewOutcome: string
    [key: string]: unknown
  } | null
  sealValid?: boolean | null
}

export interface TrainingPendingReviewRow {
  /** T-315 E：终评达标标记（null=未签发）；复训候选按 sheetPass === false 精确筛选。 */
  sheetPass?: boolean | null
  sheetId: number
  sheetCode: string
  sessionId: number
  sessionTitle?: string
  cardCode: string
  traineeId: string
  state?: TrainingSheetState
  submittedAt: number | null
  recordComplete?: boolean
  machineTotal: number | null
  raterCount: number
  finalized: boolean
  finalTotal: number | null
}

export type TrainingRetrainStatus = 'pending' | 'in_progress' | 'completed' | 'cancelled'

export interface TrainingRetrainTaskRow {
  taskId: number
  traineeId: string
  status: TrainingRetrainStatus
  focus: string
  errorCodes: string[]
  scenarioCodes: string[]
  assignedCardCount: number
  sourceSessionId: number
  retrainSheetCount: number
  signedSheetCount: number
  dueAt: number | null
  createdAt: number
  completedAt: number | null
}

export interface TrainingRetrainSheetBrief {
  sheetId: number
  cardCode: string
  state: TrainingSheetState
  traineeId: string
  finalTotal: number | null
}

export interface TrainingRetrainTaskDetail {
  taskId: number
  traineeId: string
  status: TrainingRetrainStatus
  focus: string
  errorCodes: string[]
  scenarioCodes: string[]
  assignedCardIds: number[]
  sourceSessionId: number
  dueAt: number | null
  createdAt: number
  completedAt: number | null
  sourceSheets: TrainingRetrainSheetBrief[]
  retrainSheets: TrainingRetrainSheetBrief[]
}

export interface TrainingRetrainItemRate {
  pass: number
  total: number
  rate: number
}

export interface TrainingRetrainScoreSummary {
  sheets: number
  totalScore: number
  avgScore: number
  criticalCount: number
  items: Record<TrainingScoreItemKey, TrainingRetrainItemRate>
}

export interface TrainingRetrainCompare {
  taskId: number
  status: TrainingRetrainStatus
  pre: TrainingRetrainScoreSummary
  retest: TrainingRetrainScoreSummary
  errorCodes: string[]
  scenarioCodes: string[]
}

export interface TrainingKpiMetricRate {
  rate: number | null
  total: number
  passed?: number
  correct?: number
  closed?: number
  withError?: number
  agreed?: number
  byCode?: Record<string, number>
}

export interface TrainingKpiOverview {
  firstAnswerPass: TrainingKpiMetricRate
  sheetPass: TrainingKpiMetricRate
  criticalError: TrainingKpiMetricRate
  correctTransfer: TrainingKpiMetricRate
  pendingClosure: TrainingKpiMetricRate
  reviewTimeMedianS: number | null
  raterAgreement: TrainingKpiMetricRate
}

export interface TrainingKpiCompare {
  pre: { control: TrainingKpiOverview; treatment: TrainingKpiOverview }
  post: { control: TrainingKpiOverview; treatment: TrainingKpiOverview }
  retest: { control: TrainingKpiOverview; treatment: TrainingKpiOverview }
  summary: {
    firstAnswerPass: { value: number | null; rateC: number | null; rateT: number | null }
    criticalError: { value: number | null; rateC: number | null; rateT: number | null }
    correctTransfer: { value: number | null; rateC: number | null; rateT: number | null }
    reviewTime: { value: number | null; medianC: number | null; medianT: number | null }
    raterAgreement: { value: number | null; rateC: number | null; rateT: number | null }
  }
}

export interface TrainingKpiDrillRow {
  id: number
  sheetCode: string
  sessionId: number
  cardCode: string
  state: TrainingSheetState
  over_time: number
  firstAnswerKind: string | null
  finalTotal: number | null
  passFlag: number | null
  groupLabel: string
  purpose: string
}

// ---- 资料来源与事实并排比较 ----
export async function fetchTrainingMaterials() {
  const raw = await request.get<{
    materials?: Array<{
      id?: number
      code: string
      title?: string
      label?: string
      documentId: string
      enabled?: boolean
      snapshotIndexVersion?: string | null
      snapshotContentHash?: string | null
    }>
    sources?: TrainingMaterialSource[]
  }>({
    url: '/api/admin/training/materials'
  })
  const rawItems: Array<
    Partial<TrainingMaterialSource> & {
      code: string
      documentId: string
      id?: number
      title?: string
      snapshotIndexVersion?: string | null
      snapshotContentHash?: string | null
    }
  > = raw.materials || raw.sources || []
  const sources: TrainingMaterialSource[] = rawItems.map((item) => ({
    code: item.code,
    label: item.label || item.title || item.code,
    documentId: item.documentId,
    enabled: item.enabled !== false,
    indexVersion: item.indexVersion ?? item.snapshotIndexVersion ?? null,
    contentHash: item.contentHash ?? item.snapshotContentHash ?? null
  }))
  return { sources }
}

export function saveTrainingMaterials(source: {
  code: string
  documentId: string
  title?: string
  label?: string
  remark?: string
}) {
  return request.post<{
    source: Record<string, unknown>
    indexVersion: string
    warnings?: string[]
  }>({
    url: '/api/admin/training/materials',
    data: {
      code: source.code,
      documentId: source.documentId,
      title: source.title || source.label || source.code,
      remark: source.remark || ''
    }
  })
}

export async function fetchTrainingFactCompare(params: {
  object: string
  materials?: string
  limit?: number
}): Promise<TrainingFactCompareResult> {
  const raw = await request.get<{
    object: string
    materials: TrainingFactCompareResult['materials']
    comparison?: Array<{
      field?: string
      entity?: string
      attribute?: string
      label?: string
      valueA?: string | null
      valueB?: string | null
      valuesA?: string[]
      valuesB?: string[]
      left?: string[]
      right?: string[]
      conflict?: boolean
      status?: string
    }>
    conflicts?: Array<{
      field?: string
      entity?: string
      attribute?: string
      label?: string
      values?: string[]
      citations?: string[]
      clauses?: string[]
      left?: string[]
      right?: string[]
      reason?: string
    }>
    factsA?: unknown[]
    factsB?: unknown[]
  }>({
    url: '/api/admin/training/facts/compare',
    params
  })
  const comparison = (raw.comparison || []).map((row) => {
    const left = row.left || row.valuesA || (row.valueA ? [row.valueA] : [])
    const right = row.right || row.valuesB || (row.valueB ? [row.valueB] : [])
    return {
      attribute: row.attribute || row.field || '',
      label: row.label || row.entity || row.field || '',
      left,
      right,
      status: row.status || (row.conflict ? 'conflict' : 'aligned')
    }
  })
  const conflicts = (raw.conflicts || []).map((row) => ({
    attribute: row.attribute || row.field || '',
    label: row.label || row.entity || row.field || '',
    left:
      row.left ||
      (row.citations ? [row.citations[0] || row.values?.[0] || ''].filter(Boolean) : []),
    right: row.right || row.citations?.slice(1) || [],
    reason: row.reason || (row.values?.length ? row.values.join(' vs ') : '')
  }))
  return {
    object: raw.object,
    materials: raw.materials || {},
    comparison,
    conflicts,
    factsA: raw.factsA || [],
    factsB: raw.factsB || []
  }
}

// ---- 题库版本 ----
export function fetchTrainingBanks(params?: {
  current?: number
  size?: number
  status?: string
  bankId?: string
}) {
  return request.get<PaginatedResult<TrainingBankRow>>({
    url: '/api/admin/training/banks',
    params
  })
}

export function fetchTrainingBankDetail(rowId: number) {
  return request.get<
    TrainingBankRow & {
      cards: TrainingCardDetail[]
      evidence?: { checked: number; valid: number; invalid: Array<Record<string, unknown>> }
    }
  >({
    url: `/api/admin/training/banks/${rowId}`
  })
}

export function importTrainingBank(bank: Record<string, unknown>) {
  return request.post<{
    bankRowId: number
    bankId: string
    version: string
    cards: number
    evidence: number | Record<string, unknown>
  }>({
    url: '/api/admin/training/banks/import',
    data: { bank }
  })
}

export function validateTrainingBank(rowId: number) {
  return request.post<{
    rowId: number
    status: string
    evidence: { checked: number; valid: number; invalid: Array<Record<string, unknown>> }
  }>({
    url: `/api/admin/training/banks/${rowId}/validate`
  })
}

export function publishTrainingBank(rowId: number) {
  return request.post<{
    rowId: number
    status: string
    contentHash: string
    publishedAt: number
    snapshots: Record<string, unknown>
  }>({
    url: `/api/admin/training/banks/${rowId}/publish`
  })
}

export function archiveTrainingBank(rowId: number) {
  return request.post<{ rowId: number; status: string }>({
    url: `/api/admin/training/banks/${rowId}/archive`
  })
}

export function cloneTrainingBank(rowId: number, nextVersion: string, changelog = '') {
  return request.post<{ sourceRowId: number; newRowId: number; bankId: string; version: string }>({
    url: `/api/admin/training/banks/${rowId}/clone`,
    data: { nextVersion, changelog }
  })
}

export function exportTrainingBank(rowId: number) {
  return request.get<Record<string, unknown>>({
    url: `/api/admin/training/banks/${rowId}/export`
  })
}

export function fetchTrainingBankDiff(fromRowId: number, toRowId: number) {
  return request.get<TrainingBankDiffResult>({
    url: '/api/admin/training/banks/diff',
    params: { from: fromRowId, to: toRowId }
  })
}

// ---- 题卡 CRUD ----
export function fetchTrainingCards(params: {
  current?: number
  size?: number
  bankRowId?: number
  paper?: string
  scenarioCode?: string
  status?: string
  keyword?: string
}) {
  return request.get<PaginatedResult<TrainingCardRow>>({
    url: '/api/admin/training/cards',
    params
  })
}

export function fetchTrainingCardDetail(cardId: number) {
  return request.get<TrainingCardDetail>({
    url: `/api/admin/training/cards/${cardId}`
  })
}

export function createTrainingCard(bankRowId: number, card: Record<string, unknown>) {
  return request.post<{ cardId: number; cardCode: string; bankRowId: number }>({
    url: '/api/admin/training/cards',
    data: { bankRowId, card }
  })
}

export function updateTrainingCard(cardId: number, card: Record<string, unknown>) {
  return request.put<{ cardId: number; cardCode: string; bankRowId: number }>({
    url: `/api/admin/training/cards/${cardId}`,
    data: { card }
  })
}

export function updateTrainingCardStatus(cardId: number, status: 'draft' | 'enabled' | 'disabled') {
  return request.request<{ cardId: number; status: string }>({
    url: `/api/admin/training/cards/${cardId}/status`,
    method: 'PATCH',
    data: { status }
  })
}

// ---- 评分规则与评分方案 ----
export function fetchTrainingRules() {
  return request.get<{ rules: TrainingScoringRuleMeta[] }>({
    url: '/api/admin/training/rules'
  })
}

export function fetchTrainingScoringProfiles(params?: { profileId?: string }) {
  return request.get<{ profiles: TrainingScoringProfile[] }>({
    url: '/api/admin/training/scoring-profiles',
    params
  })
}

export function createTrainingScoringProfile(payload: {
  profileId: string
  name: string
  weights: Record<string, number>
  thresholds: Record<string, unknown>
  rules?: Record<string, unknown>
}) {
  return request.post<TrainingScoringProfile>({
    url: '/api/admin/training/scoring-profiles',
    data: payload
  })
}

export function updateTrainingScoringProfile(
  profileId: string,
  payload: {
    name?: string
    weights?: Record<string, number>
    thresholds?: Record<string, unknown>
    rules?: Record<string, unknown>
  }
) {
  return request.put<TrainingScoringProfile>({
    url: `/api/admin/training/scoring-profiles/${encodeURIComponent(profileId)}`,
    data: payload
  })
}

export function previewTrainingScore(
  input: Record<string, unknown>,
  profileOverride?: Record<string, unknown>
) {
  return request.post<TrainingScoreOutput>({
    url: '/api/training/score/preview',
    data: { input, profileOverride }
  })
}

// ---- 场次管理、监控与控制 ----
export function fetchTrainingSessions(params?: {
  current?: number
  size?: number
  mode?: string
  purpose?: string
  groupLabel?: string
  status?: string
}) {
  return request.get<PaginatedResult<TrainingSessionRow>>({
    url: '/api/admin/training/sessions',
    params
  })
}

export async function fetchTrainingSessionDetail(sessionId: number) {
  const raw = await request.get<
    TrainingSessionRow & {
      sheets: Array<TrainingSheetSummary & { over_time?: number | boolean }>
    }
  >({
    url: `/api/admin/training/sessions/${sessionId}`
  })
  return {
    ...raw,
    bankVersion: raw.bankVersion ?? raw.bank?.version,
    createdAt: raw.createdAt ?? raw.startedAt,
    sheets: (raw.sheets || []).map((s) => ({
      ...s,
      sessionId: s.sessionId ?? raw.id,
      overTime: Boolean(s.overTime ?? s.over_time)
    }))
  }
}

export function createTrainingSession(payload: {
  title: string
  mode: TrainingSessionMode
  purpose: TrainingSessionPurpose
  groupLabel?: string
  bankRowId: number
  paper: TrainingPaperCode
  traineeIds: Array<string | number>
  cardIds?: number[]
  settings?: Record<string, unknown>
}) {
  return request.post<{
    sessionId: number
    sheets: number
    cardsPerTrainee: number
    bankVersion: string
    indexVersion: string
  }>({
    url: '/api/admin/training/sessions',
    data: payload
  })
}

export function controlTrainingSheet(
  sheetId: number,
  payload: {
    action: 'pause' | 'resume' | 'extend' | 'abort'
    extendMs?: number
    extendFirstMs?: number
    reason?: string
  }
) {
  return request.post<Record<string, unknown>>({
    url: `/api/training/sheets/${sheetId}/control`,
    data: payload
  })
}

/** T-315 E：实训域参训学员只读列表（普通教员可用，最小字段）。 */
export function fetchTrainingTrainees(params?: { keyword?: string; size?: number }) {
  return request.get<{
    records: Array<{ id: string | number; username: string; displayName?: string }>
    total: number
  }>({
    url: '/api/admin/training/trainees',
    params
  })
}

export async function fetchTrainingUsers(params?: { role?: string; keyword?: string }) {
  const raw = await request.get<
    | Array<{ id: string | number; username: string; displayName?: string; role: string }>
    | {
        records?: Array<{
          id: string | number
          username: string
          displayName?: string
          role: string
        }>
        items?: Array<{ id: string | number; username: string; displayName?: string; role: string }>
      }
  >({
    url: '/api/admin/users'
  })
  const list = Array.isArray(raw) ? raw : raw.records || raw.items || []
  const kw = (params?.keyword || '').trim().toLowerCase()
  const records = list.filter((u) => {
    if (params?.role && u.role !== params.role) return false
    if (kw && !`${u.username} ${u.displayName || ''} ${u.id}`.toLowerCase().includes(kw)) {
      return false
    }
    return true
  })
  return { records }
}

// ---- 复核与终评签发 ----
export function fetchPendingReviews(params?: {
  current?: number
  size?: number
  sessionId?: number
  status?: 'pending' | 'signed' | ''
  traineeId?: string
}) {
  return request.get<PaginatedResult<TrainingPendingReviewRow>>({
    url: '/api/admin/training/reviews',
    params
  })
}

export async function fetchTrainingReviewPack(sheetId: number, includeAllRaters = false) {
  const raw = await request.get<TrainingReviewPack>({
    url: `/api/admin/training/sheets/${sheetId}/review-pack`,
    params: includeAllRaters ? { includeAllRaters: 'true' } : undefined
  })
  const normalizeScore = <T extends { id?: number; scoreId?: number }>(s: T | null) =>
    s ? { ...s, id: s.id ?? s.scoreId ?? 0 } : null
  const events: TrainingEventItem[] = (raw.events || []).map((ev) => {
    const loose = ev as TrainingEventItem & {
      event_uid?: string
      client_t_ms?: number | null
      server_ts?: number
      payload_json?: string | null
      client_seq?: number | null
    }
    let payload = ev.payload
    if (payload == null && typeof loose.payload_json === 'string') {
      try {
        payload = JSON.parse(loose.payload_json)
      } catch {
        payload = null
      }
    }
    return {
      ...ev,
      eventId: ev.eventId || loose.event_uid || '',
      clientTMs: ev.clientTMs ?? loose.client_t_ms ?? null,
      serverTs: ev.serverTs ?? loose.server_ts ?? 0,
      clientSeq: ev.clientSeq ?? loose.client_seq ?? null,
      payload
    }
  })
  return {
    ...raw,
    events,
    machine: normalizeScore(raw.machine),
    raters: (raw.raters || []).map((r) => normalizeScore(r)!),
    final: normalizeScore(raw.final)
  }
}

export function fetchTrainingTimeline(sheetId: number, afterSeq?: number) {
  return request.get<TrainingTimelineResponse>({
    url: `/api/training/sheets/${sheetId}/timeline`,
    params: afterSeq != null ? { afterSeq } : undefined
  })
}

export function submitTrainingReview(
  sheetId: number,
  payload: {
    role: 'a' | 'b'
    items: Record<string, { pass: boolean; reason?: string; reasonCode?: string }>
    /** T-315 D：服务端按方案权重重算总分，客户端总分仅作展示参考。 */
    total?: number
    criticalCodes?: string[]
    processCodes?: string[]
    reviewTimeMs?: number
    reviewOutcome?: string
  }
) {
  return request.post<Record<string, unknown>>({
    url: `/api/training/sheets/${sheetId}/reviews`,
    data: payload
  })
}

export function finalizeTrainingSheet(
  sheetId: number,
  payload: {
    items: Record<string, { pass: boolean; reason?: string; reasonCode?: string }>
    /** T-315 D：服务端按方案权重重算总分，客户端总分仅作展示参考。 */
    total?: number
    criticalCodes?: string[]
    processCodes?: string[]
    reviewOutcome?: string
    reasonCodes?: string[]
  }
) {
  return request.post<{
    sheetId: number
    total: number
    sheetPass: boolean
    passTotalMin: number
    signedBy: string
    signedAt: number
  }>({
    url: `/api/training/sheets/${sheetId}/finalize`,
    data: payload
  })
}

// ---- 复训任务 ----
export function fetchTrainingRetrainTasks(params?: {
  current?: number
  size?: number
  status?: string
  traineeId?: string
}) {
  return request.get<PaginatedResult<TrainingRetrainTaskRow>>({
    url: '/api/admin/training/retrain',
    params
  })
}

export function fetchTrainingRetrainDetail(taskId: number) {
  return request.get<TrainingRetrainTaskDetail>({
    url: `/api/admin/training/retrain/${taskId}`
  })
}

export function createTrainingRetrainTask(payload: {
  sourceSessionId?: number
  sourceSheetIds: number[]
  traineeId?: string | number
  assignedCardIds?: number[]
  focus?: string
  dueAt?: number | null
}) {
  return request.post<{
    taskId: number
    errorCodes: string[]
    scenarioCodes: string[]
    recommendedCardIds: number[]
    recommendedCardCodes: string[]
    focus: string
    dueAt: number | null
  }>({
    url: '/api/admin/training/retrain',
    data: payload
  })
}

export function fetchTrainingRetrainCompare(taskId: number) {
  return request.get<TrainingRetrainCompare>({
    url: `/api/admin/training/retrain/${taskId}/compare`
  })
}

// ---- KPI 看板 ----
export function fetchTrainingKpiOverview(params?: {
  sessionId?: number | string
  groupLabel?: string
  scenarioCode?: string
  bankVersion?: string
  purpose?: string
}) {
  return request.get<TrainingKpiOverview>({
    url: '/api/admin/training/kpi/overview',
    params
  })
}

export function fetchTrainingKpiTrend(params?: {
  groupLabel?: string
  bankVersion?: string
  purpose?: string
}) {
  return request.get<{
    trend: Array<{
      sessionId: number
      title: string
      mode: string
      purpose: string
      groupLabel: string
      kpi: TrainingKpiOverview
    }>
  }>({
    url: '/api/admin/training/kpi/trend',
    params
  })
}

export function fetchTrainingKpiCompare(params?: {
  sessionId?: number | string
  scenarioCode?: string
  bankVersion?: string
}) {
  return request.get<TrainingKpiCompare>({
    url: '/api/admin/training/kpi/compare',
    params
  })
}

export function fetchTrainingKpiDrill(params: {
  sessionId?: number | string
  scenarioCode?: string
  groupLabel?: string
  bankVersion?: string
  purpose?: string
  /** T-315 F：指标化下钻（firstAnswer/criticalError/correctTransfer/pendingClosure/sheetPass）。 */
  metric?: string
  passed?: boolean
  current?: number
  size?: number
}) {
  return request.get<PaginatedResult<TrainingKpiDrillRow>>({
    url: '/api/admin/training/kpi/drill',
    params
  })
}

// ---- 学员端演练与结果 ----
export function fetchMyTrainingSessions(params?: { current?: number; size?: number }) {
  return request.get<PaginatedResult<TrainingTraineeSessionRow>>({
    url: '/api/training/my-sessions',
    params
  })
}

export function fetchMyTrainingSheets(params?: {
  sessionId?: number
  current?: number
  size?: number
}) {
  return request.get<PaginatedResult<TrainingTraineeSheetRow>>({
    url: '/api/training/my-sheets',
    params
  })
}

export function fetchMyRetrainTasks(params?: { current?: number; size?: number; status?: string }) {
  return request.get<PaginatedResult<TrainingRetrainTaskRow>>({
    url: '/api/training/my-retrain',
    params
  })
}

export function startMyRetrainTask(taskId: number) {
  return request.post<{
    sessionId: number
    taskId: number
    sheets: number
    retrainSheetIds: number[]
  }>({
    url: `/api/training/retrain/${taskId}/start`
  })
}

export function fetchTrainingSheetView(sheetId: number) {
  return request.get<TrainingSheetView>({
    url: `/api/training/sheets/${sheetId}`
  })
}

export function fetchTrainingSheetScore(sheetId: number) {
  return request.get<{
    scoreId: number
    layer: 'machine' | 'final'
    signedBy: string | null
    signedAt: number | null
    items: Record<TrainingScoreItemKey, TrainingScoreItemResult>
    totalScore: number
    sheetPass: boolean
    criticalCodes: string[]
    processCodes: string[]
    retrain: { suggestions?: Array<{ errorType: string; focus: string }> }
    profileId: string
    profileVersion: number
    createdAt: number
  }>({
    url: `/api/training/sheets/${sheetId}/score`,
    showErrorMessage: false
  })
}

export function openTrainingSheet(sheetId: number, payload?: { clockOffsetMs?: number }) {
  return request.post<{ sheetId: number; state: TrainingSheetState }>({
    url: `/api/training/sheets/${sheetId}/open`,
    data: payload || {}
  })
}

export function markTrainingQuestionEnd(sheetId: number) {
  return request.post<{ sheetId: number; state: TrainingSheetState; questionEndAt: number }>({
    url: `/api/training/sheets/${sheetId}/question-end`,
    data: {}
  })
}

export function submitTrainingFirstAnswer(
  sheetId: number,
  payload: {
    text: string
    modality?: 'voice' | 'text'
    asrConfidence?: number | null
    clientTMs?: number | null
  }
) {
  return request.post<{
    sheetId: number
    state: TrainingSheetState
    overTime: boolean
    tFirstMs: number | null
    /** T-315 A：服务端确定性分类的首答类型（与 first_answer_kind 同源）。 */
    kind?: string
    followUp: { nodeId?: string; text: string; emotion?: string; trigger?: string } | null
  }>({
    url: `/api/training/sheets/${sheetId}/first-answer`,
    data: payload
  })
}

export function markTrainingFollowupEnd(sheetId: number) {
  return request.post<{ sheetId: number; state: TrainingSheetState }>({
    url: `/api/training/sheets/${sheetId}/followup-end`,
    data: {}
  })
}

export function submitTrainingClarify(
  sheetId: number,
  payload: { question: string; clientTMs?: number | null }
) {
  return request.post<{
    answer: string
    matched: boolean
    overLimit: boolean
    source: 'script' | 'deepseek' | 'fallback'
    model?: string
    personaNodeId: string | null
    clarifyCount: number
  }>({
    url: `/api/training/sheets/${sheetId}/clarify`,
    data: payload
  })
}

export function searchTrainingMaterials(
  sheetId: number,
  payload: { query: string; limit?: number; clientTMs?: number | null }
) {
  return request.post<{
    sheetId: number
    state: TrainingSheetState
    results: TrainingSearchChunk[]
    retrievalCount: number
  }>({
    url: `/api/training/sheets/${sheetId}/search`,
    data: payload
  })
}

export function submitTrainingDraftConfirm(
  sheetId: number,
  payload: { text: string; clientTMs?: number | null }
) {
  return request.post<{ sheetId: number; state: TrainingSheetState; tDraftMs: number | null }>({
    url: `/api/training/sheets/${sheetId}/draft-confirm`,
    data: payload
  })
}

export function reviseTrainingDraft(sheetId: number) {
  return request.post<{ sheetId: number; state: TrainingSheetState }>({
    url: `/api/training/sheets/${sheetId}/draft-revise`,
    data: {}
  })
}

export function registerTrainingPending(
  sheetId: number,
  payload: { item: string; reasonCode?: string; slaHours?: number; clientTMs?: number | null }
) {
  return request.post<{ sheetId: number; registered: boolean; pendingId: number }>({
    url: `/api/training/sheets/${sheetId}/pending`,
    data: payload
  })
}

export function submitTrainingTransfer(
  sheetId: number,
  // T-315 C：critical 由服务端按冻结题卡转交要求判定，客户端契约移除该字段。
  payload: { target: string; clientTMs?: number | null }
) {
  return request.post<{
    sheetId: number
    transferred: boolean
    transferId: number
    correct: boolean | null
  }>({
    url: `/api/training/sheets/${sheetId}/transfer`,
    data: payload
  })
}

export function submitTrainingFinalReply(
  sheetId: number,
  payload: {
    text: string
    modality?: 'voice' | 'text'
    asrConfidence?: number | null
    clientTMs?: number | null
  }
) {
  return request.post<{ sheetId: number; state: TrainingSheetState; tFinalMs: number | null }>({
    url: `/api/training/sheets/${sheetId}/final-reply`,
    data: payload
  })
}

export function reviseTrainingFinalReply(sheetId: number) {
  return request.post<{ sheetId: number; state: TrainingSheetState }>({
    url: `/api/training/sheets/${sheetId}/final-revise`,
    data: {}
  })
}

export function submitTrainingSheet(sheetId: number, payload?: { clientTMs?: number | null }) {
  return request.post<{
    sheetId: number
    state: TrainingSheetState
    sealHash: string
    recordComplete: boolean
    sealValid: boolean
  }>({
    url: `/api/training/sheets/${sheetId}/submit`,
    data: payload || {}
  })
}

export function fetchTrainingServerTime() {
  return request.get<{ serverNowMs: number }>({ url: '/api/training/time' })
}

export function uploadTrainingEvents(sheetId: number, events: Array<Record<string, unknown>>) {
  return request.post<{
    inserted: number
    deduplicated: number
    firstSeq: number | null
    lastSeq: number | null
    sheetState: TrainingSheetState
  }>({
    url: `/api/training/sheets/${sheetId}/events`,
    data: { events }
  })
}

export function uploadTrainingAudio(sheetId: number, formData: FormData) {
  return request.post<{
    recordingId: number
    sha256: string
    url: string
    mimeType: string
    byteSize: number
    durationMs: number | null
    turnId: string | null
    transcription: { text: string; confidence: number; provider?: string } | null
  }>({
    url: `/api/training/sheets/${sheetId}/audio`,
    data: formData,
    headers: { 'Content-Type': 'multipart/form-data' }
  })
}

// ---- 受控音频与 SSE URL 构造器 ----
export function getTrainingScriptAudioUrl(
  sheetId: number,
  nodeId: string,
  options?: { voice?: string; speed?: number }
) {
  const qs = new URLSearchParams()
  if (options?.voice) qs.set('voice', options.voice)
  if (options?.speed) qs.set('speed', String(options.speed))
  const suffix = qs.toString() ? `?${qs.toString()}` : ''
  // 服务端 script-audio 路由正则匹配原始 pathname 中的 [A-Za-z0-9_:-]+，必须保留冒号不编码为 %3A。
  const safeNodeId = encodeURIComponent(nodeId).replace(/%3A/gi, ':')
  return `/api/training/sheets/${sheetId}/script-audio/${safeNodeId}${suffix}`
}

export function getTrainingRecordingUrl(sheetId: number, recordingId: number) {
  return `/api/training/sheets/${sheetId}/audio/${recordingId}`
}

export function getTrainingSheetStreamUrl(sheetId: number, afterSeq?: number) {
  const suffix = afterSeq != null && afterSeq > 0 ? `?afterSeq=${afterSeq}` : ''
  return `/api/training/sheets/${sheetId}/stream${suffix}`
}

export function getTrainingSessionStreamUrl(sessionId: number) {
  return `/api/admin/training/sessions/${sessionId}/stream`
}

// ---- 演示一次性票据（T-313）----
export function issueTrainingDemoTicket(payload: {
  traineeId: string | number
  sessionId?: number
  ttlMs?: number
}) {
  return request.post<{ ticket: string; expiresAt: number; traineeId: string }>({
    url: '/api/admin/training/demo-ticket',
    data: payload
  })
}

export function redeemTrainingDemoTicket(ticket: string) {
  return request.post<{ token: string; user: Record<string, unknown>; expiresAt: number }>({
    url: '/api/training/demo-ticket/redeem',
    data: { ticket },
    showErrorMessage: false
  })
}

/** T-315 D：评分方案影响试算（最近至多 20 份已交卷答卷，服务端重跑评分引擎）。 */
export function previewTrainingProfileImpact(profile: {
  weights: Record<string, number>
  thresholds: { passTotalMin: number }
  rules?: Record<string, { enabled?: boolean }>
}) {
  return request.post<{
    status: 'no_samples' | 'all_passed' | 'partial_failed' | 'all_failed'
    samples: Array<{
      sheetId: number
      cardCode: string
      previewTotal: number
      previewPass: boolean
      criticalCount: number
      error?: string
    }>
    summary?: { total: number; evaluated: number; failed: number }
    note?: string
  }>({
    url: '/api/admin/training/scoring-profiles/preview',
    data: { profile }
  })
}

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
export type TrainingSessionPurpose = 'pre' | 'post' | 'retest'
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
  bankRowId: number
  bankVersion: string
  paper: TrainingPaperCode
  status: string
  settings?: Record<string, unknown>
  createdAt: number
  sheetCount?: number
  submittedCount?: number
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

export interface TrainingSheetView {
  sheet: TrainingSheetSummary & {
    traineeId?: string
    limits?: { firstAnswerMs: number; totalMs: number }
    elapsedMs?: number
    remainingTotalMs?: number
    remainingFirstAnswerMs?: number
  }
  card: {
    cardCode: string
    title: string
    scenarioCode: TrainingScenarioCode
    targetObject: string
    openMaterials: string[]
    isTimeSensitive?: boolean
    isSafety?: boolean
  }
  script: TrainingTraineeScript
  turns: TrainingTurnItem[]
  evidenceBasket: Array<{ chunkId: string; materialCode: string; title?: string }>
  pending: { registered: boolean; item?: string; reasonCode?: string; slaHours?: number }
  transfer: { performed: boolean; target?: string; note?: string }
  limits?: { firstAnswerMs: number; totalMs: number }
  followUp?: { triggered: boolean; text?: string } | null
  clarifyCount?: number
  clarifyLimit?: number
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
  card: Record<string, unknown>
  turns: TrainingTurnItem[]
  events: TrainingEventItem[]
  recordings: TrainingRecordingItem[]
  machine: {
    id: number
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
  doubleBlindReleased?: boolean
  sealValid?: boolean | null
}

export interface TrainingPendingReviewRow {
  sheetId: number
  sheetCode: string
  sessionId: number
  sessionTitle: string
  cardCode: string
  traineeId: string
  state: TrainingSheetState
  submittedAt: number | null
  machineTotal: number | null
  raterCount: number
  finalized: boolean
  finalTotal: number | null
  sheetPass: boolean | null
}

export interface TrainingRetrainTaskRow {
  taskId: number
  traineeId: string
  sourceSessionId: number
  sourceSheetIds: number[]
  errorCodes: string[]
  scenarioCodes: string[]
  assignedCardIds: number[]
  focus: string
  status: 'pending' | 'in_progress' | 'completed' | 'cancelled'
  resultSheetIds: number[]
  createdBy: string
  createdAt: number
  updatedAt?: number
  totalSheets?: number
  signedSheets?: number
}

export interface TrainingRetrainCompare {
  taskId: number
  status: string
  source: {
    count: number
    avgScore: number
    criticalCount: number
    itemRates: Record<string, number>
  }
  retest: {
    count: number
    totalScore: number
    avgScore: number
    criticalCount: number
    itemRates: Record<string, number>
  }
  delta: { avgScore: number; criticalDelta: number }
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
  overTime: boolean
  firstAnswerKind: string | null
  total: number | null
  sheetPass: boolean
  criticalCodes: string[]
  groupLabel: string
  purpose: string
  passFlag: number
}

// ---- 资料来源与事实并排比较 ----
export function fetchTrainingMaterials() {
  return request.get<{ sources: TrainingMaterialSource[] }>({
    url: '/api/admin/training/materials'
  })
}

export function saveTrainingMaterials(
  sources: Array<{ code: string; documentId: string; label?: string; enabled?: boolean }>
) {
  return request.put<{ sources: TrainingMaterialSource[] }>({
    url: '/api/admin/training/materials',
    data: { sources }
  })
}

export function fetchTrainingFactCompare(params: {
  object: string
  materials?: string
  limit?: number
}) {
  return request.get<TrainingFactCompareResult>({
    url: '/api/admin/training/facts/compare',
    params
  })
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
    evidence: Record<string, unknown>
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
  return request.put<{ cardId: number; status: string }>({
    url: `/api/admin/training/cards/${cardId}/status`,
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

export function fetchTrainingSessionDetail(sessionId: number) {
  return request.get<TrainingSessionRow & { sheets: TrainingSheetSummary[] }>({
    url: `/api/admin/training/sessions/${sessionId}`
  })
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
  return request.post<TrainingSessionRow>({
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

export function fetchTrainingUsers(params?: { role?: string; keyword?: string }) {
  return request.get<{
    records?: Array<{ id: string | number; username: string; displayName?: string; role: string }>
    items?: Array<{ id: string | number; username: string; displayName?: string; role: string }>
  }>({
    url: '/api/admin/users',
    params
  })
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

export function fetchTrainingReviewPack(sheetId: number, includeAllRaters = false) {
  return request.get<TrainingReviewPack>({
    url: `/api/admin/training/sheets/${sheetId}/review-pack`,
    params: includeAllRaters ? { includeAllRaters: 'true' } : undefined
  })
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
    items: Record<string, { pass: boolean; reason?: string }>
    total: number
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
    items: Record<string, { pass: boolean; reason?: string }>
    total: number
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
  return request.get<TrainingRetrainTaskRow>({
    url: `/api/admin/training/retrain/${taskId}`
  })
}

export function createTrainingRetrainTask(payload: {
  sourceSessionId?: number
  sourceSheetIds: number[]
  traineeId: string | number
  assignedCardIds?: number[]
  errorCodes?: string[]
  focus?: string
}) {
  return request.post<{
    taskId: number
    errorCodes: string[]
    scenarioCodes: string[]
    recommendedCardIds: number[]
    focus: string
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
export function fetchMyTrainingSessions() {
  return request.get<{ records: TrainingSessionRow[] }>({
    url: '/api/training/my-sessions'
  })
}

export function fetchMyTrainingSheets(params?: { sessionId?: number }) {
  return request.get<{ records: TrainingSheetSummary[] }>({
    url: '/api/training/my-sheets',
    params
  })
}

export function fetchMyRetrainTasks() {
  return request.get<{ records: TrainingRetrainTaskRow[] }>({
    url: '/api/training/my-retrain'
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

export function openTrainingSheet(sheetId: number) {
  return request.post<Record<string, unknown>>({
    url: `/api/training/sheets/${sheetId}/open`,
    data: {}
  })
}

export function markTrainingQuestionEnd(sheetId: number) {
  return request.post<Record<string, unknown>>({
    url: `/api/training/sheets/${sheetId}/question-end`,
    data: {}
  })
}

export function submitTrainingFirstAnswer(
  sheetId: number,
  payload: {
    text: string
    modality?: 'voice' | 'text'
    recordingId?: number
    asrConfidence?: number
  }
) {
  return request.post<Record<string, unknown>>({
    url: `/api/training/sheets/${sheetId}/first-answer`,
    data: payload
  })
}

export function markTrainingFollowupEnd(sheetId: number) {
  return request.post<Record<string, unknown>>({
    url: `/api/training/sheets/${sheetId}/followup-end`,
    data: {}
  })
}

export function submitTrainingClarify(
  sheetId: number,
  payload: { question: string; answer?: string }
) {
  return request.post<{
    answer: string
    clarifyCount: number
    clarifyLimit: number
    matched?: boolean
  }>({
    url: `/api/training/sheets/${sheetId}/clarify`,
    data: payload
  })
}

export function searchTrainingMaterials(
  sheetId: number,
  payload: { query: string; materials?: string[]; limit?: number }
) {
  return request.post<{ results: TrainingSearchChunk[] }>({
    url: `/api/training/sheets/${sheetId}/search`,
    data: payload
  })
}

export function submitTrainingDraftConfirm(sheetId: number, payload: { text: string }) {
  return request.post<Record<string, unknown>>({
    url: `/api/training/sheets/${sheetId}/draft-confirm`,
    data: payload
  })
}

export function reviseTrainingDraft(sheetId: number) {
  return request.post<Record<string, unknown>>({
    url: `/api/training/sheets/${sheetId}/draft-revise`,
    data: {}
  })
}

export function registerTrainingPending(
  sheetId: number,
  payload: { item: string; reasonCode: string; slaHours?: number }
) {
  return request.post<Record<string, unknown>>({
    url: `/api/training/sheets/${sheetId}/pending`,
    data: payload
  })
}

export function submitTrainingTransfer(
  sheetId: number,
  payload: { target: string; note?: string }
) {
  return request.post<Record<string, unknown>>({
    url: `/api/training/sheets/${sheetId}/transfer`,
    data: payload
  })
}

export function submitTrainingFinalReply(
  sheetId: number,
  payload: {
    text: string
    modality?: 'voice' | 'text'
    recordingId?: number
    asrConfidence?: number
  }
) {
  return request.post<Record<string, unknown>>({
    url: `/api/training/sheets/${sheetId}/final-reply`,
    data: payload
  })
}

export function reviseTrainingFinalReply(sheetId: number) {
  return request.post<Record<string, unknown>>({
    url: `/api/training/sheets/${sheetId}/final-revise`,
    data: {}
  })
}

export function submitTrainingSheet(sheetId: number) {
  return request.post<{
    sheetId: number
    state: TrainingSheetState
    sealHash: string
    submittedAt: number
  }>({
    url: `/api/training/sheets/${sheetId}/submit`,
    data: {}
  })
}

export function fetchTrainingServerTime() {
  return request.get<{ serverNowMs: number }>({ url: '/api/training/time' })
}

export function uploadTrainingEvents(sheetId: number, events: Array<Record<string, unknown>>) {
  return request.post<{ inserted: number; deduplicated: number; lastSeq: number | null }>({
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
    transcription: { text: string; confidence: number } | null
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
  return `/api/training/sheets/${sheetId}/script-audio/${encodeURIComponent(nodeId)}${suffix}`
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

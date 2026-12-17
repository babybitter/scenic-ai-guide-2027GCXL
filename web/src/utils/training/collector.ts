/**
 * @fileoverview 实训域标准化前端行为事件采集 SDK（T-312）。
 * @description
 * - 严格对齐服务端 `contracts/event-types.mjs` 27 类事件枚举与 `eventService.mjs` 信封契约；
 * - 每 200 ms 或累计 50 条批量上报 `POST /api/training/sheets/:id/events`；
 * - `eventId` 使用 `crypto.randomUUID()`（带安全降级），保证断网指数退避重发时服务端精准去重；
 * - 监听 `visibilitychange`（hidden）与 `pagehide`：优先使用 `fetch(..., { keepalive: true })`，
 *   失败回退 `navigator.sendBeacon` 清空缓冲；
 * - 严禁采集逐键打字日志、鼠标移动、滚动条事件或原始音频帧；文字输入仅采集 `TEXT_INPUT_START` 与 `TEXT_SUBMIT`。
 */

export const TRAINING_EVENT_TYPES = [
  'DH_UTTER_START',
  'DH_UTTER_END',
  'ACK',
  'REPLAY_REQ',
  'HINT_SHOW',
  'FIRST_ANSWER',
  'FU_TRIGGER',
  'MAT_OPEN',
  'SEARCH',
  'EVID_SELECT',
  'DRAFT_CONFIRM',
  'PEND_REGISTER',
  'TRANSFER',
  'REC_START',
  'REC_END',
  'TEXT_INPUT_START',
  'TEXT_SUBMIT',
  'FINAL_REPLY_SUBMIT',
  'SUBMIT',
  'IDLE_15S',
  'TAB_BLUR',
  'TAB_FOCUS',
  'ROLEPLAY_START',
  'AUDIO_REC_START',
  'AUDIO_REC_END',
  'PAPER_NOTE',
  'SCORE_SHEET_FILL'
] as const

export type TrainingEventType = (typeof TRAINING_EVENT_TYPES)[number]
export type TrainingEventActor = 'trainee' | 'visitor_digital_human' | 'system' | 'instructor'
export type TrainingEventModality = 'voice' | 'text' | 'none'

export interface TrainingEventEnvelope {
  eventId: string
  type: TrainingEventType
  actor: TrainingEventActor
  modality: TrainingEventModality
  target: string | null
  payload: Record<string, unknown> | null
  clientT: { tMs: number }
  clientSeq: number
}

export interface TextInputMetrics {
  charCount: number
  durationMs: number
  pauseCount: number
}

export interface CollectorTransport {
  sendBatch: (sheetId: number, events: TrainingEventEnvelope[]) => Promise<unknown>
  sendKeepalive?: (sheetId: number, events: TrainingEventEnvelope[], url: string) => boolean
  sendBeacon?: (url: string, body: string) => boolean
  fetchTimeline?: (
    sheetId: number,
    afterSeq: number
  ) => Promise<{
    events?: Array<{ seq: number; [key: string]: unknown }>
  }>
}

export interface CollectorOptions {
  sheetId: number
  eventsUrl: string
  getAuthToken?: () => string
  getClockOffsetMs?: () => number
  getQuestionEndAt?: () => number | null
  now?: () => number
  flushIntervalMs?: number
  maxBatchSize?: number
  maxRetryAttempts?: number
  baseRetryDelayMs?: number
  transport: CollectorTransport
  generateEventId?: () => string
}

export interface CollectorHandle {
  emit: (input: {
    type: TrainingEventType
    actor?: TrainingEventActor
    modality?: TrainingEventModality
    target?: string | null
    payload?: Record<string, unknown> | null
    eventId?: string
  }) => TrainingEventEnvelope
  trackTextInputStart: (target: string) => TextInputSession
  flush: () => Promise<void>
  flushOnUnload: () => boolean
  reconcile: (afterSeq: number) => Promise<number>
  getPendingCount: () => number
  getLastClientSeq: () => number
  getLastServerSeq: () => number
  destroy: () => void
}

export interface TextInputSession {
  noteLength: (length: number) => void
  finishAndEmit: (target?: string, modality?: 'text' | 'voice') => TrainingEventEnvelope | null
  cancel: () => void
}

/**
 * @description 生成全局唯一幂等事件键 `eventId`（优先 `crypto.randomUUID()`，非安全上下文提供 RFC4122 v4 降级）。
 * @returns {string} UUID 字符串。
 */
export function createEventId(): string {
  const cryptoObj = (globalThis as { crypto?: Crypto }).crypto
  if (cryptoObj && typeof cryptoObj.randomUUID === 'function') {
    return cryptoObj.randomUUID()
  }
  if (cryptoObj && typeof cryptoObj.getRandomValues === 'function') {
    const bytes = new Uint8Array(16)
    cryptoObj.getRandomValues(bytes)
    bytes[6] = (bytes[6] & 0x0f) | 0x40
    bytes[8] = (bytes[8] & 0x3f) | 0x80
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
  }
  return `evt-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`
}

/**
 * @description 创建实训答卷行为事件采集器。
 * @param {CollectorOptions} options 采集配置。
 * @returns {CollectorHandle} 采集控制器。
 */
export function createCollector(options: CollectorOptions): CollectorHandle {
  const eventTypeSet = new Set<string>(TRAINING_EVENT_TYPES)
  const flushIntervalMs = Math.max(20, options.flushIntervalMs ?? 200)
  const maxBatchSize = Math.max(1, options.maxBatchSize ?? 50)
  const maxRetryAttempts = Math.max(1, options.maxRetryAttempts ?? 4)
  const baseRetryDelayMs = Math.max(10, options.baseRetryDelayMs ?? 300)
  const now = options.now ?? (() => Date.now())
  const genId = options.generateEventId ?? createEventId

  const queue: TrainingEventEnvelope[] = []
  const originWallMs = now()
  let clientSeq = 0
  let lastServerSeq = 0
  let flushing = false
  let flushTimer: ReturnType<typeof setInterval> | null = null
  let retryTimer: ReturnType<typeof setTimeout> | null = null
  let retryAttempt = 0
  let destroyed = false

  function computeClientTMs(): number {
    const serverNow = now() + (options.getClockOffsetMs?.() ?? 0)
    const questionEndAt = options.getQuestionEndAt?.() ?? null
    if (questionEndAt != null && questionEndAt > 0) {
      return Math.max(0, Math.round(serverNow - questionEndAt))
    }
    // 游客提问尚未结束（无 questionEndAt）时，记录相对答卷开启的毫秒数而非 1.79e12 绝对时间戳，
    // 避免回放与时间线出现 29958814:45 异常时长，并保持单测兼容。
    const originServer = originWallMs + (options.getClockOffsetMs?.() ?? 0)
    return Math.max(0, Math.round(serverNow - originServer))
  }

  function scheduleRetry() {
    if (destroyed || retryTimer || queue.length === 0) return
    if (retryAttempt >= maxRetryAttempts) return
    const delay = baseRetryDelayMs * Math.pow(2, retryAttempt)
    retryTimer = setTimeout(() => {
      retryTimer = null
      void flush()
    }, delay)
  }

  // T-315 I（P1）：以 eventId 管理在途/未确认事件——常规批次与离页批次互不覆盖：
  // 在途批次完成回调只确认各自批次的事件（按 eventId 删除），不再从队首 splice。
  const inFlightIds = new Set<string>()

  function removeFromQueueByIds(events: TrainingEventEnvelope[]): number {
    const ids = new Set(events.map((event) => event.eventId))
    let removed = 0
    for (let index = queue.length - 1; index >= 0; index -= 1) {
      if (ids.has(queue[index].eventId)) {
        queue.splice(index, 1)
        removed += 1
      }
    }
    return removed
  }

  async function flush(): Promise<void> {
    if (destroyed || flushing || queue.length === 0) return
    if (retryTimer) {
      clearTimeout(retryTimer)
      retryTimer = null
    }
    flushing = true
    // 每次按 maxBatchSize 切片（跳过在途事件），成功仅确认本批，失败严格保序重发。
    const batch = queue.filter((event) => !inFlightIds.has(event.eventId)).slice(0, maxBatchSize)
    for (const event of batch) inFlightIds.add(event.eventId)
    try {
      await options.transport.sendBatch(options.sheetId, batch)
      removeFromQueueByIds(batch)
      for (const event of batch) inFlightIds.delete(event.eventId)
      retryAttempt = 0
      flushing = false
      if (queue.length > 0) {
        void flush()
      }
    } catch {
      for (const event of batch) inFlightIds.delete(event.eventId)
      flushing = false
      retryAttempt += 1
      scheduleRetry()
    }
  }

  function flushOnUnload(): boolean {
    if (destroyed || queue.length === 0) return false
    // 离页只发送不在常规在途批次中的事件（在途批次由其自身的 keepalive 兜底或常规完成确认），
    // 避免同一事件双通道重复发送与"旧请求返回后从队首再次删除"的竞态。
    const batch = queue.filter((event) => !inFlightIds.has(event.eventId)).slice(0, maxBatchSize)
    if (batch.length === 0) return false
    for (const event of batch) inFlightIds.add(event.eventId)
    const removed = removeFromQueueByIds(batch)
    const body = JSON.stringify({ events: batch })
    let sent = false
    if (options.transport.sendKeepalive) {
      sent = options.transport.sendKeepalive(options.sheetId, batch, options.eventsUrl)
    }
    if (!sent && options.transport.sendBeacon) {
      sent = options.transport.sendBeacon(options.eventsUrl, body)
    }
    if (!sent) {
      // 若离页通道不可用且页面未卸载，退回队列
      queue.unshift(...batch)
      for (const event of batch) inFlightIds.delete(event.eventId)
    } else {
      void removed
    }
    return sent
  }

  function emit(input: {
    type: TrainingEventType
    actor?: TrainingEventActor
    modality?: TrainingEventModality
    target?: string | null
    payload?: Record<string, unknown> | null
    eventId?: string
  }): TrainingEventEnvelope {
    if (!eventTypeSet.has(input.type)) {
      throw new Error(`Unsupported training event type: ${String(input.type)}`)
    }
    clientSeq += 1
    const envelope: TrainingEventEnvelope = {
      eventId: input.eventId || genId(),
      type: input.type,
      actor: input.actor || 'trainee',
      modality: input.modality || 'none',
      target: input.target ?? null,
      payload: input.payload ?? null,
      clientT: { tMs: computeClientTMs() },
      clientSeq
    }
    queue.push(envelope)
    if (queue.length >= maxBatchSize) {
      void flush()
    }
    return envelope
  }

  /**
   * @description 仅采集文本输入起止与聚合统计（字符数、耗时、>2s 停顿次数），绝不采集逐键内容。
   */
  function trackTextInputStart(target: string): TextInputSession {
    const startedAt = now()
    let lastActivityAt = startedAt
    let pauseCount = 0
    let charCount = 0
    let finished = false

    emit({
      type: 'TEXT_INPUT_START',
      actor: 'trainee',
      modality: 'text',
      target,
      payload: { target }
    })

    return {
      noteLength(length: number) {
        if (finished) return
        const safeLen = Math.max(0, Math.floor(Number(length) || 0))
        const t = now()
        if (safeLen > 0 && t - lastActivityAt > 2000) {
          pauseCount += 1
        }
        lastActivityAt = t
        charCount = safeLen
      },
      finishAndEmit(nextTarget = target, modality: 'text' | 'voice' = 'text') {
        if (finished) return null
        finished = true
        const endedAt = now()
        const durationMs = Math.max(0, endedAt - startedAt)
        if (charCount > 0 && endedAt - lastActivityAt > 2000) {
          pauseCount += 1
        }
        return emit({
          type: 'TEXT_SUBMIT',
          actor: 'trainee',
          modality,
          target: nextTarget,
          payload: { charCount, durationMs, pauseCount }
        })
      },
      cancel() {
        finished = true
      }
    }
  }

  async function reconcile(afterSeq: number): Promise<number> {
    if (!options.transport.fetchTimeline) return lastServerSeq
    const res = await options.transport.fetchTimeline(options.sheetId, afterSeq)
    for (const ev of res.events || []) {
      if (typeof ev.seq === 'number' && ev.seq > lastServerSeq) {
        lastServerSeq = ev.seq
      }
    }
    return lastServerSeq
  }

  const onVisibilityChange = () => {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      flushOnUnload()
    }
  }

  const onPageHide = () => {
    flushOnUnload()
  }

  flushTimer = setInterval(() => {
    // T-315 I：退避等待期不触发常规刷盘（retryTimer 到点重试），避免反复取消退避。
    if (queue.length > 0 && !retryTimer) void flush()
  }, flushIntervalMs)

  if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisibilityChange)
    window.addEventListener('pagehide', onPageHide)
  }

  function destroy() {
    if (destroyed) return
    flushOnUnload()
    destroyed = true
    if (flushTimer) {
      clearInterval(flushTimer)
      flushTimer = null
    }
    if (retryTimer) {
      clearTimeout(retryTimer)
      retryTimer = null
    }
    if (typeof window !== 'undefined' && typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', onVisibilityChange)
      window.removeEventListener('pagehide', onPageHide)
    }
  }

  return {
    emit,
    trackTextInputStart,
    flush,
    flushOnUnload,
    reconcile,
    getPendingCount: () => queue.length,
    getLastClientSeq: () => clientSeq,
    getLastServerSeq: () => lastServerSeq,
    destroy
  }
}

/**
 * @description 创建浏览器默认上报传输层（常规批量走 fetch + keepalive 兜底 + sendBeacon）。
 * @param {() => string} getAuthToken 获取当前 Bearer 令牌的函数。
 * @returns {CollectorTransport} 浏览器传输层。
 */
export function createBrowserCollectorTransport(getAuthToken: () => string): CollectorTransport {
  return {
    async sendBatch(sheetId, events) {
      const token = getAuthToken()
      const response = await fetch(`/api/training/sheets/${sheetId}/events`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(token ? { authorization: `Bearer ${token}` } : {})
        },
        body: JSON.stringify({ events })
      })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      return response.json()
    },
    sendKeepalive(_sheetId, events, url) {
      if (typeof fetch !== 'function') return false
      const token = getAuthToken()
      try {
        void fetch(url, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            ...(token ? { authorization: `Bearer ${token}` } : {})
          },
          body: JSON.stringify({ events }),
          keepalive: true
        })
        return true
      } catch {
        return false
      }
    },
    sendBeacon(url, body) {
      if (typeof navigator === 'undefined' || typeof navigator.sendBeacon !== 'function') {
        return false
      }
      return navigator.sendBeacon(url, new Blob([body], { type: 'application/json' }))
    },
    async fetchTimeline(sheetId, afterSeq) {
      const token = getAuthToken()
      const response = await fetch(
        `/api/training/sheets/${sheetId}/timeline?afterSeq=${afterSeq}`,
        {
          headers: token ? { authorization: `Bearer ${token}` } : undefined
        }
      )
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const payload = await response.json()
      return payload?.data || payload
    }
  }
}

/**
 * @fileoverview 实训域统一 Bearer SSE 流式客户端（T-305 / T-313）。
 * @description 使用 `fetch` + `ReadableStream` 携带 `Authorization: Bearer` 与 `Last-Event-ID`
 * 订阅服务端 SSE 频道，避免原生 `EventSource` 无法带 Authorization 头的致命缺陷；
 * 支持指数退避重连、心跳超时重连、`event: resync` 回调与页面卸载彻底释放连接。
 */

export interface SseFrame {
  id: string | null
  event: string
  data: unknown
}

export interface SseClientOptions {
  url: string
  getToken: () => string
  initialLastEventId?: number | string | null
  heartbeatTimeoutMs?: number
  maxRetryDelayMs?: number
  onOpen?: () => void
  onFrame: (frame: SseFrame) => void
  onResync?: (payload: {
    reason?: string
    afterSeq?: number
    bufferStartSeq?: number | null
  }) => void
  onError?: (error: unknown) => void
  onStatusChange?: (status: 'connecting' | 'open' | 'reconnecting' | 'closed') => void
}

export interface SseClientHandle {
  close: () => void
  getLastEventId: () => number | null
}

/**
 * @description 获取当前请求应使用的 Bearer 令牌（演示标签页优先读取 sessionStorage 短期票据令牌，不影响普通登录态）。
 * @returns {string} 令牌字符串。
 */
export function getTrainingBearerToken(fallbackToken: () => string): string {
  try {
    const demoToken = sessionStorage.getItem('training_demo_token')
    if (demoToken && demoToken.trim()) return demoToken.trim()
  } catch {
    // 非浏览器环境忽略
  }
  return fallbackToken() || ''
}

/**
 * @description 解析单个 SSE 原始帧块（由空行分隔的若干行）。
 * @param {string} rawBlock 原始块文本。
 * @returns {SseFrame | null} 解析后的帧对象；注释块或空块返回 null。
 */
export function parseSseBlock(rawBlock: string): SseFrame | null {
  const lines = rawBlock.split(/\r?\n/u)
  let id: string | null = null
  let event = 'message'
  const dataLines: string[] = []
  for (const line of lines) {
    if (!line || line.startsWith(':')) continue
    const colon = line.indexOf(':')
    const field = colon >= 0 ? line.slice(0, colon).trim() : line.trim()
    let value = colon >= 0 ? line.slice(colon + 1) : ''
    if (value.startsWith(' ')) value = value.slice(1)
    if (field === 'id') id = value
    else if (field === 'event') event = value || 'message'
    else if (field === 'data') dataLines.push(value)
  }
  if (dataLines.length === 0) return null
  const rawData = dataLines.join('\n')
  let parsed: unknown = rawData
  try {
    parsed = JSON.parse(rawData)
  } catch {
    parsed = rawData
  }
  return { id, event, data: parsed }
}

/**
 * @description 建立带 Authorization 与 Last-Event-ID 的可重连 SSE 订阅。
 * @param {SseClientOptions} options 订阅配置。
 * @returns {SseClientHandle} 控制器句柄。
 */
export function createSseClient(options: SseClientOptions): SseClientHandle {
  const heartbeatTimeoutMs = options.heartbeatTimeoutMs ?? 45000
  const maxRetryDelayMs = options.maxRetryDelayMs ?? 15000
  let closed = false
  let controller: AbortController | null = null
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null
  let heartbeatTimer: ReturnType<typeof setTimeout> | null = null
  let retryCount = 0
  let lastEventId: number | null =
    options.initialLastEventId != null && Number.isFinite(Number(options.initialLastEventId))
      ? Number(options.initialLastEventId)
      : null

  const clearTimers = () => {
    if (reconnectTimer) {
      clearTimeout(reconnectTimer)
      reconnectTimer = null
    }
    if (heartbeatTimer) {
      clearTimeout(heartbeatTimer)
      heartbeatTimer = null
    }
  }

  const resetHeartbeat = (triggerReconnect: () => void) => {
    if (heartbeatTimer) clearTimeout(heartbeatTimer)
    heartbeatTimer = setTimeout(() => {
      if (!closed) triggerReconnect()
    }, heartbeatTimeoutMs)
  }

  const scheduleReconnect = () => {
    if (closed) return
    if (reconnectTimer) clearTimeout(reconnectTimer)
    retryCount += 1
    const delay = Math.min(1000 * Math.pow(2, retryCount - 1), maxRetryDelayMs)
    options.onStatusChange?.('reconnecting')
    reconnectTimer = setTimeout(() => {
      void connect()
    }, delay)
  }

  const buildUrl = () => {
    if (lastEventId == null || lastEventId <= 0) return options.url
    const sep = options.url.includes('?') ? '&' : '?'
    return `${options.url}${sep}afterSeq=${lastEventId}`
  }

  const connect = async () => {
    if (closed) return
    clearTimers()
    controller?.abort()
    controller = new AbortController()
    const currentController = controller
    options.onStatusChange?.(retryCount > 0 ? 'reconnecting' : 'connecting')

    const headers: Record<string, string> = {
      accept: 'text/event-stream'
    }
    const token = options.getToken()
    if (token) headers.authorization = `Bearer ${token}`
    if (lastEventId != null && lastEventId > 0) {
      headers['last-event-id'] = String(lastEventId)
    }

    try {
      const response = await fetch(buildUrl(), {
        method: 'GET',
        headers,
        signal: currentController.signal,
        cache: 'no-store'
      })
      if (!response.ok || !response.body) {
        throw new Error(`SSE HTTP ${response.status}`)
      }
      retryCount = 0
      options.onOpen?.()
      options.onStatusChange?.('open')
      resetHeartbeat(() => {
        currentController.abort()
        scheduleReconnect()
      })

      const reader = response.body.getReader()
      const decoder = new TextDecoder('utf-8')
      let buffer = ''

      while (!closed) {
        const { value, done } = await reader.read()
        if (done) break
        resetHeartbeat(() => {
          currentController.abort()
          scheduleReconnect()
        })
        buffer += decoder.decode(value, { stream: true }).replace(/\r\n/gu, '\n')
        let sepIndex = buffer.indexOf('\n\n')
        while (sepIndex >= 0) {
          const block = buffer.slice(0, sepIndex)
          buffer = buffer.slice(sepIndex + 2)
          const frame = parseSseBlock(block)
          if (frame) {
            if (frame.id != null && /^\d+$/u.test(frame.id)) {
              lastEventId = Number(frame.id)
            }
            if (frame.event === 'resync') {
              const payload = (frame.data && typeof frame.data === 'object' ? frame.data : {}) as {
                reason?: string
                afterSeq?: number
                bufferStartSeq?: number | null
              }
              if (
                payload.bufferStartSeq != null &&
                Number.isFinite(Number(payload.bufferStartSeq))
              ) {
                lastEventId = Number(payload.bufferStartSeq)
              }
              options.onResync?.(payload)
            }
            options.onFrame(frame)
          }
          sepIndex = buffer.indexOf('\n\n')
        }
      }
      if (!closed) scheduleReconnect()
    } catch (error) {
      if (closed || currentController.signal.aborted) return
      options.onError?.(error)
      scheduleReconnect()
    }
  }

  void connect()

  return {
    close() {
      if (closed) return
      closed = true
      clearTimers()
      controller?.abort()
      controller = null
      options.onStatusChange?.('closed')
    },
    getLastEventId() {
      return lastEventId
    }
  }
}

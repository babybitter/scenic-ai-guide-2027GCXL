/**
 * @fileoverview 实训域服务端时钟同步器（T-312）。
 * @description 通过 5 次往返采样 `GET /api/training/time` 取 RTT 中位数对应的偏移量，
 * 当检测到与服务端时钟漂移 > 2,000 ms 时自动触发重同步，确保首答倒计时与事件时间戳可信。
 */

export const CLOCK_SAMPLE_COUNT = 5
export const CLOCK_DRIFT_RESYNC_MS = 2000

export interface ClockSyncSample {
  offsetMs: number
  rttMs: number
}

export interface ClockSyncState {
  synced: boolean
  offsetMs: number
  rttMs: number
  lastSyncedAt: number
  resyncCount: number
}

export interface ClockSyncOptions {
  fetchServerTime: () => Promise<{ serverNowMs: number }>
  sampleCount?: number
  driftThresholdMs?: number
  now?: () => number
  onResync?: (state: ClockSyncState) => void
}

export interface ClockSyncHandle {
  sync: () => Promise<ClockSyncState>
  getServerNowMs: () => number
  getOffsetMs: () => number
  getState: () => ClockSyncState
  checkDriftAndResync: (serverReferenceMs?: number) => Promise<boolean>
}

/**
 * @description 计算一组采样的中位数偏移（按 RTT 排序取最优半数样本的中位数，抗抖动）。
 * @param {ClockSyncSample[]} samples 采样数组。
 * @returns {{ offsetMs: number; rttMs: number }} 中位数偏移与中位数 RTT。
 */
export function computeMedianClockOffset(samples: ClockSyncSample[]): {
  offsetMs: number
  rttMs: number
} {
  if (!samples.length) return { offsetMs: 0, rttMs: 0 }
  const valid = samples
    .filter((s) => Number.isFinite(s.offsetMs) && Number.isFinite(s.rttMs) && s.rttMs >= 0)
    .sort((a, b) => a.rttMs - b.rttMs)
  if (!valid.length) return { offsetMs: 0, rttMs: 0 }
  const bestHalf = valid.slice(0, Math.max(1, Math.ceil(valid.length / 2)))
  const offsets = bestHalf.map((s) => s.offsetMs).sort((a, b) => a - b)
  const rtts = bestHalf.map((s) => s.rttMs).sort((a, b) => a - b)
  const mid = Math.floor(bestHalf.length / 2)
  const medianOffset =
    bestHalf.length % 2 === 1 ? offsets[mid] : Math.round((offsets[mid - 1] + offsets[mid]) / 2)
  const medianRtt =
    bestHalf.length % 2 === 1 ? rtts[mid] : Math.round((rtts[mid - 1] + rtts[mid]) / 2)
  return { offsetMs: medianOffset, rttMs: medianRtt }
}

/**
 * @description 创建实训时钟同步器（默认 5 次往返采样 + 漂移 > 2,000 ms 自动重同步）。
 * @param {ClockSyncOptions} options 采样配置。
 * @returns {ClockSyncHandle} 时钟同步句柄。
 */
export function createClockSync(options: ClockSyncOptions): ClockSyncHandle {
  const sampleCount = Math.max(1, options.sampleCount ?? CLOCK_SAMPLE_COUNT)
  const driftThresholdMs = Math.max(100, options.driftThresholdMs ?? CLOCK_DRIFT_RESYNC_MS)
  const now = options.now ?? (() => Date.now())

  const state: ClockSyncState = {
    synced: false,
    offsetMs: 0,
    rttMs: 0,
    lastSyncedAt: 0,
    resyncCount: 0
  }

  async function sync(): Promise<ClockSyncState> {
    const samples: ClockSyncSample[] = []
    for (let i = 0; i < sampleCount; i += 1) {
      const t0 = now()
      try {
        const res = await options.fetchServerTime()
        const t1 = now()
        const rttMs = Math.max(0, t1 - t0)
        const estimatedServerAtReceipt = res.serverNowMs + Math.round(rttMs / 2)
        samples.push({
          offsetMs: estimatedServerAtReceipt - t1,
          rttMs
        })
      } catch {
        // 单次失败跳过，保留其余成功样本
      }
    }
    if (samples.length > 0) {
      const { offsetMs, rttMs } = computeMedianClockOffset(samples)
      state.offsetMs = offsetMs
      state.rttMs = rttMs
      state.synced = true
      state.lastSyncedAt = now()
    }
    return { ...state }
  }

  async function checkDriftAndResync(serverReferenceMs?: number): Promise<boolean> {
    const refMs =
      serverReferenceMs != null && Number.isFinite(serverReferenceMs) ? serverReferenceMs : NaN
    const drift = Number.isFinite(refMs)
      ? Math.abs(refMs - (now() + state.offsetMs))
      : state.synced
        ? 0
        : driftThresholdMs + 1
    if (drift > driftThresholdMs) {
      state.resyncCount += 1
      const next = await sync()
      options.onResync?.(next)
      return true
    }
    return false
  }

  return {
    sync,
    getServerNowMs: () => now() + state.offsetMs,
    getOffsetMs: () => state.offsetMs,
    getState: () => ({ ...state }),
    checkDriftAndResync
  }
}

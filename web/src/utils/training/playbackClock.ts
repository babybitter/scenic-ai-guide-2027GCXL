/**
 * @fileoverview 实训过程回放纯 TypeScript 虚拟时钟引擎（T-307）。
 * @description 零 Vue/DOM 依赖，可直接单测：
 * - 按 `tMs` 升序规整事件序列，以真实相对时刻 `currentRealMs` 为唯一游标（避免来回反演失真）；
 * - 播放推进遇到相邻事件空档 > 5,000 ms 时虚拟时间 1,000 ms 快进跳过并回调 `onGapCompressed`；
 * - `seek(tMs)` 先彻底重置已展示事件集合，再通过二分查找（`upperBound`）重放至游标，
 *   绝不残留拖动前旧事件；
 * - 支持 `play()`、`pause()`、`seek(tMs)`、`seekToSeq(seq)`、`setRate(0.5..4)` 与关键帧书签。
 */

export const GAP_COMPRESS_THRESHOLD_MS = 5000
export const GAP_COMPRESSED_DURATION_MS = 1000

export interface PlaybackEventLike {
  seq: number
  type: string
  clientTMs: number | null
  target?: string | null
}

export interface PlaybackSegment {
  startRealMs: number
  endRealMs: number
  startVirtualMs: number
  endVirtualMs: number
  compressed: boolean
  skippedMs: number
}

export interface PlaybackSnapshot {
  playing: boolean
  rate: number
  virtualMs: number
  totalVirtualMs: number
  totalRealMs: number
  maxSeq: number
  currentEvent: PlaybackEventLike | null
  visibleCount: number
  totalEvents: number
  finished: boolean
}

export interface PlaybackClockOptions<T extends PlaybackEventLike = PlaybackEventLike> {
  events: T[]
  onGapCompressed?: (payload: { fromMs: number; toMs: number; skippedMs: number }) => void
  onSnapshot?: (snapshot: PlaybackSnapshot, visibleEvents: T[]) => void
  onFinish?: () => void
}

export interface PlaybackClockController<T extends PlaybackEventLike = PlaybackEventLike> {
  play: () => void
  pause: () => void
  toggle: () => void
  seek: (realMs: number) => PlaybackSnapshot
  seekToSeq: (seq: number) => PlaybackSnapshot
  setRate: (rate: number) => number
  getRate: () => number
  getState: () => PlaybackSnapshot
  getVisibleEvents: () => T[]
  getSegments: () => PlaybackSegment[]
  getBookmarks: () => Array<{
    type: string
    label: string
    seq: number
    realMs: number
    virtualMs: number
  }>
  destroy: () => void
}

export const KEY_BOOKMARK_DEFS: ReadonlyArray<{ type: string; label: string }> = [
  { type: 'FIRST_ANSWER', label: '首答' },
  { type: 'FU_TRIGGER', label: '追问' },
  { type: 'DRAFT_CONFIRM', label: '确认稿' },
  { type: 'PEND_REGISTER', label: '登记' },
  { type: 'TRANSFER', label: '转交' },
  { type: 'FINAL_REPLY_SUBMIT', label: '最终答复' },
  { type: 'SUBMIT', label: '交卷' }
]

/**
 * @description 二分查找最后一个满足 `item.clientTMs <= targetMs` 的下标（无满足项返回 -1）。
 * @param {Array<{clientTMs: number}>} sorted 已按 clientTMs 升序排列的事件数组。
 * @param {number} targetMs 目标真实相对时刻（毫秒）。
 * @returns {number} 命中下标。
 */
export function upperBoundByTime<T extends { clientTMs: number }>(
  sorted: T[],
  targetMs: number
): number {
  let lo = 0
  let hi = sorted.length - 1
  let ans = -1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (sorted[mid].clientTMs <= targetMs) {
      ans = mid
      lo = mid + 1
    } else {
      hi = mid - 1
    }
  }
  return ans
}

/**
 * @description 创建过程回放虚拟时钟实例。
 * @template T
 * @param {PlaybackClockOptions<T>} options 配置与事件数组。
 * @returns {PlaybackClockController<T>} 虚拟时钟控制器。
 */
export function createPlaybackClock<T extends PlaybackEventLike = PlaybackEventLike>(
  options: PlaybackClockOptions<T>
): PlaybackClockController<T> {
  const sortedEvents: Array<Omit<T, 'clientTMs'> & { clientTMs: number }> = [
    ...(options.events || [])
  ]
    .map((ev) => {
      const raw = ev.clientTMs != null && Number.isFinite(ev.clientTMs) ? Number(ev.clientTMs) : null
      // 若某条早期事件混入了 Unix 绝对时间戳（> 24 小时），视为相对起点 0，避免总时长炸成千万分钟
      const safeMs = raw != null && raw >= 0 && raw <= 86_400_000 ? raw : 0
      return { ...ev, clientTMs: safeMs }
    })
    .sort((a, b) => a.clientTMs - b.clientTMs || a.seq - b.seq)

  // 构建压缩段表：每个段对应相邻两事件的真实区间与虚拟区间。
  const segments: PlaybackSegment[] = []
  const eventVirtualTimes: number[] = []
  const totalRealMs = sortedEvents.length > 0 ? sortedEvents[sortedEvents.length - 1].clientTMs : 0

  if (sortedEvents.length === 0) {
    segments.push({
      startRealMs: 0,
      endRealMs: 0,
      startVirtualMs: 0,
      endVirtualMs: 0,
      compressed: false,
      skippedMs: 0
    })
  } else {
    let virtualCursor = sortedEvents[0].clientTMs
    eventVirtualTimes.push(virtualCursor)
    for (let i = 1; i < sortedEvents.length; i += 1) {
      const prevReal = sortedEvents[i - 1].clientTMs
      const currReal = sortedEvents[i].clientTMs
      const gap = currReal - prevReal
      if (gap > GAP_COMPRESS_THRESHOLD_MS) {
        segments.push({
          startRealMs: prevReal,
          endRealMs: currReal,
          startVirtualMs: virtualCursor,
          endVirtualMs: virtualCursor + GAP_COMPRESSED_DURATION_MS,
          compressed: true,
          skippedMs: gap
        })
        virtualCursor += GAP_COMPRESSED_DURATION_MS
      } else {
        segments.push({
          startRealMs: prevReal,
          endRealMs: currReal,
          startVirtualMs: virtualCursor,
          endVirtualMs: virtualCursor + gap,
          compressed: false,
          skippedMs: 0
        })
        virtualCursor += gap
      }
      eventVirtualTimes.push(virtualCursor)
    }
  }

  const totalVirtualMs =
    eventVirtualTimes.length > 0 ? eventVirtualTimes[eventVirtualTimes.length - 1] : 0

  let playing = false
  let rate = 1
  let currentRealMs = 0
  let visibleEvents: Array<Omit<T, 'clientTMs'> & { clientTMs: number }> = []
  let notifiedCompressedSeg = -1
  let tickTimer: ReturnType<typeof setInterval> | null = null
  let lastWallMs = 0

  const bookmarks = KEY_BOOKMARK_DEFS.map((def) => {
    const idx = sortedEvents.findIndex((ev) => ev.type === def.type)
    if (idx < 0) return null
    return {
      type: def.type,
      label: def.label,
      seq: sortedEvents[idx].seq,
      realMs: sortedEvents[idx].clientTMs,
      virtualMs: eventVirtualTimes[idx] ?? 0
    }
  }).filter((item): item is NonNullable<typeof item> => item !== null)

  function realToVirtual(realMs: number): number {
    const clamped = Math.max(0, Math.min(realMs, totalRealMs))
    if (sortedEvents.length === 0) return 0
    if (clamped <= sortedEvents[0].clientTMs) return clamped
    for (const seg of segments) {
      if (!seg.compressed && clamped >= seg.startRealMs && clamped <= seg.endRealMs) {
        return seg.startVirtualMs + (clamped - seg.startRealMs)
      }
    }
    for (const seg of segments) {
      if (seg.compressed && clamped > seg.startRealMs && clamped < seg.endRealMs) {
        return seg.startVirtualMs
      }
    }
    return totalVirtualMs
  }

  function rebuildVisible(realMs: number): PlaybackSnapshot {
    const clampedReal = Math.max(0, Math.min(realMs, totalRealMs))
    currentRealMs = clampedReal
    const idx = sortedEvents.length > 0 ? upperBoundByTime(sortedEvents, clampedReal) : -1
    // 先彻底重置已展示事件，再按二分结果重放 0..idx，杜绝拖动前旧事件残留。
    visibleEvents = idx >= 0 ? sortedEvents.slice(0, idx + 1) : []
    const currentEvent = idx >= 0 ? sortedEvents[idx] : null
    const maxSeq = visibleEvents.length > 0 ? visibleEvents[visibleEvents.length - 1].seq : 0
    const virtualMs = realToVirtual(clampedReal)
    const snapshot: PlaybackSnapshot = {
      playing,
      rate,
      virtualMs,
      totalVirtualMs,
      totalRealMs,
      maxSeq,
      currentEvent,
      visibleCount: visibleEvents.length,
      totalEvents: sortedEvents.length,
      finished: sortedEvents.length > 0 && clampedReal >= totalRealMs
    }
    options.onSnapshot?.(snapshot, [...visibleEvents] as T[])
    return snapshot
  }

  function stopTimer() {
    if (tickTimer) {
      clearInterval(tickTimer)
      tickTimer = null
    }
  }

  function pause() {
    playing = false
    stopTimer()
    rebuildVisible(currentRealMs)
  }

  function seek(targetRealMs: number): PlaybackSnapshot {
    const clampedReal = Math.max(0, Math.min(Number(targetRealMs) || 0, totalRealMs))
    notifiedCompressedSeg = segments.findIndex(
      (seg) => seg.compressed && clampedReal >= seg.startRealMs && clampedReal < seg.endRealMs
    )
    return rebuildVisible(clampedReal)
  }

  function seekToSeq(seq: number): PlaybackSnapshot {
    const idx = sortedEvents.findIndex((ev) => ev.seq === seq)
    if (idx < 0) return rebuildVisible(currentRealMs)
    return seek(sortedEvents[idx].clientTMs)
  }

  function step(deltaWallMs: number) {
    if (!playing) return
    let remainingVirtual = deltaWallMs * rate
    while (remainingVirtual > 0 && currentRealMs < totalRealMs) {
      // 检查当前是否处于某个压缩空档内部 (startRealMs, endRealMs)
      const activeGapIdx = segments.findIndex(
        (seg) => seg.compressed && currentRealMs >= seg.startRealMs && currentRealMs < seg.endRealMs
      )
      if (activeGapIdx >= 0) {
        const seg = segments[activeGapIdx]
        const currentVirtual = realToVirtual(currentRealMs)
        const leftVirtual = seg.endVirtualMs - currentVirtual
        if (notifiedCompressedSeg !== activeGapIdx) {
          notifiedCompressedSeg = activeGapIdx
          options.onGapCompressed?.({
            fromMs: seg.startRealMs,
            toMs: seg.endRealMs,
            skippedMs: seg.skippedMs
          })
        }
        if (remainingVirtual >= leftVirtual) {
          currentRealMs = seg.endRealMs
          remainingVirtual -= leftVirtual
        } else {
          // 空档内部按虚拟时间比例停在中间，等待下一次 tick 跨过
          const ratio = remainingVirtual / GAP_COMPRESSED_DURATION_MS
          currentRealMs = Math.min(
            seg.endRealMs - 1,
            seg.startRealMs + Math.floor((seg.endRealMs - seg.startRealMs) * ratio)
          )
          remainingVirtual = 0
        }
        continue
      }
      // 找到下一个非压缩段终点或压缩段起点
      const upcomingGap = segments.find((seg) => seg.compressed && seg.startRealMs > currentRealMs)
      const nextStopReal = upcomingGap ? upcomingGap.startRealMs : totalRealMs
      const realSpan = nextStopReal - currentRealMs
      if (remainingVirtual >= realSpan) {
        currentRealMs = nextStopReal
        remainingVirtual -= realSpan
      } else {
        currentRealMs += remainingVirtual
        remainingVirtual = 0
      }
    }

    rebuildVisible(currentRealMs)
    if (currentRealMs >= totalRealMs) {
      playing = false
      stopTimer()
      rebuildVisible(totalRealMs)
      options.onFinish?.()
    }
  }

  function play() {
    if (sortedEvents.length === 0) return
    if (currentRealMs >= totalRealMs) {
      seek(0)
    }
    if (playing) return
    playing = true
    lastWallMs = Date.now()
    rebuildVisible(currentRealMs)
    stopTimer()
    tickTimer = setInterval(() => {
      const now = Date.now()
      const dt = Math.max(0, now - lastWallMs)
      lastWallMs = now
      step(dt)
    }, 50)
  }

  function setRate(nextRate: number): number {
    const clamped = Math.max(0.5, Math.min(4, Number(nextRate) || 1))
    rate = clamped
    rebuildVisible(currentRealMs)
    return rate
  }

  function getState(): PlaybackSnapshot {
    const idx = sortedEvents.length > 0 ? upperBoundByTime(sortedEvents, currentRealMs) : -1
    return {
      playing,
      rate,
      virtualMs: realToVirtual(currentRealMs),
      totalVirtualMs,
      totalRealMs,
      maxSeq: idx >= 0 ? sortedEvents[idx].seq : 0,
      currentEvent: idx >= 0 ? sortedEvents[idx] : null,
      visibleCount: visibleEvents.length,
      totalEvents: sortedEvents.length,
      finished: sortedEvents.length > 0 && currentRealMs >= totalRealMs
    }
  }

  function destroy() {
    playing = false
    stopTimer()
  }

  rebuildVisible(0)

  return {
    play,
    pause,
    toggle: () => (playing ? pause() : play()),
    seek,
    seekToSeq,
    setRate,
    getRate: () => rate,
    getState,
    getVisibleEvents: () => [...visibleEvents] as T[],
    getSegments: () => segments.map((seg) => ({ ...seg })),
    getBookmarks: () => bookmarks.map((b) => ({ ...b })),
    destroy
  }
}

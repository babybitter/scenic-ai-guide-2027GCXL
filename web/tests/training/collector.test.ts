/**
 * @fileoverview 实训前端行为采集 SDK 与时钟同步克制单测（T-312）。
 * @description 覆盖：
 * 1. 50 条自动刷盘切分与单调 `clientSeq` + UUID `eventId` 生成；
 * 2. 上报失败时指数退避保序重发（保留原 `eventId` 供服务端幂等去重）；
 * 3. 离页清空（`flushOnUnload` 优先 keepalive，失败回退 sendBeacon）；
 * 4. 文本输入仅采集 `TEXT_INPUT_START` + `TEXT_SUBMIT` 聚合统计（无逐键日志）；
 * 5. `clockSync` 5 次往返中位数偏移与漂移 > 2,000 ms 自动重同步。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { computeMedianClockOffset, createClockSync } from '../../src/utils/training/clockSync.ts'
import {
  createCollector,
  type CollectorTransport,
  type TrainingEventEnvelope
} from '../../src/utils/training/collector.ts'

test('collector：满 50 条自动刷盘，生成唯一 eventId 与单调递增 clientSeq', async () => {
  const sentBatches: TrainingEventEnvelope[][] = []
  const transport: CollectorTransport = {
    sendBatch: async (_sheetId, events) => {
      sentBatches.push([...events])
    }
  }

  const collector = createCollector({
    sheetId: 101,
    eventsUrl: '/api/training/sheets/101/events',
    flushIntervalMs: 10_000,
    maxBatchSize: 50,
    now: () => 10_000,
    getQuestionEndAt: () => 8_000,
    transport
  })

  for (let i = 0; i < 50; i += 1) {
    collector.emit({ type: 'MAT_OPEN', target: 'A', payload: { i } })
  }
  // 达到 50 条应立即触发异步刷盘
  await new Promise((r) => setTimeout(r, 15))
  assert.equal(sentBatches.length, 1)
  assert.equal(sentBatches[0].length, 50)
  assert.equal(sentBatches[0][0].clientSeq, 1)
  assert.equal(sentBatches[0][49].clientSeq, 50)
  assert.equal(sentBatches[0][0].clientT.tMs, 2000)
  const uniqueIds = new Set(sentBatches[0].map((e) => e.eventId))
  assert.equal(uniqueIds.size, 50, '每条事件的 eventId 必须唯一非空')
  collector.destroy()
})

test('collector：网络失败指数退避保序重试，重复重发保留原 eventId 实现幂等去重', async () => {
  const attempts: TrainingEventEnvelope[][] = []
  const transport: CollectorTransport = {
    sendBatch: async (_sheetId, events) => {
      attempts.push([...events])
      if (attempts.length === 1) {
        throw new Error('NETWORK_FLAKY')
      }
    }
  }

  const collector = createCollector({
    sheetId: 202,
    eventsUrl: '/api/training/sheets/202/events',
    flushIntervalMs: 10_000,
    baseRetryDelayMs: 20,
    maxRetryAttempts: 3,
    now: () => 5_000,
    transport
  })

  const first = collector.emit({ type: 'EVID_SELECT', target: 'chunk-1', eventId: 'fixed-uuid-1' })
  const second = collector.emit({ type: 'IDLE_15S', target: 'sheet' })
  await collector.flush()
  assert.equal(collector.getPendingCount(), 2, '首次失败不应丢弃队列')

  // 等待指数退避重试触发
  await new Promise((r) => setTimeout(r, 80))
  assert.equal(attempts.length, 2)
  assert.equal(collector.getPendingCount(), 0)
  assert.deepEqual(
    attempts[1].map((e) => e.eventId),
    [first.eventId, second.eventId],
    '重发必须严格保序并保留相同 eventId 供服务端去重'
  )
  collector.destroy()
})

test('collector：离页清空优先 keepalive，失败回退 sendBeacon；文字输入仅采起止统计', () => {
  const channels: string[] = []
  const transport: CollectorTransport = {
    sendBatch: async () => {},
    sendKeepalive: () => {
      channels.push('keepalive')
      return false
    },
    sendBeacon: () => {
      channels.push('beacon')
      return true
    }
  }

  const collector = createCollector({
    sheetId: 303,
    eventsUrl: '/api/training/sheets/303/events',
    flushIntervalMs: 10_000,
    now: () => 20_000,
    transport
  })

  const session = collector.trackTextInputStart('FIRST_ANSWER')
  const submitted = session.finishAndEmit('FIRST_ANSWER', 'text')
  assert.equal(submitted?.type, 'TEXT_SUBMIT')
  assert.equal(submitted?.payload?.charCount, 0)
  assert.equal(typeof submitted?.payload?.durationMs, 'number')

  const ok = collector.flushOnUnload()
  assert.equal(ok, true)
  assert.deepEqual(channels, ['keepalive', 'beacon'])
  assert.equal(collector.getPendingCount(), 0)
  collector.destroy()
})

test('clockSync：5 次往返中位数偏移计算与漂移 > 2,000 ms 自动重同步', async () => {
  const { offsetMs, rttMs } = computeMedianClockOffset([
    { offsetMs: 100, rttMs: 20 },
    { offsetMs: 120, rttMs: 30 },
    { offsetMs: 9000, rttMs: 500 }, // 离群高抖动样本应被半数过滤
    { offsetMs: 110, rttMs: 25 },
    { offsetMs: 130, rttMs: 40 }
  ])
  // 最优 3 个低 RTT 样本 offset 为 [100, 110, 120]，中位数为 110（剔除高抖动离群样本 9000）
  assert.equal(offsetMs, 110)
  assert.equal(rttMs, 25)

  let localNow = 10_000
  const serverBase = 10_000
  let resynced = 0
  const sync = createClockSync({
    sampleCount: 5,
    driftThresholdMs: 2000,
    now: () => localNow,
    fetchServerTime: async () => ({ serverNowMs: serverBase }),
    onResync: () => {
      resynced += 1
    }
  })

  const initial = await sync.sync()
  assert.equal(initial.offsetMs, 0)

  // 模拟本地时钟突然偏移 +3500ms（超过 2000ms 漂移阈值）
  localNow += 3500
  const triggered = await sync.checkDriftAndResync(serverBase + 100)
  assert.equal(triggered, true)
  assert.equal(resynced, 1)
  assert.equal(sync.getOffsetMs(), -3500)
})

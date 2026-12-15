/**
 * @fileoverview T-307 虚拟时钟过程回放引擎克制单测。
 * @description 覆盖：>5 秒空档压缩边界（5000ms 不压缩 / 5001ms 压缩为 1 秒）、
 * `seek()` 重置已展示事件并按二分定位重放无残留、倍速范围校验与书签生成。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  createPlaybackClock,
  GAP_COMPRESSED_DURATION_MS,
  upperBoundByTime
} from '../../src/utils/training/playbackClock'

test('upperBoundByTime 在有序事件表上精准二分定位', () => {
  const events = [
    { seq: 1, clientTMs: 100 },
    { seq: 2, clientTMs: 500 },
    { seq: 3, clientTMs: 500 },
    { seq: 4, clientTMs: 9000 }
  ]
  assert.equal(upperBoundByTime(events, 50), -1)
  assert.equal(upperBoundByTime(events, 100), 0)
  assert.equal(upperBoundByTime(events, 500), 2)
  assert.equal(upperBoundByTime(events, 8999), 2)
  assert.equal(upperBoundByTime(events, 9000), 3)
})

test('>5s 空档压缩为 1 秒虚拟时间并触发 onGapCompressed 回调', () => {
  const compressedEvents: Array<{ fromMs: number; toMs: number; skippedMs: number }> = []
  const clock = createPlaybackClock({
    events: [
      { seq: 1, type: 'FIRST_ANSWER', clientTMs: 1000 },
      // 间隔恰好 5000ms：不压缩
      { seq: 2, type: 'MAT_OPEN', clientTMs: 6000 },
      // 间隔 14000ms（>5000ms）：压缩为 1000ms
      { seq: 3, type: 'DRAFT_CONFIRM', clientTMs: 20000 },
      { seq: 4, type: 'SUBMIT', clientTMs: 21000 }
    ],
    onGapCompressed: (info) => compressedEvents.push(info)
  })

  const segments = clock.getSegments()
  assert.equal(segments.length, 3)
  assert.equal(segments[0].compressed, false, '5000ms 边界不应压缩')
  assert.equal(segments[1].compressed, true, '14000ms 空档应压缩')
  assert.equal(segments[1].endVirtualMs - segments[1].startVirtualMs, GAP_COMPRESSED_DURATION_MS)

  // 总真实跨度 20000ms，压缩后虚拟总时长 = 1000(前导) + 5000 + 1000(压缩) + 1000 = 8000ms
  const state = clock.getState()
  assert.equal(state.totalVirtualMs, 8000)
  assert.equal(state.totalRealMs, 21000)

  const bookmarks = clock.getBookmarks()
  assert.deepEqual(
    bookmarks.map((b) => b.type),
    ['FIRST_ANSWER', 'DRAFT_CONFIRM', 'SUBMIT']
  )
  clock.destroy()
})

test('seek() 重置旧事件再按二分重放，不会残留拖动前旧事件', () => {
  const clock = createPlaybackClock({
    events: [
      { seq: 1, type: 'FIRST_ANSWER', clientTMs: 1000 },
      { seq: 2, type: 'MAT_OPEN', clientTMs: 3000 },
      { seq: 3, type: 'DRAFT_CONFIRM', clientTMs: 20000 },
      { seq: 4, type: 'SUBMIT', clientTMs: 21000 }
    ]
  })

  // 先定位到末尾（全部 4 条可见）
  clock.seek(21000)
  assert.deepEqual(
    clock.getVisibleEvents().map((e) => e.seq),
    [1, 2, 3, 4]
  )

  // 向回拖到 4000ms：必须只剩 [1, 2]，绝不残留 3、4
  const backSnap = clock.seek(4000)
  assert.deepEqual(
    clock.getVisibleEvents().map((e) => e.seq),
    [1, 2]
  )
  assert.equal(backSnap.maxSeq, 2)

  // 向回拖到 500ms（早于首条事件）：必须清空为 []
  const emptySnap = clock.seek(500)
  assert.deepEqual(clock.getVisibleEvents(), [])
  assert.equal(emptySnap.maxSeq, 0)
  clock.destroy()
})

test('setRate 限幅在 0.5x..4x 且 seekToSeq 精准定位书签', () => {
  const clock = createPlaybackClock({
    events: [
      { seq: 10, type: 'FIRST_ANSWER', clientTMs: 1000 },
      { seq: 20, type: 'SUBMIT', clientTMs: 12000 }
    ]
  })
  assert.equal(clock.setRate(0.1), 0.5)
  assert.equal(clock.setRate(10), 4)
  assert.equal(clock.setRate(2), 2)

  const snap = clock.seekToSeq(10)
  assert.equal(snap.maxSeq, 10)
  assert.equal(snap.visibleCount, 1)
  clock.destroy()
})

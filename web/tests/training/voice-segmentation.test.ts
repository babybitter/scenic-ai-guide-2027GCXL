/**
 * @fileoverview T-510 长语音分段 PCM WAV 编码、按序合并去重与倒计时不变性单测。
 */

import assert from 'node:assert/strict'
import test from 'node:test'

import {
  MAX_SINGLE_ASR_SEGMENT_MS,
  computeSegmentPlan,
  encodeMono16kWav,
  mergeSegmentTranscripts
} from '../../src/utils/voice/pcmRecorder'

test('encodes standard 16 kHz mono 16-bit PCM WAV header and resamples 48 kHz input', async () => {
  // 1 秒 48 kHz 单声道正弦样本
  const samples = new Float32Array(48_000)
  for (let i = 0; i < samples.length; i += 1) {
    samples[i] = Math.sin((2 * Math.PI * 440 * i) / 48_000) * 0.5
  }
  const blob = encodeMono16kWav(samples, 48_000)
  assert.equal(blob.type, 'audio/wav')
  const bytes = await blob.arrayBuffer()
  const view = new DataView(bytes)
  const ascii = (off: number, len: number) =>
    String.fromCharCode(...new Uint8Array(bytes, off, len))

  assert.equal(ascii(0, 4), 'RIFF')
  assert.equal(ascii(8, 4), 'WAVE')
  assert.equal(ascii(12, 4), 'fmt ')
  assert.equal(view.getUint16(20, true), 1) // PCM
  assert.equal(view.getUint16(22, true), 1) // mono
  assert.equal(view.getUint32(24, true), 16_000) // 16 kHz
  assert.equal(view.getUint16(34, true), 16) // 16-bit
  assert.equal(ascii(36, 4), 'data')
  assert.equal(view.getUint32(40, true), 16_000 * 2)
  assert.equal(bytes.byteLength, 44 + 32_000)
})

test('splits 120s long speech into segments strictly under xfyun 60s single-utterance limit', () => {
  const plan = computeSegmentPlan(120_000, MAX_SINGLE_ASR_SEGMENT_MS)
  assert.deepEqual(plan, [40_000, 40_000, 40_000])
  assert.ok(plan.every((ms) => ms < 60_000))
})

test('merges ordered multi-segment transcripts and deduplicates boundary overlap', () => {
  const merged = mergeSegmentTranscripts([
    '梵宫圣坛容纳人数两份资料写得不一样',
    '两份资料写得不一样，一份写千人另一份写2000人',
    '另一份写2000人，我帮您登记核实。'
  ])
  assert.equal(merged, '梵宫圣坛容纳人数两份资料写得不一样，一份写千人另一份写2000人，我帮您登记核实。')
})

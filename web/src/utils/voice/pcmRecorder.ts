/**
 * @fileoverview 浏览器 16 kHz 单声道 16-bit PCM WAV 采集、长语音分段转写与去重合并工具（T-510）。
 * @description
 * - 讯飞流式听写（IAT）单次音频上限为 60 秒，且要求 16 kHz 单声道 16 位 PCM WAV/PCM 或 MP3；
 * - 本模块在浏览器端通过 Web Audio API 实时采集单声道 PCM，按 40 秒分段切分（确保 120 秒长语音
 *   分成 3 段、每段均 < 60 秒且及时并发/顺序转写），编码为标准 16 kHz 16-bit 单声道 WAV；
 * - 合并多段转写时自动去除段间边界重叠词组，且若学员已手动修改文字则不覆盖手动编辑结果；
 * - 纯函数部分（`encodeMono16kWav`、`mergeSegmentTranscripts`、`computeSegmentPlan`）零 DOM 依赖，可直接单测。
 */

export const MAX_SINGLE_ASR_SEGMENT_MS = 40_000
export const TARGET_ASR_SAMPLE_RATE = 16_000

/**
 * @description 将任意采样率的单声道 Float32 PCM 重采样并编码为标准 16 kHz 16-bit 单声道 WAV Blob。
 * @param {Float32Array} samples 原始单声道采样值（范围 [-1, 1]）。
 * @param {number} inputSampleRate 输入采样率（如 44100 或 48000）。
 * @returns {Blob} 标准 `audio/wav` Blob。
 */
export function encodeMono16kWav(samples: Float32Array, inputSampleRate: number): Blob {
  const srcRate = Number.isFinite(inputSampleRate) && inputSampleRate > 0 ? inputSampleRate : TARGET_ASR_SAMPLE_RATE
  const ratio = srcRate / TARGET_ASR_SAMPLE_RATE
  const outLength = Math.max(1, Math.round(samples.length / ratio))
  const pcm16 = new Int16Array(outLength)

  for (let i = 0; i < outLength; i += 1) {
    const srcPos = i * ratio
    const low = Math.floor(srcPos)
    const high = Math.min(samples.length - 1, low + 1)
    const frac = srcPos - low
    const sample = samples[low] * (1 - frac) + samples[high] * frac
    const clamped = Math.max(-1, Math.min(1, sample))
    pcm16[i] = clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff)
  }

  const dataBytes = pcm16.byteLength
  const buffer = new ArrayBuffer(44 + dataBytes)
  const view = new DataView(buffer)
  const writeAscii = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i += 1) {
      view.setUint8(offset + i, str.charCodeAt(i))
    }
  }

  writeAscii(0, 'RIFF')
  view.setUint32(4, 36 + dataBytes, true)
  writeAscii(8, 'WAVE')
  writeAscii(12, 'fmt ')
  view.setUint32(16, 16, true) // PCM chunk size
  view.setUint16(20, 1, true) // AudioFormat = 1 (PCM)
  view.setUint16(22, 1, true) // NumChannels = 1 (mono)
  view.setUint32(24, TARGET_ASR_SAMPLE_RATE, true) // SampleRate = 16000
  view.setUint32(28, TARGET_ASR_SAMPLE_RATE * 2, true) // ByteRate = 32000
  view.setUint16(32, 2, true) // BlockAlign = 2
  view.setUint16(34, 16, true) // BitsPerSample = 16
  writeAscii(36, 'data')
  view.setUint32(40, dataBytes, true)
  new Int16Array(buffer, 44).set(pcm16)

  return new Blob([buffer], { type: 'audio/wav' })
}

/**
 * @description 将多段 Float32 采样块合并为连续单声道数组。
 */
export function flattenFloat32Chunks(chunks: Float32Array[]): Float32Array {
  const total = chunks.reduce((sum, item) => sum + item.length, 0)
  const out = new Float32Array(total)
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.length
  }
  return out
}

/**
 * @description 计算 120 秒录音按 40 秒单段切分的分段计划（用于校验不超过讯飞 60 秒单次上限）。
 */
export function computeSegmentPlan(totalDurationMs: number, segmentMs = MAX_SINGLE_ASR_SEGMENT_MS): number[] {
  const safeTotal = Math.max(0, Number(totalDurationMs || 0))
  const safeSeg = Math.max(1000, Math.min(55_000, Number(segmentMs || MAX_SINGLE_ASR_SEGMENT_MS)))
  if (safeTotal <= 0) return []
  const count = Math.ceil(safeTotal / safeSeg)
  const plan: number[] = []
  for (let i = 0; i < count; i += 1) {
    const remaining = safeTotal - i * safeSeg
    plan.push(Math.min(safeSeg, remaining))
  }
  return plan
}

/**
 * @description 按序合并多段语音识别文本，并去除相邻分段边界处的重复词尾/标点重叠。
 * @param {string[]} segments 按录制顺序排列的各段转写文本。
 * @returns {string} 合并去重后的完整文本。
 */
export function mergeSegmentTranscripts(segments: string[]): string {
  const cleaned = segments.map((s) => String(s || '').trim()).filter(Boolean)
  if (cleaned.length === 0) return ''
  let merged = cleaned[0]
  for (let i = 1; i < cleaned.length; i += 1) {
    const next = cleaned[i]
    // 检查最长 16 个字符的边界重叠，防止分段切点处重复出现同一个词。
    const maxOverlap = Math.min(16, merged.length, next.length)
    let overlap = 0
    for (let len = maxOverlap; len >= 2; len -= 1) {
      if (merged.slice(-len) === next.slice(0, len)) {
        overlap = len
        break
      }
    }
    const appendPart = overlap > 0 ? next.slice(overlap) : next
    if (!appendPart) continue
    const needsSep = /[A-Za-z0-9]$/u.test(merged) && /^[A-Za-z0-9]/u.test(appendPart)
    merged = `${merged}${needsSep ? ' ' : ''}${appendPart}`
  }
  return merged.trim()
}

export interface AsrSegmentResponse {
  text: string
  provider: 'xfyun' | 'browser' | 'mock' | string
  confidence?: number | null
}

export interface SegmentedVoiceRecorderOptions {
  /** 单段最大时长（默认 40 秒，严格小于讯飞 60 秒单次上限） */
  segmentDurationMs?: number
  /** 总录音上限（默认 120 秒） */
  maxTotalDurationMs?: number
  /** 转写单段 16kHz WAV 的后端调用函数 */
  transcribeSegment: (wavBlob: Blob, meta: { segmentIndex: number; durationMs: number }) => Promise<AsrSegmentResponse>
  /** 每段合并完成后增量回调（若返回 false 表示用户已手动编辑，不再覆盖输入框） */
  onPartialTranscript?: (mergedText: string, provider: string) => boolean | void
  /** 录音计时回调（毫秒） */
  onTick?: (elapsedMs: number) => void
  /** 发生权限拒绝或设备错误时的降级回调 */
  onFallbackToText?: (reason: string) => void
  /** 全部录音结束后返回最终合并的 WAV（用于归档/回放）与合并转写 */
  onComplete?: (result: {
    fullWavBlob: Blob | null
    segments: Array<{ wavBlob: Blob; durationMs: number; text: string; provider: string }>
    text: string
    provider: string
    durationMs: number
    confidence: number | null
  }) => void
}

export interface SegmentedVoiceRecorderHandle {
  start: () => Promise<boolean>
  stop: () => void
  cancel: () => void
  isRecording: () => boolean
}

/**
 * @description 创建支持长语音分段（≤40s/段）与 16 kHz PCM WAV 编码的浏览器录音器。
 */
export function createSegmentedVoiceRecorder(
  options: SegmentedVoiceRecorderOptions
): SegmentedVoiceRecorderHandle {
  const segmentDurationMs = Math.min(50_000, Math.max(10_000, options.segmentDurationMs ?? MAX_SINGLE_ASR_SEGMENT_MS))
  const maxTotalDurationMs = Math.max(segmentDurationMs, options.maxTotalDurationMs ?? 120_000)

  let stream: MediaStream | null = null
  let audioCtx: AudioContext | null = null
  let sourceNode: MediaStreamAudioSourceNode | null = null
  let processorNode: ScriptProcessorNode | null = null
  let active = false
  let startedAt = 0
  let segmentStartedAt = 0
  let segmentIndex = 0
  let currentChunks: Float32Array[] = []
  let allChunks: Float32Array[] = []
  let captureSampleRate = TARGET_ASR_SAMPLE_RATE
  let tickTimer: ReturnType<typeof setInterval> | null = null
  let maxTimer: ReturnType<typeof setTimeout> | null = null
  const segmentTasks: Array<Promise<{ segmentIndex: number; wavBlob: Blob; durationMs: number; text: string; provider: string; confidence: number | null }>> = []
  let userEditedDuringRecording = false

  function cleanupAudio() {
    if (tickTimer) {
      clearInterval(tickTimer)
      tickTimer = null
    }
    if (maxTimer) {
      clearTimeout(maxTimer)
      maxTimer = null
    }
    if (processorNode) {
      processorNode.onaudioprocess = null
      try {
        processorNode.disconnect()
      } catch {
        /* ignore */
      }
      processorNode = null
    }
    if (sourceNode) {
      try {
        sourceNode.disconnect()
      } catch {
        /* ignore */
      }
      sourceNode = null
    }
    if (audioCtx) {
      void audioCtx.close().catch(() => undefined)
      audioCtx = null
    }
    stream?.getTracks().forEach((track) => track.stop())
    stream = null
    active = false
  }

  function flushCurrentSegment() {
    if (currentChunks.length === 0) return
    const idx = segmentIndex
    segmentIndex += 1
    const durationMs = Math.max(200, Date.now() - segmentStartedAt)
    const mergedSamples = flattenFloat32Chunks(currentChunks)
    currentChunks = []
    segmentStartedAt = Date.now()
    const wavBlob = encodeMono16kWav(mergedSamples, captureSampleRate)

    const task = options
      .transcribeSegment(wavBlob, { segmentIndex: idx, durationMs })
      .then((res) => ({
        segmentIndex: idx,
        wavBlob,
        durationMs,
        text: String(res.text || '').trim(),
        provider: String(res.provider || 'mock'),
        confidence: res.confidence ?? null
      }))
      .then((seg) => {
        if (seg.text) {
          const keepEditing = options.onPartialTranscript?.(seg.text, seg.provider)
          if (keepEditing === false) userEditedDuringRecording = true
        }
        return seg
      })
      .catch(() => ({
        segmentIndex: idx,
        wavBlob,
        durationMs,
        text: '',
        provider: 'error',
        confidence: null
      }))
    segmentTasks.push(task)
  }

  async function start(): Promise<boolean> {
    if (active) return true
    const AudioContextCtor = (window as unknown as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext }).AudioContext
      || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia || !AudioContextCtor) {
      options.onFallbackToText?.('当前浏览器不支持实时 PCM 语音采集')
      return false
    }
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true
        }
      })
    } catch {
      options.onFallbackToText?.('麦克风权限被拒绝或设备不可用')
      return false
    }

    try {
      audioCtx = new AudioContextCtor()
      captureSampleRate = audioCtx.sampleRate || TARGET_ASR_SAMPLE_RATE
      sourceNode = audioCtx.createMediaStreamSource(stream)
      processorNode = audioCtx.createScriptProcessor(4096, 1, 1)
      currentChunks = []
      allChunks = []
      segmentTasks.length = 0
      segmentIndex = 0
      userEditedDuringRecording = false
      startedAt = Date.now()
      segmentStartedAt = startedAt
      active = true

      processorNode.onaudioprocess = (event) => {
        if (!active) return
        const input = event.inputBuffer.getChannelData(0)
        const copy = new Float32Array(input.length)
        copy.set(input)
        currentChunks.push(copy)
        allChunks.push(copy)
        if (Date.now() - segmentStartedAt >= segmentDurationMs) {
          flushCurrentSegment()
        }
      }
      sourceNode.connect(processorNode)
      processorNode.connect(audioCtx.destination)

      tickTimer = setInterval(() => {
        options.onTick?.(Date.now() - startedAt)
      }, 200)
      maxTimer = setTimeout(() => {
        stop()
      }, maxTotalDurationMs)
      return true
    } catch {
      cleanupAudio()
      options.onFallbackToText?.('音频采集初始化失败')
      return false
    }
  }

  function stop() {
    if (!active) return
    const totalDurationMs = Math.max(0, Date.now() - startedAt)
    const fullRate = captureSampleRate
    flushCurrentSegment()
    const fullWavBlob = allChunks.length > 0 ? encodeMono16kWav(flattenFloat32Chunks(allChunks), fullRate) : null
    allChunks = []
    cleanupAudio()

    void Promise.all(segmentTasks).then((settled) => {
      const ordered = settled.sort((a, b) => a.segmentIndex - b.segmentIndex)
      const text = mergeSegmentTranscripts(ordered.map((s) => s.text))
      const primaryProvider = ordered.find((s) => s.text && s.provider !== 'error')?.provider || 'mock'
      const confidences = ordered.map((s) => s.confidence).filter((c): c is number => c != null)
      const avgConfidence = confidences.length > 0
        ? confidences.reduce((sum, item) => sum + item, 0) / confidences.length
        : null
      options.onComplete?.({
        fullWavBlob,
        segments: ordered,
        text: userEditedDuringRecording ? '' : text,
        provider: primaryProvider,
        durationMs: totalDurationMs,
        confidence: avgConfidence
      })
    })
  }

  function cancel() {
    currentChunks = []
    allChunks = []
    segmentTasks.length = 0
    cleanupAudio()
  }

  return {
    start,
    stop,
    cancel,
    isRecording: () => active
  }
}

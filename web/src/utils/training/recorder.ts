/**
 * @fileoverview 实训演练 64 kbps / 120s 上限录音封装（T-312）。
 * @description 封装 `MediaRecorder` 采集、时长上限截断、multipart 上传到
 * `POST /api/training/sheets/:id/audio`，并在权限被拒或服务不可用时自动触发降级文字作答回调。
 */
import { uploadTrainingAudio } from '@/api/training'

export const TRAINING_AUDIO_BITRATE = 64_000
export const TRAINING_AUDIO_MAX_DURATION_MS = 120_000

export interface TrainingRecorderOptions {
  sheetId: number
  kind?: 'first_answer' | 'final_reply' | 'clarify'
  maxDurationMs?: number
  audioBitsPerSecond?: number
  transcribe?: boolean
  onFallbackToText?: (reason: string) => void
  onTick?: (elapsedMs: number) => void
}

export interface TrainingRecordResult {
  recordingId: number
  sha256: string
  url: string
  durationMs: number
  transcript: string
  confidence: number | null
}

export interface TrainingRecorderHandle {
  isSupported: () => boolean
  isRecording: () => boolean
  start: () => Promise<boolean>
  stop: () => Promise<TrainingRecordResult | null>
  cancel: () => void
}

function pickSupportedAudioMime(): string | null {
  if (typeof MediaRecorder === 'undefined') return null
  const candidates = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4']
  return candidates.find((m) => MediaRecorder.isTypeSupported(m)) || null
}

/**
 * @description 创建实训答卷录音控制器（64 kbps、最长 120 秒、失败自动降级文字）。
 * @param {TrainingRecorderOptions} options 录音参数与降级回调。
 * @returns {TrainingRecorderHandle} 录音控制器。
 */
export function createTrainingRecorder(options: TrainingRecorderOptions): TrainingRecorderHandle {
  const maxDurationMs = Math.min(
    TRAINING_AUDIO_MAX_DURATION_MS,
    Math.max(1000, options.maxDurationMs ?? TRAINING_AUDIO_MAX_DURATION_MS)
  )
  const bitrate = options.audioBitsPerSecond ?? TRAINING_AUDIO_BITRATE

  let recorder: MediaRecorder | null = null
  let stream: MediaStream | null = null
  let chunks: Blob[] = []
  let startedAt = 0
  let tickTimer: ReturnType<typeof setInterval> | null = null
  let limitTimer: ReturnType<typeof setTimeout> | null = null
  let pendingStopResolve: ((result: TrainingRecordResult | null) => void) | null = null
  let active = false

  function clearTimers() {
    if (tickTimer) {
      clearInterval(tickTimer)
      tickTimer = null
    }
    if (limitTimer) {
      clearTimeout(limitTimer)
      limitTimer = null
    }
  }

  function releaseTracks() {
    clearTimers()
    stream?.getTracks().forEach((t) => t.stop())
    stream = null
    recorder = null
    active = false
  }

  async function uploadBlob(
    blob: Blob,
    durationMs: number,
    mimeType: string
  ): Promise<TrainingRecordResult | null> {
    if (blob.size === 0 || durationMs < 300) return null
    const ext = mimeType.includes('mp4') ? 'mp4' : mimeType.includes('ogg') ? 'ogg' : 'webm'
    const formData = new FormData()
    formData.append('audio', blob, `${options.kind || 'answer'}.${ext}`)
    formData.append('kind', options.kind || 'answer')
    formData.append('durationMs', String(durationMs))
    if (options.transcribe !== false) {
      formData.append('transcribe', 'true')
    }
    try {
      const res = await uploadTrainingAudio(options.sheetId, formData)
      return {
        recordingId: res.recordingId,
        sha256: res.sha256,
        url: res.url,
        durationMs: res.durationMs ?? durationMs,
        transcript: res.transcription?.text?.trim() || '',
        confidence: res.transcription?.confidence ?? null
      }
    } catch {
      options.onFallbackToText?.('录音上传或语音转写服务不可用')
      return null
    }
  }

  async function start(): Promise<boolean> {
    if (active) return true
    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices?.getUserMedia ||
      typeof MediaRecorder === 'undefined'
    ) {
      options.onFallbackToText?.('当前环境不支持麦克风录音')
      return false
    }
    const mimeType = pickSupportedAudioMime()
    if (!mimeType) {
      options.onFallbackToText?.('当前浏览器不支持 64 kbps Opus/WebM 录音')
      return false
    }
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true })
    } catch {
      options.onFallbackToText?.('麦克风权限被拒绝或未检测到可用设备')
      return false
    }
    try {
      recorder = new MediaRecorder(stream, {
        audioBitsPerSecond: bitrate,
        mimeType
      })
    } catch {
      releaseTracks()
      options.onFallbackToText?.('初始化录音器失败')
      return false
    }
    chunks = []
    startedAt = Date.now()
    active = true

    recorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) chunks.push(ev.data)
    }
    recorder.onstop = () => {
      const durationMs = Math.min(maxDurationMs, Math.max(0, Date.now() - startedAt))
      const finalMime = recorder?.mimeType || mimeType
      const blob = new Blob(chunks, { type: finalMime })
      const resolve = pendingStopResolve
      pendingStopResolve = null
      releaseTracks()
      void uploadBlob(blob, durationMs, finalMime).then((res) => resolve?.(res))
    }

    recorder.start(250)
    tickTimer = setInterval(() => {
      options.onTick?.(Date.now() - startedAt)
    }, 200)
    limitTimer = setTimeout(() => {
      if (active) void stop()
    }, maxDurationMs)
    return true
  }

  function stop(): Promise<TrainingRecordResult | null> {
    if (!active || !recorder) return Promise.resolve(null)
    return new Promise((resolve) => {
      pendingStopResolve = resolve
      clearTimers()
      active = false
      if (recorder && recorder.state !== 'inactive') {
        recorder.stop()
      } else {
        releaseTracks()
        resolve(null)
      }
    })
  }

  function cancel() {
    pendingStopResolve?.(null)
    pendingStopResolve = null
    if (recorder && recorder.state !== 'inactive') {
      recorder.onstop = null
      try {
        recorder.stop()
      } catch {
        // 忽略停止异常
      }
    }
    releaseTracks()
  }

  return {
    isSupported: () => pickSupportedAudioMime() != null,
    isRecording: () => active,
    start,
    stop,
    cancel
  }
}

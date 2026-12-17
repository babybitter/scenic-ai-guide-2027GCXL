/**
 * @fileoverview 封装讯飞云端交互式数字人的连接与播报能力（T-508 凭证隔离版）。
 * @description 负责服务端短期签名会话获取、WebRTC 连接、字幕同步、外部音频及可恢复暂停流程。
 *
 * 长期 API Secret 只保留在 Node 服务端（`digitalHumanWeb.mjs`）。浏览器端通过
 * `POST /api/digital-human/web/session` + `GET /api/digital-human/web/bootstrap` 换取短期
 * `signedUrl`（含可解码的鉴权信息，按敏感临时凭据处理，仅存于内存、不写日志/存储/地址栏）。
 */

import { ref, shallowRef } from 'vue'
// SDK 以预编译 ESM 形式提供，附带 index.d.ts 类型声明
import AvatarPlatform, {
  SDKEvents,
  PlayerEvents
} from '@/vm-sdk/avatar-sdk-web_3.1.1.1011/index.js'
import { createDigitalHumanWebSession, fetchDigitalHumanWebBootstrap } from '@/api/digital-human'
import {
  hasShortLivedAvatarBootstrap,
  extractServerUrlFromSignedUrl
} from '@/utils/digital-human/avatar-credentials'
import { advanceSpeechOffset, getRemainingSpeech } from '@/utils/digital-human/speech-resume'

/**
 * @description 表示讯飞云端数字人的连接与播报状态。
 * @typedef {'idle' | 'connecting' | 'ready' | 'speaking' | 'error'} AvatarStatus
 */
export type AvatarStatus = 'idle' | 'connecting' | 'ready' | 'speaking' | 'error'

/**
 * @description 定义启动讯飞云端数字人所需的角色、音色和容器参数。
 * @interface AvatarStartOptions
 * @property {string} [avatarId] 讯飞交互平台中的形象资源标识。
 * @property {string} [vcn] 讯飞 TTS 音色标识。
 * @property {HTMLElement} wrapper 承载云端视频播放器的页面容器。
 */
export interface AvatarStartOptions {
  /** 形象资源 id（来自后台数字人配置） */
  avatarId?: string
  /** 音色 vcn（来自后台数字人配置） */
  vcn?: string
  /** 数字人渲染容器 */
  wrapper: HTMLElement
  /** 复用调用方已获取的短期签名启动参数，避免重复签发会话 */
  bootstrap?: {
    apiInfo: { appId: string; signedUrl: string; sceneId?: string; sceneVersion?: string }
    globalParams?: Record<string, unknown>
  }
  /** 指定服务端目录中的形象配置 ID（如实训舞台固定使用 dh_xf_sophia），不传则用后台当前启用项 */
  configId?: string
}

/**
 * @description 情感风格 -> 讯飞超拟人音色情感系数（仅超拟人音色支持）
 */
export interface XfUtterCallbacks {
  onUtterStart?: () => void
  onUtterEnd?: () => void
  onSubtitle?: (text: string) => void
}

const EMOTION_CODE: Record<string, number> = {
  friendly: 10,
  solemn: 13,
  enthusiastic: 14,
  storytelling: 10,
  neutral: 10,
  warm: 10,
  gentle: 10,
  happy: 14,
  sorry: 10,
  serious: 13,
  calm: 10,
  anxious: 12,
  worried: 12,
  urgent: 12,
  rush: 13,
  hurry: 13,
  angry: 13,
  tired: 11,
  fatigued: 11,
  sad: 11,
  joy: 14,
  平静: 10,
  着急: 12,
  着急不安: 12,
  赶时间: 13,
  疲惫: 11,
  愉快: 14
}

function emotionCode(emotion?: string): number {
  return (emotion && EMOTION_CODE[emotion]) || 10
}

/**
 * @description 创建讯飞云端数字人的连接、播报、字幕和可恢复暂停控制接口（服务端短期签名版）。
 */
export function useXfAvatar() {
  const status = ref<AvatarStatus>('idle')
  const errorMessage = ref('')
  const audioReady = ref(false)
  const subtitle = ref('')
  /** 本轮实际连接来源（供界面展示；不含任何凭证） */
  const connectionSource = ref<'server-signed-session' | 'unavailable'>('unavailable')
  const connectedServerUrl = ref('')
  const platform = shallowRef<InstanceType<typeof AvatarPlatform> | null>(null)
  let connectionGeneration = 0
  let activeSpeech: { text: string; emotion?: string } | null = null
  let pausedSpeech: { text: string; emotion?: string } | null = null
  let spokenOffset = 0
  let playbackPaused = false
  let activeRequestId = ''
  let interruptedRequestId = ''
  let speechGeneration = 0
  let activeFrameStarted = false
  let utterCallbacks: XfUtterCallbacks | null = null
  let playbackTransition: Promise<void> = Promise.resolve()

  /**
   * @description 向本机服务端申请短期会话并换取短期签名启动参数（不含长期密钥）。
   * @param {string} avatarId 形象 ID。
   * @param {string} vcn 音色。
   * @returns {Promise<{apiInfo: object, globalParams: object}|null>} 启动参数；服务不可用或未授权时为 null。
   */
  async function requestServerSignedBootstrap(avatarId: string, vcn: string, configId = '') {
    try {
      const session = await createDigitalHumanWebSession({
        visitorSessionId: `web-${Date.now()}`,
        ...(configId ? { configId } : {})
      })
      const bootstrap = await fetchDigitalHumanWebBootstrap(session.token)
      if (!hasShortLivedAvatarBootstrap(bootstrap.apiInfo)) {
        errorMessage.value = '服务端未返回有效的云端数字人短期签名，已切换为本地数字人。'
        return null
      }
      // 服务端 globalParams 已按后台配置形象/音色生成；调用方传入值优先。
      const globalParams = {
        ...(bootstrap.globalParams || {}),
        avatar: {
          ...((bootstrap.globalParams?.avatar as Record<string, unknown> | undefined) || {}),
          avatar_id:
            avatarId ||
            (bootstrap.globalParams?.avatar as Record<string, unknown> | undefined)?.avatar_id ||
            bootstrap.digitalHuman.avatarId
        },
        tts: {
          ...((bootstrap.globalParams?.tts as Record<string, unknown> | undefined) || {}),
          vcn:
            vcn ||
            (bootstrap.globalParams?.tts as Record<string, unknown> | undefined)?.vcn ||
            bootstrap.digitalHuman.vcn
        }
      }
      return { apiInfo: bootstrap.apiInfo, globalParams }
    } catch (error) {
      errorMessage.value =
        error instanceof Error ? error.message : '云端数字人服务暂不可用，已切换为本地数字人。'
      return null
    }
  }

  function buildGlobalParams(avatarId: string, vcn: string) {
    return {
      stream: { protocol: 'xrtc', fps: 25, bitrate: 1000000, alpha: 1 },
      avatar: {
        avatar_id: avatarId,
        width: 1080,
        height: 960,
        mask_region: '[0,0,1080,1080]',
        scale: 1,
        move_h: 0,
        move_v: 0,
        audio_format: 1
      },
      tts: {
        vcn,
        speed: 50,
        pitch: 50,
        volume: 100,
        emotion: 10
      },
      avatar_dispatch: { interactive_mode: 1 },
      subtitle: { subtitle: 1 }
    }
  }

  async function start(options: AvatarStartOptions): Promise<boolean> {
    const generation = ++connectionGeneration
    let bootstrap = options.bootstrap ?? null
    if (!bootstrap) {
      status.value = 'connecting'
      errorMessage.value = ''
      bootstrap = await requestServerSignedBootstrap(
        options.avatarId || '',
        options.vcn || '',
        options.configId || ''
      )
    }
    if (generation !== connectionGeneration) return false
    if (!bootstrap || !hasShortLivedAvatarBootstrap(bootstrap.apiInfo)) {
      status.value = 'error'
      if (!errorMessage.value) {
        errorMessage.value = '云端数字人服务未配置或未授权，已切换为本地数字人。'
      }
      connectionSource.value = 'unavailable'
      return false
    }
    try {
      status.value = 'connecting'
      errorMessage.value = ''
      const ap = new AvatarPlatform()
      platform.value = ap

      const info: Record<string, string> = {
        appId: bootstrap.apiInfo.appId,
        signedUrl: bootstrap.apiInfo.signedUrl
      }
      if (bootstrap.apiInfo.sceneId) info.sceneId = bootstrap.apiInfo.sceneId
      if (bootstrap.apiInfo.sceneVersion) info.sceneVersion = bootstrap.apiInfo.sceneVersion
      ap.setApiInfo(info as never)
      ap.setGlobalParams(
        (bootstrap.globalParams ||
          buildGlobalParams(options.avatarId || '', options.vcn || '')) as never
      )
      connectionSource.value = 'server-signed-session'
      connectedServerUrl.value = extractServerUrlFromSignedUrl(bootstrap.apiInfo.signedUrl)

      ap.on(SDKEvents.frame_start, (payload: unknown) => {
        const requestId = getRequestId(payload)
        if (requestId && activeRequestId && requestId !== activeRequestId) return
        if (!activeSpeech) return
        activeFrameStarted = true
        status.value = 'speaking'
        utterCallbacks?.onUtterStart?.()
      })
      ap.on(SDKEvents.frame_stop, (payload: unknown) => {
        const requestId = getRequestId(payload)
        if (interruptedRequestId && (!requestId || requestId === interruptedRequestId)) {
          interruptedRequestId = ''
          return
        }
        if (requestId && activeRequestId && requestId !== activeRequestId) return
        if (activeSpeech && !activeFrameStarted && !requestId) return
        const wasActive = activeFrameStarted || status.value === 'speaking'
        if (status.value === 'speaking') status.value = 'ready'
        activeSpeech = null
        activeRequestId = ''
        spokenOffset = 0
        activeFrameStarted = false
        if (wasActive) utterCallbacks?.onUtterEnd?.()
      })
      ap.on(SDKEvents.subtitle_info, (payload: unknown) => {
        const value = payload as {
          request_id?: string
          requestId?: string
          text?: string
          content?: string
          data?: { request_id?: string; requestId?: string; text?: string; content?: string }
        }
        const requestId = getRequestId(value)
        if (requestId && activeRequestId && requestId !== activeRequestId) return
        if (playbackPaused || !activeSpeech || !activeFrameStarted) return
        const nextSubtitle =
          value.text || value.content || value.data?.text || value.data?.content || ''
        if (nextSubtitle) {
          subtitle.value = nextSubtitle
          utterCallbacks?.onSubtitle?.(nextSubtitle)
          if (activeSpeech) {
            spokenOffset = advanceSpeechOffset(activeSpeech.text, nextSubtitle, spokenOffset)
          }
        }
      })
      ap.on(SDKEvents.error, (err: unknown) => {
        status.value = 'error'
        errorMessage.value = normalizeError(err)
      })
      ap.on(SDKEvents.disconnected, (err: unknown) => {
        if (err && typeof err === 'object' && ('code' in err || 'message' in err)) {
          errorMessage.value = normalizeError(err)
        }
        if (status.value !== 'error') status.value = 'idle'
      })

      await ap.start({ wrapper: options.wrapper as HTMLDivElement })
      if (generation !== connectionGeneration) {
        ap.destroy()
        return false
      }
      status.value = 'ready'

      const player = ap.player
      if (player) {
        player.on?.(PlayerEvents.playing, () => {
          if (!player.muted) audioReady.value = true
        })
        player.on?.(PlayerEvents.playNotAllowed, () => {
          audioReady.value = false
        })
        try {
          player.muted = false
          player.volume = 1
        } catch {
          /* ignore */
        }
      }
      return true
    } catch (err) {
      status.value = 'error'
      errorMessage.value = normalizeError(err)
      return false
    }
  }

  async function speak(text: string, opts: { emotion?: string } = {}): Promise<boolean> {
    const ap = platform.value
    const content = String(text || '').trim()
    if (!ap || !content || status.value === 'error' || status.value === 'idle') {
      return false
    }
    try {
      const generation = ++speechGeneration
      playbackPaused = false
      pausedSpeech = null
      activeSpeech = { text: content, emotion: opts.emotion }
      spokenOffset = 0
      activeFrameStarted = false
      subtitle.value = ''
      status.value = 'speaking'
      const requestId = await ap.writeText(content, {
        nlp: false,
        tts: { emotion: emotionCode(opts.emotion), volume: 100 }
      } as never)
      if (generation !== speechGeneration || playbackPaused) return true
      activeRequestId = requestId
      return true
    } catch (err) {
      activeSpeech = null
      activeRequestId = ''
      spokenOffset = 0
      activeFrameStarted = false
      errorMessage.value = normalizeError(err)
      if (status.value === 'speaking') status.value = 'ready'
      return false
    }
  }

  async function decodeAudioToPcm16(url: string): Promise<ArrayBuffer> {
    const response = await fetch(url)
    if (!response.ok) throw new Error(`Official audio failed to load (${response.status})`)
    const sourceBuffer = await response.arrayBuffer()
    const audioContext = new AudioContext()
    try {
      const decoded = await audioContext.decodeAudioData(sourceBuffer.slice(0))
      const sampleRate = 16000
      const frameCount = Math.ceil(decoded.duration * sampleRate)
      const offline = new OfflineAudioContext(1, frameCount, sampleRate)
      const source = offline.createBufferSource()
      source.buffer = decoded
      source.connect(offline.destination)
      source.start()
      const rendered = await offline.startRendering()
      const samples = rendered.getChannelData(0)
      const pcm = new ArrayBuffer(samples.length * 2)
      const view = new DataView(pcm)
      for (let index = 0; index < samples.length; index += 1) {
        const sample = Math.max(-1, Math.min(1, samples[index]))
        view.setInt16(index * 2, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true)
      }
      return pcm
    } finally {
      await audioContext.close()
    }
  }

  async function speakAudio(url: string, text = ''): Promise<boolean> {
    const ap = platform.value
    if (!ap || !url || status.value !== 'ready') return false
    try {
      resetSpeechPlayback()
      const generation = speechGeneration
      const pcm = await decodeAudioToPcm16(url)
      if (generation !== speechGeneration || pcm.byteLength < 4) return false
      activeSpeech = { text }
      status.value = 'speaking'
      // 起始帧和结束帧均须含完整 PCM16 采样，空尾帧会导致讯飞 22106 断流。
      const chunkBytes = Math.min(6400, Math.floor(pcm.byteLength / 4) * 2)
      const extend = {
        nlp: false,
        audio: { encoding: 'raw', channels: 1, bit_depth: 16, sample_rate: 16000 },
        avatar_dispatch: { audio_mode: 0 }
      }
      for (let offset = 0; offset < pcm.byteLength; offset += chunkBytes) {
        const chunk = pcm.slice(offset, Math.min(offset + chunkBytes, pcm.byteLength))
        if (generation !== speechGeneration) return false
        const frame = offset === 0 ? 0 : offset + chunkBytes >= pcm.byteLength ? 2 : 1
        await ap.writeAudio(chunk, frame, extend as never)
      }
      return true
    } catch (err) {
      activeSpeech = null
      errorMessage.value = normalizeError(err)
      if (status.value === 'speaking') status.value = 'ready'
      return false
    }
  }

  async function enableAudio(): Promise<void> {
    if (playbackPaused) return
    const player = platform.value?.player
    if (!player) return
    try {
      player.muted = false
      player.volume = 1
      await player.resume?.()
      audioReady.value = true
    } catch {
      /* 仍被拦截，等待下一次用户手势 */
    }
  }

  function pause(): Promise<void> {
    return queuePlaybackTransition(async () => {
      const ap = platform.value
      if (!ap || playbackPaused) return
      speechGeneration += 1
      playbackPaused = true
      const player = ap.player
      if (player) player.muted = true

      if (!activeSpeech || status.value !== 'speaking') return
      const remainingText = getRemainingSpeech(activeSpeech.text, spokenOffset)
      pausedSpeech = remainingText ? { text: remainingText, emotion: activeSpeech.emotion } : null
      interruptedRequestId = activeRequestId
      try {
        await ap.interrupt()
      } catch {
        /* 保持暂停态，恢复时重新下发剩余文本 */
      }
      status.value = 'ready'
      activeFrameStarted = false
    })
  }

  function resume(): Promise<boolean> {
    return queuePlaybackTransition(async () => {
      const ap = platform.value
      if (!ap || !playbackPaused) return false
      const speechToResume = pausedSpeech
      const player = ap.player
      try {
        if (player) {
          player.muted = false
          player.volume = 1
          await player.resume()
          audioReady.value = true
        }
      } catch {
        if (player) player.muted = true
        audioReady.value = false
        return false
      }

      if (!speechToResume?.text) {
        playbackPaused = false
        pausedSpeech = null
        activeSpeech = null
        activeRequestId = ''
        spokenOffset = 0
        activeFrameStarted = false
        status.value = 'ready'
        return true
      }

      playbackPaused = false
      activeSpeech = null
      activeRequestId = ''
      spokenOffset = 0
      activeFrameStarted = false
      const resumed = await speak(speechToResume.text, { emotion: speechToResume.emotion })
      if (resumed) return true

      playbackPaused = true
      pausedSpeech = speechToResume
      if (player) {
        player.muted = true
      }
      status.value = 'ready'
      return false
    })
  }

  function queuePlaybackTransition<T>(operation: () => Promise<T>): Promise<T> {
    const next = playbackTransition.then(operation, operation)
    playbackTransition = next.then(
      () => undefined,
      () => undefined
    )
    return next
  }

  async function interrupt(): Promise<void> {
    resetSpeechPlayback()
    try {
      await platform.value?.interrupt?.()
    } catch {
      // 忽略打断异常
    }
    if (status.value === 'speaking') status.value = 'ready'
  }

  function setUtterCallbacks(callbacks: XfUtterCallbacks | null): void {
    utterCallbacks = callbacks
  }

  function destroy(): void {
    connectionGeneration += 1
    utterCallbacks = null
    try {
      platform.value?.destroy?.()
    } catch {
      // 忽略销毁异常
    }
    platform.value = null
    resetSpeechPlayback()
    status.value = 'idle'
    connectionSource.value = 'unavailable'
    connectedServerUrl.value = ''
  }

  return {
    status,
    errorMessage,
    audioReady,
    subtitle,
    connectionSource,
    connectedServerUrl,
    start,
    speak,
    speakAudio,
    setUtterCallbacks,
    enableAudio,
    pause,
    resume,
    interrupt,
    destroy
  }

  function resetSpeechPlayback(): void {
    speechGeneration += 1
    activeSpeech = null
    pausedSpeech = null
    spokenOffset = 0
    playbackPaused = false
    activeRequestId = ''
    interruptedRequestId = ''
    activeFrameStarted = false
  }
}

function getRequestId(payload: unknown): string {
  const value = payload as {
    request_id?: string
    requestId?: string
    data?: { request_id?: string; requestId?: string }
  }
  return (
    value?.request_id || value?.requestId || value?.data?.request_id || value?.data?.requestId || ''
  )
}

const XFYUN_AVATAR_ERROR_HINTS: Record<number, string> = {
  11200: '云端数字人形象或音色尚未在讯飞控制台授权（或交互时长已用完，错误码 11200）',
  11203: '云端数字人同时在线路数已满（错误码 11203），请稍后重试或终止旧会话',
  22106: '云端数字人启动参数不匹配（错误码 22106），请核对形象与音色配置'
}

function normalizeError(err: unknown): string {
  if (!err) return '云端数字人服务暂不可用'
  if (typeof err === 'string') return err
  const anyErr = err as { message?: string; code?: string | number }
  const codeNum = Number(anyErr.code)
  if (Number.isInteger(codeNum) && XFYUN_AVATAR_ERROR_HINTS[codeNum]) {
    return XFYUN_AVATAR_ERROR_HINTS[codeNum]
  }
  const rawMsg = String(anyErr.message || '')
  if (/11200|avatar authentication failed|vcn authentication failed/i.test(rawMsg)) {
    return XFYUN_AVATAR_ERROR_HINTS[11200]
  }
  if (/11203/i.test(rawMsg)) {
    return XFYUN_AVATAR_ERROR_HINTS[11203]
  }
  return rawMsg || (anyErr.code ? `云端数字人服务错误（${anyErr.code}）` : '云端数字人服务暂不可用')
}

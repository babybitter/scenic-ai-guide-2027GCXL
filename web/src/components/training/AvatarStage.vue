<template>
  <div class="avatar-stage">
    <div class="avatar-canvas">
      <DigitalHumanAvatar
        ref="avatarRef"
        :engine-override="activeEngine"
        :config-id-override="cloudConfigId"
        prefer-local-fallback
        fallback-model-id="Haru"
        presentation="stage"
        @ready="onReady"
        @error="onError"
        @fallback="onFallback"
        @speak-start="handleUtterStart"
        @speak-end="handleUtterEnd"
        @subtitle="handleSubtitle"
      />
      <div v-if="deliveryNotice" class="delivery-badge" :class="`is-${deliveryMode}`">
        {{ deliveryNotice }}
      </div>
      <div class="engine-switch-bar">
        <button
          type="button"
          class="engine-pill"
          :disabled="speaking"
          :class="{ 'is-active': activeEngine === 'xfyun' }"
          @click="switchEngine('xfyun')"
        >
          云端数字人
        </button>
        <button
          type="button"
          class="engine-pill"
          :disabled="speaking"
          :class="{ 'is-active': activeEngine === 'live2d' }"
          @click="switchEngine('live2d')"
        >
          本地卡通
        </button>
      </div>
    </div>

    <div class="avatar-subtitle">
      <NarrationSubtitle
        :segments="subtitleSegments"
        :segment-index="activeSubtitleIndex"
        :fallback-text="fallbackText"
        :state="speaking ? 'playing' : 'idle'"
      />
    </div>
  </div>
</template>

<script lang="ts">
  export interface ScriptNodeLike {
    nodeId: string
    text: string
    emotion?: string | null
  }

  export type AvatarDeliveryMode = 'idle' | 'cloud-audio' | 'cloud-tts' | 'local-audio' | 'subtitle'

  export interface SpeakNodeOutcome {
    completed: boolean
    interrupted: boolean
    deliveryMode: AvatarDeliveryMode
  }
</script>

<script setup lang="ts">
  import { onBeforeUnmount, ref } from 'vue'
  import DigitalHumanAvatar from '@/components/digital-human/DigitalHumanAvatar.vue'
  import NarrationSubtitle from '@/components/map-guide/NarrationSubtitle.vue'
  import { getTrainingScriptAudioUrl } from '@/api/training'
  import { getTrainingBearerToken } from '@/utils/training/sseClient'
  import { useScriptedAvatar, type ScriptedAvatarEngine } from '@/composables/useScriptedAvatar'
  import { useUserStore } from '@/store/modules/user'
  import type { NarrationSegment } from '@/types/map-guide'

  const props = defineProps<{
    sheetId: number
    initialEngine?: ScriptedAvatarEngine
  }>()

  const emit = defineEmits<{
    (e: 'ready'): void
    (e: 'error', message: string): void
    (e: 'delivery-change', mode: AvatarDeliveryMode): void
  }>()

  interface AvatarChild {
    enableAudio: () => void | Promise<void>
    speak: (text: string, emotion?: string) => Promise<boolean>
    speakAudio?: (url: string, opts?: { emotion?: string; subtitle?: string }) => Promise<boolean>
    interrupt: () => void | Promise<void>
    getStatus: () => 'idle' | 'connecting' | 'ready' | 'speaking' | 'error'
    switchToLocalFallback?: (modelId?: string) => void
    switchToCloud?: () => void
    engine?: ScriptedAvatarEngine
  }

  const userStore = useUserStore()
  const avatarRef = ref<AvatarChild | null>(null)
  // 默认本地卡通形象 Haru（配合讯飞语音合成，零延迟且不占云端并发路数）；
  // 评委或学员可随时点击右下角「云端数字人」一键切换为讯飞云端高写实动态形象（Sophia）。
  const activeEngine = ref<ScriptedAvatarEngine>(props.initialEngine || 'live2d')
  const cloudConfigId = 'dh_xf_sophia'
  const speaking = ref(false)
  const deliveryMode = ref<AvatarDeliveryMode>('idle')
  const deliveryNotice = ref('正在加载数字人…')
  const subtitleSegments = ref<NarrationSegment[]>([])
  const activeSubtitleIndex = ref(-1)
  const fallbackText = ref('数字人准备中…')

  let objectUrl: string | null = null
  let activeFallbackAudio: HTMLAudioElement | null = null
  let cancelSubtitle: (() => void) | undefined
  let activeSubtitleTimer: ReturnType<typeof setTimeout> | null = null
  let playbackToken = 0
  let lastAudioDurationMs = 0
  let playbackFailed = false

  const scriptedAvatar = useScriptedAvatar({
    avatarRef,
    engine: activeEngine,
    onSwitchFallback: (modelId) => {
      avatarRef.value?.switchToLocalFallback?.(modelId)
      setDeliveryMode('local-audio', '已自动切换为本地动画数字人')
    }
  })
  scriptedAvatar.onError((message) => {
    // 云端连接/播报异常时必须让页面知道当前已降级，而不是静默等待永不到来的 speak-end
    if (activeEngine.value === 'xfyun' || avatarRef.value?.engine === 'xfyun') {
      avatarRef.value?.switchToLocalFallback?.('Haru')
      setDeliveryMode(
        'local-audio',
        message
          ? `云端数字人暂不可用，已切本地形象：${message}`
          : '云端数字人暂不可用，已切本地形象'
      )
    }
  })

  function setDeliveryMode(mode: AvatarDeliveryMode, notice: string) {
    deliveryMode.value = mode
    deliveryNotice.value = notice
    emit('delivery-change', mode)
  }

  async function switchEngine(target: ScriptedAvatarEngine) {
    if (speaking.value || (activeEngine.value === target && avatarRef.value?.engine === target))
      return
    playbackToken += 1
    clearPendingPlayback()
    await scriptedAvatar.interrupt()
    speaking.value = false
    activeEngine.value = target
    if (target === 'live2d') {
      avatarRef.value?.switchToLocalFallback?.('Haru')
      setDeliveryMode('local-audio', '已切换为本地卡通数字人（Haru）')
    } else {
      avatarRef.value?.switchToCloud?.()
      setDeliveryMode('cloud-tts', '正在连接讯飞云端数字人（Sophia）…')
    }
  }

  function onReady() {
    const detectedEngine = avatarRef.value?.engine
    if (detectedEngine === 'xfyun' || detectedEngine === 'live2d') {
      activeEngine.value = detectedEngine
    }
    if (!speaking.value) {
      fallbackText.value = '等待开始接待'
      if (activeEngine.value === 'xfyun') {
        setDeliveryMode('cloud-tts', '讯飞云端数字人已上线 · 按题卡提问')
      } else {
        setDeliveryMode('local-audio', '本地卡通数字人已就绪 · 按题卡提问')
      }
    }
    emit('ready')
  }

  function onFallback(reason: string) {
    playbackFailed = true
    activeEngine.value = 'live2d'
    if (speaking.value) scriptedAvatar.handleError(reason)
    setDeliveryMode(
      'local-audio',
      reason ? `云端未连上，已切回本地卡通形象：${reason}` : '已自动切回本地卡通形象'
    )
  }

  function onError(message: string) {
    playbackFailed = true
    if (!speaking.value) {
      fallbackText.value = '数字人暂不可用，已切换为字幕呈现'
    }
    scriptedAvatar.handleError(message)
    emit('error', message)
  }

  function handleUtterStart() {
    scriptedAvatar.handleUtterStart()
  }

  function handleUtterEnd() {
    scriptedAvatar.handleUtterEnd()
  }

  function handleSubtitle(text: string) {
    scriptedAvatar.handleSubtitle(text)
  }

  scriptedAvatar.onSubtitle((text) => {
    if (text.trim()) {
      fallbackText.value = text.trim()
    }
  })

  /** 在用户手势回调中调用以解锁音频自动播放策略 */
  function unlockAudio() {
    void avatarRef.value?.enableAudio?.()
  }

  function clearPendingPlayback() {
    if (activeSubtitleTimer) {
      clearTimeout(activeSubtitleTimer)
      activeSubtitleTimer = null
      cancelSubtitle?.()
      cancelSubtitle = undefined
    }
    if (activeFallbackAudio) {
      activeFallbackAudio.pause()
      activeFallbackAudio.removeAttribute('src')
      activeFallbackAudio = null
    }
  }

  function releaseObjectUrl() {
    if (objectUrl) {
      URL.revokeObjectURL(objectUrl)
      objectUrl = null
    }
  }

  /** 按文本长度估算可复现的字幕阅读时长（仅用于所有音频途径均不可用时的降级兜底） */
  function estimateSubtitleMs(text: string): number {
    const length = String(text || '').trim().length
    return Math.max(1800, Math.min(12000, length * 220))
  }

  /** 探测已加载音频的实际时长（毫秒）；失败或超过 1.2 秒时返回 0，不阻断播报 */
  function probeAudioDurationMs(url: string): Promise<number> {
    return new Promise((resolve) => {
      const probe = new Audio()
      const timer = window.setTimeout(() => {
        probe.removeAttribute('src')
        resolve(0)
      }, 1200)
      probe.preload = 'metadata'
      probe.onloadedmetadata = () => {
        window.clearTimeout(timer)
        const ms = Number.isFinite(probe.duration) ? Math.round(probe.duration * 1000) : 0
        probe.removeAttribute('src')
        resolve(ms)
      }
      probe.onerror = () => {
        window.clearTimeout(timer)
        probe.removeAttribute('src')
        resolve(0)
      }
      probe.src = url
    })
  }

  function waitSubtitleWindow(ms: number, token: number): Promise<boolean> {
    return new Promise((resolve) => {
      cancelSubtitle = () => resolve(false)
      activeSubtitleTimer = setTimeout(() => {
        cancelSubtitle = undefined
        activeSubtitleTimer = null
        resolve(token === playbackToken)
      }, ms)
    })
  }

  async function fetchNodeAudio(nodeId: string): Promise<{
    url: string | null
    isRealSpeech: boolean
    source: string
  }> {
    const token = getTrainingBearerToken(() => userStore.accessToken)
    try {
      const response = await fetch(getTrainingScriptAudioUrl(props.sheetId, nodeId), {
        headers: token ? { authorization: `Bearer ${token}` } : undefined
      })
      if (!response.ok) return { url: null, isRealSpeech: false, source: 'unavailable' }
      const source = response.headers.get('x-audio-source') || 'unknown'
      const isRealSpeech = response.headers.get('x-audio-is-speech') !== 'false'
      const contentType = response.headers.get('content-type') || 'audio/mpeg'
      const rawBuffer = await response.arrayBuffer()
      if (rawBuffer.byteLength === 0) return { url: null, isRealSpeech: false, source: 'empty' }
      const blob = new Blob([rawBuffer], { type: contentType })
      const blobUrl = URL.createObjectURL(blob)
      if (isRealSpeech) {
        lastAudioDurationMs = await probeAudioDurationMs(blobUrl)
      }
      return { url: blobUrl, isRealSpeech, source }
    } catch {
      return { url: null, isRealSpeech: false, source: 'error' }
    }
  }

  function playWithAudioElement(
    url: string,
    token: number
  ): Promise<'ended' | 'failed' | 'interrupted'> {
    return new Promise((resolve) => {
      clearPendingPlayback()
      const audio = new Audio(url)
      activeFallbackAudio = audio
      const finish = (outcome: 'ended' | 'failed' | 'interrupted') => {
        window.clearInterval(checkToken)
        if (activeFallbackAudio === audio) {
          activeFallbackAudio = null
        }
        audio.onended = null
        audio.onerror = null
        audio.removeAttribute('src')
        resolve(outcome)
      }
      audio.onended = () => finish('ended')
      audio.onerror = () => finish('failed')
      audio.play().catch(() => finish('failed'))
      // 仅在组件打断/卸载导致 token 变更时中止，绝不按估时截断正常音频。
      const checkToken = window.setInterval(() => {
        if (token !== playbackToken) {
          window.clearInterval(checkToken)
          finish('interrupted')
        }
      }, 120)
    })
  }

  // 等待真实结束事件。事件丢失时停止原声道，改走单轨音频或字幕，不直接启动答题计时。
  async function waitForUtterEnd(end: Promise<void>, durationMs: number) {
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      await Promise.race([
        end,
        new Promise<void>((resolve) => {
          timer = setTimeout(
            () => {
              playbackFailed = true
              void scriptedAvatar.interrupt()
              resolve()
            },
            Math.max(20000, durationMs + 8000)
          )
        })
      ])
    } finally {
      clearTimeout(timer)
    }
  }

  /**
   * @description 播放一个题卡脚本节点（T-507 / T-511）：
   *   - 优先通过 useScriptedAvatar 播放预合成真实语音音频驱动数字人口型，严格等待真实 speak-end / frame_stop；
   *   - 音频不可用或为模拟提示音时，云端形象改用文本驱动，本地模式走单轨音频或明确标识“本题为字幕提问”并等待可复现字幕阅读时段；
   *   - 绝不把入队成功当作播完，绝不用估时截断正常音频。
   */
  async function speakNode(node: ScriptNodeLike): Promise<SpeakNodeOutcome> {
    const text = String(node?.text || '').trim()
    if (!text) {
      return { completed: true, interrupted: false, deliveryMode: deliveryMode.value }
    }

    playbackToken += 1
    const token = playbackToken
    clearPendingPlayback()
    releaseObjectUrl()
    speaking.value = true
    // 先确保舞台完成引擎初始化（云端连接失败时 DigitalHumanAvatar 会自动切到本地形象），
    // 云端首次建立 WebRTC 连接可能超过 6 秒，未就绪时不向连接中的 SDK 写音频。
    const readyTimeout = activeEngine.value === 'xfyun' ? 20000 : 6000
    for (
      let waited = 0;
      waited < readyTimeout && token === playbackToken && avatarRef.value?.getStatus() !== 'ready';
      waited += 100
    ) {
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    if (
      token === playbackToken &&
      activeEngine.value === 'xfyun' &&
      avatarRef.value?.getStatus() !== 'ready'
    ) {
      avatarRef.value?.switchToLocalFallback?.('Haru')
      onFallback('连接超时')
    }
    if (token !== playbackToken) {
      return { completed: false, interrupted: true, deliveryMode: deliveryMode.value }
    }

    const emotion = String(node?.emotion || 'neutral')
    subtitleSegments.value = [
      { id: `${node.nodeId}-${playbackToken}`, text, emotion } as NarrationSegment
    ]
    activeSubtitleIndex.value = 0
    fallbackText.value = text

    try {
      const currentEngine = avatarRef.value?.engine || activeEngine.value
      activeEngine.value = currentEngine
      const audioAsset = await fetchNodeAudioBlob(node.nodeId)
      if (token !== playbackToken) {
        if (audioAsset.url) URL.revokeObjectURL(audioAsset.url)
        return { completed: false, interrupted: true, deliveryMode: deliveryMode.value }
      }

      // 路径 1：拿到真实语音音频，通过 useScriptedAvatar 驱动口型并等待真实播报结束事件。
      if (audioAsset.url && audioAsset.isRealSpeech) {
        playbackFailed = false
        objectUrl = audioAsset.url
        const result = await scriptedAvatar.speak({
          nodeId: node.nodeId,
          text,
          emotion,
          audioUrl: audioAsset.url
        })
        if (token !== playbackToken) {
          return { completed: false, interrupted: true, deliveryMode: deliveryMode.value }
        }
        if (result.accepted) {
          setDeliveryMode(
            result.engine === 'xfyun' ? 'cloud-audio' : 'local-audio',
            result.engine === 'xfyun'
              ? result.fallbackUsed
                ? '按题卡提问 · 云端已切回本地数字人播报'
                : '按题卡提问 · 云端数字人语音播报'
              : '按题卡提问 · 本地动画数字人播报'
          )
          await waitForUtterEnd(result.utterEnd, lastAudioDurationMs || text.length * 500)
          if (!playbackFailed || token !== playbackToken) {
            return {
              completed: token === playbackToken,
              interrupted: token !== playbackToken,
              deliveryMode: deliveryMode.value
            }
          }
        }

        // 驱动拒绝音频时，尝试单轨 HTMLAudioElement 播放（避免静默卡死）。
        const audioOutcome = await playWithAudioElement(audioAsset.url, token)
        if (audioOutcome === 'interrupted' || token !== playbackToken) {
          return { completed: false, interrupted: true, deliveryMode: deliveryMode.value }
        }
        if (audioOutcome === 'ended') {
          setDeliveryMode('local-audio', '按题卡提问 · 音频播报')
          return { completed: true, interrupted: false, deliveryMode: 'local-audio' }
        }
      } else if (audioAsset.url) {
        URL.revokeObjectURL(audioAsset.url)
      }

      // 路径 2：无真实语音音频（如离线模拟模式），若当前是讯飞云端数字人则直接文本驱动云端 TTS+口型。
      if (currentEngine === 'xfyun' && avatarRef.value?.getStatus?.() === 'ready') {
        playbackFailed = false
        const result = await scriptedAvatar.speak({
          nodeId: node.nodeId,
          text,
          emotion
        })
        if (token !== playbackToken) {
          return { completed: false, interrupted: true, deliveryMode: deliveryMode.value }
        }
        if (result.accepted) {
          setDeliveryMode('cloud-tts', '按题卡提问 · 云端数字人播报')
          await waitForUtterEnd(result.utterEnd, text.length * 500)
          if (!playbackFailed || token !== playbackToken) {
            return {
              completed: token === playbackToken,
              interrupted: token !== playbackToken,
              deliveryMode: deliveryMode.value
            }
          }
        }
      }

      // 路径 3：离线/音频受阻降级——完整显示字幕，按固定阅读窗口结束，不无限等待且明确标注。
      setDeliveryMode('subtitle', '本题为字幕提问（离线无真实语音）')
      const finishedReading = await waitSubtitleWindow(estimateSubtitleMs(text), token)
      return {
        completed: finishedReading && token === playbackToken,
        interrupted: !finishedReading || token !== playbackToken,
        deliveryMode: 'subtitle'
      }
    } finally {
      if (token === playbackToken) {
        speaking.value = false
        releaseObjectUrl()
      }
    }
  }

  async function fetchNodeAudioBlob(nodeId: string): Promise<{
    url: string | null
    isRealSpeech: boolean
    source: string
  }> {
    return fetchNodeAudio(nodeId)
  }

  async function interrupt(): Promise<void> {
    playbackToken += 1
    speaking.value = false
    clearPendingPlayback()
    await scriptedAvatar.interrupt()
    releaseObjectUrl()
  }

  onBeforeUnmount(() => {
    playbackToken += 1
    clearPendingPlayback()
    releaseObjectUrl()
    void scriptedAvatar.interrupt()
  })

  defineExpose({
    speakNode,
    interrupt,
    unlockAudio,
    switchEngine,
    speaking,
    deliveryMode,
    activeEngine
  })
</script>

<style scoped lang="scss">
  .avatar-stage {
    display: flex;
    flex-direction: column;
    height: 100%;
    min-height: 0;
  }

  .avatar-canvas {
    position: relative;
    flex: 1;
    min-height: 320px;
    overflow: hidden;
    border-radius: 12px;
  }

  .delivery-badge {
    position: absolute;
    bottom: 10px;
    left: 10px;
    z-index: 4;
    max-width: calc(100% - 180px);
    padding: 4px 10px;
    overflow: hidden;
    font-size: 12px;
    color: #fff;
    text-overflow: ellipsis;
    white-space: nowrap;
    background: rgb(15 23 42 / 68%);
    border-radius: 999px;

    & + .engine-switch-bar {
      /* 切换按钮始终可见，不被播报提示覆盖 */
    }

    &.is-subtitle {
      background: rgb(180 83 9 / 82%);
    }
  }

  .engine-switch-bar {
    position: absolute;
    right: 10px;
    bottom: 10px;
    z-index: 5;
    display: inline-flex;
    gap: 2px;
    padding: 2px;
    background: rgb(15 23 42 / 72%);
    border-radius: 999px;
  }

  .engine-pill {
    padding: 3px 9px;
    font-size: 11px;
    color: rgb(255 255 255 / 82%);
    cursor: pointer;
    background: transparent;
    border: none;
    border-radius: 999px;
    transition:
      background 0.15s ease,
      color 0.15s ease;

    &:disabled {
      cursor: wait;
    }

    &.is-active {
      font-weight: 600;
      color: #0f172a;
      background: #fff;
    }
  }

  .avatar-subtitle {
    flex: none;
    padding: 10px 12px;
    margin-top: 8px;
    background: var(--art-gray-100);
    border-radius: 10px;
  }
</style>

<template>
  <div class="avatar-stage">
    <div class="avatar-canvas">
      <DigitalHumanAvatar
        ref="avatarRef"
        prefer-local-fallback
        fallback-model-id="Haru"
        presentation="stage"
        @ready="onReady"
        @error="onError"
      />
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
</script>

<script setup lang="ts">
  import { onBeforeUnmount, ref } from 'vue'
  import DigitalHumanAvatar from '@/components/digital-human/DigitalHumanAvatar.vue'
  import NarrationSubtitle from '@/components/map-guide/NarrationSubtitle.vue'
  import { getTrainingScriptAudioUrl } from '@/api/training'
  import { getTrainingBearerToken } from '@/utils/training/sseClient'
  import { useUserStore } from '@/store/modules/user'
  import type { NarrationSegment } from '@/types/map-guide'

  const props = defineProps<{
    sheetId: number
  }>()

  const emit = defineEmits<{
    (e: 'ready'): void
    (e: 'error', message: string): void
  }>()

  interface AvatarChild {
    enableAudio: () => void | Promise<void>
    speak: (text: string, emotion?: string) => Promise<boolean>
    speakAudio?: (url: string, opts?: { emotion?: string; subtitle?: string }) => Promise<boolean>
    interrupt: () => void | Promise<void>
    getStatus: () => 'idle' | 'connecting' | 'ready' | 'speaking' | 'error'
  }

  const userStore = useUserStore()
  const avatarRef = ref<AvatarChild | null>(null)
  const speaking = ref(false)
  const subtitleSegments = ref<NarrationSegment[]>([])
  const activeSubtitleIndex = ref(-1)
  const fallbackText = ref('数字人准备中…')

  let objectUrl: string | null = null
  let playbackToken = 0

  function onReady() {
    fallbackText.value = '等待开始接待'
    emit('ready')
  }

  function onError(message: string) {
    fallbackText.value = '数字人不可用，将以文字形式呈现对话'
    emit('error', message)
  }

  /** 在用户手势回调中调用以解锁音频自动播放策略 */
  function unlockAudio() {
    void avatarRef.value?.enableAudio?.()
  }

  async function fetchNodeAudioBlobUrl(nodeId: string): Promise<string | null> {
    const token = getTrainingBearerToken(() => userStore.accessToken)
    try {
      const response = await fetch(getTrainingScriptAudioUrl(props.sheetId, nodeId), {
        headers: token ? { authorization: `Bearer ${token}` } : undefined
      })
      if (!response.ok) return null
      const blob = await response.blob()
      return URL.createObjectURL(blob)
    } catch {
      return null
    }
  }

  function releaseObjectUrl() {
    if (objectUrl) {
      URL.revokeObjectURL(objectUrl)
      objectUrl = null
    }
  }

  function measureDurationMs(url: string): Promise<number | null> {
    return new Promise((resolve) => {
      const audio = new Audio()
      const done = (value: number | null) => {
        audio.removeAttribute('src')
        resolve(value)
      }
      audio.onloadedmetadata = () =>
        done(Number.isFinite(audio.duration) ? audio.duration * 1000 : null)
      audio.onerror = () => done(null)
      audio.src = url
    })
  }

  /** 按文本长度估算朗读时长（用于音频不可用时的兜底等待） */
  function estimateSpeechMs(text: string): number {
    const length = String(text || '').trim().length
    return Math.max(1200, Math.min(15000, length * 260))
  }

  function waitForAvatarIdle(expectedDurationMs: number | null): Promise<void> {
    return new Promise((resolve) => {
      const token = playbackToken
      const startedAt = Date.now()
      const hardLimitMs = (expectedDurationMs ?? estimateSpeechMs('')) + 2500
      const timer = window.setInterval(() => {
        if (token !== playbackToken) {
          window.clearInterval(timer)
          resolve()
          return
        }
        const status = avatarRef.value?.getStatus?.() || 'idle'
        const elapsed = Date.now() - startedAt
        // 状态从 speaking 回到 ready 即视为一句结束；绝不把 speak()===true 当作结束。
        if (status === 'ready' || status === 'idle' || status === 'error') {
          if (elapsed > 300) {
            window.clearInterval(timer)
            resolve()
          }
        } else if (elapsed >= hardLimitMs) {
          window.clearInterval(timer)
          resolve()
        }
      }, 150)
    })
  }

  function playWithAudioElement(url: string): Promise<void> {
    return new Promise((resolve) => {
      const audio = new Audio(url)
      const token = playbackToken
      const finish = () => {
        audio.removeAttribute('src')
        resolve()
      }
      audio.onended = finish
      audio.onerror = finish
      audio.play().catch(() => finish())
      const guard = window.setInterval(() => {
        if (token !== playbackToken) {
          window.clearInterval(guard)
          finish()
        }
      }, 200)
      audio.addEventListener('ended', () => window.clearInterval(guard), { once: true })
    })
  }

  /**
   * @description 播放一个脚本节点：优先预合成脚本音频驱动数字人口型，不可用时依次降级为
   *   浏览器音频播放、按文本时长等待。resolve 表示该句已结束，可安全进入下一步。
   */
  async function speakNode(node: ScriptNodeLike): Promise<void> {
    const text = String(node?.text || '').trim()
    if (!text) return
    playbackToken += 1
    const token = playbackToken
    speaking.value = true
    // T-315 H（P1）：透传节点情绪到字幕与 Live2D 驱动（不再固定 neutral）。
    const emotion = String(node?.emotion || 'neutral')
    subtitleSegments.value = [
      { id: `${node.nodeId}-${playbackToken}`, text, emotion } as NarrationSegment
    ]
    activeSubtitleIndex.value = 0
    fallbackText.value = text

    releaseObjectUrl()
    const status = avatarRef.value?.getStatus?.() || 'idle'
    const avatarUsable = status === 'ready' || status === 'speaking' || status === 'idle'
    const url = avatarUsable ? await fetchNodeAudioBlobUrl(node.nodeId) : null
    if (token !== playbackToken) return

    try {
      if (url && avatarUsable && avatarRef.value?.speakAudio) {
        objectUrl = url
        const durationMs = await measureDurationMs(url)
        if (token !== playbackToken) return
        const queued = await avatarRef.value.speakAudio(url, { emotion, subtitle: text })
        if (token !== playbackToken) return
        if (queued) {
          await waitForAvatarIdle(durationMs)
        } else {
          await playWithAudioElement(url)
        }
      } else if (url) {
        objectUrl = url
        await playWithAudioElement(url)
      } else if (avatarUsable && avatarRef.value?.speak) {
        const started = await avatarRef.value.speak(text, emotion)
        if (token !== playbackToken) return
        if (started) {
          await waitForAvatarIdle(null)
        } else {
          await new Promise((resolve) => setTimeout(resolve, estimateSpeechMs(text)))
        }
      } else {
        await new Promise((resolve) => setTimeout(resolve, estimateSpeechMs(text)))
      }
    } finally {
      if (token === playbackToken) {
        speaking.value = false
      }
    }
  }

  async function interrupt(): Promise<void> {
    playbackToken += 1
    speaking.value = false
    await avatarRef.value?.interrupt?.()
    releaseObjectUrl()
  }

  onBeforeUnmount(() => {
    playbackToken += 1
    releaseObjectUrl()
  })

  defineExpose({ speakNode, interrupt, unlockAudio, speaking })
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

  .avatar-subtitle {
    flex: none;
    padding: 10px 12px;
    margin-top: 8px;
    background: var(--art-gray-100);
    border-radius: 10px;
  }
</style>

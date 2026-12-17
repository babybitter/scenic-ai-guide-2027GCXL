<!--
  数字人展示组件（引擎调度器）。
  读取后台启用的数字人配置，按 engine 选择渲染引擎：
    - xfyun：讯飞云端流式数字人（XfAvatar）
    - live2d：本地 Live2D 画布数字人（Live2dAvatar）——讯飞的本地兜底方案
  两套引擎互为冗余：任一引擎不可用时，管理员在后台切换到另一个即可。
  对外暴露 speak()/enableAudio()/interrupt()，转发给当前引擎，调用方无需感知差异。
-->
<template>
  <div class="dh-host">
    <Transition name="dh-fade" mode="out-in">
      <!-- 未取到配置前显示占位，避免闪烁 -->
      <div v-if="!loaded" key="loading" class="dh-loading">
        <div class="dh-loading-inner">
          <span class="dh-spinner"></span>
          <p>{{ $t('app.guideConnecting') }}</p>
        </div>
      </div>

      <Live2dAvatar
        v-else-if="engine === 'live2d'"
        :key="avatarKey"
        ref="childRef"
        :config="effectiveConfig"
        :presentation="presentation"
        @ready="onReady"
        @error="onError"
        @speak-start="emit('speak-start')"
        @speak-end="emit('speak-end')"
        @subtitle="emit('subtitle', $event)"
      />

      <XfAvatar
        v-else
        :key="avatarKey"
        ref="childRef"
        :config="effectiveConfig"
        @ready="onReady"
        @error="onError"
        @speak-start="emit('speak-start')"
        @speak-end="emit('speak-end')"
        @subtitle="emit('subtitle', $event)"
      />
    </Transition>
  </div>
</template>

<script setup lang="ts">
  import { computed, onActivated, onBeforeUnmount, onMounted, ref } from 'vue'
  import XfAvatar from './XfAvatar.vue'
  import Live2dAvatar from './Live2dAvatar.vue'
  import {
    fetchActiveDigitalHuman,
    type DigitalHumanConfig,
    type DigitalHumanEngine
  } from '@/api/digital-human'
  import type { Live2dPresentation } from '@/lib/live2d/resource'

  defineOptions({ name: 'DigitalHumanAvatar' })

  const props = withDefaults(
    defineProps<{
      preferLocalFallback?: boolean
      preferLocalDirect?: boolean
      fallbackModelId?: string
      engineOverride?: DigitalHumanEngine
      configIdOverride?: string
      presentation?: Live2dPresentation
    }>(),
    {
      preferLocalFallback: false,
      preferLocalDirect: false,
      fallbackModelId: 'Kei',
      configIdOverride: '',
      presentation: 'stage'
    }
  )

  const presentation = computed(() => props.presentation)

  const emit = defineEmits<{
    (e: 'ready', config: DigitalHumanConfig | null): void
    (e: 'error', message: string): void
    (e: 'fallback', reason: string): void
    (e: 'speak-start'): void
    (e: 'speak-end'): void
    (e: 'subtitle', text: string): void
  }>()

  interface AvatarChild {
    speak: (text: string, emotion?: string) => Promise<boolean>
    speakAudio?: (url: string, opts?: { emotion?: string; subtitle?: string }) => Promise<boolean>
    enableAudio: () => void | Promise<void>
    interrupt: () => void | Promise<void>
    pause?: () => void | Promise<void>
    resume?: () => void | Promise<void>
    getStatus?: () => 'idle' | 'connecting' | 'ready' | 'speaking' | 'error'
    getSubtitle?: () => string
    switchToLocalFallback?: (modelId?: string) => void
  }

  const config = ref<DigitalHumanConfig | null>(null)
  const loaded = ref(false)
  const childRef = ref<AvatarChild | null>(null)
  const forceLocalFallback = ref(false)
  const cloudRetryNonce = ref(0)
  let configRequest = 0

  const engine = computed<'xfyun' | 'live2d'>(() => {
    if (props.engineOverride === 'live2d') return 'live2d'
    if (forceLocalFallback.value) return 'live2d'
    return props.engineOverride || config.value?.engine || 'xfyun'
  })
  const effectiveConfig = computed<DigitalHumanConfig | null>(() => {
    if (engine.value === 'live2d' && config.value?.engine !== 'live2d') {
      return {
        id: config.value?.id || 'map-local-fallback',
        name: config.value?.name || 'Scenic guide',
        engine: 'live2d',
        avatarId: config.value?.avatarId || '',
        vcn: config.value?.vcn || '',
        modelId: props.fallbackModelId,
        welcomeText: config.value?.welcomeText || '',
        speechRate: config.value?.speechRate || 1,
        emotionStyle: config.value?.emotionStyle || 'neutral',
        serviceStatus: 'online',
        enabled: true,
        assetAvailable: true
      }
    }
    if (engine.value === 'xfyun' && config.value) {
      const id =
        props.configIdOverride ||
        (config.value.engine === 'live2d' ? 'dh_xf_sophia' : config.value.id)
      if (id !== config.value.id) {
        // 由服务端按指定配置解析形象与音色，不能用后台当前 Live2D 的字段覆盖。
        return {
          ...config.value,
          id,
          name: id === 'dh_xf_sophia' ? '云觉·Sophia' : '',
          engine: 'xfyun',
          avatarId: '',
          vcn: '',
          modelId: '',
          serviceStatus: 'online',
          assetAvailable: true
        } as DigitalHumanConfig
      }
    }
    return config.value
  })
  const avatarKey = computed(() => {
    const active = effectiveConfig.value
    return [
      engine.value,
      active?.id || 'default',
      active?.modelId || active?.avatarId || 'unconfigured',
      active?.updatedAt || 'initial',
      cloudRetryNonce.value
    ].join(':')
  })

  function onReady() {
    emit('ready', effectiveConfig.value)
  }
  function onError(message: string) {
    if (props.preferLocalFallback && engine.value === 'xfyun') {
      forceLocalFallback.value = true
      emit('fallback', message || '云端数字人暂不可用，已自动切换为本地动画数字人')
      return
    }
    emit('error', message)
  }

  // ---- 转发给当前引擎 ----
  async function speak(text: string, emotion?: string): Promise<boolean> {
    return (await childRef.value?.speak(text, emotion)) ?? false
  }
  async function speakAudio(
    url: string,
    opts?: { emotion?: string; subtitle?: string }
  ): Promise<boolean> {
    return (await childRef.value?.speakAudio?.(url, opts)) ?? false
  }
  function enableAudio() {
    return childRef.value?.enableAudio()
  }
  function interrupt() {
    return childRef.value?.interrupt()
  }

  function pause() {
    return childRef.value?.pause?.() ?? childRef.value?.interrupt()
  }

  function resume() {
    return childRef.value?.resume?.()
  }

  function getStatus() {
    return childRef.value?.getStatus?.() || 'idle'
  }

  function getSubtitle() {
    return childRef.value?.getSubtitle?.() || ''
  }

  function switchToLocalFallback(modelId?: string) {
    forceLocalFallback.value = true
    if (modelId && config.value) {
      config.value = { ...config.value, modelId }
    }
  }

  function switchToCloud() {
    forceLocalFallback.value = false
    cloudRetryNonce.value += 1
  }

  defineExpose({
    speak,
    speakAudio,
    enableAudio,
    pause,
    resume,
    interrupt,
    getStatus,
    getSubtitle,
    switchToLocalFallback,
    switchToCloud,
    engine,
    config
  })

  async function loadConfig(): Promise<void> {
    const requestId = ++configRequest
    let nextConfig: DigitalHumanConfig | null = null
    try {
      nextConfig = await fetchActiveDigitalHuman()
    } catch {
      if (loaded.value) return
      nextConfig = null
    }
    if (requestId !== configRequest) return

    const previousSignature = configSignature(config.value)
    const nextSignature = configSignature(nextConfig)
    if (loaded.value && previousSignature === nextSignature) return

    await childRef.value?.interrupt()
    forceLocalFallback.value = Boolean(
      props.preferLocalDirect ||
        (props.preferLocalFallback &&
          (!nextConfig || nextConfig.serviceStatus !== 'online' || !nextConfig.assetAvailable))
    )
    config.value = nextConfig
    loaded.value = true
  }

  function refreshOnFocus(): void {
    if (document.visibilityState === 'visible') void loadConfig()
  }

  onMounted(() => {
    void loadConfig()
    window.addEventListener('focus', refreshOnFocus)
    document.addEventListener('visibilitychange', refreshOnFocus)
  })

  onActivated(refreshOnFocus)
  onBeforeUnmount(() => {
    configRequest += 1
    window.removeEventListener('focus', refreshOnFocus)
    document.removeEventListener('visibilitychange', refreshOnFocus)
  })

  function configSignature(value: DigitalHumanConfig | null): string {
    if (!value) return 'none'
    return [
      value.id,
      value.engine,
      value.avatarId,
      value.modelId,
      value.vcn,
      value.speechRate,
      value.serviceStatus,
      value.assetAvailable,
      value.updatedAt
    ].join('|')
  }
</script>

<style scoped lang="scss">
  .dh-host {
    width: 100%;
    height: 100%;
  }

  .dh-loading {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 100%;
    height: 100%;
    background: linear-gradient(160deg, #0f3d3e 0%, #135158 55%, #1c6b6b 100%);
    border-radius: 12px;
  }

  .dh-loading-inner {
    display: flex;
    flex-direction: column;
    align-items: center;
    font-size: 13px;
    color: rgb(255 255 255 / 80%);
  }

  .dh-spinner {
    width: 26px;
    height: 26px;
    margin-bottom: 10px;
    border: 3px solid rgb(255 255 255 / 25%);
    border-top-color: #d4af37;
    border-radius: 50%;
    animation: dh-spin 0.8s linear infinite;
  }

  @keyframes dh-spin {
    to {
      transform: rotate(360deg);
    }
  }

  // 引擎切换时的淡入淡出
  .dh-fade-enter-active,
  .dh-fade-leave-active {
    transition: opacity 0.35s ease;
  }

  .dh-fade-enter-from,
  .dh-fade-leave-to {
    opacity: 0;
  }
</style>

/**
 * @fileoverview 实训脚本化数字人驱动统一封装（T-311）。
 * @description
 * - 收敛讯飞云端（XfAvatar）与本地 Live2D（Haru）两套数字人引擎事件与情绪映射；
 * - 导出纯 TypeScript 情绪映射表与控制器 `createScriptedAvatarController`，零 DOM 依赖可直接单测；
 * - 优先播放预合成音频 `speakAudio(url, { emotion, subtitle })`，绝不把 `speak() === true` 当作话语结束，
 *   仅在底层触发 `speak-end`（`handleUtterEnd`）或调用 `interrupt()` 时兑现 `utterEndPromise`；
 * - 讯飞会话连接失败或播报下发失败时自动降级到本地 Live2D Haru 并重试，保证演练流程不中断。
 */
import { ref } from 'vue'

export type ScriptedAvatarEngine = 'xfyun' | 'live2d'

export interface HaruEmotionBinding {
  expression: string
  motionGroup: string
  motionIndex: number
}

/**
 * @description 实训游客情绪 → Live2D Haru 表情与动作组映射（与 Haru.model3.json 一一对应）。
 */
export const HARU_EMOTION_MAP: Record<string, HaruEmotionBinding> = {
  neutral: { expression: '微笑', motionGroup: 'Calm', motionIndex: 0 },
  calm: { expression: '微笑', motionGroup: 'Calm', motionIndex: 0 },
  friendly: { expression: '微笑', motionGroup: 'Calm', motionIndex: 0 },
  warm: { expression: '微笑', motionGroup: 'Calm', motionIndex: 0 },
  gentle: { expression: '微笑', motionGroup: 'Calm', motionIndex: 0 },
  平静: { expression: '微笑', motionGroup: 'Calm', motionIndex: 0 },
  微笑: { expression: '微笑', motionGroup: 'Calm', motionIndex: 0 },
  anxious: { expression: '惊喜', motionGroup: 'Anxious', motionIndex: 0 },
  worried: { expression: '惊喜', motionGroup: 'Anxious', motionIndex: 0 },
  urgent: { expression: '惊喜', motionGroup: 'Anxious', motionIndex: 0 },
  着急: { expression: '惊喜', motionGroup: 'Anxious', motionIndex: 0 },
  着急不安: { expression: '惊喜', motionGroup: 'Anxious', motionIndex: 0 },
  惊喜: { expression: '惊喜', motionGroup: 'Anxious', motionIndex: 0 },
  rush: { expression: '生气', motionGroup: 'Rush', motionIndex: 0 },
  hurry: { expression: '生气', motionGroup: 'Rush', motionIndex: 0 },
  angry: { expression: '生气', motionGroup: 'Rush', motionIndex: 0 },
  impatient: { expression: '生气', motionGroup: 'Rush', motionIndex: 0 },
  赶时间: { expression: '生气', motionGroup: 'Rush', motionIndex: 0 },
  生气: { expression: '生气', motionGroup: 'Rush', motionIndex: 0 },
  tired: { expression: '难过', motionGroup: 'Tired', motionIndex: 0 },
  fatigued: { expression: '难过', motionGroup: 'Tired', motionIndex: 0 },
  sad: { expression: '难过', motionGroup: 'Tired', motionIndex: 0 },
  sorry: { expression: '难过', motionGroup: 'Tired', motionIndex: 0 },
  疲惫: { expression: '难过', motionGroup: 'Tired', motionIndex: 0 },
  难过: { expression: '难过', motionGroup: 'Tired', motionIndex: 0 },
  happy: { expression: '开心', motionGroup: 'Happy', motionIndex: 0 },
  joy: { expression: '开心', motionGroup: 'Happy', motionIndex: 0 },
  enthusiastic: { expression: '开心', motionGroup: 'Happy', motionIndex: 0 },
  愉快: { expression: '开心', motionGroup: 'Happy', motionIndex: 0 },
  开心: { expression: '开心', motionGroup: 'Happy', motionIndex: 0 }
}

/**
 * @description 将业务情感名解析为 Haru 表情与动作组绑定（未知情绪默认回退到“平静/微笑”）。
 * @param {string} [emotion] 情感标识。
 * @returns {HaruEmotionBinding} 表情与动作绑定。
 */
export function resolveHaruEmotion(emotion?: string): HaruEmotionBinding {
  const key = String(emotion || '')
    .trim()
    .toLowerCase()
  if (key && HARU_EMOTION_MAP[key]) return HARU_EMOTION_MAP[key]
  const rawKey = String(emotion || '').trim()
  if (rawKey && HARU_EMOTION_MAP[rawKey]) return HARU_EMOTION_MAP[rawKey]
  return HARU_EMOTION_MAP.neutral
}

export interface ScriptedAvatarNode {
  nodeId: string
  text: string
  emotion?: string
  audioUrl?: string
}

export interface ScriptedAvatarDriver {
  getEngine: () => ScriptedAvatarEngine
  switchToLive2DFallback: (modelId: string) => Promise<boolean> | boolean
  speakAudio?: (url: string, opts?: { emotion?: string; subtitle?: string }) => Promise<boolean>
  speak: (text: string, emotion?: string) => Promise<boolean>
  interrupt: () => Promise<void> | void
  applyEmotion?: (emotion?: string) => void
}

export interface ScriptedSpeakResult {
  accepted: boolean
  engine: ScriptedAvatarEngine
  fallbackUsed: boolean
  utterEnd: Promise<void>
}

export interface ScriptedAvatarController {
  speak: (node: ScriptedAvatarNode) => Promise<ScriptedSpeakResult>
  interrupt: () => Promise<void>
  setEmotion: (emotion?: string) => { haru: HaruEmotionBinding; xfCode: number }
  onUtterStart: (cb: (payload: { nodeId: string; text: string }) => void) => () => void
  onSubtitle: (cb: (text: string) => void) => () => void
  onUtterEnd: (cb: (payload: { nodeId: string; interrupted: boolean }) => void) => () => void
  onError: (cb: (message: string) => void) => () => void
  handleUtterStart: () => void
  handleSubtitle: (text: string) => void
  handleUtterEnd: () => void
  handleError: (message: string) => void
  getCurrentEmotion: () => { haru: HaruEmotionBinding; xfCode: number }
}

/**
 * @description 讯飞超拟人音色情感系数映射（覆盖导览既有风格与实训 5 类游客情绪）。
 */
export const XF_EMOTION_CODE: Record<string, number> = {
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

/**
 * @description 将业务情感名解析为讯飞情感系数（未知默认 10）。
 * @param {string} [emotion] 业务情感名称。
 * @returns {number} 讯飞情感系数。
 */
export function resolveXfEmotionCode(emotion?: string): number {
  const raw = String(emotion || '').trim()
  if (!raw) return 10
  return XF_EMOTION_CODE[raw] ?? XF_EMOTION_CODE[raw.toLowerCase()] ?? 10
}

/**
 * @description 将业务情感同时解析为 Haru Live2D 绑定与讯飞情感系数。
 * @param {string} [emotion] 业务情感名称。
 * @returns {{ haru: HaruEmotionBinding; xfCode: number }} 双引擎情感参数。
 */
export function resolveScriptedEmotion(emotion?: string): {
  haru: HaruEmotionBinding
  xfCode: number
} {
  return {
    haru: resolveHaruEmotion(emotion),
    xfCode: resolveXfEmotionCode(emotion)
  }
}

/**
 * @description 创建无 UI 框架依赖的脚本化数字人控制器（供 useScriptedAvatar 与单测共用）。
 * @param {ScriptedAvatarDriver} driver 底层引擎驱动适配器。
 * @returns {ScriptedAvatarController} 脚本化控制器。
 */
export function createScriptedAvatarController(
  driver: ScriptedAvatarDriver
): ScriptedAvatarController {
  const startListeners = new Set<(payload: { nodeId: string; text: string }) => void>()
  const subtitleListeners = new Set<(text: string) => void>()
  const endListeners = new Set<(payload: { nodeId: string; interrupted: boolean }) => void>()
  const errorListeners = new Set<(message: string) => void>()

  let currentNode: ScriptedAvatarNode | null = null
  let currentEmotion = ''
  let activeEndResolver: (() => void) | null = null
  let speakSeq = 0

  function settleCurrentUtter(interrupted: boolean) {
    const finishedNode = currentNode
    const resolver = activeEndResolver
    activeEndResolver = null
    currentNode = null
    if (resolver) resolver()
    if (finishedNode) {
      for (const cb of endListeners) {
        cb({ nodeId: finishedNode.nodeId, interrupted })
      }
    }
  }

  async function dispatchSpeak(node: ScriptedAvatarNode): Promise<boolean> {
    if (node.audioUrl && driver.speakAudio) {
      return driver.speakAudio(node.audioUrl, {
        emotion: node.emotion,
        subtitle: node.text
      })
    }
    return driver.speak(node.text, node.emotion)
  }

  async function speak(node: ScriptedAvatarNode): Promise<ScriptedSpeakResult> {
    const text = String(node?.text || '').trim()
    if (!text) {
      return {
        accepted: false,
        engine: driver.getEngine(),
        fallbackUsed: false,
        utterEnd: Promise.resolve()
      }
    }

    speakSeq += 1
    const seq = speakSeq
    // 新话语进来前先结束前一条未完句，避免悬挂。
    if (activeEndResolver) {
      await driver.interrupt()
      settleCurrentUtter(true)
    }

    currentNode = node
    currentEmotion = node.emotion || ''
    driver.applyEmotion?.(node.emotion)

    let utterEndResolve!: () => void
    const utterEnd = new Promise<void>((resolve) => {
      utterEndResolve = resolve
    })
    activeEndResolver = utterEndResolve

    const initialEngine = driver.getEngine()
    let accepted = false
    let fallbackUsed = false
    let usedEngine: ScriptedAvatarEngine = initialEngine

    try {
      accepted = await dispatchSpeak(node)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      for (const cb of errorListeners) cb(msg)
      accepted = false
    }

    if (seq !== speakSeq) {
      return { accepted, engine: usedEngine, fallbackUsed, utterEnd }
    }

    // 讯飞云端失败时自动降级到本地 Live2D Haru 并重试本节点。
    if (!accepted && initialEngine === 'xfyun') {
      fallbackUsed = true
      const switched = await driver.switchToLive2DFallback('Haru')
      if (seq !== speakSeq) {
        return { accepted: false, engine: 'live2d', fallbackUsed: true, utterEnd }
      }
      if (switched) {
        usedEngine = 'live2d'
        driver.applyEmotion?.(node.emotion)
        try {
          accepted = await dispatchSpeak(node)
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err)
          for (const cb of errorListeners) cb(msg)
          accepted = false
        }
      }
    }

    if (!accepted) {
      settleCurrentUtter(true)
      return { accepted: false, engine: usedEngine, fallbackUsed, utterEnd: Promise.resolve() }
    }

    // 讯飞路径若使用预合成音频，下发即开始播报且帧事件驱动结束；不在这里提前 settle。
    if (node.audioUrl && usedEngine === 'xfyun') {
      handleSubtitle(text)
    }

    return { accepted: true, engine: usedEngine, fallbackUsed, utterEnd }
  }

  async function interrupt(): Promise<void> {
    speakSeq += 1
    await driver.interrupt()
    settleCurrentUtter(true)
  }

  function setEmotion(emotion?: string) {
    currentEmotion = emotion || ''
    driver.applyEmotion?.(emotion)
    return resolveScriptedEmotion(emotion)
  }

  function handleUtterStart() {
    if (!currentNode) return
    for (const cb of startListeners) {
      cb({ nodeId: currentNode.nodeId, text: currentNode.text })
    }
  }

  function handleSubtitle(text: string) {
    const content = String(text || '').trim()
    if (!content) return
    for (const cb of subtitleListeners) cb(content)
  }

  function handleUtterEnd() {
    settleCurrentUtter(false)
  }

  function handleError(message: string) {
    const msg = String(message || '数字人播报异常')
    for (const cb of errorListeners) cb(msg)
    if (driver.getEngine() === 'xfyun') {
      void driver.switchToLive2DFallback('Haru')
    }
    // 绝不挂死等待中的 utterEnd Promise：异常后立刻以 interrupted=true 结束本轮，交由上层自动接管重播。
    if (activeEndResolver) {
      settleCurrentUtter(true)
    }
  }

  return {
    speak,
    interrupt,
    setEmotion,
    onUtterStart(cb) {
      startListeners.add(cb)
      return () => startListeners.delete(cb)
    },
    onSubtitle(cb) {
      subtitleListeners.add(cb)
      return () => subtitleListeners.delete(cb)
    },
    onUtterEnd(cb) {
      endListeners.add(cb)
      return () => endListeners.delete(cb)
    },
    onError(cb) {
      errorListeners.add(cb)
      return () => errorListeners.delete(cb)
    },
    handleUtterStart,
    handleSubtitle,
    handleUtterEnd,
    handleError,
    getCurrentEmotion: () => resolveScriptedEmotion(currentEmotion)
  }
}

export interface UseScriptedAvatarOptions {
  avatarRef: {
    value: {
      speak: (text: string, emotion?: string) => Promise<boolean>
      speakAudio?: (url: string, opts?: { emotion?: string; subtitle?: string }) => Promise<boolean>
      interrupt: () => void | Promise<void>
    } | null
  }
  engine: { value: ScriptedAvatarEngine }
  onSwitchFallback?: (modelId: string) => void
}

/**
 * @description Vue 组合式封装：将 DigitalHumanAvatar 的 ref 与事件接入脚本化控制器。
 * @param {UseScriptedAvatarOptions} options 组件引用与引擎状态。
 * @returns 脚本化控制器及响应式状态。
 */
export function useScriptedAvatar(options: UseScriptedAvatarOptions) {
  const activeEngine = ref<ScriptedAvatarEngine>(options.engine.value)
  const subtitleText = ref('')
  const speaking = ref(false)
  const fallbackActive = ref(false)

  const controller = createScriptedAvatarController({
    getEngine: () => options.engine.value,
    switchToLive2DFallback: (modelId) => {
      fallbackActive.value = true
      activeEngine.value = 'live2d'
      options.onSwitchFallback?.(modelId)
      return true
    },
    speakAudio: (url, opts) =>
      options.avatarRef.value?.speakAudio?.(url, opts) ?? Promise.resolve(false),
    speak: (text, emotion) =>
      options.avatarRef.value?.speak(text, emotion) ?? Promise.resolve(false),
    interrupt: () => options.avatarRef.value?.interrupt()
  })

  controller.onSubtitle((text) => {
    subtitleText.value = text
  })
  controller.onUtterStart(() => {
    speaking.value = true
  })
  controller.onUtterEnd(() => {
    speaking.value = false
  })

  return {
    activeEngine,
    subtitleText,
    speaking,
    fallbackActive,
    ...controller,
    HARU_EMOTION_MAP
  }
}

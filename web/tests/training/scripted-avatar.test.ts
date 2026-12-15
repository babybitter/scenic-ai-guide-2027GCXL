/**
 * @fileoverview 脚本化数字人驱动克制单测（T-311）。
 * @description 验证：
 * 1. Haru 5 类游客情绪映射表（平静/着急不安/赶时间/疲惫/愉快 + 默认回退）与讯飞情感系数扩展；
 * 2. `Haru.model3.json` 已补齐 8 个 Expressions 与情绪动作组，且引用的物理文件全部存在；
 * 3. `createScriptedAvatarController` 回调转换（speak-start / subtitle / speak-end，不把 speak()===true 当结束）；
 * 4. 讯飞播报失败时自动降级 Live2D Haru 并重试成功。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  createScriptedAvatarController,
  resolveScriptedEmotion,
  type ScriptedAvatarDriver,
  type ScriptedAvatarEngine
} from '../../src/composables/useScriptedAvatar.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const HARU_DIR = resolve(HERE, '../../public/live2d/characters/Haru')

test('Haru 情绪映射与讯飞情感系数覆盖 5 类游客情绪并有默认回退', () => {
  assert.deepEqual(resolveScriptedEmotion('平静').haru, {
    expression: '微笑',
    motionGroup: 'Calm',
    motionIndex: 0
  })
  assert.equal(resolveScriptedEmotion('着急不安').haru.expression, '惊喜')
  assert.equal(resolveScriptedEmotion('着急不安').haru.motionGroup, 'Anxious')
  assert.equal(resolveScriptedEmotion('赶时间').haru.expression, '生气')
  assert.equal(resolveScriptedEmotion('赶时间').haru.motionGroup, 'Rush')
  assert.equal(resolveScriptedEmotion('疲惫').haru.expression, '难过')
  assert.equal(resolveScriptedEmotion('疲惫').haru.motionGroup, 'Tired')
  assert.equal(resolveScriptedEmotion('愉快').haru.expression, '开心')
  assert.equal(resolveScriptedEmotion('愉快').haru.motionGroup, 'Happy')

  // 英文别名与未知情绪回退
  assert.equal(resolveScriptedEmotion('rush').xfCode, 13)
  assert.equal(resolveScriptedEmotion('anxious').xfCode, 12)
  assert.equal(resolveScriptedEmotion('unknown-emotion').haru.expression, '微笑')
  assert.equal(resolveScriptedEmotion('unknown-emotion').xfCode, 10)
})

test('Haru.model3.json 补齐 8 个 Expressions 与 5 个情绪动作组且文件全部存在', () => {
  const manifestPath = resolve(HARU_DIR, 'Haru.model3.json')
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  const expressions = manifest.FileReferences?.Expressions || []
  assert.equal(expressions.length, 8, '应映射全部 8 个 Haru 表情文件')
  for (const exp of expressions) {
    assert.ok(exp.Name, `表情项应显式包含 Name 字段：${JSON.stringify(exp)}`)
    assert.ok(existsSync(resolve(HARU_DIR, exp.File)), `表情文件不存在：${exp.File}`)
  }
  for (const group of ['Calm', 'Anxious', 'Rush', 'Tired', 'Happy']) {
    const list = manifest.FileReferences?.Motions?.[group]
    assert.ok(Array.isArray(list) && list.length > 0, `缺少动作组 ${group}`)
    for (const item of list) {
      assert.ok(existsSync(resolve(HARU_DIR, item.File)), `动作文件不存在：${item.File}`)
    }
  }
})

test('控制器：speakAudio 透传情绪与字幕，且绝不把 accepted=true 当作话语结束', async () => {
  const events: string[] = []
  let engine: ScriptedAvatarEngine = 'live2d'
  const audioCalls: Array<{ url: string; opts?: { emotion?: string; subtitle?: string } }> = []

  const driver: ScriptedAvatarDriver = {
    getEngine: () => engine,
    switchToLive2DFallback: () => {
      engine = 'live2d'
      return true
    },
    speakAudio: async (url, opts) => {
      audioCalls.push({ url, opts })
      return true
    },
    speak: async () => true,
    interrupt: () => {}
  }

  const ctrl = createScriptedAvatarController(driver)
  ctrl.onUtterStart(({ nodeId }) => events.push(`start:${nodeId}`))
  ctrl.onSubtitle((text) => events.push(`sub:${text}`))
  ctrl.onUtterEnd(({ nodeId, interrupted }) => events.push(`end:${nodeId}:${interrupted}`))

  const res = await ctrl.speak({
    nodeId: 'FC-01:ask',
    text: '请问灵山大佛怎么走？',
    emotion: '赶时间',
    audioUrl: '/api/training/sheets/1/script-audio/FC-01:ask'
  })

  assert.equal(res.accepted, true)
  assert.equal(res.fallbackUsed, false)
  assert.equal(audioCalls.length, 1)
  assert.deepEqual(audioCalls[0].opts, { emotion: '赶时间', subtitle: '请问灵山大佛怎么走？' })

  let ended = false
  void res.utterEnd.then(() => {
    ended = true
  })
  await Promise.resolve()
  assert.equal(ended, false, 'accepted=true 不应直接视为话语结束')

  ctrl.handleUtterStart()
  ctrl.handleSubtitle('请问灵山大佛怎么走？')
  ctrl.handleUtterEnd()
  await res.utterEnd
  assert.equal(ended, true)
  assert.deepEqual(events, ['start:FC-01:ask', 'sub:请问灵山大佛怎么走？', 'end:FC-01:ask:false'])
})

test('控制器：讯飞失败时自动降级到 Live2D Haru 并重试成功', async () => {
  let engine: ScriptedAvatarEngine = 'xfyun'
  const switchedModels: string[] = []
  const errors: string[] = []
  const audioAttempts: ScriptedAvatarEngine[] = []

  const driver: ScriptedAvatarDriver = {
    getEngine: () => engine,
    switchToLive2DFallback: async (modelId) => {
      switchedModels.push(modelId)
      engine = 'live2d'
      return true
    },
    speakAudio: async () => {
      audioAttempts.push(engine)
      if (engine === 'xfyun') {
        throw new Error('XF_WEBRTC_DISCONNECTED')
      }
      return true
    },
    speak: async () => false,
    interrupt: () => {}
  }

  const ctrl = createScriptedAvatarController(driver)
  ctrl.onError((msg) => errors.push(msg))

  const res = await ctrl.speak({
    nodeId: 'FC-01:closing',
    text: '好的谢谢，我这就去窗口。',
    emotion: '愉快',
    audioUrl: '/api/training/sheets/1/script-audio/FC-01:closing'
  })

  assert.deepEqual(switchedModels, ['Haru'])
  assert.deepEqual(audioAttempts, ['xfyun', 'live2d'])
  assert.equal(res.accepted, true)
  assert.equal(res.engine, 'live2d')
  assert.equal(res.fallbackUsed, true)
  assert.deepEqual(errors, ['XF_WEBRTC_DISCONNECTED'])

  ctrl.handleUtterEnd()
  await res.utterEnd
})

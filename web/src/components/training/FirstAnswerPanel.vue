<template>
  <ElCard shadow="never" class="first-answer-panel">
    <template #header>
      <div class="flex items-center justify-between">
        <span class="text-sm font-semibold">第一次回答（仅可提交一次，提交后锁定）</span>
        <ElTag v-if="locked" size="small" type="info">已完成首次回答</ElTag>
        <ElTag v-else-if="!enabled" size="small" type="info">听取游客问题后解锁</ElTag>
      </div>
    </template>

    <ElAlert
      v-if="locked"
      type="success"
      show-icon
      :closable="false"
      title="已完成首次回答并锁定，请继续在下方查阅景区资料、核实信息并完成最终答复。"
    />

    <template v-else>
      <div class="flex flex-wrap items-center justify-between gap-2">
        <ElRadioGroup
          v-model="mode"
          size="small"
          :disabled="!enabled || submitting || !micAvailable"
        >
          <ElRadioButton value="voice">语音作答</ElRadioButton>
          <ElRadioButton value="text">文字作答</ElRadioButton>
        </ElRadioGroup>
        <span class="text-xs text-gray-400">
          {{ asrSourceLabel || '单次录音最长 120 秒，可随时切换文字作答' }}
        </span>
      </div>

      <ElAlert
        v-if="recording && remainingSeconds != null && remainingSeconds <= 20"
        type="warning"
        show-icon
        :closable="false"
        :title="`首次回答仅剩 ${remainingSeconds} 秒，请尽快结束录音并确认提交（转写不会暂停计时）`"
      />

      <ElAlert
        v-if="micFallbackNotice"
        type="warning"
        show-icon
        :closable="false"
        :title="micFallbackNotice"
      />

      <div v-if="mode === 'voice' && micAvailable" class="voice-area">
        <ElButton
          :type="recording ? 'danger' : 'primary'"
          round
          :disabled="!enabled || submitting || uploading"
          :loading="uploading"
          @click="toggleRecording"
        >
          {{
            recording
              ? `停止录音 (${formatClock(recordingMs)})`
              : uploading
                ? '上传转写中…'
                : '点击开始录音'
          }}
        </ElButton>
        <span class="voice-hint">
          {{
            recording ? '最长 120 秒，到时自动停止并识别' : '点击开始录音，再次点击结束并自动转写'
          }}
        </span>
      </div>

      <ElInput
        v-model="draftText"
        type="textarea"
        :rows="4"
        resize="vertical"
        :disabled="!enabled || submitting"
        :placeholder="
          mode === 'voice' && micAvailable ? '语音识别结果将显示在此处，可核对修正后手动提交' : '请输入您的第一次回答内容'
        "
        maxlength="600"
        show-word-limit
        @input="manualEdited = true"
        @focus="emit('input-start')"
      />

      <div class="answer-actions">
        <span class="text-xs text-gray-400">提交后即锁定，不可重录；超时后仍可提交并继续完成本题</span>
        <ElButton
          type="primary"
          :disabled="!enabled || submitting || !draftText.trim()"
          :loading="submitting"
          @click="handleSubmit"
        >
          提交第一次回答
        </ElButton>
      </div>
    </template>
  </ElCard>
</template>

<script setup lang="ts">
  import { computed, onBeforeUnmount, ref, watch } from 'vue'
  import { ElMessage } from 'element-plus'
  import { uploadTrainingAudio, type TrainingSheetState } from '@/api/training'
  import {
    createSegmentedVoiceRecorder,
    type SegmentedVoiceRecorderHandle
  } from '@/utils/voice/pcmRecorder'

  const MAX_RECORD_MS = 120_000
  const TARGET_BITRATE = 64_000

  const props = defineProps<{
    sheetId: number
    state: TrainingSheetState
    submitting?: boolean
    /** 首次回答剩余秒数（用于临近超时提醒及时结束录音并提交） */
    remainingSeconds?: number | null
  }>()

  const emit = defineEmits<{
    (
      e: 'submit',
      payload: { text: string; modality: 'voice' | 'text'; asrConfidence?: number | null }
    ): void
    (e: 'input-start'): void
    (e: 'recording-change', recording: boolean): void
  }>()

  const enabled = computed(() => props.state === 'AWAIT_FIRST_ANSWER')
  const locked = computed(
    () => !enabled.value && props.state !== 'INIT' && props.state !== 'QUESTION'
  )

  const mode = ref<'voice' | 'text'>('voice')
  const draftText = ref('')
  const lastConfidence = ref<number | null>(null)
  const asrSourceLabel = ref('')
  const uploading = ref(false)
  const recording = ref(false)
  const recordingMs = ref(0)
  const manualEdited = ref(false)
  let activeUploadSeq = 0
  let segmentedRecorder: SegmentedVoiceRecorderHandle | null = null
  const canUsePcmCapture =
    typeof window !== 'undefined' &&
    Boolean((window as unknown as { AudioContext?: unknown; webkitAudioContext?: unknown }).AudioContext || (window as unknown as { webkitAudioContext?: unknown }).webkitAudioContext)
  const micAvailable = ref(
    typeof navigator !== 'undefined' &&
      Boolean(navigator.mediaDevices?.getUserMedia) &&
      (canUsePcmCapture || typeof MediaRecorder !== 'undefined')
  )
  const micFallbackNotice = ref('')

  const remainingSeconds = computed(() => props.remainingSeconds ?? null)

  watch(enabled, (isEnabled) => {
    if (!isEnabled && recording.value) {
      stopRecording()
    }
  })

  let mediaRecorder: MediaRecorder | null = null
  let mediaStream: MediaStream | null = null
  let chunks: Blob[] = []
  let recordStartedAt = 0
  let recordTimer: ReturnType<typeof setInterval> | null = null
  let maxDurationTimer: ReturnType<typeof setTimeout> | null = null

  function pickSupportedMimeType(): string | null {
    const candidates = [
      'audio/webm;codecs=opus',
      'audio/webm',
      'audio/ogg;codecs=opus',
      'audio/mp4'
    ]
    return (
      candidates.find(
        (type) => typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(type)
      ) || null
    )
  }

  function formatClock(ms: number): string {
    const totalSeconds = Math.floor(ms / 1000)
    return `${String(Math.floor(totalSeconds / 60)).padStart(2, '0')}:${String(totalSeconds % 60).padStart(2, '0')}`
  }

  function fallbackToText(reason: string) {
    micAvailable.value = false
    mode.value = 'text'
    micFallbackNotice.value = `${reason}，已自动切换为文字作答，不影响继续作答和计时。`
  }

  function releaseMedia() {
    if (recordTimer) {
      clearInterval(recordTimer)
      recordTimer = null
    }
    if (maxDurationTimer) {
      clearTimeout(maxDurationTimer)
      maxDurationTimer = null
    }
    mediaStream?.getTracks().forEach((track) => track.stop())
    mediaStream = null
    mediaRecorder = null
    if (recording.value) {
      recording.value = false
      emit('recording-change', false)
    }
  }

  async function toggleRecording() {
    if (recording.value) {
      stopRecording()
      return
    }
    if (!enabled.value || props.submitting || uploading.value) return

    // 优先使用 16 kHz 单声道 PCM WAV 分段采集（兼容讯飞流式听写 ≤60s 限制，支持 120s 长语音）。
    if (typeof navigator !== 'undefined' && typeof navigator.mediaDevices?.getUserMedia === 'function') {
      const recorder = createSegmentedVoiceRecorder({
        segmentDurationMs: 40_000,
        maxTotalDurationMs: MAX_RECORD_MS,
        transcribeSegment: async (wavBlob, meta) => {
          const formData = new FormData()
          formData.append('audio', wavBlob, `first-answer-seg-${meta.segmentIndex}.wav`)
          formData.append('kind', 'first_answer')
          formData.append('durationMs', String(meta.durationMs))
          formData.append('transcribe', 'true')
          const res = await uploadTrainingAudio(props.sheetId, formData)
          return {
            text: res.transcription?.text || '',
            provider: res.transcription?.provider || 'mock',
            confidence: res.transcription?.confidence ?? null
          }
        },
        onTick: (elapsedMs) => {
          recordingMs.value = elapsedMs
        },
        onFallbackToText: (reason) => {
          fallbackToText(reason)
        },
        onComplete: async (outcome) => {
          segmentedRecorder = null
          emit('recording-change', false)
          uploading.value = true
          const uploadSeq = ++activeUploadSeq
          const textBeforeUpload = draftText.value
          try {
            // 将合并后的完整 16 kHz WAV 归档为单条可回放录音（不再重复转写）。
            if (outcome.fullWavBlob && outcome.durationMs >= 400) {
              const archiveForm = new FormData()
              archiveForm.append('audio', outcome.fullWavBlob, 'first-answer.wav')
              archiveForm.append('kind', 'first_answer')
              archiveForm.append('durationMs', String(outcome.durationMs))
              archiveForm.append('transcribe', 'false')
              await uploadTrainingAudio(props.sheetId, archiveForm).catch(() => undefined)
            }
            if (
              uploadSeq !== activeUploadSeq ||
              (manualEdited.value && draftText.value !== textBeforeUpload)
            ) {
              ElMessage.info('语音转写已返回，已保留您手动编辑的文字内容')
              return
            }
            if (!outcome.text) {
              ElMessage.warning('未识别到清晰语音内容，请重新录音或改用文字作答')
              return
            }
            draftText.value = outcome.text
            lastConfidence.value = outcome.confidence
            if (outcome.provider === 'xfyun') {
              asrSourceLabel.value =
                outcome.segments.length > 1
                  ? `识别来源：讯飞语音识别（长语音分 ${outcome.segments.length} 段合并）`
                  : '识别来源：讯飞语音识别'
            } else if (outcome.provider === 'mock') {
              asrSourceLabel.value = '识别来源：模拟转写（离线演示，建议改用文字输入）'
            } else {
              asrSourceLabel.value = '识别来源：语音转写'
            }
            ElMessage.success('语音已转写，请核对并手动确认提交首次回答')
          } finally {
            uploading.value = false
          }
        }
      })
      const started = await recorder.start()
      if (started) {
        segmentedRecorder = recorder
        recording.value = true
        emit('recording-change', true)
        recordingMs.value = 0
        ElMessage.info('已开始录音（长语音将自动分段识别，不会暂停倒计时）')
      }
      return
    }

    try {
      mediaStream = await navigator.mediaDevices.getUserMedia({ audio: true })
    } catch {
      fallbackToText('麦克风权限被拒绝或设备不可用')
      return
    }
    const mimeType = pickSupportedMimeType()
    try {
      mediaRecorder = new MediaRecorder(mediaStream, {
        audioBitsPerSecond: TARGET_BITRATE,
        ...(mimeType ? { mimeType } : {})
      })
    } catch {
      releaseMedia()
      fallbackToText('当前浏览器不支持 64 kbps 录音')
      return
    }
    chunks = []
    mediaRecorder.ondataavailable = (event) => {
      if (event.data && event.data.size > 0) chunks.push(event.data)
    }
    mediaRecorder.onstop = () => {
      const durationMs = Math.min(MAX_RECORD_MS, Math.max(0, Date.now() - recordStartedAt))
      const recordedMime = mediaRecorder?.mimeType || mimeType || 'audio/webm'
      const blob = new Blob(chunks, { type: recordedMime })
      releaseMedia()
      void uploadRecordedBlob(blob, durationMs, recordedMime)
    }
    recordStartedAt = Date.now()
    mediaRecorder.start(250)
    recording.value = true
    emit('recording-change', true)
    recordingMs.value = 0
    recordTimer = setInterval(() => {
      recordingMs.value = Date.now() - recordStartedAt
    }, 200)
    maxDurationTimer = setTimeout(() => {
      ElMessage.info('已达 120 秒录音上限，自动结束并识别')
      stopRecording()
    }, MAX_RECORD_MS)
  }

  function stopRecording() {
    if (segmentedRecorder) {
      recording.value = false
      emit('recording-change', false)
      segmentedRecorder.stop()
      return
    }
    if (!recording.value || !mediaRecorder) return
    recording.value = false
    emit('recording-change', false)
    if (mediaRecorder.state !== 'inactive') mediaRecorder.stop()
  }

  async function uploadRecordedBlob(blob: Blob, durationMs: number, mimeType: string) {
    if (blob.size === 0 || durationMs < 400) {
      ElMessage.info('录音过短，请重试或改用文字作答')
      return
    }
    const uploadSeq = ++activeUploadSeq
    const textBeforeUpload = draftText.value
    manualEdited.value = false
    uploading.value = true
    try {
      const ext = mimeType.includes('mp4') ? 'mp4' : mimeType.includes('ogg') ? 'ogg' : 'webm'
      const formData = new FormData()
      formData.append('audio', blob, `first-answer.${ext}`)
      formData.append('kind', 'first_answer')
      formData.append('durationMs', String(durationMs))
      formData.append('transcribe', 'true')
      const result = await uploadTrainingAudio(props.sheetId, formData)
      // 避免迟到转写覆盖学员在上传期间手动修改/切换输入后的文字。
      if (uploadSeq !== activeUploadSeq || (manualEdited.value && draftText.value !== textBeforeUpload)) {
        ElMessage.info('语音转写已返回，已保留您手动编辑的文字内容')
        return
      }
      const transcript = result.transcription?.text?.trim() || ''
      if (!transcript) {
        ElMessage.warning('未识别到清晰语音内容，请重新录音或改用文字作答')
        return
      }
      draftText.value = transcript
      lastConfidence.value = result.transcription?.confidence ?? null
      const provider = (result.transcription as { provider?: string } | undefined)?.provider
      if (provider === 'xfyun') asrSourceLabel.value = '识别来源：讯飞语音识别'
      else if (provider === 'browser') asrSourceLabel.value = '识别来源：浏览器语音识别'
      else if (provider === 'mock') asrSourceLabel.value = '识别来源：模拟转写（离线演示，建议改用文字输入）'
      else asrSourceLabel.value = '语音已转写，请核对文字后提交'
      ElMessage.success('语音已转写，请核对并手动确认提交首次回答')
    } catch {
      fallbackToText('语音上传或转写服务暂不可用')
    } finally {
      uploading.value = false
    }
  }

  function handleSubmit() {
    const text = draftText.value.trim()
    if (!text || !enabled.value || props.submitting) return
    emit('submit', {
      text,
      modality: mode.value === 'voice' && micAvailable.value ? 'voice' : 'text',
      asrConfidence: lastConfidence.value
    })
  }

  onBeforeUnmount(() => {
    if (segmentedRecorder) segmentedRecorder.cancel()
    if (recording.value) stopRecording()
    releaseMedia()
  })

  defineExpose({
    clear: () => {
      draftText.value = ''
      lastConfidence.value = null
    }
  })
</script>

<style scoped lang="scss">
  .first-answer-panel {
    min-width: 0;

    :deep(.el-card__body) {
      display: flex;
      flex-direction: column;
      gap: 10px;
    }

    :deep(.el-textarea__inner) {
      box-sizing: border-box;
      max-width: 100%;
      padding-bottom: 22px;
    }
  }

  .answer-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    align-items: center;
    padding-top: 4px;

    .el-button {
      flex: none;
      min-width: 112px;
      margin-left: auto;
      font-weight: 600;
    }
  }

  .voice-area {
    display: flex;
    flex-wrap: wrap;
    gap: 10px;
    align-items: center;
  }

  .voice-hint {
    font-size: 12px;
    color: var(--art-gray-500);
  }
</style>

<template>
  <ElCard shadow="never" class="first-answer-panel">
    <template #header>
      <div class="flex items-center justify-between">
        <span class="text-sm font-semibold">首答（仅可提交一次）</span>
        <ElTag v-if="locked" size="small" type="info">已提交并锁定</ElTag>
        <ElTag v-else-if="!enabled" size="small" type="info">等待解锁</ElTag>
      </div>
    </template>

    <ElAlert
      v-if="locked"
      type="success"
      show-icon
      :closable="false"
      title="首答已提交，本区域已锁定，不可重录或修改。"
    />

    <template v-else>
      <div class="flex flex-wrap items-center justify-between gap-2">
        <ElRadioGroup
          v-model="mode"
          size="small"
          :disabled="!enabled || submitting || !micAvailable"
        >
          <ElRadioButton value="voice">语音作答 (64 kbps)</ElRadioButton>
          <ElRadioButton value="text">文字作答</ElRadioButton>
        </ElRadioGroup>
        <span class="text-xs text-gray-400">最长 120 秒</span>
      </div>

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
          mode === 'voice' && micAvailable ? '语音识别结果（可微调后提交）' : '请输入你的首答'
        "
        maxlength="600"
        show-word-limit
        @focus="emit('input-start')"
      />

      <div class="answer-actions">
        <span class="text-xs text-gray-400">提交后立即锁定，不可重录</span>
        <ElButton
          type="primary"
          :disabled="!enabled || submitting || !draftText.trim()"
          :loading="submitting"
          @click="handleSubmit"
        >
          提交首答
        </ElButton>
      </div>
    </template>
  </ElCard>
</template>

<script setup lang="ts">
  import { computed, onBeforeUnmount, ref } from 'vue'
  import { ElMessage } from 'element-plus'
  import { uploadTrainingAudio, type TrainingSheetState } from '@/api/training'

  const MAX_RECORD_MS = 120_000
  const TARGET_BITRATE = 64_000

  const props = defineProps<{
    sheetId: number
    state: TrainingSheetState
    submitting?: boolean
  }>()

  const emit = defineEmits<{
    (
      e: 'submit',
      payload: { text: string; modality: 'voice' | 'text'; asrConfidence?: number | null }
    ): void
    (e: 'input-start'): void
  }>()

  const enabled = computed(() => props.state === 'AWAIT_FIRST_ANSWER')
  const locked = computed(
    () => !enabled.value && props.state !== 'INIT' && props.state !== 'QUESTION'
  )

  const mode = ref<'voice' | 'text'>('voice')
  const draftText = ref('')
  const lastConfidence = ref<number | null>(null)
  const uploading = ref(false)
  const recording = ref(false)
  const recordingMs = ref(0)
  const micAvailable = ref(
    typeof navigator !== 'undefined' &&
      Boolean(navigator.mediaDevices?.getUserMedia) &&
      typeof MediaRecorder !== 'undefined'
  )
  const micFallbackNotice = ref('')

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
    micFallbackNotice.value = `${reason}，已自动切换为文字作答，不阻断计时。`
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
    recording.value = false
  }

  async function toggleRecording() {
    if (recording.value) {
      stopRecording()
      return
    }
    if (!enabled.value || props.submitting || uploading.value) return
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
    if (!recording.value || !mediaRecorder) return
    recording.value = false
    if (mediaRecorder.state !== 'inactive') mediaRecorder.stop()
  }

  async function uploadRecordedBlob(blob: Blob, durationMs: number, mimeType: string) {
    if (blob.size === 0 || durationMs < 400) {
      ElMessage.info('录音过短，请重试或改用文字作答')
      return
    }
    uploading.value = true
    try {
      const ext = mimeType.includes('mp4') ? 'mp4' : mimeType.includes('ogg') ? 'ogg' : 'webm'
      const formData = new FormData()
      formData.append('audio', blob, `first-answer.${ext}`)
      formData.append('kind', 'first_answer')
      formData.append('durationMs', String(durationMs))
      formData.append('transcribe', 'true')
      const result = await uploadTrainingAudio(props.sheetId, formData)
      const transcript = result.transcription?.text?.trim() || ''
      if (!transcript) {
        ElMessage.warning('未识别到语音内容，请重新录音或切换文字作答')
        return
      }
      draftText.value = transcript
      lastConfidence.value = result.transcription?.confidence ?? null
      ElMessage.success('语音已转写，可微调后提交首答')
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

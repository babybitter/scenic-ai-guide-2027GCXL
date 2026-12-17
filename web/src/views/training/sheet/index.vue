<template>
  <div v-loading="loading" class="training-sheet-page">
    <!-- 顶栏：题序、题库版本、状态标签、首答倒计时与总用时 -->
    <header class="sheet-topbar">
      <div class="flex flex-wrap items-center gap-2">
        <ElButton size="small" plain @click="handleBackToLobby">← 返回实训大厅</ElButton>
        <strong class="text-sm">
          {{ view?.cardTitle || `第 ${view?.slot || 1} 题` }}
          <span class="text-xs text-gray-400">（{{ view?.cardCode || `#${sheetId}` }}）</span>
        </strong>
        <ElTag v-if="view?.bankVersion" size="small" type="info">
          题库 v{{ view.bankVersion }}
        </ElTag>
        <SheetStateBadge v-if="view" :state="view.state" />
        <ElTag size="small" :type="sseStatus === 'open' ? 'success' : 'warning'" effect="plain">
          {{ sseStatus === 'open' ? '实时同步正常' : '正在重连…' }}
        </ElTag>
        <ElTag size="small" type="info" effect="plain">
          {{
            avatarDeliveryMode === 'cloud-audio' || avatarDeliveryMode === 'cloud-tts'
              ? '教学方式：情景对话 · 按题卡评分'
              : avatarDeliveryMode === 'local-audio'
                ? '教学方式：情景对话 · 本地形象播报'
                : '教学方式：按题卡提问 · 按规则评分'
          }}
        </ElTag>
      </div>

      <div class="flex items-center gap-3">
        <SheetTimer
          v-if="view"
          :state="view.state"
          :first-answer-limit-ms="view.firstAnswerLimitMs"
          :total-limit-ms="view.totalLimitMs"
          :question-end-at="view.questionEndAt"
          :t-first-ms="view.tFirstMs"
          :server-now-ms="serverNowMs"
          :speaking-question="avatarSpeaking"
          :recording="recordingFirstAnswer"
        />
        <ElButton
          v-if="view?.state === 'SUBMITTED'"
          type="success"
          size="small"
          @click="router.push(`/training/results/${sheetId}`)"
        >
          查看结果
        </ElButton>
      </div>
    </header>

    <ElAlert
      v-if="controlNotice"
      :type="view?.state === 'ABORTED' ? 'error' : 'warning'"
      show-icon
      closable
      :title="controlNotice"
      class="mb-2"
      @close="controlNotice = ''"
    />

    <ElAlert
      v-if="view?.timeLimitReason"
      type="info"
      show-icon
      :closable="false"
      :title="`本题特殊时限说明：${view.timeLimitReason}`"
      class="mb-2"
    />

    <div v-if="view" class="flow-steps-bar">
      <div
        v-for="(step, idx) in flowSteps"
        :key="step.key"
        class="flow-step"
        :class="{ 'is-active': step.active, 'is-done': step.done }"
      >
        <span class="step-dot">{{ step.done ? '✓' : idx + 1 }}</span>
        <span class="step-name">{{ step.label }}</span>
      </div>
    </div>

    <!-- 未开始引导态（INIT） -->
    <div v-if="view?.state === 'INIT'" class="init-gate">
      <ElCard shadow="never" class="init-card">
        <h2 class="text-lg font-semibold mb-2">{{
          view.cardTitle || '准备开始模拟游客咨询接待'
        }}</h2>
        <p class="text-sm text-gray-500 mb-4">
          您将扮演景区游客咨询员。点击「开始接待」后，数字人将扮演游客提出问题；提问结束后立即开始首次回答倒计时（{{
            Math.round((view.firstAnswerLimitMs || DEFAULT_FIRST_ANSWER_LIMIT_MS) / 1000)
          }}
          秒），本题总时限 {{ Math.round((view.totalLimitMs || 240000) / 1000) }} 秒。
        </p>
        <ElRadioGroup v-model="initialEngine" class="mr-4" aria-label="提问数字人">
          <ElRadioButton value="live2d">本地卡通</ElRadioButton>
          <ElRadioButton value="xfyun">云端数字人</ElRadioButton>
        </ElRadioGroup>
        <ElButton type="primary" size="large" :loading="acting" @click="handleStartSheet">
          开始接待
        </ElButton>
      </ElCard>
    </div>

    <!-- 主体 2.4.4 双栏布局（左 42% 数字人+字幕+澄清；右 58% 首答+对话+查证+处置） -->
    <div v-else-if="view" class="sheet-grid">
      <section class="left-column">
        <div class="stage-wrapper">
          <AvatarStage
            ref="stageRef"
            :initial-engine="initialEngine"
            :sheet-id="sheetId"
            @error="avatarError = $event"
            @delivery-change="avatarDeliveryMode = $event"
          />
        </div>

        <ElCard shadow="never" class="clarify-card">
          <template #header>
            <div class="flex items-center justify-between">
              <span class="text-xs font-semibold">向游客进一步了解情况</span>
              <span v-if="replySource" class="text-xs">{{ replySource }}</span>
              <ElTag size="small" :type="canClarify ? 'success' : 'info'">
                {{ canClarify ? '可提问' : '当前阶段锁定' }}
              </ElTag>
            </div>
          </template>
          <div class="flex gap-2">
            <ElInput
              v-model="clarifyInput"
              maxlength="500"
              size="small"
              :disabled="!canClarify || acting"
              placeholder="输入想向游客核实的问题（如：几位老人、是否预约、出行时间）"
              @keyup.enter="handleClarify"
            />
            <ElButton
              type="primary"
              size="small"
              :disabled="!canClarify || acting || !clarifyInput.trim()"
              :loading="acting"
              @click="handleClarify"
            >
              提问
            </ElButton>
          </div>
        </ElCard>
      </section>

      <section class="right-column">
        <FirstAnswerPanel
          ref="firstAnswerRef"
          :sheet-id="sheetId"
          :state="view.state"
          :submitting="acting"
          :remaining-seconds="firstAnswerRemainingSec"
          @input-start="handleTextInputStart"
          @recording-change="recordingFirstAnswer = $event"
          @submit="handleFirstAnswer"
        />

        <ElCard shadow="never">
          <template #header>
            <span class="text-sm font-semibold">对话记录（{{ normalizedTurns.length }} 条）</span>
          </template>
          <div v-if="normalizedTurns.length === 0" class="text-xs text-gray-400 py-2">
            等待游客播报与学员作答…
          </div>
          <div v-else class="turn-list">
            <div
              v-for="turn in normalizedTurns"
              :key="turn.id"
              class="turn-item"
              :class="turn.role === 'trainee' ? 'is-trainee' : 'is-dh'"
            >
              <div class="turn-meta">
                <strong>{{ turn.role === 'trainee' ? '学员' : '游客数字人' }}</strong>
                <ElTag size="small" type="info">{{ turnKindLabel(turn.kind) }}</ElTag>
                <span v-if="turn.tMs != null" class="text-xs text-gray-400">
                  {{ (turn.tMs / 1000).toFixed(1) }}s
                </span>
              </div>
              <p class="turn-text">{{ turn.text }}</p>
            </div>
          </div>
        </ElCard>

        <VerifyPanel
          :sheet-id="sheetId"
          :state="view.state"
          :retrieval-count="localRetrievalCount"
          :open-materials="view.script?.openMaterials"
          @material-open="handleMaterialOpen"
          @evidence-select="handleEvidenceSelect"
          @searched="localRetrievalCount = $event"
        />

        <DisposePanel
          :state="view.state"
          :pending-registered="view.pendingRegistered"
          :transferred="view.transferred"
          :submitting="acting"
          @register-pending="handleRegisterPending"
          @transfer="handleTransfer"
          @confirm-draft="handleConfirmDraft"
          @revise-draft="handleReviseDraft"
          @submit-final="handleFinalReply"
          @revise-final="handleReviseFinal"
          @submit-sheet="handleSubmitSheet"
        />
      </section>
    </div>
  </div>
</template>

<script setup lang="ts">
  import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
  import { useRoute, useRouter } from 'vue-router'
  import { ElMessage, ElMessageBox } from 'element-plus'
  import {
    fetchTrainingServerTime,
    fetchTrainingSheetView,
    markTrainingFollowupEnd,
    markTrainingQuestionEnd,
    openTrainingSheet,
    registerTrainingPending,
    reviseTrainingDraft,
    reviseTrainingFinalReply,
    submitTrainingClarify,
    submitTrainingDraftConfirm,
    submitTrainingFinalReply,
    submitTrainingFirstAnswer,
    submitTrainingSheet,
    submitTrainingTransfer,
    type TrainingSheetView
  } from '@/api/training'
  import {
    createSseClient,
    getTrainingBearerToken,
    type SseClientHandle
  } from '@/utils/training/sseClient'
  import { createClockSync, type ClockSyncHandle } from '@/utils/training/clockSync'
  import {
    createBrowserCollectorTransport,
    createCollector,
    type CollectorHandle,
    type TextInputSession
  } from '@/utils/training/collector'
  import { useUserStore } from '@/store/modules/user'
  import AvatarStage, { type AvatarDeliveryMode } from '@/components/training/AvatarStage.vue'
  import SheetTimer from '@/components/training/SheetTimer.vue'
  import SheetStateBadge from '@/components/training/SheetStateBadge.vue'
  import FirstAnswerPanel from '@/components/training/FirstAnswerPanel.vue'
  import VerifyPanel from '@/components/training/VerifyPanel.vue'
  import DisposePanel from '@/components/training/DisposePanel.vue'
  import { DEFAULT_FIRST_ANSWER_LIMIT_MS } from '@/utils/training/timeLimits'

  const route = useRoute()
  const router = useRouter()
  const userStore = useUserStore()
  const sheetId = computed(() => Number(route.params.sheetId || 0))

  const loading = ref(false)
  const acting = ref(false)
  const view = ref<TrainingSheetView | null>(null)
  const stageRef = ref<InstanceType<typeof AvatarStage> | null>(null)
  const firstAnswerRef = ref<InstanceType<typeof FirstAnswerPanel> | null>(null)
  const initialEngine = ref<'live2d' | 'xfyun'>('live2d')
  const avatarError = ref('')
  const avatarSpeaking = ref(false)
  const avatarDeliveryMode = ref<AvatarDeliveryMode>('idle')
  const recordingFirstAnswer = ref(false)
  const controlNotice = ref('')
  const replySource = ref('')
  const clarifyInput = ref('')
  const localRetrievalCount = ref(0)
  const sseStatus = ref<'connecting' | 'open' | 'reconnecting' | 'closed'>('connecting')

  // 服务端 5 次采样中位数时钟同步与行为采集 SDK（T-312）
  const serverOffsetMs = ref(0)
  const serverNowMs = ref(Date.now())
  let clockSync: ClockSyncHandle | null = null
  let collector: CollectorHandle | null = null
  let activeTextSession: TextInputSession | null = null
  let lastActivityMs = Date.now()
  let idleReported = false
  let clockTimer: ReturnType<typeof setInterval> | null = null
  let sseHandle: SseClientHandle | null = null

  const firstAnswerRemainingSec = computed(() => {
    if (!view.value || view.value.state !== 'AWAIT_FIRST_ANSWER' || !view.value.questionEndAt) {
      return null
    }
    const limitMs = view.value.firstAnswerLimitMs ?? DEFAULT_FIRST_ANSWER_LIMIT_MS
    const remainingMs = Math.max(
      0,
      limitMs - Math.max(0, serverNowMs.value - view.value.questionEndAt)
    )
    return Math.ceil(remainingMs / 1000)
  })

  const flowSteps = computed(() => {
    const state = view.value?.state || 'INIT'
    const order = [
      'INIT',
      'QUESTION',
      'AWAIT_FIRST_ANSWER',
      'FOLLOWUP',
      'VERIFY',
      'DRAFT_CONFIRMED',
      'FINAL_REPLIED',
      'SUBMITTED'
    ]
    const idx = order.indexOf(state)
    const hasFollowup =
      Boolean(view.value?.script?.followup?.text) &&
      (state === 'FOLLOWUP' || idx > order.indexOf('FOLLOWUP'))
    const steps = [
      { key: 'INIT', label: '进入实训', active: state === 'INIT', done: idx > 0 },
      { key: 'QUESTION', label: '听取游客问题', active: state === 'QUESTION', done: idx > 1 },
      {
        key: 'AWAIT_FIRST_ANSWER',
        label: '首次回答',
        active: state === 'AWAIT_FIRST_ANSWER',
        done: idx > 2
      },
      ...(hasFollowup
        ? [{ key: 'FOLLOWUP', label: '游客追问', active: state === 'FOLLOWUP', done: idx > 3 }]
        : []),
      {
        key: 'VERIFY',
        label: '查阅资料与核实',
        active: state === 'VERIFY' || state === 'DRAFT_CONFIRMED',
        done: idx > 5
      },
      {
        key: 'FINAL_REPLIED',
        label: '最终答复与交卷',
        active: state === 'FINAL_REPLIED',
        done: state === 'SUBMITTED'
      },
      {
        key: 'SUBMITTED',
        label: '查看成绩',
        active: state === 'SUBMITTED',
        done: state === 'SUBMITTED'
      }
    ]
    return steps
  })

  const canClarify = computed(() =>
    ['AWAIT_FIRST_ANSWER', 'FOLLOWUP', 'VERIFY'].includes(view.value?.state || '')
  )

  const normalizedTurns = computed(() =>
    (view.value?.turns || []).map((t) => ({
      id: t.id,
      seqNo: t.seqNo ?? t.seq_no ?? 0,
      role: t.role,
      kind: t.kind,
      text: t.text,
      tMs: t.tMs ?? t.t_ms ?? null
    }))
  )

  function turnKindLabel(kind: string): string {
    const map: Record<string, string> = {
      question: '提问',
      first_answer: '首答',
      followup: '追问',
      clarify_ask: '澄清提问',
      persona_answer: '游客回答',
      draft_confirm: '确认稿',
      final_reply: '最终答复'
    }
    return map[kind] || kind
  }

  async function syncClockOnce() {
    if (!clockSync) {
      clockSync = createClockSync({
        fetchServerTime: fetchTrainingServerTime
      })
    }
    const state = await clockSync.sync()
    serverOffsetMs.value = state.offsetMs
    serverNowMs.value = clockSync.getServerNowMs()
  }

  function markActivity() {
    lastActivityMs = Date.now()
    idleReported = false
  }

  function handleTextInputStart() {
    markActivity()
    if (!activeTextSession && collector) {
      activeTextSession = collector.trackTextInputStart('FIRST_ANSWER')
    }
  }

  function handleMaterialOpen(materialCode: string) {
    markActivity()
    collector?.emit({
      type: 'MAT_OPEN',
      actor: 'trainee',
      modality: 'none',
      target: materialCode,
      payload: { materialCode }
    })
  }

  function handleEvidenceSelect(chunk: { chunkId: string; materialCode: string; title?: string }) {
    markActivity()
    collector?.emit({
      type: 'EVID_SELECT',
      actor: 'trainee',
      modality: 'none',
      target: chunk.chunkId,
      payload: { chunkId: chunk.chunkId, materialCode: chunk.materialCode, title: chunk.title }
    })
  }

  const onVisibilityAttention = () => {
    if (!collector || !view.value || ['SUBMITTED', 'ABORTED'].includes(view.value.state)) return
    if (document.visibilityState === 'hidden') {
      collector.emit({ type: 'TAB_BLUR', actor: 'trainee', modality: 'none', target: 'window' })
      void collector.flush()
    } else {
      markActivity()
      collector.emit({ type: 'TAB_FOCUS', actor: 'trainee', modality: 'none', target: 'window' })
    }
  }

  async function refreshView(silent = false) {
    if (!sheetId.value) return
    if (!silent) loading.value = true
    try {
      view.value = await fetchTrainingSheetView(sheetId.value)
      localRetrievalCount.value = Math.max(
        localRetrievalCount.value,
        Number(view.value.retrievalCount || 0)
      )
      // T-315 I（P1）：刷新视图时用响应携带的服务端时刻做漂移检查（>2s 自动重同步）。
      const serverRef = (view.value as unknown as { serverNowMs?: number } | null)?.serverNowMs
      if (clockSync && serverRef != null) {
        await clockSync.checkDriftAndResync(Number(serverRef))
        serverNowMs.value = clockSync.getServerNowMs()
      }
    } finally {
      if (!silent) loading.value = false
    }
  }

  async function handleStartSheet() {
    if (!view.value || view.value.state !== 'INIT') return
    stageRef.value?.unlockAudio()
    acting.value = true
    try {
      const res = await openTrainingSheet(sheetId.value, { clockOffsetMs: serverOffsetMs.value })
      view.value.state = res.state
      await playAskNode()
    } finally {
      acting.value = false
    }
  }

  // T-315 H 补充修复（P0-8）：question-end 必须在真实播报结束后触发。
  // 修复点：① await nextTick 确保 AvatarStage 已挂载（v-else-if 分支首次渲染时
  // stageRef 尚为 null，旧代码跳过播报直接记时，导致 ~98ms 即触发 question-end）；
  // ② speakNode 返回值代表真实播报已结束（AvatarStage 内部按播报实际完成 resolve）；
  // ③ 播报跳过（stage 不可用/问句为空）时仍按文本长度兜底等待，绝不立即记时。
  async function waitForStageMounted(): Promise<boolean> {
    await nextTick()
    for (let attempt = 0; attempt < 40; attempt += 1) {
      if (stageRef.value) return true
      await new Promise((resolve) => setTimeout(resolve, 50))
      await nextTick()
    }
    return false
  }

  async function handleBackToLobby() {
    if (view.value && !['INIT', 'SUBMITTED', 'ABORTED'].includes(view.value.state)) {
      try {
        await ElMessageBox.confirm(
          '当前答卷尚未交卷。离开页面后，服务端计时仍会继续，您可随时从实训大厅返回继续作答。确认返回吗？',
          '离开作答页面',
          { confirmButtonText: '返回实训大厅', cancelButtonText: '继续作答', type: 'warning' }
        )
      } catch {
        return
      }
    }
    router.push('/training/lobby')
  }

  async function playAskNode() {
    const stageReady = await waitForStageMounted()
    const ask = view.value?.script?.ask
    let spoke = false
    let interrupted = false
    if (ask?.text?.trim() && stageRef.value && stageReady) {
      stageRef.value.unlockAudio()
      avatarSpeaking.value = true
      try {
        const outcome = await stageRef.value.speakNode(ask)
        interrupted = Boolean(outcome?.interrupted)
        spoke = Boolean(outcome?.completed)
      } finally {
        avatarSpeaking.value = false
      }
    }
    if (interrupted) return
    if (!spoke) {
      // 播报被跳过（stage 不可用/问句为空）：按问句长度兜底等待，绝不立即记时。
      const estimateMs = Math.max(1800, Math.min(12000, String(ask?.text || '').length * 220))
      await new Promise((resolve) => setTimeout(resolve, estimateMs))
    }
    if (view.value?.state === 'QUESTION') {
      try {
        const endRes = await markTrainingQuestionEnd(sheetId.value)
        view.value.state = endRes.state
        view.value.questionEndAt = endRes.questionEndAt
      } catch (err: any) {
        // 完成回执丢失或多标签竞态时，先读服务端权威详情对齐状态，绝不重置起点。
        if (err?.response?.status === 409) {
          await refreshView(true)
        } else {
          ElMessage.error(err?.message || '确认提问结束失败，请刷新页面重试')
        }
      }
    }
  }

  async function playFollowupNode(
    fuNode?: { nodeId?: string; text: string; emotion?: string | null } | null
  ) {
    await waitForStageMounted()
    if (fuNode?.text?.trim() && stageRef.value) {
      stageRef.value.unlockAudio()
      avatarSpeaking.value = true
      try {
        await stageRef.value.speakNode({
          nodeId: fuNode.nodeId || 'followup',
          text: fuNode.text,
          emotion: fuNode.emotion
        })
      } finally {
        avatarSpeaking.value = false
      }
    }
  }

  async function handleFirstAnswer(payload: {
    text: string
    modality: 'voice' | 'text'
    asrConfidence?: number | null
  }) {
    if (!view.value || view.value.state !== 'AWAIT_FIRST_ANSWER') return
    markActivity()
    if (activeTextSession) {
      activeTextSession.noteLength(payload.text.length)
      activeTextSession.finishAndEmit('FIRST_ANSWER', payload.modality)
      activeTextSession = null
    }
    acting.value = true
    try {
      const res = await submitTrainingFirstAnswer(sheetId.value, {
        ...payload,
        clientTMs: view.value.questionEndAt
          ? Math.max(0, serverNowMs.value - view.value.questionEndAt)
          : null
      })
      firstAnswerRef.value?.clear()
      view.value.state = res.state
      view.value.overTime = res.overTime
      view.value.tFirstMs = res.tFirstMs
      if (res.overTime) {
        ElMessage.warning('首答已超时提交，本场次将记录首答超时')
      } else {
        if (res.overTime) {
          ElMessage.warning('首次回答已超过规定时间，系统会如实记录本次用时，请尽快提交')
        } else {
          ElMessage.success('首次回答已提交并锁定')
        }
      }
      if (res.state === 'FOLLOWUP') {
        const fuNode = res.followUp || view.value.script?.followup
        await playFollowupNode(fuNode)
        const fuEnd = await markTrainingFollowupEnd(sheetId.value)
        view.value.state = fuEnd.state
      }
      await refreshView(true)
    } finally {
      acting.value = false
    }
  }

  async function handleClarify() {
    const question = clarifyInput.value.trim()
    if (!question || !canClarify.value || acting.value) return
    stageRef.value?.unlockAudio()
    acting.value = true
    try {
      const res = await submitTrainingClarify(sheetId.value, {
        question,
        clientTMs: view.value?.questionEndAt
          ? Math.max(0, serverNowMs.value - view.value.questionEndAt)
          : null
      })
      replySource.value =
        res.source === 'deepseek'
          ? 'DeepSeek · 题卡对话'
          : res.source === 'fallback'
            ? '模型暂不可用 · 题卡回复'
            : '题卡回复'
      clarifyInput.value = ''
      await refreshView(true)
      if (res.answer && stageRef.value) {
        await stageRef.value.speakNode({
          nodeId: res.personaNodeId || 'persona',
          text: res.answer
        })
      }
      if (res.overLimit) {
        ElMessage.warning('已达本卷澄清提问次数上限')
      }
    } finally {
      acting.value = false
    }
  }

  async function handleRegisterPending(payload: {
    item: string
    reasonCode: string
    slaHours: number
  }) {
    acting.value = true
    try {
      await registerTrainingPending(sheetId.value, {
        ...payload,
        clientTMs: view.value?.questionEndAt
          ? Math.max(0, serverNowMs.value - view.value.questionEndAt)
          : null
      })
      ElMessage.success('待核事项已登记')
      await refreshView(true)
    } finally {
      acting.value = false
    }
  }

  async function handleTransfer(payload: { target: string }) {
    acting.value = true
    try {
      // T-315 C：critical 由服务端按冻结题卡转交要求判定，客户端只传目标对象。
      await submitTrainingTransfer(sheetId.value, {
        target: payload.target,
        clientTMs: view.value?.questionEndAt
          ? Math.max(0, serverNowMs.value - view.value.questionEndAt)
          : null
      })
      ElMessage.success('已提交内部转交')
      await refreshView(true)
    } finally {
      acting.value = false
    }
  }

  async function handleConfirmDraft(text: string) {
    acting.value = true
    try {
      const res = await submitTrainingDraftConfirm(sheetId.value, {
        text,
        clientTMs: view.value?.questionEndAt
          ? Math.max(0, serverNowMs.value - view.value.questionEndAt)
          : null
      })
      if (view.value) view.value.state = res.state
      ElMessage.success('确认稿已提交，请填写最终答复')
      await refreshView(true)
    } finally {
      acting.value = false
    }
  }

  async function handleReviseDraft() {
    acting.value = true
    try {
      const res = await reviseTrainingDraft(sheetId.value)
      if (view.value) view.value.state = res.state
      await refreshView(true)
    } finally {
      acting.value = false
    }
  }

  async function handleFinalReply(payload: { text: string; modality: 'voice' | 'text' }) {
    acting.value = true
    try {
      const res = await submitTrainingFinalReply(sheetId.value, {
        ...payload,
        clientTMs: view.value?.questionEndAt
          ? Math.max(0, serverNowMs.value - view.value.questionEndAt)
          : null
      })
      if (view.value) view.value.state = res.state
      ElMessage.success('最终答复已提交，请二次确认交卷')
      await refreshView(true)
    } finally {
      acting.value = false
    }
  }

  async function handleReviseFinal() {
    acting.value = true
    try {
      const res = await reviseTrainingFinalReply(sheetId.value)
      if (view.value) view.value.state = res.state
      await refreshView(true)
    } finally {
      acting.value = false
    }
  }

  async function handleSubmitSheet() {
    acting.value = true
    try {
      const res = await submitTrainingSheet(sheetId.value, {
        clientTMs: view.value?.questionEndAt
          ? Math.max(0, serverNowMs.value - view.value.questionEndAt)
          : null
      })
      if (view.value) view.value.state = res.state
      ElMessage.success('答卷已封存交卷')
      await refreshView(true)
      router.push(`/training/results/${sheetId.value}`)
    } finally {
      acting.value = false
    }
  }

  function connectStream() {
    sseHandle?.close()
    const token = getTrainingBearerToken(() => userStore.accessToken)
    sseHandle = createSseClient({
      url: `/api/training/sheets/${sheetId.value}/stream`,
      getToken: () => token,
      onStatusChange: (status) => {
        sseStatus.value = status
      },
      onFrame: (frame) => {
        if (frame.event === 'state' && frame.data && typeof frame.data === 'object') {
          const data = frame.data as {
            state?: TrainingSheetView['state']
            firstAnswerLimitMs?: number
            totalLimitMs?: number
            questionEndAt?: number | null
          }
          if (view.value && data.state) {
            view.value.state = data.state
            if (data.firstAnswerLimitMs != null)
              view.value.firstAnswerLimitMs = data.firstAnswerLimitMs
            if (data.totalLimitMs != null) view.value.totalLimitMs = data.totalLimitMs
            if (data.questionEndAt !== undefined) view.value.questionEndAt = data.questionEndAt
          }
        } else if (frame.event === 'control' && frame.data && typeof frame.data === 'object') {
          const ctrl = (frame.data as { control?: string }).control
          if (ctrl === 'pause') controlNotice.value = '教员已对本答卷发送暂停提示，请留意监考说明。'
          else if (ctrl === 'resume') controlNotice.value = '教员已恢复本场次正常演练。'
          else if (ctrl === 'extend') {
            controlNotice.value = '教员已延长本答卷作答时限。'
            void refreshView(true)
          } else if (ctrl === 'abort') {
            controlNotice.value = '教员已中止本答卷。'
            if (view.value) view.value.state = 'ABORTED'
          }
        }
      },
      onResync: () => {
        void collector?.reconcile(collector.getLastServerSeq())
        void refreshView(true)
      }
    })
  }

  function initCollector() {
    collector?.destroy()
    const token = getTrainingBearerToken(() => userStore.accessToken)
    collector = createCollector({
      sheetId: sheetId.value,
      eventsUrl: `/api/training/sheets/${sheetId.value}/events`,
      getAuthToken: () => token,
      getClockOffsetMs: () => clockSync?.getOffsetMs() ?? serverOffsetMs.value,
      getQuestionEndAt: () => view.value?.questionEndAt ?? null,
      transport: createBrowserCollectorTransport(() => token)
    })
  }

  onMounted(async () => {
    await syncClockOnce()
    initCollector()
    markActivity()
    document.addEventListener('visibilitychange', onVisibilityAttention)
    clockTimer = setInterval(() => {
      serverNowMs.value = clockSync ? clockSync.getServerNowMs() : Date.now() + serverOffsetMs.value
      if (
        collector &&
        view.value &&
        !['INIT', 'SUBMITTED', 'ABORTED'].includes(view.value.state) &&
        !idleReported &&
        Date.now() - lastActivityMs >= 15_000
      ) {
        idleReported = true
        collector.emit({ type: 'IDLE_15S', actor: 'trainee', modality: 'none', target: 'sheet' })
      }
    }, 500)
    await refreshView()
    connectStream()
    // 刷新恢复：QUESTION 恢复未完成提问，FOLLOWUP 仅恢复追问，绝不重置首答计时起点。
    if (view.value?.state === 'QUESTION') {
      void playAskNode()
    } else if (view.value?.state === 'FOLLOWUP') {
      const fuNode = view.value?.script?.followup
      void (async () => {
        await playFollowupNode(fuNode)
        if (view.value?.state === 'FOLLOWUP') {
          try {
            const fuEnd = await markTrainingFollowupEnd(sheetId.value)
            view.value.state = fuEnd.state
          } catch {
            await refreshView(true)
          }
        }
      })()
    }
  })

  onBeforeUnmount(() => {
    document.removeEventListener('visibilitychange', onVisibilityAttention)
    if (clockTimer) {
      clearInterval(clockTimer)
      clockTimer = null
    }
    void collector?.flush()
    collector?.destroy()
    collector = null
    sseHandle?.close()
    sseHandle = null
  })
</script>

<style scoped lang="scss">
  .training-sheet-page {
    display: flex;
    flex-direction: column;
    // 外层 training-main 已扣除导航栏，避免重复占用整个视口。
    box-sizing: border-box;
    height: 100%;
    padding: 12px 16px;
    overflow: hidden;
    background: var(--art-gray-200);
  }

  .sheet-topbar {
    display: flex;
    flex: none;
    flex-wrap: wrap;
    gap: 10px;
    align-items: center;
    justify-content: space-between;
    padding: 10px 14px;
    margin-bottom: 10px;
    background: var(--art-main-bg-color);
    border-radius: 10px;
  }

  .flow-steps-bar {
    display: flex;
    flex: none;
    flex-wrap: wrap;
    gap: 8px;
    align-items: center;
    padding: 6px 12px;
    margin-bottom: 8px;
    background: var(--art-main-bg-color);
    border-radius: 8px;
  }

  .flow-step {
    display: inline-flex;
    gap: 6px;
    align-items: center;
    padding: 3px 8px;
    font-size: 12px;
    color: var(--art-gray-500);
    border-radius: 999px;

    &.is-active {
      font-weight: 600;
      color: var(--el-color-primary);
      background: var(--el-color-primary-light-9);
    }

    &.is-done {
      color: var(--el-color-success);
    }
  }

  .step-dot {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 18px;
    height: 18px;
    font-size: 11px;
    border: 1px solid currentcolor;
    border-radius: 50%;
  }

  .init-gate {
    display: flex;
    flex: 1;
    align-items: center;
    justify-content: center;
  }

  .init-card {
    max-width: 480px;
    text-align: center;
  }

  .sheet-grid {
    display: grid;
    flex: 1;
    grid-template-columns: 42% minmax(0, 1fr);
    grid-template-rows: minmax(0, 1fr);
    gap: 12px;
    min-height: 0;
  }

  .left-column {
    display: flex;
    flex-direction: column;
    gap: 10px;
    min-width: 0;
    min-height: 0;
    overflow-y: auto;
  }

  .stage-wrapper {
    display: flex;
    flex: 1 0 auto;
    flex-direction: column;

    :deep(.avatar-stage) {
      flex: 1 0 auto;
      height: auto;
    }

    :deep(.avatar-canvas) {
      min-height: min(320px, 36dvh);
    }
  }

  .clarify-card {
    flex: none;
  }

  .right-column {
    display: flex;
    flex-direction: column;
    gap: 10px;
    min-width: 0;
    min-height: 0;
    padding-right: 4px;
    overflow-y: auto;

    // 卡片按内容确定高度，超出的部分由整列滚动。
    > .el-card {
      flex: none;
      min-width: 0;
    }
  }

  .turn-list {
    display: flex;
    flex-direction: column;
    gap: 8px;
    max-height: 190px;
    overflow-y: auto;
  }

  .turn-item {
    padding: 8px 10px;
    border-radius: 8px;

    &.is-dh {
      background: var(--art-gray-100);
    }

    &.is-trainee {
      background: rgb(16 185 129 / 10%);
    }
  }

  .turn-meta {
    display: flex;
    gap: 8px;
    align-items: center;
    margin-bottom: 4px;
    font-size: 12px;
  }

  .turn-text {
    margin: 0;
    font-size: 13px;
    line-height: 1.5;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }

  @media (width <= 960px) {
    .training-sheet-page {
      height: auto;
      min-height: 100%;
      padding: 10px;
      overflow: visible;
    }

    .sheet-grid {
      flex: none;
      grid-template-columns: minmax(0, 1fr);
      grid-template-rows: auto;
    }

    .left-column,
    .right-column,
    .turn-list,
    .right-column :deep(.result-list) {
      max-height: none;
      overflow: visible;
    }

    .right-column {
      padding-right: 0;
    }
  }
</style>

<template>
  <div v-loading="loading" class="training-sheet-page">
    <!-- 顶栏：题序、题库版本、状态标签、首答倒计时与总用时 -->
    <header class="sheet-topbar">
      <div class="flex flex-wrap items-center gap-2">
        <ElButton size="small" plain @click="router.push('/training/lobby')">← 返回大厅</ElButton>
        <strong class="text-sm">
          答卷 #{{ sheetId }} · 第 {{ view?.slot || 1 }} 题（{{ view?.cardCode || '-' }}）
        </strong>
        <ElTag v-if="view?.bankVersion" size="small" type="info">
          题库 v{{ view.bankVersion }}
        </ElTag>
        <SheetStateBadge v-if="view" :state="view.state" />
        <ElTag size="small" :type="sseStatus === 'open' ? 'success' : 'warning'" effect="plain">
          {{ sseStatus === 'open' ? '实时连接正常' : '同步中…' }}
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

    <!-- 未开始引导态（INIT） -->
    <div v-if="view?.state === 'INIT'" class="init-gate">
      <ElCard shadow="never" class="init-card">
        <h2 class="text-lg font-semibold mb-2">准备开始情景演练</h2>
        <p class="text-sm text-gray-500 mb-4">
          点击「开始接待」后，系统将打开本答卷并由数字人游客播报咨询问题。问句播报结束后即刻开始首答倒计时（{{
            Math.round((view.firstAnswerLimitMs || 15000) / 1000)
          }}
          秒）。
        </p>
        <ElButton type="primary" size="large" :loading="acting" @click="handleStartSheet">
          开始接待
        </ElButton>
      </ElCard>
    </div>

    <!-- 主体 2.4.4 双栏布局（左 42% 数字人+字幕+澄清；右 58% 首答+对话+查证+处置） -->
    <div v-else-if="view" class="sheet-grid">
      <section class="left-column">
        <div class="stage-wrapper">
          <AvatarStage ref="stageRef" :sheet-id="sheetId" @error="avatarError = $event" />
        </div>

        <ElCard shadow="never" class="clarify-card">
          <template #header>
            <div class="flex items-center justify-between">
              <span class="text-xs font-semibold">向游客澄清提问（白名单脚本问答）</span>
              <ElTag size="small" :type="canClarify ? 'success' : 'info'">
                {{ canClarify ? '可提问' : '当前阶段锁定' }}
              </ElTag>
            </div>
          </template>
          <div class="flex gap-2">
            <ElInput
              v-model="clarifyInput"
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
          @input-start="handleTextInputStart"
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
          :retrieval-count="view.retrievalCount"
          :open-materials="view.script?.openMaterials"
          @material-open="handleMaterialOpen"
          @evidence-select="handleEvidenceSelect"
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
  import { ElMessage } from 'element-plus'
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
  import AvatarStage from '@/components/training/AvatarStage.vue'
  import SheetTimer from '@/components/training/SheetTimer.vue'
  import SheetStateBadge from '@/components/training/SheetStateBadge.vue'
  import FirstAnswerPanel from '@/components/training/FirstAnswerPanel.vue'
  import VerifyPanel from '@/components/training/VerifyPanel.vue'
  import DisposePanel from '@/components/training/DisposePanel.vue'

  const route = useRoute()
  const router = useRouter()
  const userStore = useUserStore()
  const sheetId = computed(() => Number(route.params.sheetId || 0))

  const loading = ref(false)
  const acting = ref(false)
  const view = ref<TrainingSheetView | null>(null)
  const stageRef = ref<InstanceType<typeof AvatarStage> | null>(null)
  const firstAnswerRef = ref<InstanceType<typeof FirstAnswerPanel> | null>(null)
  const avatarError = ref('')
  const controlNotice = ref('')
  const clarifyInput = ref('')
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

  async function playAskNode() {
    const stageReady = await waitForStageMounted()
    const ask = view.value?.script?.ask
    let spoke = false
    if (ask?.text?.trim() && stageRef.value) {
      stageRef.value.unlockAudio()
      await stageRef.value.speakNode(ask)
      spoke = true
    }
    if (!spoke) {
      // 播报被跳过（stage 不可用/问句为空）：按问句长度兜底等待，绝不立即记时。
      const estimateMs = Math.max(1200, Math.min(15000, String(ask?.text || '').length * 260))
      await new Promise((resolve) => setTimeout(resolve, estimateMs))
    }
    if (view.value?.state === 'QUESTION') {
      const endRes = await markTrainingQuestionEnd(sheetId.value)
      view.value.state = endRes.state
      view.value.questionEndAt = endRes.questionEndAt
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
        ElMessage.success('首答已提交并锁定')
      }
      if (res.state === 'FOLLOWUP') {
        const fuNode = res.followUp || view.value.script?.followup
        if (fuNode && stageRef.value) {
          await stageRef.value.speakNode({
            nodeId: fuNode.nodeId || 'followup',
            text: fuNode.text,
            emotion: fuNode.emotion
          })
        }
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
    // 刷新恢复：若答卷处于 QUESTION 状态，自动续播游客问句并记时
    if (view.value?.state === 'QUESTION') {
      void playAskNode()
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

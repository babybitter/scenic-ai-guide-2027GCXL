<template>
  <div class="session-monitor">
    <div class="monitor-header">
      <div class="flex flex-wrap items-center gap-3">
        <h2 class="text-lg font-semibold">{{ session?.title || `场次 #${sessionId}` }}</h2>
        <ElTag v-if="session" size="small" type="info">{{ modeLabel(session.mode) }}</ElTag>
        <ElTag v-if="session?.bankVersion" size="small" effect="plain"
          >v{{ session.bankVersion }}</ElTag
        >
        <ElTag :type="sseTagType" size="small" :effect="sseStatus === 'open' ? 'dark' : 'light'">
          {{ sseTagText }}
        </ElTag>
      </div>
      <div class="flex items-center gap-2">
        <ElButton size="small" plain :loading="loading" @click="loadDetail(true)"
          >刷新状态</ElButton
        >
        <ElButton size="small" type="primary" plain @click="router.push('/admin/training/kpi')">
          KPI 看板
        </ElButton>
      </div>
    </div>

    <div class="grid grid-cols-2 gap-3 mb-3 md:grid-cols-4">
      <ArtStatsCard
        title="进行中"
        :count="stats.inProgress"
        description="尚未交卷的答卷"
        icon="ri:play-circle-line"
        icon-style="bg-blue-500"
      />
      <ArtStatsCard
        title="已交卷"
        :count="stats.submitted"
        description="已封存等待/完成复核"
        icon="ri:checkbox-circle-line"
        icon-style="bg-emerald-500"
      />
      <ArtStatsCard
        title="待复核"
        :count="stats.pendingReview"
        description="已交卷尚未签发终评"
        icon="ri:time-line"
        icon-style="bg-amber-500"
      />
      <ArtStatsCard
        title="异常 / 超时"
        :count="stats.abnormal"
        description="已中止或首答超时"
        icon="ri:alarm-warning-line"
        icon-style="bg-red-500"
      />
    </div>

    <ElCard shadow="never">
      <div class="flex flex-wrap items-center justify-between gap-2 mb-3">
        <ElInput
          v-model="keyword"
          size="small"
          clearable
          placeholder="按学员 ID、题卡编号或状态筛选"
          style="width: 260px"
        />
        <span class="text-xs text-gray-500"
          >最近推送：{{ lastEventText || '等待实时事件...' }}</span
        >
      </div>

      <ElTable v-loading="loading" :data="filteredSheets" stripe size="small" row-key="id">
        <ElTableColumn prop="slot" label="题序" width="70">
          <template #default="{ row }">第 {{ row.slot }} 题</template>
        </ElTableColumn>
        <ElTableColumn prop="traineeId" label="学员" min-width="110">
          <template #default="{ row }">{{ row.traineeId || '-' }}</template>
        </ElTableColumn>
        <ElTableColumn prop="cardCode" label="题卡" min-width="110" />
        <ElTableColumn prop="targetObject" label="对象" min-width="110" />
        <ElTableColumn label="当前状态" width="120">
          <template #default="{ row }">
            <SheetStateBadge :state="row.state" />
          </template>
        </ElTableColumn>
        <ElTableColumn label="首答情况" width="110">
          <template #default="{ row }">
            <ElTag v-if="row.overTime" type="danger" size="small">已超时</ElTag>
            <ElTag v-else-if="row.firstAnswerKind" type="info" size="small">{{ formatFirstAnswerKindLabel(row.firstAnswerKind) }}</ElTag>
            <span v-else class="text-xs text-gray-400">-</span>
          </template>
        </ElTableColumn>
        <ElTableColumn label="评分状态" width="120">
          <template #default="{ row }">
            <span v-if="row.finalTotal != null" class="text-xs font-semibold text-emerald-600">
              终评 {{ row.finalTotal }} 分
            </span>
            <span v-else-if="row.machineTotal != null" class="text-xs text-amber-600">
              机评 {{ row.machineTotal }} 分
            </span>
            <span v-else class="text-xs text-gray-400">未评分</span>
          </template>
        </ElTableColumn>
        <ElTableColumn label="操作" width="260" fixed="right">
          <template #default="{ row }">
            <div class="flex flex-wrap items-center gap-1">
              <ElDropdown
                trigger="click"
                @command="
                  (cmd: string) =>
                    handleControl(row, cmd as 'pause' | 'resume' | 'extend' | 'abort')
                "
              >
                <ElButton size="small" plain>干预</ElButton>
                <template #dropdown>
                  <ElDropdownMenu>
                    <ElDropdownItem command="pause" :disabled="isSealed(row.state)"
                      >暂停</ElDropdownItem
                    >
                    <ElDropdownItem command="resume" :disabled="isSealed(row.state)"
                      >继续</ElDropdownItem
                    >
                    <ElDropdownItem command="extend" :disabled="isSealed(row.state)"
                      >延长 30 秒</ElDropdownItem
                    >
                    <ElDropdownItem command="abort" divided :disabled="isSealed(row.state)"
                      >强制中止</ElDropdownItem
                    >
                  </ElDropdownMenu>
                </template>
              </ElDropdown>
              <ElButton
                size="small"
                type="primary"
                link
                @click="router.push(`/admin/training/sheets/${row.id}/review`)"
              >
                复核
              </ElButton>
              <ElButton
                size="small"
                type="info"
                link
                @click="router.push(`/admin/training/sheets/${row.id}/replay`)"
              >
                回放
              </ElButton>
            </div>
          </template>
        </ElTableColumn>
      </ElTable>
    </ElCard>
  </div>
</template>

<script setup lang="ts">
  import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
  import { useRouter } from 'vue-router'
  import { ElMessage, ElMessageBox } from 'element-plus'
  import {
    controlTrainingSheet,
    fetchTrainingSessionDetail,
    issueTrainingDemoTicket,
    getTrainingSessionStreamUrl,
    type TrainingSessionRow,
    type TrainingSheetState,
    type TrainingSheetSummary
  } from '@/api/training'
  import { useUserStore } from '@/store/modules/user'
  import {
    createSseClient,
    getTrainingBearerToken,
    type SseClientHandle
  } from '@/utils/training/sseClient'
  import SheetStateBadge from './SheetStateBadge.vue'
  import {
    formatEventTypeLabel,
    formatFirstAnswerKindLabel,
    formatSheetStateLabel
  } from '@/utils/training/terminology'

  const props = defineProps<{
    sessionId: number
  }>()

  const router = useRouter()
  const userStore = useUserStore()

  const loading = ref(false)
  const session = ref<(TrainingSessionRow & { sheets: TrainingSheetSummary[] }) | null>(null)
  const sheets = ref<TrainingSheetSummary[]>([])
  const keyword = ref('')
  const sseStatus = ref<'connecting' | 'open' | 'reconnecting' | 'closed'>('closed')
  const lastEventText = ref('')
  let sseHandle: SseClientHandle | null = null

  const SEALED_STATES: TrainingSheetState[] = ['SUBMITTED', 'ABORTED']
  const isSealed = (state: TrainingSheetState) => SEALED_STATES.includes(state)

  const modeLabel = (mode: string) =>
    ({ practice: '练习模式', graduation: '结业考核', retrain: '复训任务' })[mode] || mode

  const sseTagType = computed(() => {
    if (sseStatus.value === 'open') return 'success'
    if (sseStatus.value === 'reconnecting' || sseStatus.value === 'connecting') return 'warning'
    return 'info'
  })

  const sseTagText = computed(() => {
    if (sseStatus.value === 'open') return '实时同步中'
    if (sseStatus.value === 'reconnecting') return '正在重连…'
    if (sseStatus.value === 'connecting') return '正在连接…'
    return '同步已断开'
  })

  const stats = computed(() => {
    let inProgress = 0
    let submitted = 0
    let pendingReview = 0
    let abnormal = 0
    for (const s of sheets.value) {
      if (s.state === 'SUBMITTED') {
        submitted += 1
        // T-315 H（P1）：待复核 = 已交卷且未签发（已签发卷不计入待复核）。
        if (s.finalTotal == null) pendingReview += 1
      } else if (s.state === 'ABORTED') {
        abnormal += 1
      } else {
        inProgress += 1
      }
      if (s.overTime) abnormal += 1
    }
    return { inProgress, submitted, pendingReview, abnormal }
  })

  const filteredSheets = computed(() => {
    const q = keyword.value.trim().toLowerCase()
    if (!q) return sheets.value
    return sheets.value.filter((row) =>
      `${row.traineeId || ''} ${row.cardCode} ${row.targetObject || ''} ${row.state}`
        .toLowerCase()
        .includes(q)
    )
  })

  // T-315 H（P1）：请求序号守卫——并发/乱序返回时只应用最新一次详情响应，
  // 修复 SSE 高频触发下"机评/终评显示后又回退为未评分"的旧响应覆盖。
  let detailRequestId = 0
  async function loadDetail(silent = false) {
    if (!props.sessionId) return
    const requestId = ++detailRequestId
    if (!silent) loading.value = true
    try {
      const detail = await fetchTrainingSessionDetail(props.sessionId)
      if (requestId !== detailRequestId) return
      session.value = detail
      sheets.value = detail.sheets || []
    } finally {
      if (requestId === detailRequestId) loading.value = false
    }
  }

  async function handleControl(
    row: TrainingSheetSummary,
    action: 'pause' | 'resume' | 'extend' | 'abort'
  ) {
    if (action === 'abort') {
      try {
        await ElMessageBox.confirm(
          `确认中止答卷 #${row.id}（${row.cardCode}）？中止后答卷将立即封存不可恢复。`,
          '确认中止',
          {
            type: 'warning'
          }
        )
      } catch {
        return
      }
    }
    const payload =
      action === 'extend'
        ? { action, extendMs: 30000, reason: '教员监控台延长 30 秒' }
        : { action, reason: `教员监控台执行 ${action}` }
    await controlTrainingSheet(row.id, payload)
    ElMessage.success(`已对答卷 #${row.id} 执行 ${action}`)
    await loadDetail(true)
  }

  function connectSse() {
    closeSse()
    if (!props.sessionId) return
    const url = getTrainingSessionStreamUrl(props.sessionId)
    sseHandle = createSseClient({
      url,
      getToken: () => getTrainingBearerToken(() => userStore.accessToken),
      onStatusChange: (status) => {
        sseStatus.value = status
      },
      onResync: () => {
        lastEventText.value = '已重新同步最新进度'
        void loadDetail(true)
      },
      onFrame: (frame) => {
        if (frame.event === 'ping') return
        const data = (frame.data && typeof frame.data === 'object' ? frame.data : {}) as Record<
          string,
          unknown
        >
        const frameLabelMap: Record<string, string> = {
          state: '进度更新',
          'key-event': '关键操作',
          control: '教员干预',
          score: '系统评分完成',
          review: '教员复核更新',
          resync: '状态对齐'
        }
        const frameName = frameLabelMap[frame.event] || '实时通知'
        const stateLabelMap: Record<string, string> = {
          pending: '待开始'
        }
        const rawState = typeof data.state === 'string' ? data.state : ''
        const detailName =
          typeof data.type === 'string'
            ? `（${formatEventTypeLabel(data.type)}）`
            : rawState
              ? `（${stateLabelMap[rawState] || formatSheetStateLabel(rawState)}）`
              : ''
        lastEventText.value = `${new Date().toLocaleTimeString('zh-CN', { hour12: false })} · ${frameName}${detailName}`
        const sheetId = Number(data.sheetId || 0)
        if (sheetId > 0) {
          const target = sheets.value.find((item) => item.id === sheetId)
          if (target) {
            if (typeof data.state === 'string') target.state = data.state as TrainingSheetState
            if (typeof data.totalScore === 'number') {
              // T-315 H：score 帧只在新值时合并（终评已显示时不被旧机评帧回退）。
              const frameIsFinal = frame.event === 'review'
              if (frameIsFinal || target.machineTotal == null) {
                target.machineTotal = data.totalScore as number
              }
            }
          }
        }
        if (['state', 'key-event', 'control', 'score', 'review'].includes(frame.event)) {
          void loadDetail(true)
        }
      }
    })
  }

  function closeSse() {
    sseHandle?.close()
    sseHandle = null
  }

  watch(
    () => props.sessionId,
    () => {
      void loadDetail()
      connectSse()
    }
  )

  onMounted(() => {
    void loadDetail()
    connectSse()
  })

  onBeforeUnmount(() => {
    closeSse()
  })
</script>

<style scoped lang="scss">
  .session-monitor {
    display: flex;
    flex-direction: column;
    gap: 12px;
  }

  .monitor-header {
    display: flex;
    flex-wrap: wrap;
    gap: 12px;
    align-items: center;
    justify-content: space-between;
  }
</style>

<template>
  <div v-loading="loading" class="training-review-page">
    <ElAlert
      type="info"
      :closable="false"
      class="mb-2"
      title="左侧查看学员操作时间线，中栏核对对话原话、录音与参考资料依据，右侧完成双人独立评分并由教员签发最终成绩。"
    />
    <div class="review-topbar">
      <div class="flex flex-wrap items-center gap-2">
        <ElButton size="small" plain @click="router.back()">← 返回</ElButton>
        <h1 class="text-base font-semibold">
          {{ $t('app.navTrainingReview') }} · 答卷 #{{ sheetId }}
        </h1>
        <SheetStateBadge v-if="pack?.sheet?.state" :state="String(pack.sheet.state)" />
        <ElTag v-if="isFinalized" type="success" effect="dark" size="small">
          教员已确认签发（只读）（{{ pack?.final?.signedBy || '-' }}）
        </ElTag>
        <ElTag v-else-if="pack?.doubleBlindReleased" type="warning" size="small">两位评分人均已提交，可查看对照</ElTag>
        <ElTag v-else type="info" size="small">两位评分人独立复核中（提交前互不可见）</ElTag>
      </div>
      <div class="flex items-center gap-2">
        <ElButton size="small" plain @click="loadPack">刷新</ElButton>
        <ElButton
          size="small"
          type="primary"
          plain
          @click="router.push(`/admin/training/sheets/${sheetId}/replay`)"
        >
          进入过程回放
        </ElButton>
      </div>
    </div>

    <div class="grid grid-cols-2 gap-3 mb-3 md:grid-cols-4">
      <ArtStatsCard
        title="评分总分"
        :count="displayTotal"
        :decimals="1"
        :description="isFinalized ? '教员已确认的最终成绩' : '当前系统自动评分建议'"
        icon="ri:medal-line"
        icon-style="bg-blue-500"
      />
      <ArtStatsCard
        title="关键错误"
        :count="criticalCodes.length"
        description="任一触发即一票否决"
        icon="ri:error-warning-line"
        icon-style="bg-red-500"
      />
      <ArtStatsCard
        title="流程缺陷"
        :count="processCodes.length"
        description="登记/转交等流程疏漏"
        icon="ri:git-branch-line"
        icon-style="bg-amber-500"
      />
      <ArtStatsCard
        title="复核计时"
        :count="elapsedSeconds"
        description="本次复核已用秒数"
        icon="ri:timer-line"
        icon-style="bg-emerald-500"
      />
    </div>

    <div v-if="pack" class="review-grid">
      <ElCard shadow="never" class="pane-card">
        <TrainingTimeline
          :events="pack.events || []"
          :active-seq="selectedEvent?.seq ?? null"
          @select-event="onSelectEvent"
        />
      </ElCard>

      <ElCard shadow="never" class="pane-card">
        <EvidencePane
          :turns="pack.turns || []"
          :events="pack.events || []"
          :recordings="pack.recordings || []"
          :items="pack.machine?.items || null"
          :selected-event="selectedEvent"
          :focused-item-key="focusedItemKey"
        />
      </ElCard>

      <ElCard shadow="never" class="pane-card">
        <ScoreReviewTable
          :machine-items="pack.machine?.items || null"
          :raters="pack.raters || []"
          :final-items="pack.final?.items || null"
          :readonly="isFinalized"
          :submitting="submitting"
          :focused-item-key="focusedItemKey"
          :profile-weights="pack.profile?.weights"
          @focus-item="focusedItemKey = $event"
          @submit-review="handleSubmitReview"
          @open-sign="openSignDialog"
        />
      </ElCard>
    </div>

    <ReviewSignDialog
      v-model:visible="signDialogVisible"
      :sheet-id="sheetId"
      :total="pendingSign.total"
      :changed-keys="pendingSign.changedKeys"
      :critical-codes="criticalCodes"
      :loading="submitting"
      @confirm="confirmFinalize"
    />
  </div>
</template>

<script setup lang="ts">
  import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
  import { useRoute, useRouter } from 'vue-router'
  import { ElMessage } from 'element-plus'
  import {
    fetchTrainingReviewPack,
    finalizeTrainingSheet,
    submitTrainingReview,
    type TrainingEventItem,
    type TrainingReviewPack,
    type TrainingScoreItemKey
  } from '@/api/training'
  import TrainingTimeline from '@/components/training/TrainingTimeline.vue'
  import EvidencePane from '@/components/training/EvidencePane.vue'
  import ScoreReviewTable from '@/components/training/ScoreReviewTable.vue'
  import ReviewSignDialog from '@/components/training/ReviewSignDialog.vue'
  import SheetStateBadge from '@/components/training/SheetStateBadge.vue'

  const route = useRoute()
  const router = useRouter()
  const sheetId = computed(() => Number(route.params.sheetId || 0))

  const loading = ref(false)
  const submitting = ref(false)
  const pack = ref<TrainingReviewPack | null>(null)
  const selectedEvent = ref<TrainingEventItem | null>(null)
  const focusedItemKey = ref<TrainingScoreItemKey | null>(null)
  const elapsedSeconds = ref(0)
  let timer: ReturnType<typeof setInterval> | null = null

  const signDialogVisible = ref(false)
  const pendingSign = ref<{
    items: Record<TrainingScoreItemKey, { pass: boolean; reason?: string }>
    total: number
    changedKeys: TrainingScoreItemKey[]
  }>({
    items: {} as Record<TrainingScoreItemKey, { pass: boolean; reason?: string }>,
    total: 0,
    changedKeys: []
  })

  const isFinalized = computed(() => Boolean(pack.value?.final))
  const displayTotal = computed(() =>
    Number(pack.value?.final?.total ?? pack.value?.machine?.total ?? 0)
  )
  const criticalCodes = computed(
    () => pack.value?.final?.criticalCodes || pack.value?.machine?.criticalCodes || []
  )
  const processCodes = computed(
    () => pack.value?.final?.processCodes || pack.value?.machine?.processCodes || []
  )

  async function loadPack() {
    if (!sheetId.value) return
    loading.value = true
    try {
      // T-315 D（P0-5）：复核页默认按双盲视角请求；双人齐全/已签发时服务端自动放开。
      pack.value = await fetchTrainingReviewPack(sheetId.value, false)
    } finally {
      loading.value = false
    }
  }

  function onSelectEvent(ev: TrainingEventItem) {
    selectedEvent.value = ev
  }

  async function handleSubmitReview(
    role: 'a' | 'b',
    items: Record<TrainingScoreItemKey, { pass: boolean; reason?: string }>
  ) {
    submitting.value = true
    try {
      await submitTrainingReview(sheetId.value, {
        role,
        items,
        reviewTimeMs: elapsedSeconds.value * 1000
      })
      ElMessage.success(`独立评分（${role}）已提交`)
      await loadPack()
    } finally {
      submitting.value = false
    }
  }

  function openSignDialog(
    items: Record<TrainingScoreItemKey, { pass: boolean; reason?: string }>,
    total: number,
    changedKeys: TrainingScoreItemKey[]
  ) {
    pendingSign.value = { items, total, changedKeys }
    signDialogVisible.value = true
  }

  async function confirmFinalize() {
    submitting.value = true
    try {
      await finalizeTrainingSheet(sheetId.value, {
        items: pendingSign.value.items,
        criticalCodes: criticalCodes.value,
        processCodes: processCodes.value,
        reviewOutcome:
          pendingSign.value.changedKeys.length > 0 ? 'manual_full' : 'machine_confirmed'
      })
      ElMessage.success('终评已签发，答卷已锁定只读')
      signDialogVisible.value = false
      await loadPack()
    } finally {
      submitting.value = false
    }
  }

  onMounted(() => {
    void loadPack()
    timer = setInterval(() => {
      elapsedSeconds.value += 1
    }, 1000)
  })

  onBeforeUnmount(() => {
    if (timer) clearInterval(timer)
  })
</script>

<style scoped lang="scss">
  .training-review-page {
    display: flex;
    flex-direction: column;
    gap: 12px;
    padding: 16px;
  }

  .review-topbar {
    display: flex;
    flex-wrap: wrap;
    gap: 10px;
    align-items: center;
    justify-content: space-between;
  }

  .review-grid {
    display: grid;
    grid-template-columns: 280px minmax(0, 1fr) minmax(0, 1.25fr);
    gap: 12px;
    align-items: start;
  }

  .pane-card {
    min-width: 0;
  }

  @media (width <= 1200px) {
    .review-grid {
      grid-template-columns: 1fr;
    }
  }
</style>

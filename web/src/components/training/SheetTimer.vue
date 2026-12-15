<template>
  <div class="sheet-timer">
    <div class="timer-block">
      <ElProgress
        type="dashboard"
        :percentage="firstAnswerPct"
        :width="62"
        :stroke-width="6"
        :color="firstAnswerColor"
      >
        <template #default>
          <span class="timer-value" :class="{ 'is-danger': firstAnswerDanger }">
            {{ firstAnswerText }}
          </span>
        </template>
      </ElProgress>
      <span class="timer-label">首答倒计时</span>
    </div>

    <div class="timer-block">
      <ElProgress
        type="dashboard"
        :percentage="totalPct"
        :width="62"
        :stroke-width="6"
        :color="totalColor"
      >
        <template #default>
          <span class="timer-value" :class="{ 'is-danger': totalDanger }">
            {{ totalText }}
          </span>
        </template>
      </ElProgress>
      <span class="timer-label">总用时</span>
    </div>
  </div>
</template>

<script setup lang="ts">
  import { computed } from 'vue'
  import type { TrainingSheetState } from '@/api/training'

  const props = defineProps<{
    state: TrainingSheetState
    firstAnswerLimitMs: number | null
    totalLimitMs: number | null
    questionEndAt: number | null
    /** 校准后的服务端当前时间（毫秒），由父组件按节拍传入 */
    serverNowMs: number
    /** 已提交首答时的服务端用时（毫秒） */
    tFirstMs?: number | null
  }>()

  const SEALED_OR_ABORTED: TrainingSheetState[] = ['SUBMITTED', 'ABORTED']

  const counting = computed(() => {
    if (SEALED_OR_ABORTED.includes(props.state)) return false
    return props.questionEndAt != null && props.questionEndAt > 0
  })

  const firstAnswerLocked = computed(() =>
    ['FOLLOWUP', 'VERIFY', 'DRAFT_CONFIRMED', 'FINAL_REPLIED', 'SUBMITTED', 'ABORTED'].includes(
      props.state
    )
  )

  const elapsedMs = computed(() => {
    if (!counting.value || props.questionEndAt == null) {
      return props.tFirstMs ?? 0
    }
    return Math.max(0, props.serverNowMs - props.questionEndAt)
  })

  function clampPct(ratio: number): number {
    return Math.max(0, Math.min(100, Math.round(ratio * 100)))
  }

  const firstAnswerRemainingMs = computed(() => {
    if (props.firstAnswerLimitMs == null) return null
    const used = firstAnswerLocked.value ? (props.tFirstMs ?? 0) : elapsedMs.value
    return Math.max(0, props.firstAnswerLimitMs - used)
  })

  const firstAnswerPct = computed(() => {
    if (props.firstAnswerLimitMs == null || props.firstAnswerLimitMs <= 0) return 0
    if (firstAnswerRemainingMs.value == null) return 0
    return clampPct(firstAnswerRemainingMs.value / props.firstAnswerLimitMs)
  })

  const firstAnswerOver = computed(
    () =>
      !firstAnswerLocked.value &&
      props.firstAnswerLimitMs != null &&
      elapsedMs.value > props.firstAnswerLimitMs
  )

  const firstAnswerDanger = computed(() => firstAnswerOver.value || firstAnswerPct.value <= 20)
  const firstAnswerColor = computed(() =>
    firstAnswerOver.value ? '#f56c6c' : firstAnswerDanger.value ? '#e6a23c' : '#10b981'
  )

  const firstAnswerText = computed(() => {
    if (firstAnswerLocked.value) return '已提交'
    if (props.firstAnswerLimitMs == null || !counting.value) return '--'
    if (firstAnswerOver.value) return '已超时'
    return formatClock(firstAnswerRemainingMs.value ?? 0)
  })

  const totalRemainingMs = computed(() => {
    if (props.totalLimitMs == null) return null
    return Math.max(0, props.totalLimitMs - elapsedMs.value)
  })

  const totalPct = computed(() => {
    if (props.totalLimitMs == null || props.totalLimitMs <= 0) return 0
    if (totalRemainingMs.value == null) return 0
    return clampPct(totalRemainingMs.value / props.totalLimitMs)
  })

  const totalOver = computed(
    () => counting.value && props.totalLimitMs != null && elapsedMs.value > props.totalLimitMs
  )
  const totalDanger = computed(() => totalOver.value || totalPct.value <= 15)
  const totalColor = computed(() =>
    totalOver.value ? '#f56c6c' : totalDanger.value ? '#e6a23c' : '#3b82f6'
  )

  const totalText = computed(() => {
    if (!counting.value && !firstAnswerLocked.value) return '--'
    return formatClock(elapsedMs.value)
  })

  function formatClock(ms: number): string {
    const totalSeconds = Math.floor(ms / 1000)
    const minutes = Math.floor(totalSeconds / 60)
    const seconds = totalSeconds % 60
    return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
  }
</script>

<style scoped lang="scss">
  .sheet-timer {
    display: flex;
    gap: 12px;
    align-items: center;
  }

  .timer-block {
    display: flex;
    flex-direction: column;
    gap: 2px;
    align-items: center;
  }

  .timer-value {
    font-size: 12px;
    font-weight: 600;
    font-variant-numeric: tabular-nums;

    &.is-danger {
      color: var(--el-color-danger);
    }
  }

  .timer-label {
    font-size: 11px;
    color: var(--art-gray-500);
  }
</style>

<template>
  <div class="sheet-timer">
    <div class="timer-block" :class="firstAnswerBlockClass">
      <ElProgress
        type="dashboard"
        :percentage="firstAnswerPct"
        :width="64"
        :stroke-width="6"
        :color="firstAnswerColor"
      >
        <template #default>
          <span class="timer-value" :class="firstAnswerTextClass">
            {{ firstAnswerText }}
          </span>
        </template>
      </ElProgress>
      <span class="timer-label">首次回答</span>
    </div>

    <div class="timer-block">
      <ElProgress
        type="dashboard"
        :percentage="totalPct"
        :width="64"
        :stroke-width="6"
        :color="totalColor"
      >
        <template #default>
          <span class="timer-value" :class="{ 'is-danger': totalOver, 'is-warn': totalDanger && !totalOver }">
            {{ totalText }}
          </span>
        </template>
      </ElProgress>
      <span class="timer-label">本题总用时</span>
    </div>

    <div v-if="statusBanner" class="timer-status" :class="`is-${statusBanner.level}`">
      {{ statusBanner.text }}
    </div>
  </div>
</template>

<script setup lang="ts">
  import { computed } from 'vue'
  import type { TrainingSheetState } from '@/api/training'
  import { DEFAULT_FIRST_ANSWER_LIMIT_MS } from '@/utils/training/timeLimits'

  const props = defineProps<{
    state: TrainingSheetState
    firstAnswerLimitMs: number | null
    totalLimitMs: number | null
    questionEndAt: number | null
    /** 校准后的服务端当前时间（毫秒），由父组件按节拍传入 */
    serverNowMs: number
    /** 已提交首答时的服务端用时（毫秒） */
    tFirstMs?: number | null
    /** 是否正处于游客播报阶段 */
    speakingQuestion?: boolean
    /** 当前是否正在录音（用于临近超时提醒及时结束录音并提交） */
    recording?: boolean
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

  const effectiveFirstLimitMs = computed(() => props.firstAnswerLimitMs ?? DEFAULT_FIRST_ANSWER_LIMIT_MS)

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
    if (firstAnswerLocked.value) {
      const used = props.tFirstMs ?? 0
      return Math.max(0, effectiveFirstLimitMs.value - used)
    }
    if (!counting.value) return effectiveFirstLimitMs.value
    return Math.max(0, effectiveFirstLimitMs.value - elapsedMs.value)
  })

  const firstAnswerPct = computed(() => {
    if (effectiveFirstLimitMs.value <= 0) return 0
    return clampPct(firstAnswerRemainingMs.value / effectiveFirstLimitMs.value)
  })

  const firstAnswerOver = computed(
    () =>
      counting.value &&
      !firstAnswerLocked.value &&
      elapsedMs.value > effectiveFirstLimitMs.value
  )

  const firstAnswerRemainingSec = computed(() => Math.ceil(firstAnswerRemainingMs.value / 1000))

  // 临期阈值：30 秒提醒（短题不超过 25% 避免一开始就报警），10 秒强提醒（短题不超过 15%）。
  const firstWarnThresholdSec = computed(() => Math.min(30, Math.max(3, Math.floor(effectiveFirstLimitMs.value / 4000))))
  const firstUrgentThresholdSec = computed(() => Math.min(10, Math.max(2, Math.floor(effectiveFirstLimitMs.value / 10000))))

  const isUrgent = computed(
    () =>
      counting.value &&
      !firstAnswerLocked.value &&
      !firstAnswerOver.value &&
      firstAnswerRemainingSec.value <= firstUrgentThresholdSec.value
  )

  const isWarning = computed(
    () =>
      counting.value &&
      !firstAnswerLocked.value &&
      !firstAnswerOver.value &&
      firstAnswerRemainingSec.value <= firstWarnThresholdSec.value
  )

  const firstAnswerColor = computed(() => {
    if (firstAnswerLocked.value) return '#10b981'
    if (firstAnswerOver.value || isUrgent.value) return '#f56c6c'
    if (isWarning.value) return '#e6a23c'
    return '#10b981'
  })

  const firstAnswerBlockClass = computed(() => ({
    'is-urgent-pulse': isUrgent.value || firstAnswerOver.value
  }))

  const firstAnswerTextClass = computed(() => ({
    'is-danger': firstAnswerOver.value || isUrgent.value,
    'is-warn': isWarning.value && !isUrgent.value && !firstAnswerOver.value,
    'is-done': firstAnswerLocked.value
  }))

  const firstAnswerText = computed(() => {
    if (firstAnswerLocked.value) return '已完成'
    if (!counting.value) return formatRemainingClock(effectiveFirstLimitMs.value)
    if (firstAnswerOver.value) return '已超时'
    return formatRemainingClock(firstAnswerRemainingMs.value)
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
    if (!counting.value && !firstAnswerLocked.value) return '00:00'
    return formatElapsedClock(elapsedMs.value)
  })

  const statusBanner = computed<{ level: 'info' | 'warn' | 'danger' | 'success'; text: string } | null>(() => {
    if (props.state === 'INIT') {
      return { level: 'info', text: `准备就绪 · 首次回答限时 ${formatRemainingClock(effectiveFirstLimitMs.value)}` }
    }
    if (props.state === 'QUESTION' || props.speakingQuestion) {
      return { level: 'info', text: '游客提问中，提问结束后开始计时' }
    }
    if (props.state === 'AWAIT_FIRST_ANSWER') {
      if (firstAnswerOver.value) {
        return {
          level: 'danger',
          text: props.recording
            ? '首次回答已超时，请立即结束录音并确认提交，仍可继续完成本题'
            : '首次回答已超时，请继续完成本题（仍可提交）'
        }
      }
      if (isUrgent.value) {
        return {
          level: 'danger',
          text: props.recording
            ? `仅剩 ${firstAnswerRemainingSec.value} 秒！请立即结束录音并确认提交首次回答`
            : `即将超时：首次回答仅剩 ${firstAnswerRemainingSec.value} 秒，请尽快提交`
        }
      }
      if (isWarning.value) {
        return {
          level: 'warn',
          text: props.recording
            ? `首次回答剩余 ${firstAnswerRemainingSec.value} 秒，请注意把握时间及时结束录音并提交`
            : `首次回答剩余 ${firstAnswerRemainingSec.value} 秒，请注意把握时间`
        }
      }
    }
    if (firstAnswerLocked.value && props.state !== 'ABORTED') {
      return { level: 'success', text: '已完成首次回答' }
    }
    return null
  })

  /** 剩余倒计时向上取整到整秒，确保 120000ms 显示为 02:00，不会提前出现 01:59。 */
  function formatRemainingClock(ms: number): string {
    const totalSeconds = Math.max(0, Math.ceil(ms / 1000))
    const minutes = Math.floor(totalSeconds / 60)
    const seconds = totalSeconds % 60
    return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
  }

  function formatElapsedClock(ms: number): string {
    const totalSeconds = Math.max(0, Math.floor(ms / 1000))
    const minutes = Math.floor(totalSeconds / 60)
    const seconds = totalSeconds % 60
    return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
  }
</script>

<style scoped lang="scss">
  .sheet-timer {
    display: flex;
    flex-wrap: wrap;
    gap: 12px;
    align-items: center;
  }

  .timer-block {
    display: flex;
    flex-direction: column;
    gap: 2px;
    align-items: center;
    padding: 2px 4px;
    border-radius: 8px;

    &.is-urgent-pulse {
      background: rgb(245 108 108 / 10%);
    }
  }

  .timer-value {
    font-size: 12px;
    font-weight: 600;
    font-variant-numeric: tabular-nums;

    &.is-warn {
      color: var(--el-color-warning);
    }

    &.is-danger {
      color: var(--el-color-danger);
    }

    &.is-done {
      color: var(--el-color-success);
    }
  }

  .timer-label {
    font-size: 11px;
    color: var(--art-gray-500);
  }

  .timer-status {
    padding: 4px 10px;
    font-size: 12px;
    font-weight: 500;
    border-radius: 6px;

    &.is-info {
      color: var(--el-color-info);
      background: var(--el-fill-color-light);
    }

    &.is-warn {
      color: #b45309;
      background: rgb(245 158 11 / 14%);
    }

    &.is-danger {
      font-weight: 600;
      color: #b91c1c;
      background: rgb(239 68 68 / 14%);
    }

    &.is-success {
      color: #047857;
      background: rgb(16 185 129 / 12%);
    }
  }
</style>

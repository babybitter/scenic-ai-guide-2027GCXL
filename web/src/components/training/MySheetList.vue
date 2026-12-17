<template>
  <ElCard shadow="never" class="my-sheet-list">
    <template #header>
      <div class="flex flex-wrap items-center justify-between gap-2">
        <span class="text-base font-semibold">{{ title }}</span>
        <ElSelect
          v-if="sessions.length > 0"
          v-model="selectedSessionId"
          clearable
          size="small"
          placeholder="按实训场次筛选"
          style="width: 220px"
        >
          <ElOption
            v-for="sess in sessions"
            :key="sess.id"
            :label="`${sess.title}（已完成 ${sess.mySubmittedCount}/${sess.mySheetCount}）`"
            :value="sess.id"
          />
        </ElSelect>
      </div>
    </template>

    <ElEmpty v-if="filteredSheets.length === 0" description="暂无待开始或进行中的实训任务" />

    <div v-else class="sheet-cards">
      <div v-for="(sheet, idx) in filteredSheets" :key="sheet.id" class="sheet-row">
        <div class="sheet-info">
          <div class="flex flex-wrap items-center gap-2">
            <span class="sheet-index">第 {{ idx + 1 }} 题</span>
            <strong class="text-sm">{{ sheet.cardTitle || sheet.cardCode }}</strong>
            <span class="text-xs text-gray-400">({{ sheet.cardCode }})</span>
            <SheetStateBadge :state="sheet.state" />
            <ElTag size="small" type="info">{{ modeLabel(sheet.sessionMode) }}</ElTag>
          </div>
          <p class="sheet-meta">
            {{ sheet.sessionTitle }} · 题库 v{{ sheet.bankVersion }} · 首次回答限时
            {{ formatDurationSeconds(Math.round(sheet.firstAnswerLimitMs / 1000)) }} / 本题总限时
            {{ formatDurationSeconds(Math.round(sheet.totalLimitMs / 1000)) }}
          </p>
          <p v-if="sheet.timeLimitReason" class="sheet-special-note">
            特殊时限说明：{{ sheet.timeLimitReason }}
          </p>
        </div>

        <ElButton
          :type="sheet.state === 'SUBMITTED' ? 'success' : 'primary'"
          size="small"
          :plain="sheet.state === 'SUBMITTED'"
          @click="openSheet(sheet)"
        >
          {{ actionLabel(sheet.state) }}
        </ElButton>
      </div>
    </div>
  </ElCard>
</template>

<script setup lang="ts">
  import { computed, ref } from 'vue'
  import { useRouter } from 'vue-router'
  import type {
    TrainingSheetState,
    TrainingTraineeSessionRow,
    TrainingTraineeSheetRow
  } from '@/api/training'
  import SheetStateBadge from '@/components/training/SheetStateBadge.vue'
  import { formatDurationSeconds } from '@/utils/training/timeLimits'

  const props = defineProps<{
    title: string
    sessions: TrainingTraineeSessionRow[]
    sheets: TrainingTraineeSheetRow[]
    defaultSessionId?: number | ''
  }>()

  const router = useRouter()
  const selectedSessionId = ref<number | ''>(props.defaultSessionId ?? '')

  const filteredSheets = computed(() => {
    if (!selectedSessionId.value) return props.sheets
    return props.sheets.filter((s) => s.sessionId === selectedSessionId.value)
  })

  function modeLabel(mode?: string): string {
    if (mode === 'graduation') return '结业考核'
    if (mode === 'retrain') return '针对性复训'
    return '自主练习'
  }

  function actionLabel(state: TrainingSheetState): string {
    if (state === 'INIT') return '开始接待'
    if (state === 'SUBMITTED') return '查看成绩'
    if (state === 'ABORTED') return '查看记录'
    return '继续接待'
  }

  function openSheet(sheet: TrainingTraineeSheetRow) {
    if (sheet.state === 'SUBMITTED') {
      router.push(`/training/results/${sheet.id}`)
    } else {
      router.push(`/training/sheets/${sheet.id}`)
    }
  }
</script>

<style scoped lang="scss">
  .sheet-cards {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  .sheet-row {
    display: flex;
    flex-wrap: wrap;
    gap: 10px;
    align-items: center;
    justify-content: space-between;
    padding: 12px 14px;
    border: 1px solid var(--el-border-color-lighter);
    border-radius: 10px;
  }

  .sheet-info {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }

  .sheet-index {
    font-size: 12px;
    font-weight: 700;
    color: var(--el-color-primary);
  }

  .sheet-meta {
    margin: 0;
    font-size: 12px;
    color: var(--art-gray-500);
  }

  .sheet-special-note {
    margin: 0;
    font-size: 12px;
    color: #b45309;
  }
</style>

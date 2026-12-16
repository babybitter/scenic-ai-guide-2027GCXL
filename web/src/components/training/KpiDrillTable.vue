<template>
  <ElCard shadow="never" class="kpi-drill-card">
    <div class="drill-header">
      <div class="flex items-center gap-2">
        <h3 class="text-base font-semibold">答卷明细下钻</h3>
        <ElTag v-if="activeKpiLabel" size="small" type="primary" effect="light">
          当前下钻维度：{{ activeKpiLabel }}
        </ElTag>
        <ElTag v-if="passedFilter !== ''" size="small" type="info" closable @close="clearPassed">
          {{ passedFilter === 'true' ? '仅达标答卷' : '仅未达标答卷' }}
        </ElTag>
      </div>

      <div class="flex items-center gap-2">
        <ElButton size="small" plain @click="refreshData">刷新明细</ElButton>
        <ArtExcelExport
          :data="exportRows"
          filename="实训KPI答卷下钻明细"
          sheet-name="答卷明细"
          :columns="exportColumns"
          button-text="导出 Excel"
          type="primary"
          size="small"
          :disabled="exportRows.length === 0"
        />
      </div>
    </div>

    <ArtTable
      :columns="columns"
      :data="data"
      :loading="loading"
      row-key="id"
      :pagination="pagination"
      @pagination:current-change="handleCurrentChange"
      @pagination:size-change="handleSizeChange"
      @row-click="handleRowClick"
    >
      <template #state="{ row }">
        <SheetStateBadge :state="row.state" />
      </template>

      <template #over_time="{ row }">
        <ElTag size="small" :type="Number(row.over_time) === 1 ? 'danger' : 'info'">
          {{ Number(row.over_time) === 1 ? '超时' : '正常' }}
        </ElTag>
      </template>

      <template #finalTotal="{ row }">
        <span class="font-medium">{{ row.finalTotal != null ? row.finalTotal : '-' }}</span>
      </template>

      <template #passFlag="{ row }">
        <ElTag v-if="row.passFlag === 1" size="small" type="success"> 达标 </ElTag>
        <ElTag v-else-if="row.passFlag === 0" size="small" type="danger"> 未达标 </ElTag>
        <ElTag v-else size="small" type="info">未签发</ElTag>
      </template>

      <template #operation="{ row }">
        <ElButton
          type="primary"
          link
          size="small"
          @click.stop="router.push(`/admin/training/sheets/${row.id}/review`)"
        >
          前往复核
        </ElButton>
      </template>
    </ArtTable>
  </ElCard>
</template>

<script setup lang="ts">
  import { computed, watch } from 'vue'
  import { useRouter } from 'vue-router'
  import { useTable } from '@/hooks/core/useTable'
  import { fetchTrainingKpiDrill, type TrainingKpiDrillRow } from '@/api/training'
  import SheetStateBadge from '@/components/training/SheetStateBadge.vue'

  const props = defineProps<{
    filters: {
      sessionId?: number | string
      scenarioCode?: string
      groupLabel?: string
      bankVersion?: string
      purpose?: string
      passed?: boolean
    }
    activeKpiLabel?: string
  }>()

  const emit = defineEmits<{
    (e: 'clear-passed'): void
  }>()

  const router = useRouter()

  const passedFilter = computed(() =>
    props.filters.passed === true ? 'true' : props.filters.passed === false ? 'false' : ''
  )

  const {
    data,
    loading,
    pagination,
    handleCurrentChange,
    handleSizeChange,
    replaceSearchParams,
    refreshData,
    getData,
    columns,
    columnChecks
  } = useTable({
    core: {
      apiFn: fetchTrainingKpiDrill,
      apiParams: {
        current: 1,
        size: 15,
        sessionId: props.filters.sessionId || undefined,
        scenarioCode: props.filters.scenarioCode || undefined,
        groupLabel: props.filters.groupLabel || undefined,
        bankVersion: props.filters.bankVersion || undefined,
        purpose: props.filters.purpose || undefined,
        passed: props.filters.passed
      },
      columnsFactory: () => [
        { prop: 'id', label: '答卷 ID', width: 84 },
        { prop: 'sheetCode', label: '答卷编码', width: 130 },
        { prop: 'sessionId', label: '场次', width: 76 },
        { prop: 'cardCode', label: '题卡', width: 96 },
        { prop: 'purpose', label: '阶段', width: 84 },
        { prop: 'groupLabel', label: '分组', width: 96 },
        { prop: 'state', label: '答卷状态', width: 120, useSlot: true },
        { prop: 'over_time', label: '限时状态', width: 88, useSlot: true },
        { prop: 'finalTotal', label: '终评分', width: 80, useSlot: true },
        { prop: 'passFlag', label: '达标结论', width: 92, useSlot: true },
        { prop: 'operation', label: '操作', width: 96, fixed: 'right', useSlot: true }
      ]
    }
  })

  const exportColumns = {
    id: { title: '答卷 ID', width: 10 },
    sheetCode: { title: '答卷编码', width: 16 },
    sessionId: { title: '场次 ID', width: 10 },
    cardCode: { title: '题卡编码', width: 12 },
    purpose: { title: '阶段', width: 10 },
    groupLabel: { title: '分组', width: 12 },
    state: { title: '答卷状态', width: 16 },
    overTimeText: { title: '限时状态', width: 10 },
    finalTotalText: { title: '终评分', width: 10 },
    passText: { title: '达标结论', width: 10 }
  }

  const exportRows = computed(() =>
    (data.value as TrainingKpiDrillRow[]).map((row) => ({
      id: row.id,
      sheetCode: row.sheetCode,
      sessionId: row.sessionId,
      cardCode: row.cardCode,
      purpose: row.purpose,
      groupLabel: row.groupLabel,
      state: row.state,
      overTimeText: Number(row.over_time) === 1 ? '超时' : '正常',
      finalTotalText: row.finalTotal != null ? String(row.finalTotal) : '-',
      passText: row.passFlag === 1 ? '达标' : row.passFlag === 0 ? '未达标' : '未签发'
    }))
  )

  watch(
    () => ({ ...props.filters }),
    (next) => {
      // T-315 F（P1）：下钻条件变化后替换参数并显式取数（替换参数本身不触发请求）。
      replaceSearchParams({
        sessionId: next.sessionId || undefined,
        scenarioCode: next.scenarioCode || undefined,
        groupLabel: next.groupLabel || undefined,
        bankVersion: next.bankVersion || undefined,
        purpose: next.purpose || undefined,
        metric: (next as { metric?: string }).metric || undefined,
        passed: next.passed
      })
      void getData()
    },
    { deep: true }
  )

  function clearPassed() {
    emit('clear-passed')
  }

  function handleRowClick(row: TrainingKpiDrillRow) {
    if (row?.id) {
      router.push(`/admin/training/sheets/${row.id}/review`)
    }
  }

  defineExpose({ refreshData, columnChecks })
</script>

<style scoped lang="scss">
  .kpi-drill-card {
    margin-top: 12px;
  }

  .drill-header {
    display: flex;
    flex-wrap: wrap;
    gap: 10px;
    align-items: center;
    justify-content: space-between;
    margin-bottom: 12px;
  }
</style>

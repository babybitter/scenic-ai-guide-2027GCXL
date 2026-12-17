<template>
  <div class="training-retrain-page">
    <ElAlert
      type="info"
      :closable="false"
      class="mb-3"
      title="针对考核中暴露的薄弱环节（如资料冲突单边定论、漏登记、漏转交），为学员指派同类情景题目再次练习，并对比首次与复训成绩变化。"
    />
    <ArtSearchBar
      v-model="draftFilters"
      :items="searchItems"
      :span="6"
      :is-expand="false"
      @search="handleSearch"
      @reset="handleReset"
    />

    <ElCard class="art-table-card" shadow="never">
      <ArtTableHeader
        v-model:columns="columnChecks"
        :loading="loading"
        layout="refresh,size,fullscreen,columns,settings"
        @refresh="refreshData"
      >
        <template #left>
          <div class="flex items-center gap-2">
            <h1 class="text-lg font-semibold">{{ $t('app.navTrainingRetrain') }}</h1>
            <ElButton type="primary" size="small" @click="drawerVisible = true">
              安排针对性复训
            </ElButton>
          </div>
        </template>
      </ArtTableHeader>

      <ArtTable
        :columns="columns"
        :data="data"
        :loading="loading"
        row-key="taskId"
        :pagination="pagination"
        @pagination:current-change="handleCurrentChange"
        @pagination:size-change="handleSizeChange"
      >
        <template #errorCodes="{ row }">
          <div class="flex flex-wrap gap-1">
            <ElTag v-for="code in row.errorCodes" :key="code" size="small" type="danger">
              {{ formatErrorCodeLabel(code) }}
            </ElTag>
            <span v-if="!row.errorCodes?.length" class="text-xs text-gray-400">-</span>
          </div>
        </template>

        <template #status="{ row }">
          <ElTag size="small" :type="STATUS_TYPE[row.status] || 'info'">
            {{ STATUS_LABEL[row.status] || row.status }}
          </ElTag>
        </template>

        <template #progress="{ row }">
          <span class="text-xs">
            {{ row.signedSheetCount }} / {{ row.retrainSheetCount }}（指派
            {{ row.assignedCardCount }} 卡）
          </span>
        </template>

        <template #dueAt="{ row }">
          <span class="text-xs">{{ formatTime(row.dueAt, '未设置') }}</span>
        </template>

        <template #completedAt="{ row }">
          <span class="text-xs">{{ formatTime(row.completedAt, '-') }}</span>
        </template>

        <template #operation="{ row }">
          <ElButton type="primary" link size="small" @click="openCompare(row)"> 首次与复训对比 </ElButton>
        </template>
      </ArtTable>
    </ElCard>

    <ElDialog
      v-model="compareVisible"
      :title="`首测 vs 复训对比 · 任务 #${activeTaskId || ''}`"
      width="780px"
      destroy-on-close
    >
      <RetrainComparePanel :task-id="activeTaskId" />
    </ElDialog>

    <RetrainTaskDrawer v-model:visible="drawerVisible" @created="refreshData" />
  </div>
</template>

<script setup lang="ts">
  import { ref } from 'vue'
  import { useTable } from '@/hooks/core/useTable'
  import { fetchTrainingRetrainTasks, type TrainingRetrainTaskRow } from '@/api/training'
  import RetrainTaskDrawer from '@/components/training/RetrainTaskDrawer.vue'
  import RetrainComparePanel from '@/components/training/RetrainComparePanel.vue'
  import { formatErrorCodeLabel } from '@/utils/training/terminology'

  const STATUS_LABEL: Record<string, string> = {
    pending: '待启动',
    in_progress: '复训中',
    completed: '已完成',
    cancelled: '已取消'
  }

  const STATUS_TYPE: Record<string, 'info' | 'warning' | 'success' | 'danger'> = {
    pending: 'info',
    in_progress: 'warning',
    completed: 'success',
    cancelled: 'danger'
  }

  const draftFilters = ref({
    status: '',
    traineeId: ''
  })

  const searchItems = [
    {
      key: 'status',
      label: '任务状态',
      type: 'select' as const,
      props: {
        clearable: true,
        placeholder: '全部状态',
        options: Object.entries(STATUS_LABEL).map(([value, label]) => ({ value, label }))
      }
    },
    {
      key: 'traineeId',
      label: '学员 ID',
      type: 'input' as const,
      props: { clearable: true, placeholder: '输入学员编号' }
    }
  ]

  const {
    data,
    loading,
    pagination,
    handleCurrentChange,
    handleSizeChange,
    replaceSearchParams,
    resetSearchParams,
    refreshData,
    getData,
    columns,
    columnChecks
  } = useTable({
    core: {
      apiFn: fetchTrainingRetrainTasks,
      apiParams: { current: 1, size: 20 },
      columnsFactory: () => [
        { prop: 'taskId', label: '任务 ID', width: 84 },
        { prop: 'traineeId', label: '学员 ID', width: 100 },
        { prop: 'errorCodes', label: '针对薄弱问题', minWidth: 150, useSlot: true },
        { prop: 'focus', label: '复训要点', minWidth: 180 },
        { prop: 'status', label: '状态', width: 92, useSlot: true },
        { prop: 'progress', label: '完成进度', width: 145, useSlot: true },
        { prop: 'dueAt', label: '截止时间', width: 155, useSlot: true },
        { prop: 'completedAt', label: '完成时间', width: 155, useSlot: true },
        { prop: 'operation', label: '操作', width: 100, fixed: 'right', useSlot: true }
      ]
    }
  })

  const drawerVisible = ref(false)
  const compareVisible = ref(false)
  const activeTaskId = ref<number | null>(null)

  function formatTime(ts?: number | null, emptyText = '-'): string {
    if (!ts) return emptyText
    return new Date(ts).toLocaleString('zh-CN', { hour12: false })
  }

  function handleSearch() {
    // T-315 F（P1）：替换参数后显式取数。
    replaceSearchParams({
      status: draftFilters.value.status || undefined,
      traineeId: draftFilters.value.traineeId.trim() || undefined
    })
    void getData()
  }

  function handleReset() {
    draftFilters.value = { status: '', traineeId: '' }
    resetSearchParams()
  }

  function openCompare(row: TrainingRetrainTaskRow) {
    activeTaskId.value = row.taskId
    compareVisible.value = true
  }
</script>

<style scoped lang="scss">
  .training-retrain-page {
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
</style>

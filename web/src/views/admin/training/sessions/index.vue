<template>
  <div class="training-sessions-page">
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
          <div class="flex flex-wrap items-center gap-2">
            <h1 class="text-lg font-semibold">{{ $t('app.navTrainingSessions') }}</h1>
            <ElButton type="primary" size="small" @click="openCreateDialog">新建实训场次</ElButton>
            <ElButton size="small" plain @click="router.push('/admin/training/retrain')"
              >复训任务</ElButton
            >
            <ElButton size="small" plain @click="router.push('/admin/training/kpi')"
              >KPI 看板</ElButton
            >
          </div>
        </template>
      </ArtTableHeader>

      <ArtTable
        :columns="columns"
        :data="data"
        :loading="loading"
        row-key="id"
        :pagination="pagination"
        @pagination:current-change="handleCurrentChange"
        @pagination:size-change="handleSizeChange"
      >
        <template #mode="{ row }">
          <ElTag size="small" :type="row.mode === 'graduation' ? 'primary' : 'info'">
            {{ MODE_LABEL[row.mode] || row.mode }}
          </ElTag>
        </template>

        <template #progress="{ row }">
          <span class="text-xs"
            >{{ row.submittedCount ?? 0 }} / {{ row.sheetCount ?? 0 }} 已交卷</span
          >
        </template>

        <template #createdAt="{ row }">
          <span class="text-xs">{{ formatTime(row.createdAt) }}</span>
        </template>

        <template #operation="{ row }">
          <div class="flex items-center gap-2">
            <ElButton
              type="primary"
              link
              size="small"
              @click="router.push(`/admin/training/sessions/${row.id}/monitor`)"
            >
              进入实时监控
            </ElButton>
            <ElButton
              type="info"
              link
              size="small"
              @click="
                router.push({ path: '/admin/training/kpi', query: { sessionId: String(row.id) } })
              "
            >
              指标
            </ElButton>
          </div>
        </template>
      </ArtTable>
    </ElCard>

    <ElDialog v-model="createVisible" title="新建实训场次" width="560px" destroy-on-close>
      <ElForm label-width="96px" size="small">
        <ElFormItem label="场次标题" required>
          <ElInput
            v-model="createForm.title"
            placeholder="如：2026 年冬季新员工结业考核（系统组）"
          />
        </ElFormItem>
        <ElFormItem label="题库版本" required>
          <ElSelect
            v-model="createForm.bankRowId"
            placeholder="仅可选择已发布题库版本"
            style="width: 100%"
          >
            <ElOption
              v-for="bank in publishedBanks"
              :key="bank.rowId"
              :label="`${bank.bankId} v${bank.version}（已发布）`"
              :value="bank.rowId"
            />
          </ElSelect>
        </ElFormItem>
        <div class="grid grid-cols-2 gap-x-3">
          <ElFormItem label="卷别" required>
            <ElRadioGroup v-model="createForm.paper">
              <ElRadioButton value="A">A 卷</ElRadioButton>
              <ElRadioButton value="B">B 卷</ElRadioButton>
            </ElRadioGroup>
          </ElFormItem>
          <ElFormItem label="模式" required>
            <ElSelect v-model="createForm.mode" style="width: 100%">
              <ElOption label="练习模式 (practice)" value="practice" />
              <ElOption label="结业考核 (graduation)" value="graduation" />
              <ElOption label="复训任务 (retrain)" value="retrain" />
            </ElSelect>
          </ElFormItem>
          <ElFormItem label="阶段目的">
            <ElSelect v-model="createForm.purpose" style="width: 100%">
              <ElOption label="前测 (pre)" value="pre" />
              <ElOption label="结业 (post)" value="post" />
              <ElOption label="复训 (retest)" value="retest" />
            </ElSelect>
          </ElFormItem>
          <ElFormItem label="实验分组">
            <ElSelect
              v-model="createForm.groupLabel"
              clearable
              placeholder="可选"
              style="width: 100%"
            >
              <ElOption label="系统组 (treatment)" value="treatment" />
              <ElOption label="对照组 (control)" value="control" />
            </ElSelect>
          </ElFormItem>
        </div>
        <ElFormItem label="参训学员" required>
          <ElSelect
            v-model="createForm.traineeIds"
            multiple
            filterable
            placeholder="选择学员账号（自动为每人按所选卷别生成 8 张答卷）"
            style="width: 100%"
          >
            <ElOption
              v-for="user in trainees"
              :key="user.id"
              :label="`${user.displayName || user.username} (${user.username})`"
              :value="user.id"
            />
          </ElSelect>
        </ElFormItem>
      </ElForm>
      <template #footer>
        <ElButton @click="createVisible = false">取消</ElButton>
        <ElButton type="primary" :loading="creating" @click="submitCreate">创建场次</ElButton>
      </template>
    </ElDialog>
  </div>
</template>

<script setup lang="ts">
  import { computed, onMounted, ref } from 'vue'
  import { useRouter } from 'vue-router'
  import { ElMessage } from 'element-plus'
  import { useTable } from '@/hooks/core/useTable'
  import {
    createTrainingSession,
    fetchTrainingBanks,
    fetchTrainingSessions,
    fetchTrainingTrainees,
    type TrainingBankRow,
    type TrainingPaperCode,
    type TrainingSessionMode,
    type TrainingSessionPurpose
  } from '@/api/training'

  const router = useRouter()

  const MODE_LABEL: Record<string, string> = {
    practice: '练习模式',
    graduation: '结业考核',
    retrain: '复训任务'
  }

  const draftFilters = ref({
    mode: '',
    purpose: '',
    groupLabel: '',
    status: ''
  })

  const searchItems = [
    {
      key: 'mode',
      label: '模式',
      type: 'select' as const,
      props: {
        clearable: true,
        placeholder: '全部模式',
        options: [
          { label: '练习模式', value: 'practice' },
          { label: '结业考核', value: 'graduation' },
          { label: '复训任务', value: 'retrain' }
        ]
      }
    },
    {
      key: 'purpose',
      label: '阶段',
      type: 'select' as const,
      props: {
        clearable: true,
        placeholder: '全部阶段',
        options: [
          { label: '前测 (pre)', value: 'pre' },
          { label: '结业 (post)', value: 'post' },
          { label: '复训 (retest)', value: 'retest' }
        ]
      }
    },
    {
      key: 'groupLabel',
      label: '分组',
      type: 'select' as const,
      props: {
        clearable: true,
        placeholder: '全部分组',
        options: [
          { label: '系统组 (treatment)', value: 'treatment' },
          { label: '对照组 (control)', value: 'control' }
        ]
      }
    },
    {
      key: 'status',
      label: '状态',
      type: 'input' as const,
      props: { clearable: true, placeholder: '如 active / closed' }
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
      apiFn: fetchTrainingSessions,
      apiParams: { current: 1, size: 20 },
      columnsFactory: () => [
        { prop: 'id', label: 'ID', width: 70 },
        { prop: 'title', label: '场次标题', minWidth: 200 },
        { prop: 'mode', label: '模式', width: 100, useSlot: true },
        { prop: 'purpose', label: '阶段', width: 84 },
        { prop: 'groupLabel', label: '分组', width: 96 },
        { prop: 'bankVersion', label: '题库版本', width: 96 },
        { prop: 'progress', label: '交卷进度', width: 120, useSlot: true },
        { prop: 'createdAt', label: '创建时间', width: 160, useSlot: true },
        { prop: 'operation', label: '操作', width: 160, fixed: 'right', useSlot: true }
      ]
    }
  })

  const createVisible = ref(false)
  const creating = ref(false)
  const publishedBanks = ref<TrainingBankRow[]>([])
  const trainees = ref<Array<{ id: string | number; username: string; displayName?: string }>>([])
  const createForm = ref({
    title: '',
    bankRowId: undefined as number | undefined,
    paper: 'A' as TrainingPaperCode,
    mode: 'graduation' as TrainingSessionMode,
    purpose: 'post' as TrainingSessionPurpose,
    groupLabel: 'treatment',
    traineeIds: [] as Array<string | number>
  })

  const canSubmitCreate = computed(
    () =>
      Boolean(createForm.value.title.trim()) &&
      Boolean(createForm.value.bankRowId) &&
      createForm.value.traineeIds.length > 0
  )

  function formatTime(ts?: number | null): string {
    if (!ts) return '-'
    return new Date(ts).toLocaleString('zh-CN', { hour12: false })
  }

  function handleSearch() {
    // T-315 F（P1）：替换参数后显式取数。
    replaceSearchParams({
      mode: draftFilters.value.mode || undefined,
      purpose: draftFilters.value.purpose || undefined,
      groupLabel: draftFilters.value.groupLabel || undefined,
      status: draftFilters.value.status.trim() || undefined
    })
    void getData()
  }

  function handleReset() {
    draftFilters.value = { mode: '', purpose: '', groupLabel: '', status: '' }
    resetSearchParams()
  }

  async function openCreateDialog() {
    createVisible.value = true
    // T-315 E（P0-6）：题库与学员候选分别加载、分别兜底——学员列表走实训域只读接口
    //（普通教员可用），不再依赖系统用户管理接口（admin 专用，普通教员 403）。
    try {
      const bankRes = await fetchTrainingBanks({ current: 1, size: 100, status: 'published' })
      publishedBanks.value = (bankRes.records || []).filter((b) => b.status === 'published')
      if (!createForm.value.bankRowId && publishedBanks.value.length > 0) {
        createForm.value.bankRowId = publishedBanks.value[0].rowId
      }
    } catch {
      publishedBanks.value = []
      ElMessage.error('题库列表加载失败，请稍后重试')
    }
    try {
      const traineeRes = await fetchTrainingTrainees({ size: 500 })
      trainees.value = traineeRes.records || []
    } catch {
      trainees.value = []
      ElMessage.error('参训学员列表加载失败，请稍后重试')
    }
  }

  async function submitCreate() {
    if (!canSubmitCreate.value) {
      ElMessage.warning('请填写场次标题、选择已发布题库并至少勾选 1 名参训学员')
      return
    }
    creating.value = true
    try {
      const title = createForm.value.title.trim()
      const created = await createTrainingSession({
        title,
        bankRowId: createForm.value.bankRowId!,
        paper: createForm.value.paper,
        mode: createForm.value.mode,
        purpose: createForm.value.purpose,
        groupLabel: createForm.value.groupLabel || '',
        traineeIds: createForm.value.traineeIds
      })
      ElMessage.success(`场次「${title}」已创建（共 ${created.sheets} 份答卷）`)
      createVisible.value = false
      createForm.value.title = ''
      refreshData()
      router.push(`/admin/training/sessions/${created.sessionId}/monitor`)
    } finally {
      creating.value = false
    }
  }

  onMounted(() => {
    void refreshData()
  })
</script>

<style scoped lang="scss">
  .training-sessions-page {
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
</style>

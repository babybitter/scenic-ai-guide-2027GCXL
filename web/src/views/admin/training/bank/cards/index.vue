<template>
  <div class="training-cards-page">
    <ElAlert
      type="info"
      :closable="false"
      class="mb-3"
      title="在这里维护每个模拟游客咨询情景题目（游客首问、追问条件、参考资料依据及首次回答/总时限）。已发布题库为只读保护，修改需先在「题库版本管理」克隆新版本。"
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
          <div class="flex flex-wrap items-center gap-2">
            <h1 class="text-lg font-semibold">{{ $t('app.navTrainingCards') }}</h1>
            <ElButton
              type="primary"
              size="small"
              :disabled="!canCreateInCurrentBank"
              @click="openCreate"
            >
              新增题卡
            </ElButton>
            <ElButton size="small" plain @click="importDialogVisible = true"
              >导入题库文件</ElButton
            >
            <ElButton
              size="small"
              plain
              :disabled="!draftFilters.bankRowId"
              @click="handleExportBank"
            >
              导出当前题库
            </ElButton>
            <ElTag v-if="selectedBank && !canCreateInCurrentBank" type="warning" size="small">
              当前题库已{{
                selectedBank.status === 'published' ? '发布' : '归档'
              }}（只读，请克隆新版本后修改）
            </ElTag>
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
        <template #paper="{ row }">
          <ElTag size="small" :type="row.paper === 'A' ? 'info' : 'primary'"
            >{{ row.paper }} 卷</ElTag
          >
        </template>

        <template #scenarioCode="{ row }">
          <span>{{ SCENARIO_LABEL[row.scenarioCode] || row.scenarioCode }}</span>
        </template>

        <template #evidence="{ row }">
          <ElTag
            size="small"
            :type="(row.validEvidenceCount ?? 0) < (row.evidenceCount ?? 0) ? 'warning' : 'success'"
          >
            {{ row.validEvidenceCount ?? 0 }}/{{ row.evidenceCount ?? 0 }}
          </ElTag>
        </template>

        <template #bankStatus="{ row }">
          <ElTag size="small" :type="BANK_STATUS_TYPE[row.bankStatus || 'draft']">
            {{ BANK_STATUS_LABEL[row.bankStatus || 'draft'] }}
          </ElTag>
        </template>

        <template #status="{ row }">
          <ElSwitch
            :model-value="row.status === 'enabled'"
            size="small"
            :disabled="row.bankStatus === 'published' || row.bankStatus === 'archived'"
            @change="toggleCardStatus(row, Boolean($event))"
          />
        </template>

        <template #operation="{ row }">
          <ArtButtonTable
            type="view"
            @click="
              openEditor(
                row,
                row.bankStatus === 'published' || row.bankStatus === 'archived' ? 'view' : 'edit'
              )
            "
          />
        </template>
      </ArtTable>
    </ElCard>

    <CardEditor
      v-model:visible="editorVisible"
      :mode="editorMode"
      :bank-row-id="activeBankRowId"
      :bank-status="selectedBank?.status || 'draft'"
      :card-id="editingCardId"
      @saved="refreshData"
    />

    <ElDialog
      v-model="importDialogVisible"
      title="批量导入题库文件"
      width="560px"
      destroy-on-close
    >
      <div class="flex flex-col gap-3">
        <input type="file" accept=".json,application/json" @change="onSelectJsonFile" />
        <ElInput
          v-model="importJsonText"
          type="textarea"
          :rows="10"
          placeholder="选择题库文件，或直接粘贴题库文件内容"
        />
      </div>
      <template #footer>
        <ElButton @click="importDialogVisible = false">取消</ElButton>
        <ElButton type="primary" :loading="importing" @click="submitImport">开始导入</ElButton>
      </template>
    </ElDialog>
  </div>
</template>

<script setup lang="ts">
  import { computed, onMounted, ref } from 'vue'
  import { ElMessage } from 'element-plus'
  import { useTable } from '@/hooks/core/useTable'
  import {
    exportTrainingBank,
    fetchTrainingBanks,
    fetchTrainingCards,
    importTrainingBank,
    updateTrainingCardStatus,
    type TrainingBankRow,
    type TrainingCardRow
  } from '@/api/training'
  import CardEditor from '@/components/training/CardEditor.vue'

  const SCENARIO_LABEL: Record<string, string> = {
    fact_clarify: '事实口径澄清',
    source_conflict: '双来源资料冲突',
    info_gap: '现有资料信息缺失',
    route_constraint: '游览路线与条件约束'
  }

  const BANK_STATUS_LABEL: Record<string, string> = {
    draft: '草稿',
    validated: '已校验',
    published: '已发布',
    archived: '已归档'
  }

  const BANK_STATUS_TYPE: Record<string, 'info' | 'warning' | 'success' | 'danger'> = {
    draft: 'info',
    validated: 'warning',
    published: 'success',
    archived: 'danger'
  }

  const banks = ref<TrainingBankRow[]>([])
  const draftFilters = ref({
    bankRowId: undefined as number | undefined,
    paper: '',
    scenarioCode: '',
    status: '',
    keyword: ''
  })

  const editorVisible = ref(false)
  const editorMode = ref<'create' | 'edit' | 'view'>('create')
  const editingCardId = ref<number | null>(null)
  const importDialogVisible = ref(false)
  const importJsonText = ref('')
  const importing = ref(false)

  const selectedBank = computed(
    () => banks.value.find((b) => b.rowId === draftFilters.value.bankRowId) || null
  )
  const canCreateInCurrentBank = computed(() => {
    if (!selectedBank.value)
      return banks.value.some((b) => b.status === 'draft' || b.status === 'validated')
    return selectedBank.value.status === 'draft' || selectedBank.value.status === 'validated'
  })
  const activeBankRowId = computed(() => {
    if (draftFilters.value.bankRowId) return draftFilters.value.bankRowId
    const mutable = banks.value.find((b) => b.status === 'draft' || b.status === 'validated')
    return mutable?.rowId ?? banks.value[0]?.rowId ?? null
  })

  const searchItems = computed(() => [
    {
      key: 'bankRowId',
      label: '题库版本',
      type: 'select' as const,
      props: {
        clearable: true,
        placeholder: '全部版本',
        options: banks.value.map((b) => ({
          label: `${b.bankId} v${b.version} (${BANK_STATUS_LABEL[b.status] || b.status})`,
          value: b.rowId
        }))
      }
    },
    {
      key: 'paper',
      label: '卷别',
      type: 'select' as const,
      props: {
        clearable: true,
        placeholder: '全部卷别',
        options: [
          { label: 'A 卷（练习/基线）', value: 'A' },
          { label: 'B 卷（结业/复训）', value: 'B' }
        ]
      }
    },
    {
      key: 'scenarioCode',
      label: '场景类型',
      type: 'select' as const,
      props: {
        clearable: true,
        placeholder: '全部场景',
        options: Object.entries(SCENARIO_LABEL).map(([value, label]) => ({ value, label }))
      }
    },
    {
      key: 'status',
      label: '题卡状态',
      type: 'select' as const,
      props: {
        clearable: true,
        placeholder: '全部状态',
        options: [
          { label: '启用', value: 'enabled' },
          { label: '停用', value: 'disabled' },
          { label: '草稿', value: 'draft' }
        ]
      }
    },
    {
      key: 'keyword',
      label: '关键词',
      type: 'input' as const,
      props: { clearable: true, placeholder: '按编号或标题搜索' }
    }
  ])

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
      apiFn: fetchTrainingCards,
      apiParams: { current: 1, size: 20 },
      columnsFactory: () => [
        { prop: 'cardCode', label: '题卡编号', minWidth: 100 },
        { prop: 'paper', label: '卷别', width: 82, useSlot: true },
        { prop: 'scenarioCode', label: '场景类型', minWidth: 120, useSlot: true },
        { prop: 'title', label: '标题', minWidth: 200 },
        { prop: 'targetObject', label: '目标对象', minWidth: 120 },
        { prop: 'difficulty', label: '难度', width: 70 },
        { prop: 'evidence', label: '证据有效', width: 96, useSlot: true },
        { prop: 'bankStatus', label: '题库状态', width: 96, useSlot: true },
        { prop: 'status', label: '启用', width: 80, useSlot: true },
        { prop: 'operation', label: '操作', width: 84, fixed: 'right', useSlot: true }
      ]
    }
  })

  async function loadBanks() {
    try {
      const res = await fetchTrainingBanks({ current: 1, size: 100 })
      banks.value = res.records || []
      if (!draftFilters.value.bankRowId && banks.value.length > 0) {
        draftFilters.value.bankRowId = banks.value[0].rowId
      }
    } catch {
      banks.value = []
    }
  }

  function handleSearch() {
    // T-315 F（P1）：replaceSearchParams 只替换参数不发请求，随后显式 getData() 首页取数。
    replaceSearchParams({
      bankRowId: draftFilters.value.bankRowId,
      paper: draftFilters.value.paper || undefined,
      scenarioCode: draftFilters.value.scenarioCode || undefined,
      status: draftFilters.value.status || undefined,
      keyword: draftFilters.value.keyword.trim() || undefined
    })
    void getData()
  }

  function handleReset() {
    draftFilters.value.paper = ''
    draftFilters.value.scenarioCode = ''
    draftFilters.value.status = ''
    draftFilters.value.keyword = ''
    resetSearchParams()
  }

  function openCreate() {
    editorMode.value = 'create'
    editingCardId.value = null
    editorVisible.value = true
  }

  function openEditor(row: TrainingCardRow, mode: 'edit' | 'view') {
    editorMode.value = mode
    editingCardId.value = row.id
    editorVisible.value = true
  }

  async function toggleCardStatus(row: TrainingCardRow, enabled: boolean) {
    try {
      await updateTrainingCardStatus(row.id, enabled ? 'enabled' : 'disabled')
      ElMessage.success('题卡状态已更新')
      refreshData()
    } catch {
      // 统一请求拦截器已提示错误
    }
  }

  function onSelectJsonFile(event: Event) {
    const input = event.target as HTMLInputElement
    const file = input.files?.[0]
    if (!file) return
    const reader = new FileReader()
    reader.onload = () => {
      importJsonText.value = String(reader.result || '')
    }
    reader.readAsText(file, 'utf-8')
  }

  async function submitImport() {
    let parsed: Record<string, unknown>
    try {
      parsed = JSON.parse(importJsonText.value)
    } catch {
      ElMessage.error('题库文件格式不正确，请检查后重试')
      return
    }
    importing.value = true
    try {
      const res = await importTrainingBank(parsed)
      ElMessage.success(`已导入题库 ${res.bankId}@${res.version}（共 ${res.cards} 张题卡）`)
      importDialogVisible.value = false
      importJsonText.value = ''
      await loadBanks()
      refreshData()
    } finally {
      importing.value = false
    }
  }

  async function handleExportBank() {
    if (!draftFilters.value.bankRowId) return
    const exported = await exportTrainingBank(draftFilters.value.bankRowId)
    const blob = new Blob([JSON.stringify(exported, null, 2)], {
      type: 'application/json;charset=utf-8'
    })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `training-bank-${draftFilters.value.bankRowId}.json`
    link.click()
    URL.revokeObjectURL(url)
  }

  onMounted(async () => {
    await loadBanks()
  })
</script>

<style scoped lang="scss">
  .training-cards-page {
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
</style>

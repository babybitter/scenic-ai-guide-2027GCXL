<template>
  <div class="training-sessions-page">
    <ElAlert
      type="info"
      :closable="false"
      class="mb-3"
      title="教员操作流程：准备情景题目 → 发布题库版本 → 创建实训场次并安排学员 → 进入实时监控跟踪进度 → 答卷复核签发成绩 → 查看成绩分析并安排复训。"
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

    <ElDialog v-model="createVisible" title="新建实训场次" width="min(560px, 94vw)" destroy-on-close>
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
            :loading="optionsLoading"
            no-data-text="暂无已发布题库，请先在题库版本页发布"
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
              <ElOption label="自主练习（交卷后立即查看参考评分）" value="practice" />
              <ElOption label="结业考核（教员双评签发后公布正式成绩）" value="graduation" />
              <ElOption label="针对性复训（巩固薄弱能力）" value="retrain" />
            </ElSelect>
          </ElFormItem>
          <ElFormItem label="阶段目的">
            <ElSelect v-model="createForm.purpose" style="width: 100%">
              <ElOption label="基线测（训练前）" value="pre" />
              <ElOption label="结业测（培训后）" value="post" />
              <ElOption label="复训测（针对性复练）" value="retest" />
            </ElSelect>
          </ElFormItem>
          <ElFormItem label="实验分组">
            <ElSelect
              v-model="createForm.groupLabel"
              clearable
              placeholder="可选"
              style="width: 100%"
            >
              <ElOption label="数字人实训系统组" value="treatment" />
              <ElOption label="传统带教对照组" value="control" />
            </ElSelect>
          </ElFormItem>
        </div>
        <ElFormItem label="评分方案" required>
          <ElSelect v-model="createForm.profileId" :loading="optionsLoading" style="width: 100%">
            <ElOption
              v-for="profile in profiles"
              :key="profile.profileId"
              :label="profile.name + ' · v' + profile.profileVersion"
              :value="profile.profileId"
            />
          </ElSelect>
        </ElFormItem>
        <ElFormItem label="参训学员" required>
          <ElSelect
            v-model="createForm.traineeIds"
            :loading="optionsLoading"
            no-data-text="暂无启用的学员账号"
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
    fetchTrainingScoringProfiles,
    type TrainingScoringProfile,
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
  const profiles = ref<TrainingScoringProfile[]>([])
  const optionsLoading = ref(false)
  const selectedProfile = computed(() =>
    profiles.value.find((profile) => profile.profileId === createForm.value.profileId)
  )
  const publishedBanks = ref<TrainingBankRow[]>([])
  const trainees = ref<Array<{ id: string | number; username: string; displayName?: string }>>([])
  const createForm = ref({
    title: '',
    profileId: 'default',
    bankRowId: undefined as number | undefined,
    paper: 'A' as TrainingPaperCode,
    mode: 'graduation' as TrainingSessionMode,
    purpose: 'post' as TrainingSessionPurpose,
    groupLabel: 'treatment',
    traineeIds: [] as Array<string | number>
  })

  const canSubmitCreate = computed(
    () =>
      !optionsLoading.value &&
      Boolean(selectedProfile.value) &&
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
    if (optionsLoading.value) return
    optionsLoading.value = true
    try {
      const [banks, users, rules] = await Promise.allSettled([
        fetchTrainingBanks({ current: 1, size: 100, status: 'published' }),
        fetchTrainingTrainees({ size: 500 }),
        fetchTrainingScoringProfiles()
      ])
      publishedBanks.value =
        banks.status === 'fulfilled'
          ? banks.value.records.filter((bank) => bank.status === 'published')
          : []
      trainees.value = users.status === 'fulfilled' ? users.value.records : []
      profiles.value = rules.status === 'fulfilled' ? rules.value.profiles : []
      if (banks.status === 'rejected') ElMessage.error('题库列表加载失败，请重试')
      if (users.status === 'rejected') ElMessage.error('参训学员加载失败，请重试')
      if (rules.status === 'rejected') ElMessage.error('评分方案加载失败，请重试')
      const form = createForm.value
      if (!publishedBanks.value.some((bank) => bank.rowId === form.bankRowId)) {
        form.bankRowId = publishedBanks.value[0]?.rowId
      }
      if (!selectedProfile.value) form.profileId = profiles.value[0]?.profileId || ''
      form.traineeIds = form.traineeIds.filter((id) => trainees.value.some((u) => u.id === id))
    } finally {
      optionsLoading.value = false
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
        settings: {
          scoringProfileId: selectedProfile.value!.profileId,
          scoringProfileVersion: selectedProfile.value!.profileVersion
        },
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

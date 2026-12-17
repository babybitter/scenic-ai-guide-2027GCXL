<template>
  <div class="training-versions-page">
    <ElAlert
      type="info"
      :closable="false"
      class="mb-3"
      title="管理不同版本的情景题库：草稿校验通过后方可发布用于建场考核；发布后内容永久冻结，保障不同批次考核口径可比。"
    />
    <div v-if="publishedResult" class="mb-3">
      <ArtResultPage
        type="success"
        title="题库版本发布成功"
        :message="`已冻结内容哈希 ${publishedResult.contentHash.slice(0, 16)}... 并写入两份登记资料快照，后续场次可直接绑定该版本。`"
        icon-code="ri:checkbox-circle-line"
      >
        <template #default>
          <div class="flex justify-center gap-3 mt-4">
            <ElButton type="primary" @click="publishedResult = null">返回版本列表</ElButton>
            <ElButton plain @click="router.push('/admin/training/bank/cards')"
              >前往题卡管理</ElButton
            >
          </div>
        </template>
      </ArtResultPage>
    </div>

    <template v-else>
      <ElCard class="art-table-card" shadow="never">
        <!-- T-315 F（P1）：版本页补齐 ArtSearchBar 四段式骨架（状态筛选）。 -->
        <ArtSearchBar
          v-model="draftFilters"
          :items="[
            {
              key: 'status',
              label: '状态',
              type: 'select',
              props: { placeholder: '全部状态', clearable: true },
              options: [
                { label: '草稿', value: 'draft' },
                { label: '已校验', value: 'validated' },
                { label: '已发布', value: 'published' },
                { label: '已归档', value: 'archived' }
              ]
            }
          ]"
          @search="handleSearch"
          @reset="handleReset"
        />
        <ArtTableHeader
          v-model:columns="columnChecks"
          :loading="loading"
          layout="refresh,size,fullscreen,columns,settings"
          @refresh="refreshData"
        >
          <template #left>
            <div class="flex flex-wrap items-center gap-2">
              <h1 class="text-lg font-semibold">{{ $t('app.navTrainingVersions') }}</h1>
              <ElButton type="primary" size="small" plain @click="openDiff">
                版本逐卡对比
              </ElButton>
            </div>
          </template>
        </ArtTableHeader>

        <ArtTable
          :columns="columns"
          :data="data"
          :loading="loading"
          row-key="rowId"
          :pagination="pagination"
          @pagination:current-change="handleCurrentChange"
          @pagination:size-change="handleSizeChange"
        >
          <template #version="{ row }">
            <strong>v{{ row.version }}</strong>
          </template>

          <template #status="{ row }">
            <ElTag size="small" :type="STATUS_TYPE[row.status]">
              {{ STATUS_LABEL[row.status] || row.status }}
            </ElTag>
          </template>

          <template #contentHash="{ row }">
            <ElTooltip v-if="row.contentHash" :content="row.contentHash" placement="top">
              <code class="text-xs">{{ row.contentHash.slice(0, 8) }}</code>
            </ElTooltip>
            <span v-else class="text-xs text-gray-400">未生成</span>
          </template>

          <template #evidence="{ row }">
            <ElTag
              size="small"
              :type="
                (row.validEvidenceCount ?? 0) < (row.totalEvidenceCount ?? 0)
                  ? 'warning'
                  : 'success'
              "
            >
              {{ row.validEvidenceCount ?? 0 }}/{{ row.totalEvidenceCount ?? 0 }}
            </ElTag>
          </template>

          <template #publishedAt="{ row }">
            <span class="text-xs">{{ formatTime(row.publishedAt) }}</span>
          </template>

          <template #operation="{ row }">
            <div class="flex flex-wrap gap-1">
              <ElButton
                v-if="row.status === 'draft' || row.status === 'validated'"
                type="primary"
                link
                size="small"
                @click="handleValidate(row)"
              >
                校验
              </ElButton>
              <ElButton
                v-if="row.status === 'validated' || row.status === 'draft'"
                type="success"
                link
                size="small"
                :disabled="!canPublish(row)"
                @click="confirmPublish(row)"
              >
                发布
              </ElButton>
              <ElButton type="primary" link size="small" @click="openClone(row)">
                克隆新版本
              </ElButton>
              <ElButton
                v-if="row.status === 'published'"
                type="danger"
                link
                size="small"
                @click="handleArchive(row)"
              >
                归档
              </ElButton>
              <ElButton type="info" link size="small" @click="handleExport(row)"> 导出 </ElButton>
            </div>
          </template>
        </ArtTable>
      </ElCard>

      <div class="mt-3 grid grid-cols-1 gap-3 lg:grid-cols-12">
        <div class="lg:col-span-5">
          <ArtTimelineListCard
            title="版本变更记录"
            subtitle="按创建时间倒序展示题库版本演进"
            :list="timelineItems"
            :max-count="6"
          />
        </div>
        <div class="lg:col-span-7">
          <ElCard shadow="never">
            <template #header>
              <div class="flex items-center justify-between">
                <span class="font-medium">双版本逐卡差异对比</span>
                <ElTag size="small" type="info">支持题卡字段与证据切片变更检测</ElTag>
              </div>
            </template>
            <BankDiff :banks="data" />
          </ElCard>
        </div>
      </div>
    </template>

    <ElDialog v-model="cloneDialogVisible" title="克隆题库为新版本" width="460px" destroy-on-close>
      <ElForm label-width="96px" size="small">
        <ElFormItem label="源版本">
          <span>{{ cloneSource ? `${cloneSource.bankId} v${cloneSource.version}` : '-' }}</span>
        </ElFormItem>
        <ElFormItem label="新版本号" required>
          <ElInput v-model="cloneForm.nextVersion" placeholder="遵循 semver，如 1.0.1" />
        </ElFormItem>
        <ElFormItem label="变更说明">
          <ElInput
            v-model="cloneForm.changelog"
            type="textarea"
            :rows="3"
            placeholder="说明本版本修订内容"
          />
        </ElFormItem>
      </ElForm>
      <template #footer>
        <ElButton @click="cloneDialogVisible = false">取消</ElButton>
        <ElButton type="primary" :loading="submitting" @click="submitClone">创建草稿副本</ElButton>
      </template>
    </ElDialog>

    <ElDialog v-model="invalidDialogVisible" title="证据校验未通过（已禁止发布）" width="620px">
      <ElAlert
        type="error"
        show-icon
        :closable="false"
        class="mb-3"
        :title="`发现 ${invalidEvidenceList.length} 条失效或漂移证据，请修复后重新校验再发布。`"
      />
      <div class="invalid-list">
        <div v-for="(item, idx) in invalidEvidenceList" :key="idx" class="invalid-row">
          <ElTag type="danger" size="small">{{ item.cardCode || item.cardId }}</ElTag>
          <span class="text-xs">切片：{{ item.chunkId || '-' }}</span>
          <ElTag type="warning" size="small">{{ item.reason }}</ElTag>
        </div>
      </div>
      <template #footer>
        <ElButton type="primary" @click="invalidDialogVisible = false">我知道了</ElButton>
      </template>
    </ElDialog>
  </div>
</template>

<script setup lang="ts">
  import { computed, reactive, ref } from 'vue'
  import { useRouter } from 'vue-router'
  import { ElMessage, ElMessageBox } from 'element-plus'
  import { useTable } from '@/hooks/core/useTable'
  import {
    archiveTrainingBank,
    cloneTrainingBank,
    exportTrainingBank,
    fetchTrainingBanks,
    publishTrainingBank,
    validateTrainingBank,
    type TrainingBankRow
  } from '@/api/training'
  import BankDiff from '@/components/training/BankDiff.vue'

  const router = useRouter()

  const STATUS_LABEL: Record<string, string> = {
    draft: '草稿',
    validated: '已校验',
    published: '已发布',
    archived: '已归档'
  }

  const STATUS_TYPE: Record<string, 'info' | 'warning' | 'success' | 'danger'> = {
    draft: 'info',
    validated: 'warning',
    published: 'success',
    archived: 'danger'
  }

  const STATUS_COLOR: Record<string, string> = {
    draft: '#909399',
    validated: '#E6A23C',
    published: '#67C23A',
    archived: '#F56C6C'
  }

  const validationCache = reactive<
    Record<number, { checked: number; valid: number; invalid: Array<Record<string, unknown>> }>
  >({})
  const publishedResult = ref<{ contentHash: string; publishedAt: number } | null>(null)
  const cloneDialogVisible = ref(false)
  const cloneSource = ref<TrainingBankRow | null>(null)
  const cloneForm = reactive({ nextVersion: '', changelog: '' })
  const submitting = ref(false)
  const invalidDialogVisible = ref(false)
  const invalidEvidenceList = ref<Array<Record<string, unknown>>>([])

  // T-315 F：版本页状态筛选（ArtSearchBar 绑定模型）。
  const draftFilters = ref({ status: '' })

  function handleSearch() {
    replaceSearchParams({ status: draftFilters.value.status || undefined })
    void getData()
  }

  function handleReset() {
    draftFilters.value.status = ''
    replaceSearchParams({ status: undefined })
    void getData()
  }

  const {
    data,
    loading,
    pagination,
    handleCurrentChange,
    handleSizeChange,
    refreshData,
    replaceSearchParams,
    getData,
    columns,
    columnChecks
  } = useTable({
    core: {
      apiFn: fetchTrainingBanks,
      apiParams: { current: 1, size: 20 },
      columnsFactory: () => [
        { prop: 'bankId', label: '题库标识', minWidth: 160 },
        { prop: 'version', label: '版本号', width: 96, useSlot: true },
        { prop: 'status', label: '状态', width: 96, useSlot: true },
        { prop: 'contentHash', label: '内容哈希', width: 110, useSlot: true },
        { prop: 'evidence', label: '证据健康', width: 96, useSlot: true },
        { prop: 'changelog', label: '变更说明', minWidth: 180 },
        { prop: 'publishedAt', label: '发布时间', width: 160, useSlot: true },
        { prop: 'operation', label: '操作', width: 240, fixed: 'right', useSlot: true }
      ]
    }
  })

  const timelineItems = computed(() =>
    data.value.map((row) => ({
      time: formatTime(row.publishedAt || row.createdAt),
      status: STATUS_COLOR[row.status] || '#909399',
      content: `${row.bankId} v${row.version} [${STATUS_LABEL[row.status] || row.status}] ${row.changelog || '版本快照'}`,
      code: row.contentHash ? row.contentHash.slice(0, 8) : `#${row.rowId}`
    }))
  )

  function canPublish(row: TrainingBankRow): boolean {
    if (row.status === 'validated') return true
    const cached = validationCache[row.rowId]
    return Boolean(cached && cached.invalid.length === 0)
  }

  function formatTime(ts?: number | null): string {
    if (!ts) return '-'
    return new Date(ts).toLocaleString('zh-CN', { hour12: false })
  }

  function bumpSemver(version: string): string {
    const parts = version.split('.').map(Number)
    if (parts.length !== 3 || parts.some((n) => !Number.isInteger(n))) return `${version}.1`
    return `${parts[0]}.${parts[1]}.${parts[2] + 1}`
  }

  async function handleValidate(row: TrainingBankRow) {
    const res = await validateTrainingBank(row.rowId)
    validationCache[row.rowId] = res.evidence
    if (res.evidence.invalid.length > 0) {
      invalidEvidenceList.value = res.evidence.invalid
      invalidDialogVisible.value = true
    } else {
      ElMessage.success(
        `证据校验全部通过（${res.evidence.valid}/${res.evidence.checked}），现可发布`
      )
    }
    refreshData()
  }

  async function confirmPublish(row: TrainingBankRow) {
    try {
      await ElMessageBox.confirm(
        `确认发布 ${row.bankId} v${row.version}？发布前将再次复查全部证据切片，发布后自动计算内容哈希并冻结题卡为只读。`,
        '确认发布题库',
        { type: 'warning', confirmButtonText: '确认发布', cancelButtonText: '取消' }
      )
    } catch {
      return
    }
    try {
      const res = await publishTrainingBank(row.rowId)
      publishedResult.value = { contentHash: res.contentHash, publishedAt: res.publishedAt }
      refreshData()
    } catch (error: any) {
      const details = error?.response?.data?.error?.details
      if (Array.isArray(details) && details.length > 0) {
        invalidEvidenceList.value = details
        invalidDialogVisible.value = true
      }
    }
  }

  function openClone(row: TrainingBankRow) {
    cloneSource.value = row
    cloneForm.nextVersion = bumpSemver(row.version)
    cloneForm.changelog = ''
    cloneDialogVisible.value = true
  }

  function openDiff() {
    ElMessage.info('可直接在下方「双版本逐卡差异对比」中选择任意两个版本执行比对')
  }

  async function submitClone() {
    if (!cloneSource.value || !cloneForm.nextVersion.trim()) {
      ElMessage.warning('请输入合法的新版本号')
      return
    }
    submitting.value = true
    try {
      await cloneTrainingBank(
        cloneSource.value.rowId,
        cloneForm.nextVersion.trim(),
        cloneForm.changelog.trim()
      )
      ElMessage.success(`已克隆草稿版本 v${cloneForm.nextVersion.trim()}`)
      cloneDialogVisible.value = false
      refreshData()
    } finally {
      submitting.value = false
    }
  }

  async function handleArchive(row: TrainingBankRow) {
    try {
      await ElMessageBox.confirm(
        `确认归档 ${row.bankId} v${row.version}？归档后不可再用于新建场次。`,
        '确认归档',
        {
          type: 'warning'
        }
      )
    } catch {
      return
    }
    await archiveTrainingBank(row.rowId)
    ElMessage.success('题库版本已归档')
    refreshData()
  }

  async function handleExport(row: TrainingBankRow) {
    const exported = await exportTrainingBank(row.rowId)
    const blob = new Blob([JSON.stringify(exported, null, 2)], {
      type: 'application/json;charset=utf-8'
    })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `${row.bankId}-v${row.version}.json`
    link.click()
    URL.revokeObjectURL(url)
  }
</script>

<style scoped lang="scss">
  .training-versions-page {
    display: flex;
    flex-direction: column;
    gap: 12px;
  }

  .invalid-list {
    display: flex;
    flex-direction: column;
    gap: 8px;
    max-height: 320px;
    overflow-y: auto;
  }

  .invalid-row {
    display: flex;
    gap: 10px;
    align-items: center;
    padding: 8px 10px;
    background: var(--art-gray-100);
    border-radius: 6px;
  }
</style>

<template>
  <ElDrawer
    :model-value="visible"
    title="指派复训任务"
    size="640px"
    destroy-on-close
    @update:model-value="emit('update:visible', $event)"
  >
    <div v-loading="loadingMeta" class="flex flex-col gap-4">
      <ElAlert
        type="info"
        show-icon
        :closable="false"
        title="先选择同一位学员已签发成绩的答卷，系统会自动总结他/她主要失分在哪里，并推荐同类情景的练习题；您也可以按需调整练习题、训练重点和截止时间。"
      />

      <ElForm label-width="96px" size="small">
        <ElFormItem label="答卷范围">
          <ElRadioGroup v-model="onlyFailed" @change="loadCandidateSheets">
            <ElRadioButton :value="true">仅未达标答卷</ElRadioButton>
            <ElRadioButton :value="false">全部已出成绩答卷</ElRadioButton>
          </ElRadioGroup>
        </ElFormItem>

        <ElFormItem label="依据答卷" required>
          <ElSelect
            v-model="form.sourceSheetIds"
            multiple
            filterable
            placeholder="选择同一位学员的 1 份或多份已出成绩的答卷"
            style="width: 100%"
            @change="onSelectionChange"
          >
            <ElOption
              v-for="row in candidateSheets"
              :key="row.sheetId"
              :label="`答卷 #${row.sheetId} · 学员 ${row.traineeId} · ${row.sessionTitle ? `${row.sessionTitle} · ` : ''}${row.cardCode}（得分 ${row.finalTotal ?? '-'}${row.sheetPass === false ? ' · 未达标' : ' · 已达标'}）`"
              :value="row.sheetId"
            />
          </ElSelect>
        </ElFormItem>

        <ElFormItem label="练习题">
          <ElSelect
            v-model="form.assignedCardIds"
            multiple
            filterable
            clearable
            :loading="loadingCards"
            placeholder="不选则使用系统自动推荐的同类情景练习题"
            style="width: 100%"
          >
            <ElOption
              v-for="card in bankCards"
              :key="card.id"
              :label="`${card.title}（${card.cardCode}）`"
              :value="card.id"
            />
          </ElSelect>
        </ElFormItem>

        <ElFormItem label="截止时间">
          <ElDatePicker
            v-model="form.dueAt"
            type="datetime"
            value-format="x"
            placeholder="可选：设置复训截止时间"
            style="width: 100%"
          />
        </ElFormItem>

        <ElFormItem label="训练重点">
          <ElInput
            v-model="form.focus"
            type="textarea"
            :rows="2"
            placeholder="不填则由系统根据失分原因自动生成训练重点"
          />
        </ElFormItem>
      </ElForm>
    </div>

    <template #footer>
      <ElButton @click="emit('update:visible', false)">取消</ElButton>
      <ElButton type="primary" :loading="submitting" @click="submit">布置复训任务</ElButton>
    </template>
  </ElDrawer>
</template>

<script setup lang="ts">
  import { reactive, ref, watch } from 'vue'
  import { ElMessage } from 'element-plus'
  import {
    createTrainingRetrainTask,
    fetchPendingReviews,
    fetchTrainingBanks,
    fetchTrainingCards,
    fetchTrainingSessionDetail,
    type TrainingCardRow,
    type TrainingPendingReviewRow
  } from '@/api/training'

  const props = defineProps<{
    visible: boolean
  }>()

  const emit = defineEmits<{
    (e: 'update:visible', value: boolean): void
    (e: 'created'): void
  }>()

  const loadingMeta = ref(false)
  const loadingCards = ref(false)
  const onlyFailed = ref(true)
  const candidateSheets = ref<TrainingPendingReviewRow[]>([])
  const bankCards = ref<TrainingCardRow[]>([])
  const submitting = ref(false)

  const form = reactive({
    sourceSheetIds: [] as number[],
    assignedCardIds: [] as number[],
    focus: '',
    dueAt: '' as string
  })

  // T-315 E（P0-6）：候选分页拉取全部已签发卷（不再只取前 100 条），未达标按终评
  // sheetPass === false 精确筛选（不得用固定 7 分或版本字符串猜测）。
  const candidatePage = ref(1)
  const candidateTotal = ref(0)
  async function loadCandidateSheets() {
    loadingMeta.value = true
    try {
      const pageSize = 100
      const collected: TrainingPendingReviewRow[] = []
      let current = candidatePage.value
      // 最多翻 20 页（2000 份），按分页拉取 signed 答卷。
      for (let page = 0; page < 20; page += 1) {
        const reviewRes = await fetchPendingReviews({ current, size: pageSize, status: 'signed' })
        const records = reviewRes.records || []
        collected.push(...records)
        candidateTotal.value = reviewRes.total || collected.length
        if (records.length < pageSize || collected.length >= candidateTotal.value) break
        current += 1
      }
      candidateSheets.value = onlyFailed.value
        ? collected.filter((row) => row.sheetPass === false)
        : collected
    } catch {
      candidateSheets.value = []
    } finally {
      loadingMeta.value = false
    }
  }

  async function loadBankCardsForSession(sessionId: number) {
    loadingCards.value = true
    try {
      const detail = await fetchTrainingSessionDetail(sessionId)
      let bankRowId = detail.bankRowId
      if (!bankRowId && detail.bankVersion) {
        const bankRes = await fetchTrainingBanks({ current: 1, size: 50, status: 'published' })
        bankRowId = bankRes.records.find((b) => b.version === detail.bankVersion)?.rowId
      }
      if (!bankRowId) {
        bankCards.value = []
        return
      }
      const cardRes = await fetchTrainingCards({ bankRowId, size: 100 })
      bankCards.value = (cardRes.records || []).filter((c) => c.status !== 'disabled')
    } catch {
      bankCards.value = []
    } finally {
      loadingCards.value = false
    }
  }

  watch(
    () => props.visible,
    (open) => {
      if (open) {
        onlyFailed.value = true
        form.sourceSheetIds = []
        form.assignedCardIds = []
        form.focus = ''
        form.dueAt = ''
        bankCards.value = []
        void loadCandidateSheets()
      }
    }
  )

  function onSelectionChange(ids: number[]) {
    if (!ids.length) {
      bankCards.value = []
      return
    }
    const first = candidateSheets.value.find((r) => r.sheetId === ids[0])
    if (!first) return
    // 仅保留同一学员且同一场次的答卷，确保推荐与题库校验口径一致
    const sameTrainee = ids.filter((id) => {
      const row = candidateSheets.value.find((r) => r.sheetId === id)
      return row && row.traineeId === first.traineeId && row.sessionId === first.sessionId
    })
    if (sameTrainee.length !== ids.length) {
      form.sourceSheetIds = sameTrainee
      ElMessage.info('只能选择同一位学员在同一场次中的答卷，其他选项已自动移除')
    }
    void loadBankCardsForSession(first.sessionId)
  }

  async function submit() {
    if (form.sourceSheetIds.length === 0) {
      ElMessage.warning('请先选择至少 1 份答卷作为复训依据')
      return
    }
    const first = candidateSheets.value.find((r) => r.sheetId === form.sourceSheetIds[0])
    if (!first) return
    const dueAtNum = form.dueAt ? Number(form.dueAt) : null
    submitting.value = true
    try {
      const created = await createTrainingRetrainTask({
        sourceSessionId: first.sessionId,
        sourceSheetIds: form.sourceSheetIds,
        traineeId: first.traineeId,
        assignedCardIds: form.assignedCardIds.length > 0 ? form.assignedCardIds : undefined,
        focus: form.focus.trim() || undefined,
        dueAt: dueAtNum
      })
      ElMessage.success(
        `复训任务已布置给学员（共 ${created.recommendedCardIds.length} 道练习题），学员可在自己的「复训任务」中查看`
      )
      emit('created')
      emit('update:visible', false)
    } finally {
      submitting.value = false
    }
  }
</script>

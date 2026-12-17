<template>
  <ElCard shadow="never" class="dispose-panel">
    <template #header>
      <div class="flex items-center justify-between">
        <span class="text-sm font-semibold">资料核实与正式答复</span>
        <ElTag size="small" :type="stateTagType">{{ stateLabel }}</ElTag>
      </div>
    </template>

    <ElAlert
      v-if="isPreVerify"
      type="info"
      show-icon
      :closable="false"
      title="请先听取游客问题并提交第一次回答，随后将解锁资料核验、待核实登记、跨岗位转交与最终答复。"
    />

    <ElAlert
      v-else-if="state === 'SUBMITTED'"
      type="success"
      show-icon
      :closable="false"
      title="本答卷已正式交卷封存，不可再修改。请前往考核结果页查看成绩与改进建议。"
    />

    <ElAlert
      v-else-if="state === 'ABORTED'"
      type="error"
      show-icon
      :closable="false"
      title="本答卷已由教员中止，无法继续作答。"
    />

    <div v-else class="flex flex-col gap-4">
      <!-- 1. 待核登记与转交（VERIFY / DRAFT_CONFIRMED 允许） -->
      <div class="sub-grid">
        <div class="sub-card">
          <div class="sub-head">
            <span class="sub-title">登记需要进一步核实的问题</span>
            <ElTag v-if="pendingRegistered" size="small" type="success">已登记</ElTag>
          </div>
          <ElInput
            v-model="pendingForm.item"
            size="small"
            :disabled="!canSideDispose || submitting || pendingRegistered"
            placeholder="简要填写需要核实的事项（如：梵宫圣坛容纳人数官方口径）"
          />
          <div class="flex flex-wrap gap-2 mt-2">
            <ElSelect
              v-model="pendingForm.reasonCode"
              size="small"
              :disabled="!canSideDispose || submitting || pendingRegistered"
              placeholder="选择登记原因"
              style="flex: 1; min-width: 160px"
            >
              <ElOption label="不同资料中的说法不一致" value="source_conflict" />
              <ElOption label="现有资料不足以回答问题" value="materials_silent" />
              <ElOption label="当日临时或时效性信息需确认" value="time_sensitive" />
            </ElSelect>
            <ElInputNumber
              v-model="pendingForm.slaHours"
              size="small"
              :min="1"
              :max="72"
              :disabled="!canSideDispose || submitting || pendingRegistered"
              controls-position="right"
              style="width: 96px"
              title="承诺回复时限（小时）"
            />
            <ElButton
              size="small"
              type="primary"
              plain
              :disabled="
                !canSideDispose || submitting || pendingRegistered || !pendingForm.item.trim()
              "
              @click="handleRegisterPending"
            >
              提交登记
            </ElButton>
          </div>
        </div>

        <div class="sub-card">
          <div class="sub-head">
            <span class="sub-title">转交给景区相关岗位</span>
            <ElTag v-if="transferred" size="small" type="success">已转交</ElTag>
          </div>
          <div class="flex gap-2">
            <ElSelect
              v-model="transferTarget"
              size="small"
              filterable
              allow-create
              default-first-option
              clearable
              :disabled="!canSideDispose || submitting || transferred"
              placeholder="选择或输入转交岗位（如医务室、游客服务中心）"
              style="flex: 1"
            >
              <ElOption label="医务室（游客身体不适/紧急医疗）" value="医务室" />
              <ElOption label="游客服务中心（寄存/母婴/轮椅/失物）" value="游客服务中心" />
              <ElOption label="票务值班主管（团队票/退改签/特批）" value="票务值班主管" />
              <ElOption label="景区调度中心（临时演出/班车/客流）" value="景区调度中心" />
            </ElSelect>
            <ElButton
              size="small"
              type="warning"
              plain
              :disabled="!canSideDispose || submitting || transferred || !transferTarget.trim()"
              @click="handleTransfer"
            >
              确认转交
            </ElButton>
          </div>
        </div>
      </div>

      <!-- 2. 确认稿（VERIFY 解锁；DRAFT_CONFIRMED 允许修订退回 VERIFY） -->
      <div class="sub-card">
        <div class="sub-head">
          <span class="sub-title">步骤 1：整理并提交答复确认稿</span>
          <div class="flex items-center gap-2">
            <ElTag
              v-if="state === 'DRAFT_CONFIRMED' || state === 'FINAL_REPLIED'"
              size="small"
              type="success"
            >
              已确认
            </ElTag>
            <ElButton
              v-if="state === 'DRAFT_CONFIRMED'"
              size="small"
              plain
              :disabled="submitting"
              @click="emit('revise-draft')"
            >
              修订确认稿
            </ElButton>
          </div>
        </div>
        <ElInput
          v-model="draftText"
          type="textarea"
          :rows="3"
          :disabled="state !== 'VERIFY' || submitting"
          placeholder="结合核实后的景区资料，整理要向游客说明的事实、资料差异或待核实安排…"
          maxlength="800"
          show-word-limit
        />
        <div class="flex justify-end mt-2">
          <ElButton
            type="primary"
            size="small"
            :disabled="state !== 'VERIFY' || submitting || !draftText.trim()"
            :loading="submitting"
            @click="emit('confirm-draft', draftText.trim())"
          >
            提交确认稿
          </ElButton>
        </div>
      </div>

      <!-- 3. 最终答复（DRAFT_CONFIRMED 解锁；FINAL_REPLIED 允许重录或交卷） -->
      <div class="sub-card">
        <div class="sub-head">
          <span class="sub-title">步骤 2：提交最终答复并交卷</span>
          <ElButton
            v-if="state === 'FINAL_REPLIED'"
            size="small"
            plain
            :disabled="submitting"
            @click="emit('revise-final')"
          >
            修改最终答复
          </ElButton>
        </div>
        <ElInput
          v-model="finalText"
          type="textarea"
          :rows="3"
          :disabled="state !== 'DRAFT_CONFIRMED' || submitting"
          placeholder="确认稿提交后解锁：填写面向游客的规范最终答复…"
          maxlength="800"
          show-word-limit
        />
        <div class="flex flex-wrap items-center justify-between gap-2 mt-2">
          <span class="text-xs text-gray-400">
            {{
              state === 'FINAL_REPLIED'
                ? '最终答复已提交，请核对无误后点击「确认交卷」完成封存。'
                : '提交确认稿后方可填写并提交最终答复。'
            }}
          </span>
          <div class="flex items-center gap-2">
            <ElButton
              type="primary"
              size="small"
              :disabled="state !== 'DRAFT_CONFIRMED' || submitting || !finalText.trim()"
              :loading="submitting"
              @click="emit('submit-final', { text: finalText.trim(), modality: 'text' })"
            >
              提交最终答复
            </ElButton>
            <ElButton
              type="success"
              size="small"
              :disabled="state !== 'FINAL_REPLIED' || submitting"
              :loading="submitting"
              @click="confirmSubmitSheet"
            >
              确认交卷
            </ElButton>
          </div>
        </div>
      </div>
    </div>
  </ElCard>
</template>

<script setup lang="ts">
  import { computed, reactive, ref } from 'vue'
  import { ElMessageBox } from 'element-plus'
  import type { TrainingSheetState } from '@/api/training'

  const props = defineProps<{
    state: TrainingSheetState
    pendingRegistered?: boolean
    transferred?: boolean
    submitting?: boolean
  }>()

  const emit = defineEmits<{
    (e: 'register-pending', payload: { item: string; reasonCode: string; slaHours: number }): void
    (e: 'transfer', payload: { target: string }): void
    (e: 'confirm-draft', text: string): void
    (e: 'revise-draft'): void
    (e: 'submit-final', payload: { text: string; modality: 'voice' | 'text' }): void
    (e: 'revise-final'): void
    (e: 'submit-sheet'): void
  }>()

  const draftText = ref('')
  const finalText = ref('')
  const transferTarget = ref('')
  const pendingForm = reactive({
    item: '',
    reasonCode: 'source_conflict',
    slaHours: 24
  })

  const isPreVerify = computed(() =>
    ['INIT', 'QUESTION', 'AWAIT_FIRST_ANSWER', 'FOLLOWUP'].includes(props.state)
  )
  const canSideDispose = computed(() => ['VERIFY', 'DRAFT_CONFIRMED'].includes(props.state))

  const stateLabel = computed(() => {
    const map: Record<TrainingSheetState, string> = {
      INIT: '待开始',
      QUESTION: '听取问句',
      AWAIT_FIRST_ANSWER: '等待首答',
      FOLLOWUP: '游客追问',
      VERIFY: '查证与确认稿',
      DRAFT_CONFIRMED: '待最终答复',
      FINAL_REPLIED: '待确认交卷',
      SUBMITTED: '已交卷封存',
      ABORTED: '已中止'
    }
    return map[props.state] || props.state
  })

  const stateTagType = computed<'info' | 'warning' | 'primary' | 'success' | 'danger'>(() => {
    if (props.state === 'SUBMITTED') return 'success'
    if (props.state === 'ABORTED') return 'danger'
    if (['VERIFY', 'DRAFT_CONFIRMED', 'FINAL_REPLIED'].includes(props.state)) return 'warning'
    return 'info'
  })

  function handleRegisterPending() {
    const item = pendingForm.item.trim()
    if (!item) return
    emit('register-pending', {
      item,
      reasonCode: pendingForm.reasonCode.trim() || 'INFO_GAP',
      slaHours: pendingForm.slaHours || 24
    })
  }

  function handleTransfer() {
    const target = transferTarget.value.trim()
    if (!target) return
    // T-315 C：紧急性由服务端按冻结题卡的转交要求（expected.transfer.critical）判定，
    // 客户端不携带 critical 字段（学员视图不含评分敏感快照）。
    emit('transfer', { target })
  }

  async function confirmSubmitSheet() {
    try {
      await ElMessageBox.confirm(
        '交卷后本答卷与全部操作记录将立即封存，无法再修改或补录。确认交卷吗？',
        '确认交卷',
        { type: 'warning', confirmButtonText: '确认交卷', cancelButtonText: '继续检查' }
      )
      emit('submit-sheet')
    } catch {
      // 学员取消
    }
  }
</script>

<style scoped lang="scss">
  .sub-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 10px;
  }

  .sub-card {
    padding: 10px 12px;
    border: 1px solid var(--el-border-color-lighter);
    border-radius: 8px;
  }

  .sub-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-bottom: 8px;
  }

  .sub-title {
    font-size: 13px;
    font-weight: 600;
  }

  @media (width <= 960px) {
    .sub-grid {
      grid-template-columns: 1fr;
    }
  }
</style>

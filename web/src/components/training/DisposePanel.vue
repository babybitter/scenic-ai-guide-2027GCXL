<template>
  <ElCard shadow="never" class="dispose-panel">
    <template #header>
      <div class="flex items-center justify-between">
        <span class="text-sm font-semibold">处置与答复（按状态机逐步解锁）</span>
        <ElTag size="small" :type="stateTagType">{{ stateLabel }}</ElTag>
      </div>
    </template>

    <ElAlert
      v-if="isPreVerify"
      type="info"
      show-icon
      :closable="false"
      title="首答提交并完成核验准备后，将在此处解锁确认稿、待核登记、转交与最终答复。"
    />

    <ElAlert
      v-else-if="state === 'SUBMITTED'"
      type="success"
      show-icon
      :closable="false"
      title="本答卷已交卷封存，所有操作已锁定，可前往结果页查看成绩与时间线。"
    />

    <ElAlert
      v-else-if="state === 'ABORTED'"
      type="error"
      show-icon
      :closable="false"
      title="本答卷已由教员中止，禁止继续作答。"
    />

    <div v-else class="flex flex-col gap-4">
      <!-- 1. 待核登记与转交（VERIFY / DRAFT_CONFIRMED 允许） -->
      <div class="sub-grid">
        <div class="sub-card">
          <div class="sub-head">
            <span class="sub-title">待核事项登记</span>
            <ElTag v-if="pendingRegistered" size="small" type="success">已登记</ElTag>
          </div>
          <ElInput
            v-model="pendingForm.item"
            size="small"
            :disabled="!canSideDispose || submitting || pendingRegistered"
            placeholder="待核事项内容（如：老人团队票价特批）"
          />
          <div class="flex gap-2 mt-2">
            <ElInput
              v-model="pendingForm.reasonCode"
              size="small"
              :disabled="!canSideDispose || submitting || pendingRegistered"
              placeholder="原因码（如 POLICY_GAP）"
            />
            <ElInputNumber
              v-model="pendingForm.slaHours"
              size="small"
              :min="1"
              :max="72"
              :disabled="!canSideDispose || submitting || pendingRegistered"
              controls-position="right"
              style="width: 100px"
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
              登记
            </ElButton>
          </div>
        </div>

        <div class="sub-card">
          <div class="sub-head">
            <span class="sub-title">内部转交</span>
            <ElTag v-if="transferred" size="small" type="success">已转交</ElTag>
          </div>
          <div class="flex gap-2">
            <ElInput
              v-model="transferTarget"
              size="small"
              :disabled="!canSideDispose || submitting || transferred"
              placeholder="转交岗位/对象（如：票务值班主管）"
            />
            <ElButton
              size="small"
              type="warning"
              plain
              :disabled="!canSideDispose || submitting || transferred || !transferTarget.trim()"
              @click="handleTransfer"
            >
              转交
            </ElButton>
          </div>
        </div>
      </div>

      <!-- 2. 确认稿（VERIFY 解锁；DRAFT_CONFIRMED 允许修订退回 VERIFY） -->
      <div class="sub-card">
        <div class="sub-head">
          <span class="sub-title">步骤 1：确认稿（核实事实与口径后定稿）</span>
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
          placeholder="整理已核实事实、信源口径、待核事项与转交方案，提交确认稿…"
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
          <span class="sub-title">步骤 2：最终答复与交卷封存</span>
          <ElButton
            v-if="state === 'FINAL_REPLIED'"
            size="small"
            plain
            :disabled="submitting"
            @click="emit('revise-final')"
          >
            重录最终答复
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
    reasonCode: 'INFO_GAP',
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
        '交卷后答卷与事件链将立即计算 SHA-256 哈希封存，不可再修改或补录，确认交卷？',
        '二次确认交卷',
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

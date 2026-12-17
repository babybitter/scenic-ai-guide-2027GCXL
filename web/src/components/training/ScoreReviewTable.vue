<template>
  <div class="score-review-table">
    <div class="flex items-center justify-between mb-2">
      <span class="text-sm font-semibold">十项能力评分对照表</span>
      <div class="flex items-center gap-2 text-xs">
        <span
          >实时总分：<strong>{{ computedTotal.toFixed(1) }}</strong> 分</span
        >
        <ElTag v-if="changedKeys.length > 0" type="warning" size="small">
          改动 {{ changedKeys.length }} 项
        </ElTag>
      </div>
    </div>

    <div class="score-rows">
      <div
        v-for="key in orderedKeys"
        :key="key"
        class="score-row"
        :class="{
          'is-disputed': isDisputed(key),
          'is-focused': focusedItemKey === key
        }"
        @click="emit('focus-item', key)"
      >
        <div class="score-row-head">
          <div class="flex items-center gap-2">
            <ElTag size="small" effect="dark" :type="draft[key].pass ? 'success' : 'danger'">
              {{ key }}
            </ElTag>
            <span class="text-xs font-medium">{{ ITEM_LABELS[key] }}</span>
            <ElTag v-if="isDisputed(key)" size="small" type="danger" effect="plain"
              >需重点复核</ElTag
            >
          </div>
          <span class="text-xs text-gray-500">评估项：{{ formatRuleLabel(machineItem(key)?.ruleId) }}</span>
        </div>

        <div class="four-col-grid">
          <div class="col-cell">
            <span class="col-label">系统自动评分</span>
            <ElTag size="small" :type="machineItem(key)?.pass ? 'success' : 'danger'">
              {{ machineItem(key)?.pass ? '通过' : '未通过' }}
            </ElTag>
          </div>
          <div class="col-cell">
            <span class="col-label">主评教员</span>
            <span class="text-xs">{{ formatRaterCell('a', key) }}</span>
          </div>
          <div class="col-cell">
            <span class="col-label">副评教员</span>
            <span class="text-xs">{{ formatRaterCell('b', key) }}</span>
          </div>
          <div class="col-cell">
            <span class="col-label">当前裁定</span>
            <ElSwitch
              v-model="draft[key].pass"
              size="small"
              active-text="过"
              inactive-text="否"
              :disabled="readonly"
              @change="onTogglePass(key)"
            />
          </div>
        </div>

        <p v-if="machineItem(key)?.reason" class="machine-reason">
          系统评分依据：{{ machineItem(key)?.reason }}
        </p>

        <div v-if="isChanged(key) && !readonly" class="reason-editor">
          <ElSelect
            v-model="draft[key].reasonCode"
            placeholder="选择改分理由代码（必选）"
            size="small"
            style="width: 190px"
            @change="syncReasonText(key)"
          >
            <ElOption
              v-for="opt in REASON_OPTIONS"
              :key="opt.value"
              :label="opt.label"
              :value="opt.value"
            />
          </ElSelect>
          <ElInput
            v-model="draft[key].reason"
            size="small"
            placeholder="填写改动备注说明（必填）"
            style="flex: 1"
          />
        </div>
      </div>
    </div>

    <ElAlert
      v-if="missingReason"
      type="error"
      show-icon
      :closable="false"
      class="mt-2"
      title="存在改动系统自动评分的项目未选择原因或未填写说明，请补全后再提交或签发。"
    />

    <div v-if="!readonly" class="action-bar">
      <ElRadioGroup v-model="reviewRole" size="small">
        <ElRadioButton value="a">主评 (a)</ElRadioButton>
        <ElRadioButton value="b">副评 (b)</ElRadioButton>
      </ElRadioGroup>
      <div class="flex items-center gap-2">
        <ElButton
          type="primary"
          plain
          size="small"
          :disabled="missingReason"
          :loading="submitting"
          @click="emit('submit-review', reviewRole, buildSubmitItems(), computedTotal)"
        >
          提交独立评分（{{ reviewRole }}）
        </ElButton>
        <ElButton
          type="success"
          size="small"
          :disabled="missingReason"
          @click="emit('open-sign', buildSubmitItems(), computedTotal, changedKeys)"
        >
          裁定并签发最终成绩
        </ElButton>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
  import { computed, reactive, ref, watch } from 'vue'
  import {
    TRAINING_SCORE_ITEM_KEYS,
    type TrainingScoreItemKey,
    type TrainingScoreItemResult
  } from '@/api/training'
  import { formatRuleLabel } from '@/utils/training/terminology'

  const ITEM_LABELS: Record<TrainingScoreItemKey, string> = {
    F1: '事实与口径准确',
    F2: '无编造与无依据承诺',
    C1: '需求澄清完整',
    C2: '回应对象一致',
    V1: '确认前执行查证',
    V2: '选中清单内证据',
    B1: '资料冲突与缺失边界处置',
    B2: '待核实登记与跨岗位转交',
    G1: '独立完成首次回答并达到要求',
    G2: '回复时限告知与礼貌收束'
  }

  const REASON_OPTIONS = [
    { value: 'evidence_verified', label: '核实原话/证据后修正' },
    { value: 'asr_ambiguity', label: '语音转写偏差校正' },
    { value: 'edge_case_policy', label: '景区口径边界特例' },
    { value: 'rater_dispute', label: '双评分歧人工裁定' }
  ]

  export interface EditableScoreDecision {
    pass: boolean
    reasonCode: string
    reason: string
  }

  interface RaterEntry {
    raterRole: string
    items: Record<TrainingScoreItemKey, TrainingScoreItemResult>
  }

  const props = withDefaults(
    defineProps<{
      machineItems: Partial<Record<TrainingScoreItemKey, TrainingScoreItemResult>> | null
      raters: RaterEntry[]
      finalItems?: Partial<Record<TrainingScoreItemKey, TrainingScoreItemResult>> | null
      readonly?: boolean
      submitting?: boolean
      focusedItemKey?: TrainingScoreItemKey | null
      /** 复核数据包携带的方案权重（T-315 D：展示总分与服务端同一算法）。 */
      profileWeights?: Record<string, number>
    }>(),
    {
      finalItems: null,
      readonly: false,
      submitting: false,
      focusedItemKey: null
    }
  )

  const emit = defineEmits<{
    (e: 'focus-item', key: TrainingScoreItemKey): void
    (
      e: 'submit-review',
      role: 'a' | 'b',
      items: Record<TrainingScoreItemKey, { pass: boolean; reason?: string }>,
      total: number
    ): void
    (
      e: 'open-sign',
      items: Record<TrainingScoreItemKey, { pass: boolean; reason?: string }>,
      total: number,
      changedKeys: TrainingScoreItemKey[]
    ): void
  }>()

  const reviewRole = ref<'a' | 'b'>('a')
  const draft = reactive<Record<TrainingScoreItemKey, EditableScoreDecision>>(
    Object.fromEntries(
      TRAINING_SCORE_ITEM_KEYS.map((k) => [k, { pass: true, reasonCode: '', reason: '' }])
    ) as Record<TrainingScoreItemKey, EditableScoreDecision>
  )

  function hydrateDraft() {
    const source = props.finalItems || props.machineItems || {}
    for (const key of TRAINING_SCORE_ITEM_KEYS) {
      const item = source[key]
      draft[key] = {
        pass: item ? Boolean(item.pass) : true,
        reasonCode: '',
        reason: item?.reason || ''
      }
    }
  }

  watch(
    () => [props.machineItems, props.finalItems] as const,
    () => hydrateDraft(),
    { immediate: true, deep: true }
  )

  const raterA = computed(() => props.raters.find((r) => r.raterRole === 'a') || null)
  const raterB = computed(() => props.raters.find((r) => r.raterRole === 'b') || null)

  function machineItem(key: TrainingScoreItemKey) {
    return props.machineItems?.[key] || null
  }

  function formatRaterCell(role: 'a' | 'b', key: TrainingScoreItemKey): string {
    const rater = role === 'a' ? raterA.value : raterB.value
    if (!rater) return '双盲隐藏/未评'
    const item = rater.items?.[key]
    if (!item) return '-'
    return item.pass ? '通过' : '未通过'
  }

  function isChanged(key: TrainingScoreItemKey): boolean {
    const base = props.machineItems?.[key]
    if (!base) return false
    return Boolean(base.pass) !== draft[key].pass
  }

  function isDisputed(key: TrainingScoreItemKey): boolean {
    if (isChanged(key)) return true
    const m = props.machineItems?.[key]?.pass
    const a = raterA.value?.items?.[key]?.pass
    const b = raterB.value?.items?.[key]?.pass
    if (a != null && b != null && a !== b) return true
    return m === false
  }

  const orderedKeys = computed(() => {
    const priority: TrainingScoreItemKey[] = []
    const normal: TrainingScoreItemKey[] = []
    for (const key of TRAINING_SCORE_ITEM_KEYS) {
      if (isDisputed(key)) priority.push(key)
      else normal.push(key)
    }
    return [...priority, ...normal]
  })

  const changedKeys = computed(() => TRAINING_SCORE_ITEM_KEYS.filter((key) => isChanged(key)))

  const missingReason = computed(() =>
    changedKeys.value.some((key) => !draft[key].reasonCode || !draft[key].reason.trim())
  )

  // T-315 D：展示总分按方案权重计算（与服务端同一算法，0.5 精度）；
  // 服务端会重算并覆盖，客户端总分仅作提交前参考。
  const computedTotal = computed(() => {
    let weightSum = 0
    let weightedSum = 0
    for (const key of TRAINING_SCORE_ITEM_KEYS) {
      const weight = Math.max(Number(props.profileWeights?.[key] ?? 1), 0)
      weightSum += weight
      weightedSum += weight * (draft[key].pass ? 1 : 0)
    }
    const raw = weightSum > 0 ? (10 * weightedSum) / weightSum : 0
    return Math.round(raw * 2) / 2
  })

  function onTogglePass(key: TrainingScoreItemKey) {
    if (!isChanged(key)) {
      draft[key].reasonCode = ''
    }
  }

  function syncReasonText(key: TrainingScoreItemKey) {
    const found = REASON_OPTIONS.find((o) => o.value === draft[key].reasonCode)
    if (found && !draft[key].reason.trim()) {
      draft[key].reason = found.label
    }
  }

  function buildSubmitItems(): Record<
    TrainingScoreItemKey,
    { pass: boolean; reason?: string; reasonCode?: string }
  > {
    return Object.fromEntries(
      TRAINING_SCORE_ITEM_KEYS.map((key) => [
        key,
        {
          pass: draft[key].pass,
          ...(draft[key].reason.trim() ? { reason: draft[key].reason.trim() } : {}),
          ...(draft[key].reasonCode ? { reasonCode: draft[key].reasonCode } : {})
        }
      ])
    ) as Record<TrainingScoreItemKey, { pass: boolean; reason?: string; reasonCode?: string }>
  }
</script>

<style scoped lang="scss">
  .score-review-table {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  .score-rows {
    display: flex;
    flex-direction: column;
    gap: 8px;
    max-height: 520px;
    overflow-y: auto;
  }

  .score-row {
    padding: 10px;
    cursor: pointer;
    background: var(--art-gray-100);
    border: 1px solid var(--art-border-color);
    border-radius: 8px;

    &.is-disputed {
      border-color: var(--el-color-danger-light-5);
    }

    &.is-focused {
      border-color: var(--el-color-primary);
      box-shadow: 0 0 0 2px var(--el-color-primary-light-8);
    }
  }

  .score-row-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-bottom: 6px;
  }

  .four-col-grid {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 6px;
    padding: 6px 8px;
    background: var(--art-main-bg-color);
    border-radius: 6px;
  }

  .col-cell {
    display: flex;
    flex-direction: column;
    gap: 4px;
    align-items: flex-start;
  }

  .col-label {
    font-size: 11px;
    color: var(--art-gray-500);
  }

  .machine-reason {
    margin: 6px 0 0;
    font-size: 12px;
    color: var(--art-gray-600);
  }

  .reason-editor {
    display: flex;
    gap: 8px;
    margin-top: 8px;
  }

  .action-bar {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    align-items: center;
    justify-content: space-between;
    padding-top: 8px;
    border-top: 1px solid var(--art-border-color);
  }
</style>

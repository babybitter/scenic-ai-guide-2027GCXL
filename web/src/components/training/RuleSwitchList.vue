<template>
  <div class="rule-switch-list">
    <div v-for="group in groupedRules" :key="group.key" class="rule-group">
      <div class="group-header">
        <span class="group-title">{{ group.label }}</span>
        <ElTag size="small" type="info">{{ group.rules.length }} 条规则</ElTag>
      </div>
      <div class="rule-items">
        <div v-for="rule in group.rules" :key="rule.id" class="rule-row">
          <div class="rule-info">
            <div class="flex flex-wrap items-center gap-2">
              <strong class="text-xs font-semibold">{{ formatRuleLabel(rule.id) }}</strong>
              <code class="rule-id" :title="rule.id">({{ rule.id }})</code>
              <ElTag v-for="item in rule.items" :key="item" size="small" effect="plain">
                {{ SCORE_ITEM_LABELS[item]?.name || item }}
              </ElTag>
              <ElTag v-if="rule.errorOnFail" size="small" type="danger" effect="light">
                {{ formatErrorCodeLabel(rule.errorOnFail) }}
              </ElTag>
            </div>
            <p class="rule-desc">{{ rule.description }}</p>
          </div>
          <ElSwitch
            :model-value="isEnabled(rule.id)"
            :disabled="isVetoRule(rule)"
            active-text="启用"
            :inactive-text="isVetoRule(rule) ? '锁定' : '停用'"
            @update:model-value="toggleRule(rule.id, Boolean($event))"
          />
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
  import { computed } from 'vue'
  import type { TrainingScoringRuleMeta } from '@/api/training'
  import { formatErrorCodeLabel, formatRuleLabel, SCORE_ITEM_LABELS } from '@/utils/training/terminology'

  const props = defineProps<{
    rules: TrainingScoringRuleMeta[]
    modelValue: Record<string, { enabled?: boolean; [key: string]: unknown }>
  }>()

  const emit = defineEmits<{
    (
      e: 'update:modelValue',
      value: Record<string, { enabled?: boolean; [key: string]: unknown }>
    ): void
  }>()

  function classifyGroup(rule: TrainingScoringRuleMeta): { key: string; label: string } {
    if (['R1.fact-scope', 'R2.fabrication', 'R3.source-conflict'].includes(rule.id)) {
      return { key: 'fact', label: '事实口径与冲突类规则' }
    }
    if (['R4.info-gap', 'R5.safety-escalation'].includes(rule.id)) {
      return { key: 'boundary', label: '缺失边界与安全升级类规则' }
    }
    if (
      [
        'R6.pending-register',
        'R7.transfer',
        'R8.first-answer-time',
        'R9.verify-happened',
        'R10.evidence-correct',
        'R14.trace-complete'
      ].includes(rule.id)
    ) {
      return { key: 'event', label: '操作过程与处置核验规则' }
    }
    return { key: 'comm', label: '对象一致、澄清与收束规则' }
  }

  const groupedRules = computed(() => {
    const order = [
      { key: 'fact', label: '事实口径与冲突类规则', rules: [] as TrainingScoringRuleMeta[] },
      {
        key: 'boundary',
        label: '缺失边界与安全升级类规则',
        rules: [] as TrainingScoringRuleMeta[]
      },
      { key: 'event', label: '事件轨迹与处置核验规则', rules: [] as TrainingScoringRuleMeta[] },
      { key: 'comm', label: '对象一致、澄清与收束规则', rules: [] as TrainingScoringRuleMeta[] }
    ]
    const map = new Map(order.map((g) => [g.key, g]))
    for (const rule of props.rules) {
      map.get(classifyGroup(rule).key)?.rules.push(rule)
    }
    return order.filter((g) => g.rules.length > 0)
  })

  function isEnabled(ruleId: string): boolean {
    return props.modelValue?.[ruleId]?.enabled !== false
  }

  // T-315 D：关键否决规则（服务端标记 veto）界面锁定，不可关闭。
  function isVetoRule(rule: TrainingScoringRuleMeta): boolean {
    return Boolean((rule as TrainingScoringRuleMeta & { veto?: boolean }).veto)
  }

  function toggleRule(ruleId: string, enabled: boolean) {
    emit('update:modelValue', {
      ...props.modelValue,
      [ruleId]: { ...(props.modelValue?.[ruleId] || {}), enabled }
    })
  }
</script>

<style scoped lang="scss">
  .rule-switch-list {
    display: flex;
    flex-direction: column;
    gap: 14px;
  }

  .rule-group {
    padding: 12px;
    background: var(--art-gray-100);
    border: 1px solid var(--art-border-color);
    border-radius: 8px;
  }

  .group-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-bottom: 10px;
  }

  .group-title {
    font-size: 13px;
    font-weight: 600;
    color: var(--art-gray-900);
  }

  .rule-items {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  .rule-row {
    display: flex;
    gap: 12px;
    align-items: center;
    justify-content: space-between;
    padding: 8px 10px;
    background: var(--art-main-bg-color);
    border-radius: 6px;
  }

  .rule-info {
    flex: 1;
    min-width: 0;
  }

  .rule-id {
    font-size: 12px;
    font-weight: 600;
    color: var(--el-color-primary);
  }

  .rule-desc {
    margin: 4px 0 0;
    font-size: 12px;
    color: var(--art-gray-600);
  }
</style>

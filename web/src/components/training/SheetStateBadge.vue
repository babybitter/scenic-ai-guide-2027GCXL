<template>
  <ElTag :type="meta.type" :size="size" :effect="effect">
    {{ meta.label }}
  </ElTag>
</template>

<script setup lang="ts">
  import { computed } from 'vue'
  import type { TrainingSheetState } from '@/api/training'

  const STATE_META: Record<
    TrainingSheetState,
    { label: string; type: 'info' | 'warning' | 'primary' | 'success' | 'danger' }
  > = {
    INIT: { label: '待开始', type: 'info' },
    QUESTION: { label: '游客提问中', type: 'primary' },
    AWAIT_FIRST_ANSWER: { label: '等待首次回答', type: 'warning' },
    FOLLOWUP: { label: '游客追问中', type: 'warning' },
    VERIFY: { label: '资料核验与处置', type: 'primary' },
    DRAFT_CONFIRMED: { label: '已确认答复稿', type: 'primary' },
    FINAL_REPLIED: { label: '已提交最终答复', type: 'success' },
    SUBMITTED: { label: '已交卷封存', type: 'success' },
    ABORTED: { label: '已中止', type: 'danger' }
  }

  const props = withDefaults(
    defineProps<{
      state: TrainingSheetState | string
      size?: 'small' | 'default' | 'large'
      effect?: 'light' | 'dark' | 'plain'
    }>(),
    {
      size: 'small',
      effect: 'light'
    }
  )

  const meta = computed(
    () =>
      STATE_META[props.state as TrainingSheetState] || {
        label: String(props.state || '未知状态'),
        type: 'info' as const
      }
  )
</script>

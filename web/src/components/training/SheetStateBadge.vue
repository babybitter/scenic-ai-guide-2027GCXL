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
    INIT: { label: '未开始', type: 'info' },
    QUESTION: { label: '听题中', type: 'primary' },
    AWAIT_FIRST_ANSWER: { label: '待首答', type: 'warning' },
    FOLLOWUP: { label: '追问/澄清', type: 'warning' },
    VERIFY: { label: '资料查证', type: 'primary' },
    DRAFT_CONFIRMED: { label: '已确认稿', type: 'primary' },
    FINAL_REPLIED: { label: '已最终答复', type: 'success' },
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
        label: String(props.state || '未知'),
        type: 'info' as const
      }
  )
</script>

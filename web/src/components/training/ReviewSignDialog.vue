<template>
  <ElDialog
    :model-value="visible"
    title="二次确认：签发终评成绩"
    width="480px"
    destroy-on-close
    @update:model-value="emit('update:visible', $event)"
  >
    <div class="flex flex-col gap-3">
      <ElAlert
        type="warning"
        show-icon
        :closable="false"
        title="签发后答卷将永久锁定只读（不可再次评分或签发），并同步通知学员查看终评成绩及触发复训任务完成检测。"
      />
      <ElDescriptions :column="2" border size="small">
        <ElDescriptionsItem label="答卷编号">#{{ sheetId }}</ElDescriptionsItem>
        <ElDescriptionsItem label="终评总分">
          <strong>{{ total.toFixed(1) }}</strong> 分
        </ElDescriptionsItem>
        <ElDescriptionsItem label="改动机器项数">{{ changedKeys.length }} 项</ElDescriptionsItem>
        <ElDescriptionsItem label="关键错误一票否决">
          {{ criticalCodes.length > 0 ? criticalCodes.join('、') : '无关键错误' }}
        </ElDescriptionsItem>
      </ElDescriptions>
    </div>
    <template #footer>
      <ElButton @click="emit('update:visible', false)">取消</ElButton>
      <ElButton type="success" :loading="loading" @click="emit('confirm')">确认签发终评</ElButton>
    </template>
  </ElDialog>
</template>

<script setup lang="ts">
  import type { TrainingScoreItemKey } from '@/api/training'

  defineProps<{
    visible: boolean
    sheetId: number
    total: number
    changedKeys: TrainingScoreItemKey[]
    criticalCodes: string[]
    loading?: boolean
  }>()

  const emit = defineEmits<{
    (e: 'update:visible', value: boolean): void
    (e: 'confirm'): void
  }>()
</script>

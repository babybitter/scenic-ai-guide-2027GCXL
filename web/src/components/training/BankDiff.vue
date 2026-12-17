<template>
  <div class="bank-diff">
    <div class="diff-toolbar">
      <ElSelect v-model="fromId" placeholder="旧版本" size="small" style="width: 240px">
        <ElOption
          v-for="b in banks"
          :key="b.rowId"
          :label="`v${b.version}（${BANK_STATUS_LABELS[b.status] || b.status}）`"
          :value="b.rowId"
        />
      </ElSelect>
      <span class="diff-arrow">→</span>
      <ElSelect v-model="toId" placeholder="新版本" size="small" style="width: 240px">
        <ElOption
          v-for="b in banks"
          :key="b.rowId"
          :label="`v${b.version}（${BANK_STATUS_LABELS[b.status] || b.status}）`"
          :value="b.rowId"
        />
      </ElSelect>
      <ElButton type="primary" size="small" :loading="loading" @click="runDiff">
        对比两个版本
      </ElButton>
    </div>

    <div v-if="diffResult" class="diff-summary">
      <div class="summary-head">
        <span>
          对比 <strong>v{{ diffResult.from.version }}</strong> →
          <strong>v{{ diffResult.to.version }}</strong>
        </span>
        <div class="flex gap-2">
          <ElTag type="success" size="small">新增 {{ diffResult.added.length }}</ElTag>
          <ElTag type="warning" size="small">变更 {{ diffResult.changed.length }}</ElTag>
          <ElTag type="danger" size="small">删除 {{ diffResult.removed.length }}</ElTag>
        </div>
      </div>

      <div v-if="totalDiffCount === 0" class="diff-empty">
        两个版本的题目内容完全一致，没有任何差异。
      </div>

      <div v-else class="diff-columns">
        <div class="diff-col">
          <h4 class="col-title">新增题卡（{{ diffResult.added.length }}）</h4>
          <div v-if="diffResult.added.length === 0" class="col-empty">无</div>
          <div v-for="item in diffResult.added" :key="item.cardCode" class="diff-item is-added">
            <strong>{{ item.cardCode }}</strong>
            <span>{{ item.title }}</span>
            <ElTag size="small" type="info">{{ item.paper }} 卷</ElTag>
          </div>
        </div>

        <div class="diff-col">
          <h4 class="col-title">变更题卡（{{ diffResult.changed.length }}）</h4>
          <div v-if="diffResult.changed.length === 0" class="col-empty">无</div>
          <div v-for="item in diffResult.changed" :key="item.cardCode" class="diff-item is-changed">
            <strong>{{ item.cardCode }}</strong>
            <div class="flex flex-wrap gap-1 mt-1">
              <ElTag v-for="field in item.fields" :key="field" size="small" type="warning">
                {{ field }}
              </ElTag>
            </div>
          </div>
        </div>

        <div class="diff-col">
          <h4 class="col-title">删除题卡（{{ diffResult.removed.length }}）</h4>
          <div v-if="diffResult.removed.length === 0" class="col-empty">无</div>
          <div v-for="item in diffResult.removed" :key="item.cardCode" class="diff-item is-removed">
            <strong>{{ item.cardCode }}</strong>
            <span>{{ item.title }}</span>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
  import { computed, ref, watch } from 'vue'
  import { ElMessage } from 'element-plus'
  import { BANK_STATUS_LABELS } from '@/utils/training/terminology'
  import {
    fetchTrainingBankDiff,
    type TrainingBankDiffResult,
    type TrainingBankRow
  } from '@/api/training'

  const props = defineProps<{
    banks: TrainingBankRow[]
  }>()

  const fromId = ref<number | undefined>(undefined)
  const toId = ref<number | undefined>(undefined)
  const loading = ref(false)
  const diffResult = ref<TrainingBankDiffResult | null>(null)

  const totalDiffCount = computed(() => {
    if (!diffResult.value) return 0
    return (
      diffResult.value.added.length +
      diffResult.value.changed.length +
      diffResult.value.removed.length
    )
  })

  watch(
    () => props.banks,
    (list) => {
      if (list.length >= 2) {
        fromId.value = list[1].rowId
        toId.value = list[0].rowId
      } else if (list.length === 1) {
        fromId.value = list[0].rowId
        toId.value = list[0].rowId
      }
    },
    { immediate: true }
  )

  async function runDiff() {
    if (!fromId.value || !toId.value) {
      ElMessage.warning('请先选择要对比的新旧两个题库版本')
      return
    }
    loading.value = true
    try {
      diffResult.value = await fetchTrainingBankDiff(fromId.value, toId.value)
    } finally {
      loading.value = false
    }
  }
</script>

<style scoped lang="scss">
  .bank-diff {
    display: flex;
    flex-direction: column;
    gap: 12px;
  }

  .diff-toolbar {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    align-items: center;
  }

  .diff-arrow {
    font-weight: 600;
    color: var(--art-gray-500);
  }

  .diff-summary {
    display: flex;
    flex-direction: column;
    gap: 12px;
  }

  .summary-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    font-size: 13px;
  }

  .diff-empty {
    padding: 20px;
    font-size: 13px;
    color: var(--art-gray-500);
    text-align: center;
    background: var(--art-gray-100);
    border-radius: 8px;
  }

  .diff-columns {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 12px;
  }

  .diff-col {
    padding: 12px;
    background: var(--art-gray-100);
    border: 1px solid var(--art-border-color);
    border-radius: 8px;
  }

  .col-title {
    margin: 0 0 8px;
    font-size: 13px;
    font-weight: 600;
  }

  .col-empty {
    font-size: 12px;
    color: var(--art-gray-500);
  }

  .diff-item {
    display: flex;
    flex-direction: column;
    gap: 4px;
    padding: 8px;
    margin-bottom: 6px;
    font-size: 12px;
    background: var(--art-main-bg-color);
    border-left: 3px solid var(--art-border-color);
    border-radius: 4px;

    &.is-added {
      border-left-color: var(--el-color-success);
    }

    &.is-changed {
      border-left-color: var(--el-color-warning);
    }

    &.is-removed {
      border-left-color: var(--el-color-danger);
    }
  }
</style>

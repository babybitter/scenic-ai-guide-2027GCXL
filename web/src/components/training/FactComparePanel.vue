<template>
  <div class="fact-compare-panel">
    <div class="compare-toolbar">
      <ElInput
        v-model="targetObject"
        placeholder="输入比较对象，如：灵山大佛、九龙灌浴、梵宫圣坛"
        size="small"
        clearable
        style="width: 260px"
        @keyup.enter="runCompare"
      />
      <ElSelect v-model="materialPair" size="small" style="width: 170px">
        <ElOption label="来源甲 vs 来源乙 (A,B)" value="A,B" />
      </ElSelect>
      <ElButton type="primary" size="small" :loading="loading" @click="runCompare">
        双资料并排比较
      </ElButton>
    </div>

    <ElAlert v-if="errorMessage" type="warning" :title="errorMessage" show-icon :closable="false" />

    <div v-if="result" class="compare-body">
      <div v-if="result.conflicts.length > 0" class="conflict-box">
        <div class="section-head">
          <span class="section-title">自动检出疑似冲突（{{ result.conflicts.length }} 项）</span>
          <ElTag type="danger" size="small" effect="light">可一键登记为题卡冲突项</ElTag>
        </div>
        <div class="conflict-list">
          <div v-for="(conflict, idx) in result.conflicts" :key="idx" class="conflict-card">
            <div class="conflict-meta">
              <strong>{{ conflict.label || conflict.attribute }}</strong>
              <ElButton
                v-if="!readonly"
                type="primary"
                link
                size="small"
                @click="registerConflict(conflict)"
              >
                一键登记为冲突项
              </ElButton>
            </div>
            <div class="conflict-sides">
              <span>甲：{{ conflict.left.join(' / ') || '无' }}</span>
              <span>乙：{{ conflict.right.join(' / ') || '无' }}</span>
            </div>
          </div>
        </div>
      </div>

      <div class="materials-grid">
        <div v-for="code in materialCodes" :key="code" class="material-col">
          <div class="col-head">
            <span>来源{{ code === 'A' ? '甲' : '乙' }}（{{ code }}）</span>
            <ElTag size="small" type="info"
              >{{ result.materials[code]?.chunkCount || 0 }} 条切片</ElTag
            >
          </div>
          <div v-if="!result.materials[code]?.factSentences?.length" class="col-empty">
            当前资料未检索到含数值/规则的事实句。
          </div>
          <ul v-else class="sentence-list">
            <li
              v-for="(item, index) in result.materials[code].factSentences"
              :key="index"
              class="sentence-item"
            >
              <span>{{ item.text }}</span>
              <ElButton
                v-if="!readonly"
                type="primary"
                link
                size="small"
                @click="copySentence(item.text, code)"
              >
                填入
              </ElButton>
            </li>
          </ul>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
  import { computed, ref, watch } from 'vue'
  import { ElMessage } from 'element-plus'
  import { fetchTrainingFactCompare, type TrainingFactCompareResult } from '@/api/training'

  const props = withDefaults(
    defineProps<{
      defaultObject?: string
      readonly?: boolean
    }>(),
    {
      defaultObject: '',
      readonly: false
    }
  )

  const emit = defineEmits<{
    (
      e: 'register-conflict',
      payload: { field: string; value_A: string; value_B: string; note: string }
    ): void
    (e: 'pick-fact', payload: { material: string; text: string }): void
  }>()

  const targetObject = ref(props.defaultObject)
  const materialPair = ref('A,B')
  const loading = ref(false)
  const errorMessage = ref('')
  const result = ref<TrainingFactCompareResult | null>(null)

  const materialCodes = computed(() =>
    materialPair.value
      .split(',')
      .map((item) => item.trim().toUpperCase())
      .filter(Boolean)
  )

  watch(
    () => props.defaultObject,
    (val) => {
      if (val && !targetObject.value) targetObject.value = val
    }
  )

  async function runCompare() {
    const object = targetObject.value.trim()
    if (!object) {
      errorMessage.value = '请先输入比较对象名称。'
      return
    }
    loading.value = true
    errorMessage.value = ''
    try {
      result.value = await fetchTrainingFactCompare({
        object,
        materials: materialPair.value,
        limit: 8
      })
    } catch (error: any) {
      errorMessage.value = error?.message || '双资料事实比较失败，请先确认已登记资料来源甲/乙。'
    } finally {
      loading.value = false
    }
  }

  function registerConflict(conflict: {
    label?: string
    attribute: string
    left: string[]
    right: string[]
  }) {
    emit('register-conflict', {
      field: conflict.label || conflict.attribute,
      value_A: conflict.left.join('；'),
      value_B: conflict.right.join('；'),
      note: '由双资料事实并排比较自动检出'
    })
    ElMessage.success('已填入题卡冲突项')
  }

  function copySentence(text: string, material: string) {
    emit('pick-fact', { material, text })
    ElMessage.success(`已填入期望事实（来源${material === 'A' ? '甲' : '乙'}）`)
  }
</script>

<style scoped lang="scss">
  .fact-compare-panel {
    display: flex;
    flex-direction: column;
    gap: 12px;
  }

  .compare-toolbar {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    align-items: center;
  }

  .compare-body {
    display: flex;
    flex-direction: column;
    gap: 12px;
  }

  .conflict-box {
    padding: 12px;
    background: var(--el-color-danger-light-9);
    border: 1px solid var(--el-color-danger-light-5);
    border-radius: 8px;
  }

  .section-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-bottom: 8px;
  }

  .section-title {
    font-size: 13px;
    font-weight: 600;
    color: var(--el-color-danger);
  }

  .conflict-list {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  .conflict-card {
    padding: 8px 10px;
    background: var(--art-main-bg-color);
    border-radius: 6px;
  }

  .conflict-meta {
    display: flex;
    align-items: center;
    justify-content: space-between;
    font-size: 13px;
  }

  .conflict-sides {
    display: flex;
    flex-wrap: wrap;
    gap: 16px;
    margin-top: 4px;
    font-size: 12px;
    color: var(--art-gray-700);
  }

  .materials-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 12px;
  }

  .material-col {
    padding: 12px;
    background: var(--art-gray-100);
    border: 1px solid var(--art-border-color);
    border-radius: 8px;
  }

  .col-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-bottom: 8px;
    font-size: 13px;
    font-weight: 600;
  }

  .col-empty {
    padding: 16px 0;
    font-size: 12px;
    color: var(--art-gray-500);
    text-align: center;
  }

  .sentence-list {
    display: flex;
    flex-direction: column;
    gap: 6px;
    max-height: 240px;
    padding: 0;
    margin: 0;
    overflow-y: auto;
    list-style: none;
  }

  .sentence-item {
    display: flex;
    gap: 8px;
    align-items: flex-start;
    justify-content: space-between;
    padding: 6px 8px;
    font-size: 12px;
    line-height: 1.5;
    background: var(--art-main-bg-color);
    border-radius: 6px;
  }
</style>

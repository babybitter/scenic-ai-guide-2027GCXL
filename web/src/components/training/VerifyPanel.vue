<template>
  <ElCard shadow="never" class="verify-panel">
    <template #header>
      <div class="flex items-center justify-between">
        <div class="flex items-center gap-2">
          <span class="text-sm font-semibold">资料查证与证据篮</span>
          <ElBadge :value="basket.length" :hidden="basket.length === 0" type="primary" />
        </div>
        <ElTag size="small" :type="enabled ? 'success' : 'info'">
          {{ enabled ? `已检索 ${retrievalCount} 次` : '首答后解锁' }}
        </ElTag>
      </div>
    </template>

    <ElTabs v-model="activeMaterial" @tab-change="onTabChange">
      <ElTabPane v-for="mat in openMaterials" :key="mat" :label="materialLabel(mat)" :name="mat" />
    </ElTabs>

    <div class="search-row">
      <ElInput
        v-model="query"
        size="small"
        clearable
        :disabled="!enabled || searching"
        placeholder="输入关键词检索限定开放资料（如：门票、优惠政策、梵宫开放时间）"
        @keyup.enter="runSearch"
      />
      <ElButton
        type="primary"
        size="small"
        :disabled="!enabled || !query.trim()"
        :loading="searching"
        @click="runSearch"
      >
        检索资料
      </ElButton>
    </div>

    <ElAlert
      v-if="!enabled"
      type="info"
      show-icon
      :closable="false"
      title="请先完成首答提交，系统将自动解锁资料查证与证据采集功能。"
    />

    <template v-else>
      <div v-if="results.length > 0" class="result-list">
        <div v-for="chunk in results" :key="chunk.chunkId" class="result-item">
          <div class="result-head">
            <div class="flex items-center gap-2">
              <ElTag size="small" type="info">来源{{ chunk.materialCode }}</ElTag>
              <span class="font-medium text-xs">{{ chunk.title }}</span>
              <span v-if="chunk.sectionPath" class="text-xs text-gray-400">
                / {{ chunk.sectionPath }}
              </span>
            </div>
            <ElButton
              size="small"
              :type="isInBasket(chunk.chunkId) ? 'success' : 'primary'"
              plain
              @click="toggleEvidence(chunk)"
            >
              {{ isInBasket(chunk.chunkId) ? '移出证据篮' : '加入证据篮' }}
            </ElButton>
          </div>
          <p class="result-content">{{ chunk.content }}</p>
        </div>
      </div>
      <ElEmpty
        v-else
        :description="searched ? '未命中相关切片，请更换关键词' : '请输入关键词检索本卡限定资料'"
        :image-size="48"
      />

      <div v-if="basket.length > 0" class="basket-box">
        <div class="text-xs font-semibold mb-2"
          >已选证据篮（{{ basket.length }} 条，将随复核证据展示）</div
        >
        <div class="flex flex-wrap gap-2">
          <ElTag
            v-for="item in basket"
            :key="item.chunkId"
            closable
            type="success"
            size="small"
            @close="removeFromBasket(item.chunkId)"
          >
            [{{ item.materialCode }}] {{ item.title }}
          </ElTag>
        </div>
      </div>
    </template>
  </ElCard>
</template>

<script setup lang="ts">
  import { computed, ref } from 'vue'
  import { ElMessage } from 'element-plus'
  import {
    searchTrainingMaterials,
    type TrainingSearchChunk,
    type TrainingSheetState
  } from '@/api/training'

  const SEARCH_STATES: TrainingSheetState[] = [
    'AWAIT_FIRST_ANSWER',
    'FOLLOWUP',
    'VERIFY',
    'DRAFT_CONFIRMED'
  ]

  const props = defineProps<{
    sheetId: number
    state: TrainingSheetState
    openMaterials?: string[]
    retrievalCount?: number
  }>()

  const emit = defineEmits<{
    (e: 'material-open', materialCode: string): void
    (e: 'evidence-select', chunk: TrainingSearchChunk): void
    (e: 'searched', retrievalCount: number): void
  }>()

  const enabled = computed(() => SEARCH_STATES.includes(props.state))
  const materials = computed(() =>
    props.openMaterials && props.openMaterials.length > 0 ? props.openMaterials : ['A', 'B']
  )
  const activeMaterial = ref(materials.value[0] || 'A')
  const query = ref('')
  const searching = ref(false)
  const searched = ref(false)
  const results = ref<TrainingSearchChunk[]>([])
  const basket = ref<TrainingSearchChunk[]>([])

  function materialLabel(code: string): string {
    return code === 'A' ? '来源甲 (A)' : code === 'B' ? '来源乙 (B)' : `来源 ${code}`
  }

  function onTabChange(name: string | number) {
    emit('material-open', String(name))
  }

  async function runSearch() {
    const q = query.value.trim()
    if (!q || !enabled.value || searching.value) return
    searching.value = true
    try {
      const res = await searchTrainingMaterials(props.sheetId, { query: q, limit: 6 })
      results.value = res.results || []
      searched.value = true
      emit('searched', res.retrievalCount)
    } finally {
      searching.value = false
    }
  }

  function isInBasket(chunkId: string): boolean {
    return basket.value.some((item) => item.chunkId === chunkId)
  }

  function toggleEvidence(chunk: TrainingSearchChunk) {
    if (isInBasket(chunk.chunkId)) {
      removeFromBasket(chunk.chunkId)
      return
    }
    basket.value.push(chunk)
    emit('evidence-select', chunk)
    ElMessage.success(`已将切片「${chunk.title}」加入证据篮`)
  }

  function removeFromBasket(chunkId: string) {
    basket.value = basket.value.filter((item) => item.chunkId !== chunkId)
  }

  defineExpose({ basket })
</script>

<style scoped lang="scss">
  .search-row {
    display: flex;
    gap: 8px;
    align-items: center;
    margin-bottom: 12px;
  }

  .result-list {
    display: flex;
    flex-direction: column;
    gap: 8px;
    max-height: 220px;
    overflow-y: auto;
  }

  .result-item {
    padding: 10px 12px;
    border: 1px solid var(--el-border-color-lighter);
    border-radius: 8px;
  }

  .result-head {
    display: flex;
    gap: 8px;
    align-items: center;
    justify-content: space-between;
    margin-bottom: 6px;
  }

  .result-content {
    margin: 0;
    font-size: 12px;
    line-height: 1.6;
    color: var(--art-gray-700);
    white-space: pre-wrap;
  }

  .basket-box {
    padding: 10px 12px;
    margin-top: 10px;
    background: var(--art-gray-100);
    border-radius: 8px;
  }
</style>

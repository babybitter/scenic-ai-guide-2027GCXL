<template>
  <div class="evidence-picker">
    <div class="picker-header">
      <div>
        <h3 class="picker-title">证据切片绑定（{{ modelValue.length }} 条）</h3>
        <p class="picker-sub"
          >支持按资料代号添加切片编号与章节标题；系统保存时自动解析激活切片并冻结内容哈希。</p
        >
      </div>
      <ElButton v-if="!readonly" type="primary" plain size="small" @click="addEmptyRow">
        新增证据切片
      </ElButton>
    </div>

    <ElAlert
      v-if="invalidCount > 0"
      type="warning"
      show-icon
      :closable="false"
      class="mb-3"
      :title="`检测到 ${invalidCount} 条已过期或失效证据（已标黄），请核对切片编号或章节标题后重新保存校验。`"
    />

    <div v-if="modelValue.length === 0" class="picker-empty">
      暂未绑定证据切片（信息缺失类题卡允许零证据）。
    </div>

    <div v-else class="evidence-list">
      <div
        v-for="(item, index) in modelValue"
        :key="`${item.doc}-${item.chunkId}-${index}`"
        class="evidence-row"
        :class="{ 'is-invalid': item.isValid === false }"
      >
        <div class="row-grid">
          <ElSelect
            v-model="item.doc"
            placeholder="资料"
            size="small"
            style="width: 96px"
            :disabled="readonly"
            @change="emitUpdate"
          >
            <ElOption label="来源甲 (A)" value="A" />
            <ElOption label="来源乙 (B)" value="B" />
          </ElSelect>
          <ElInput
            v-model="item.chunkId"
            placeholder="切片编号，如 chunk_guide_13_035"
            size="small"
            :disabled="readonly"
            @input="emitUpdate"
          />
          <ElInput
            v-model="item.section"
            placeholder="章节标题（用于切片回链）"
            size="small"
            :disabled="readonly"
            @input="emitUpdate"
          />
          <ElInput
            v-model="item.supportsText"
            placeholder="支持事实键，逗号分隔"
            size="small"
            :disabled="readonly"
            @input="emitUpdate"
          />
          <div class="row-actions">
            <ElTag v-if="item.isValid === false" type="warning" size="small" effect="dark"
              >已过期</ElTag
            >
            <ElTag v-else-if="item.isValid === true" type="success" size="small">有效</ElTag>
            <ElTag v-else type="info" size="small">待校验</ElTag>
            <ElButton v-if="!readonly" type="danger" link size="small" @click="removeRow(index)">
              移除
            </ElButton>
          </div>
        </div>
        <div v-if="item.snapshotChunkHash" class="row-hash">
          快照哈希：<code>{{ item.snapshotChunkHash.slice(0, 16) }}...</code>
        </div>
      </div>
    </div>
  </div>
</template>

<script lang="ts">
  import type { TrainingEvidenceItem } from '@/api/training'

  export interface EditableEvidenceItem {
    doc: 'A' | 'B'
    chunkId: string
    section: string
    supportsText: string
    snapshotChunkHash?: string | null
    isValid?: boolean
  }

  export function mapTrainingEvidenceToEditable(
    items: TrainingEvidenceItem[] = []
  ): EditableEvidenceItem[] {
    return items.map((item) => ({
      doc: ((item.materialCode || item.doc || 'A').toUpperCase() === 'B' ? 'B' : 'A') as 'A' | 'B',
      chunkId: String(item.chunkId || item.chunk_id || ''),
      section: String(item.sectionTitle || item.section || ''),
      supportsText: Array.isArray(item.supports) ? item.supports.join(', ') : '',
      snapshotChunkHash: item.snapshotChunkHash ?? null,
      isValid: item.isValid
    }))
  }
</script>

<script setup lang="ts">
  import { computed } from 'vue'

  const props = withDefaults(
    defineProps<{
      modelValue: EditableEvidenceItem[]
      readonly?: boolean
    }>(),
    {
      readonly: false
    }
  )

  const emit = defineEmits<{
    (e: 'update:modelValue', value: EditableEvidenceItem[]): void
  }>()

  const invalidCount = computed(
    () => props.modelValue.filter((item) => item.isValid === false).length
  )

  function emitUpdate() {
    emit('update:modelValue', [...props.modelValue])
  }

  function addEmptyRow() {
    emit('update:modelValue', [
      ...props.modelValue,
      { doc: 'A', chunkId: '', section: '', supportsText: '' }
    ])
  }

  function removeRow(index: number) {
    const next = props.modelValue.filter((_, idx) => idx !== index)
    emit('update:modelValue', next)
  }
</script>

<style scoped lang="scss">
  .evidence-picker {
    display: flex;
    flex-direction: column;
    gap: 12px;
  }

  .picker-header {
    display: flex;
    gap: 12px;
    align-items: center;
    justify-content: space-between;
  }

  .picker-title {
    margin: 0;
    font-size: 14px;
    font-weight: 600;
    color: var(--art-gray-900);
  }

  .picker-sub {
    margin: 4px 0 0;
    font-size: 12px;
    color: var(--art-gray-500);
  }

  .picker-empty {
    padding: 20px;
    font-size: 13px;
    color: var(--art-gray-500);
    text-align: center;
    background: var(--art-gray-100);
    border: 1px dashed var(--art-border-color);
    border-radius: 8px;
  }

  .evidence-list {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  .evidence-row {
    padding: 10px 12px;
    background: var(--art-main-bg-color);
    border: 1px solid var(--art-border-color);
    border-radius: 8px;

    &.is-invalid {
      background: var(--el-color-warning-light-9);
      border-color: var(--el-color-warning);
    }
  }

  .row-grid {
    display: grid;
    grid-template-columns: 110px 1.2fr 1.1fr 1fr auto;
    gap: 8px;
    align-items: center;
  }

  .row-actions {
    display: flex;
    gap: 6px;
    align-items: center;
  }

  .row-hash {
    margin-top: 6px;
    font-size: 12px;
    color: var(--art-gray-500);
  }
</style>

<template>
  <div class="training-timeline">
    <div class="timeline-head">
      <span class="timeline-title">作答过程时间线</span>
      <ElTag size="small" type="info">{{ displayedEvents.length }} 条事件</ElTag>
    </div>

    <div v-if="displayedEvents.length === 0" class="timeline-empty"> 暂无可展示的行为事件。 </div>

    <div v-else class="timeline-list">
      <div
        v-for="item in displayedEvents"
        :key="item.seq"
        class="timeline-node"
        :class="{
          'is-active': activeSeq === item.seq,
          'is-key': Boolean(keyNodeMeta(item.type)),
          'is-hint': item.type === 'HINT_SHOW'
        }"
        @click="emit('select-event', item)"
      >
        <div class="node-rail">
          <span
            class="node-dot"
            :style="{ background: keyNodeMeta(item.type)?.color || '#909399' }"
          >
            {{ keyNodeMeta(item.type)?.icon || '·' }}
          </span>
        </div>
        <div class="node-body">
          <div class="node-top">
            <span class="node-type">{{ keyNodeMeta(item.type)?.label || item.type }}</span>
            <span class="node-time">{{ formatMs(item.clientTMs) }}</span>
          </div>
          <div class="node-meta">
            <span class="node-seq">第 {{ item.seq }} 步</span>
            <span>{{ formatActorLabel(item.actor) }}</span>
            <span v-if="formatTargetLabel(item.target, item.type)" class="node-target">
              {{ formatTargetLabel(item.target, item.type) }}
            </span>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
  import { computed } from 'vue'
  import type { TrainingEventItem } from '@/api/training'
  import { formatEventTypeLabel } from '@/utils/training/terminology'

  const ACTOR_LABELS: Record<string, string> = {
    trainee: '学员',
    visitor_digital_human: '数字人游客',
    system: '系统',
    instructor: '教员'
  }

  const KEY_NODE_MAP: Record<string, { label: string; icon: string; color: string }> = {
    FIRST_ANSWER: { label: '提交首次回答', icon: '①', color: '#409EFF' },
    FU_TRIGGER: { label: '游客追问', icon: '②', color: '#E6A23C' },
    DRAFT_CONFIRM: { label: '确认答复稿', icon: '③', color: '#36CFC9' },
    PEND_REGISTER: { label: '登记待核实事项', icon: '④', color: '#9254DE' },
    TRANSFER: { label: '跨岗位转交', icon: '⑤', color: '#F56C6C' },
    FINAL_REPLY_SUBMIT: { label: '提交最终答复', icon: '⑥', color: '#67C23A' },
    SUBMIT: { label: '交卷封存', icon: '⑦', color: '#2F54EB' }
  }

  const props = withDefaults(
    defineProps<{
      events: TrainingEventItem[]
      activeSeq?: number | null
      maxSeq?: number | null
    }>(),
    {
      activeSeq: null,
      maxSeq: null
    }
  )

  const emit = defineEmits<{
    (e: 'select-event', event: TrainingEventItem): void
  }>()

  const displayedEvents = computed(() => {
    const list =
      props.maxSeq != null ? props.events.filter((ev) => ev.seq <= props.maxSeq!) : props.events
    return list
  })

  function formatActorLabel(actor?: string | null): string {
    if (!actor) return ''
    return ACTOR_LABELS[actor] || actor
  }

  function formatTargetLabel(target?: string | null, type?: string): string {
    const raw = String(target || '').trim()
    if (!raw) return ''
    const map: Record<string, string> = {
      ask: '游客首问',
      followup: '条件追问',
      FIRST_ANSWER: '首次回答',
      FINAL_REPLY: '最终答复',
      sheet: '当前答卷',
      window: '作答窗口'
    }
    if (map[raw]) return map[raw]
    if (raw.startsWith('chunk_')) return '景区参考资料片段'
    if (type === 'SEARCH') return `检索“${raw}”`
    if (type === 'MAT_OPEN') return raw === 'A' ? '资料来源甲' : raw === 'B' ? '资料来源乙' : `资料 ${raw}`
    if (type === 'PEND_REGISTER') return raw
    if (type === 'TRANSFER') return raw
    if (/^[a-z_]+:[a-z0-9_:-]+$/i.test(raw)) return '评分核验定位'
    return raw
  }

  function keyNodeMeta(type: string) {
    const found = KEY_NODE_MAP[type]
    if (found) return found
    return { label: formatEventTypeLabel(type), icon: '·', color: '#909399' }
  }

  function formatMs(ms?: number | null): string {
    if (ms == null || !Number.isFinite(ms)) return '--:--'
    // 防御历史样本或旧客户端误传 Unix 毫秒时间戳（> 24 小时）时显示 29958814:45
    if (ms > 86_400_000) return '--:--'
    const totalSec = Math.max(0, Math.floor(ms / 1000))
    const min = Math.floor(totalSec / 60)
    const sec = totalSec % 60
    return `${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}`
  }
</script>

<style scoped lang="scss">
  .training-timeline {
    display: flex;
    flex-direction: column;
    gap: 10px;
    height: 100%;
  }

  .timeline-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
  }

  .timeline-title {
    font-size: 14px;
    font-weight: 600;
    color: var(--art-gray-900);
  }

  .timeline-empty {
    padding: 24px 0;
    font-size: 13px;
    color: var(--art-gray-500);
    text-align: center;
  }

  .timeline-list {
    display: flex;
    flex-direction: column;
    gap: 6px;
    max-height: 620px;
    overflow-y: auto;
  }

  .timeline-node {
    display: flex;
    gap: 10px;
    padding: 8px 10px;
    cursor: pointer;
    border: 1px solid var(--art-border-color);
    border-radius: 8px;
    transition: all 0.15s ease;

    &:hover {
      border-color: var(--el-color-primary-light-5);
    }

    &.is-key {
      background: var(--el-color-primary-light-9);
    }

    &.is-hint {
      background: var(--el-color-warning-light-9);
      border-color: var(--el-color-warning-light-5);
    }

    &.is-active {
      border-color: var(--el-color-primary);
      box-shadow: 0 0 0 2px var(--el-color-primary-light-7);
    }
  }

  .node-rail {
    display: flex;
    align-items: center;
  }

  .node-dot {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 24px;
    height: 24px;
    font-size: 12px;
    font-weight: 700;
    color: #fff;
    border-radius: 50%;
  }

  .node-body {
    flex: 1;
    min-width: 0;
  }

  .node-top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    font-size: 13px;
    font-weight: 600;
  }

  .node-type {
    color: var(--art-gray-900);
  }

  .node-time {
    font-family: monospace;
    font-size: 12px;
    color: var(--art-gray-500);
  }

  .node-meta {
    display: flex;
    gap: 8px;
    margin-top: 3px;
    font-size: 11px;
    color: var(--art-gray-500);
  }

  .node-target {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
</style>

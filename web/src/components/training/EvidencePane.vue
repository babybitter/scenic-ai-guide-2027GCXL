<template>
  <div class="evidence-pane">
    <div class="pane-head">
      <span class="pane-title">对话原文与评分依据</span>
      <ElTag v-if="activeSpan" size="small" type="warning">
        已定位到“{{ turnKindLabel(activeSpan.ref) }}”中的依据片段
      </ElTag>
    </div>

    <div class="turn-cards">
      <div
        v-for="turn in keyTurns"
        :key="turn.id"
        class="turn-card"
        :class="{ 'is-focused': focusedTurnKind === turn.kind }"
      >
        <div class="turn-head">
          <ElTag size="small" :type="turn.role === 'trainee' ? 'primary' : 'info'">
            {{ turnKindLabel(turn.kind) }}
          </ElTag>
          <span class="turn-time">{{ formatMs(turn.tMs) }}</span>
        </div>
        <p class="turn-text">
          <template
            v-for="(seg, idx) in splitBySpans(turn.text, spansForTurn(turn.kind))"
            :key="idx"
          >
            <mark v-if="seg.highlight" class="evidence-mark">{{ seg.text }}</mark>
            <span v-else>{{ seg.text }}</span>
          </template>
        </p>
      </div>
      <div v-if="keyTurns.length === 0" class="empty-tip">本场暂无对话记录。</div>
    </div>

    <ElDivider content-position="left">系统定位到的评分依据</ElDivider>
    <div v-if="evidenceQuotes.length === 0" class="empty-tip">
      暂无系统定位到的评分依据，说明本场没有可引用的对话原文片段。
    </div>
    <div v-else class="quote-list">
      <div v-for="(ev, idx) in evidenceQuotes" :key="idx" class="quote-item">
        <div class="flex items-center justify-between text-xs">
          <ElTag size="small" effect="plain">{{ ev.ref }}</ElTag>
          <span class="text-gray-400">{{ formatRuleLabel(ev.ruleId) }}</span>
        </div>
        <p v-if="ev.quote" class="quote-text">{{ ev.quote }}</p>
        <p v-if="ev.span" class="quote-span">
          出自“{{ turnKindLabel(ev.ref) }}”原文（第 {{ ev.span.start + 1 }}～{{ ev.span.end }} 字）
        </p>
      </div>
    </div>

    <ElDivider content-position="left">作答录音回听</ElDivider>
    <div v-if="recordings.length === 0" class="empty-tip">本场答卷没有语音录音。</div>
    <div v-else class="recording-list">
      <div v-for="rec in recordings" :key="rec.id" class="recording-row">
        <div class="flex items-center justify-between text-xs mb-1">
          <span>{{ recordingLabel(rec.kind) }}</span>
          <span class="text-gray-400">大小 {{ Math.round(rec.byteSize / 1024) }} KB</span>
        </div>
        <audio
          v-if="audioBlobUrls[rec.id]"
          :src="audioBlobUrls[rec.id]"
          controls
          preload="metadata"
          class="w-full h-8"
        />
        <ElButton
          v-else
          size="small"
          plain
          :loading="loadingAudioId === rec.id"
          @click="loadAudio(rec)"
        >
          点击回听录音
        </ElButton>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
  import { computed, onBeforeUnmount, ref } from 'vue'
  import {
    getTrainingRecordingUrl,
    type TrainingEventItem,
    type TrainingRecordingItem,
    type TrainingScoreItemKey,
    type TrainingScoreItemResult,
    type TrainingTurnItem
  } from '@/api/training'
  import { useUserStore } from '@/store/modules/user'
  import { getTrainingBearerToken } from '@/utils/training/sseClient'
  import { formatRuleLabel } from '@/utils/training/terminology'

  const TURN_KIND_LABEL: Record<string, string> = {
    question: '游客提问',
    first_answer: '学员首答',
    followup: '数字人追问',
    clarify_ask: '澄清提问',
    clarify_reply: '游客澄清回复',
    draft_confirm: '确认稿',
    final_reply: '最终答复',
    persona_answer: '游客回答'
  }

  const RECORDING_KIND_LABEL: Record<string, string> = {
    FIRST_ANSWER: '首次回答录音',
    FINAL_REPLY: '最终答复录音',
    first_answer: '首次回答录音',
    final_reply: '最终答复录音'
  }

  function turnKindLabel(kind?: string | null): string {
    if (!kind) return '对话'
    return TURN_KIND_LABEL[kind] || kind
  }

  function recordingLabel(kind?: string | null): string {
    if (!kind) return '作答录音'
    return RECORDING_KIND_LABEL[kind] || `作答录音（${kind}）`
  }

  interface SpanRef {
    start: number
    end: number
    ref: string
  }

  const props = withDefaults(
    defineProps<{
      turns: TrainingTurnItem[]
      events: TrainingEventItem[]
      recordings: TrainingRecordingItem[]
      items: Partial<Record<TrainingScoreItemKey, TrainingScoreItemResult>> | null
      selectedEvent?: TrainingEventItem | null
      focusedItemKey?: TrainingScoreItemKey | null
    }>(),
    {
      selectedEvent: null,
      focusedItemKey: null
    }
  )

  const userStore = useUserStore()
  const audioBlobUrls = ref<Record<number, string>>({})
  const loadingAudioId = ref<number | null>(null)

  const keyTurns = computed(() => props.turns || [])

  const evidenceQuotes = computed(() => {
    const list: Array<{
      ruleId: string
      ref: string
      quote?: string
      span?: { start: number; end: number }
    }> = []
    const entries = Object.entries(props.items || {}) as Array<
      [TrainingScoreItemKey, TrainingScoreItemResult | undefined]
    >
    for (const [key, item] of entries) {
      if (!item?.evidence?.length) continue
      for (const ev of item.evidence) {
        list.push({
          ruleId: item.ruleId || key,
          ref: ev.ref,
          quote: ev.quote,
          span: ev.span
        })
      }
    }
    return list
  })

  const focusedTurnKind = computed(() => {
    if (props.selectedEvent) {
      if (props.selectedEvent.type === 'FIRST_ANSWER') return 'first_answer'
      if (props.selectedEvent.type === 'DRAFT_CONFIRM') return 'draft_confirm'
      if (props.selectedEvent.type === 'FINAL_REPLY_SUBMIT') return 'final_reply'
    }
    if (props.focusedItemKey === 'G1') return 'first_answer'
    if (props.focusedItemKey === 'G2') return 'final_reply'
    if (props.focusedItemKey === 'F1' || props.focusedItemKey === 'B1') return 'first_answer'
    return null
  })

  const activeSpan = computed(() => {
    if (props.focusedItemKey && props.items?.[props.focusedItemKey]?.evidence?.length) {
      const ev =
        props.items[props.focusedItemKey]!.evidence!.find((item) => item.span) ||
        props.items[props.focusedItemKey]!.evidence![0]
      return { ref: ev.ref, start: ev.span?.start ?? 0, end: ev.span?.end ?? 0 }
    }
    return null
  })

  function spansForTurn(kind: string): SpanRef[] {
    const result: SpanRef[] = []
    const entries = Object.entries(props.items || {}) as Array<
      [TrainingScoreItemKey, TrainingScoreItemResult | undefined]
    >
    const targetEventRef =
      kind === 'first_answer' ? 'first_answer' : kind === 'final_reply' ? 'final_reply' : kind
    for (const [, item] of entries) {
      if (!item?.evidence?.length) continue
      for (const ev of item.evidence) {
        if (!ev.span) continue
        if (
          ev.ref === targetEventRef ||
          props.focusedItemKey == null ||
          item.ruleId === props.items?.[props.focusedItemKey]?.ruleId
        ) {
          result.push({ start: ev.span.start, end: ev.span.end, ref: ev.ref })
        }
      }
    }
    return result
  }

  /**
   * 严格依据服务端返回的 `evidence.span`（`start` / `end`）切分文本并高亮，不在前端模糊匹配。
   */
  function splitBySpans(
    text: string,
    spans: SpanRef[]
  ): Array<{ text: string; highlight: boolean }> {
    if (!text) return []
    const valid = spans
      .filter(
        (s) =>
          Number.isInteger(s.start) &&
          Number.isInteger(s.end) &&
          s.start >= 0 &&
          s.end > s.start &&
          s.end <= text.length
      )
      .sort((a, b) => a.start - b.start)
    if (valid.length === 0) return [{ text, highlight: false }]

    const segments: Array<{ text: string; highlight: boolean }> = []
    let cursor = 0
    for (const sp of valid) {
      if (sp.start < cursor) continue
      if (sp.start > cursor) segments.push({ text: text.slice(cursor, sp.start), highlight: false })
      segments.push({ text: text.slice(sp.start, sp.end), highlight: true })
      cursor = sp.end
    }
    if (cursor < text.length) segments.push({ text: text.slice(cursor), highlight: false })
    return segments
  }

  function formatMs(ms?: number | null): string {
    if (ms == null || !Number.isFinite(ms)) return '--:--'
    const sec = Math.max(0, Math.floor(ms / 1000))
    return `${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`
  }

  async function loadAudio(rec: TrainingRecordingItem) {
    loadingAudioId.value = rec.id
    try {
      const token = getTrainingBearerToken(() => userStore.accessToken)
      const response = await fetch(rec.url || getTrainingRecordingUrl(0, rec.id), {
        headers: token ? { authorization: `Bearer ${token}` } : undefined
      })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const blob = await response.blob()
      audioBlobUrls.value[rec.id] = URL.createObjectURL(blob)
    } finally {
      loadingAudioId.value = null
    }
  }

  onBeforeUnmount(() => {
    for (const url of Object.values(audioBlobUrls.value)) {
      URL.revokeObjectURL(url)
    }
  })
</script>

<style scoped lang="scss">
  .evidence-pane {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  .pane-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
  }

  .pane-title {
    font-size: 14px;
    font-weight: 600;
    color: var(--art-gray-900);
  }

  .turn-cards,
  .quote-list,
  .recording-list {
    display: flex;
    flex-direction: column;
    gap: 8px;
    max-height: 260px;
    overflow-y: auto;
  }

  .turn-card {
    padding: 10px 12px;
    background: var(--art-gray-100);
    border: 1px solid var(--art-border-color);
    border-radius: 8px;

    &.is-focused {
      background: var(--el-color-primary-light-9);
      border-color: var(--el-color-primary);
    }
  }

  .turn-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-bottom: 6px;
  }

  .turn-time {
    font-family: monospace;
    font-size: 12px;
    color: var(--art-gray-500);
  }

  .turn-text {
    margin: 0;
    font-size: 13px;
    line-height: 1.6;
    color: var(--art-gray-900);
    white-space: pre-wrap;
  }

  .evidence-mark {
    padding: 0 3px;
    color: #7c2d12;
    background: #fde68a;
    border-radius: 3px;
  }

  .quote-item,
  .recording-row {
    padding: 8px 10px;
    background: var(--art-gray-100);
    border-radius: 6px;
  }

  .quote-text {
    margin: 6px 0 0;
    font-size: 12px;
    color: var(--art-gray-800);
  }

  .quote-span {
    margin: 4px 0 0;
    font-family: monospace;
    font-size: 11px;
    color: var(--art-gray-500);
  }

  .empty-tip {
    padding: 12px;
    font-size: 12px;
    color: var(--art-gray-500);
    text-align: center;
    background: var(--art-gray-100);
    border-radius: 6px;
  }
</style>

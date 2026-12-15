<template>
  <div class="timeline-player">
    <div class="bookmarks-row">
      <span class="bookmarks-label">关键帧书签：</span>
      <div class="flex flex-wrap gap-2">
        <ElButton
          v-for="bm in bookmarks"
          :key="bm.seq"
          size="small"
          :type="state.maxSeq === bm.seq ? 'primary' : 'default'"
          plain
          @click="jumpToSeq(bm.seq)"
        >
          {{ bm.label }} ({{ formatSec(bm.realMs) }})
        </ElButton>
        <span v-if="bookmarks.length === 0" class="text-xs text-gray-400">无关键节点书签</span>
      </div>
    </div>

    <div class="slider-row">
      <span class="time-text">{{ formatSec(currentRealMs) }}</span>
      <ElSlider
        :model-value="currentRealMs"
        :min="0"
        :max="Math.max(state.totalRealMs, 1000)"
        :step="100"
        style="flex: 1"
        @input="onSeek"
      />
      <span class="time-text">{{ formatSec(state.totalRealMs) }}</span>
    </div>

    <div class="controls-row">
      <ElButtonGroup size="small">
        <ElButton type="primary" @click="togglePlay">
          {{ state.playing ? '暂停' : state.finished ? '重新播放' : '播放' }}
        </ElButton>
        <ElButton @click="resetToStart">归零</ElButton>
      </ElButtonGroup>

      <ElRadioGroup :model-value="state.rate" size="small" @update:model-value="onRateChange">
        <ElRadioButton :value="0.5">0.5x</ElRadioButton>
        <ElRadioButton :value="1">1x</ElRadioButton>
        <ElRadioButton :value="2">2x</ElRadioButton>
        <ElRadioButton :value="4">4x</ElRadioButton>
      </ElRadioGroup>

      <ElTag v-if="gapNotice" type="warning" size="small" effect="light">
        {{ gapNotice }}
      </ElTag>
      <span v-else class="text-xs text-gray-500">
        已展示 {{ state.visibleCount }} / {{ state.totalEvents }} 条事件（&gt;5 秒空档自动 1
        秒快进）
      </span>
    </div>
  </div>
</template>

<script setup lang="ts">
  import { onBeforeUnmount, ref, watch } from 'vue'
  import {
    createPlaybackClock,
    type PlaybackClockController,
    type PlaybackEventLike,
    type PlaybackSnapshot
  } from '@/utils/training/playbackClock'

  const props = defineProps<{
    events: PlaybackEventLike[]
  }>()

  const emit = defineEmits<{
    (e: 'update:maxSeq', seq: number): void
    (e: 'snapshot', snapshot: PlaybackSnapshot): void
  }>()

  const bookmarks = ref<
    Array<{ type: string; label: string; seq: number; realMs: number; virtualMs: number }>
  >([])
  const currentRealMs = ref(0)
  const gapNotice = ref('')
  const state = ref<PlaybackSnapshot>({
    playing: false,
    rate: 1,
    virtualMs: 0,
    totalVirtualMs: 0,
    totalRealMs: 0,
    maxSeq: 0,
    currentEvent: null,
    visibleCount: 0,
    totalEvents: 0,
    finished: false
  })

  let clock: PlaybackClockController | null = null
  let noticeTimer: ReturnType<typeof setTimeout> | null = null

  function initClock() {
    clock?.destroy()
    clock = createPlaybackClock({
      events: props.events,
      onGapCompressed: ({ skippedMs }) => {
        gapNotice.value = `已压缩空档：快进跳过 ${(skippedMs / 1000).toFixed(1)} 秒`
        if (noticeTimer) clearTimeout(noticeTimer)
        noticeTimer = setTimeout(() => {
          gapNotice.value = ''
        }, 2200)
      },
      onSnapshot: (snap) => {
        state.value = snap
        emit('update:maxSeq', snap.maxSeq)
        emit('snapshot', snap)
      }
    })
    bookmarks.value = clock.getBookmarks()
    const initial = clock.getState()
    state.value = initial
    currentRealMs.value = initial.currentEvent?.clientTMs ?? 0
  }

  function togglePlay() {
    clock?.toggle()
  }

  function resetToStart() {
    clock?.pause()
    clock?.seek(0)
    currentRealMs.value = 0
  }

  function onSeek(val: number | number[]) {
    const target = Array.isArray(val) ? val[0] : val
    clock?.pause()
    clock?.seek(target)
    currentRealMs.value = target
  }

  function jumpToSeq(seq: number) {
    clock?.pause()
    clock?.seekToSeq(seq)
    const found = props.events.find((e) => e.seq === seq)
    currentRealMs.value = found?.clientTMs ?? 0
  }

  function onRateChange(val: string | number | boolean | undefined) {
    const rate = clock?.setRate(Number(val))
    if (rate != null) state.value.rate = rate
  }

  function formatSec(ms: number): string {
    const sec = Math.max(0, Math.floor(ms / 1000))
    return `${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`
  }

  watch(
    () => props.events,
    () => initClock(),
    { immediate: true, deep: false }
  )

  onBeforeUnmount(() => {
    clock?.destroy()
    if (noticeTimer) clearTimeout(noticeTimer)
  })
</script>

<style scoped lang="scss">
  .timeline-player {
    display: flex;
    flex-direction: column;
    gap: 12px;
    padding: 14px;
    background: var(--art-gray-100);
    border: 1px solid var(--art-border-color);
    border-radius: 10px;
  }

  .bookmarks-row,
  .slider-row,
  .controls-row {
    display: flex;
    flex-wrap: wrap;
    gap: 10px;
    align-items: center;
  }

  .bookmarks-label {
    font-size: 12px;
    font-weight: 600;
    color: var(--art-gray-700);
  }

  .time-text {
    min-width: 44px;
    font-family: monospace;
    font-size: 12px;
    color: var(--art-gray-700);
    text-align: center;
  }
</style>

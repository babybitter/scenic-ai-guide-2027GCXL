<template>
  <div v-loading="loading" class="training-replay-page">
    <div class="replay-topbar">
      <div class="flex items-center gap-2">
        <ElButton size="small" plain @click="router.back()">← 返回</ElButton>
        <h1 class="text-base font-semibold"
          >{{ $t('app.navTrainingReplay') }} · 答卷 #{{ sheetId }}</h1
        >
        <SheetStateBadge v-if="timeline?.sheet?.state" :state="timeline.sheet.state" />
        <ElTag v-if="timeline?.sealValid === true" type="success" size="small"
          >封存哈希校验通过</ElTag
        >
      </div>
      <ElButton
        size="small"
        type="primary"
        plain
        @click="router.push(`/admin/training/sheets/${sheetId}/review`)"
      >
        前往三栏复核
      </ElButton>
    </div>

    <div v-if="sealBlocked" class="mt-6">
      <ArtResultPage
        type="fail"
        title="封存哈希校验未通过，已阻断回放"
        message="检测到本答卷事件链封存哈希与服务端记录不一致（或答卷尚未交卷封存），为保证审计真实性禁止播放过程回放。"
        icon-code="ri:shield-cross-line"
      >
        <template #default>
          <div class="flex justify-center mt-4">
            <ElButton
              type="primary"
              @click="router.push(`/admin/training/sheets/${sheetId}/review`)"
            >
              返回复核页核查
            </ElButton>
          </div>
        </template>
      </ArtResultPage>
    </div>

    <template v-else-if="timeline">
      <ElCard shadow="never" class="mb-3">
        <TimelinePlayer :events="timeline.events" @update:max-seq="currentMaxSeq = $event" />
      </ElCard>

      <div class="replay-grid">
        <div class="flex flex-col gap-3">
          <NarrationSubtitle
            :segments="subtitleSegments"
            :segment-index="activeSubtitleIndex"
            :fallback-text="'等待答卷事件回放...'"
            :state="activeSubtitleIndex >= 0 ? 'playing' : 'idle'"
          />
          <ElCard shadow="never">
            <TrainingTimeline
              :events="timeline.events"
              :max-seq="currentMaxSeq || null"
              :active-seq="currentMaxSeq || null"
            />
          </ElCard>
        </div>

        <ElCard shadow="never">
          <EvidencePane
            :turns="visibleTurns"
            :events="visibleEvents"
            :recordings="timeline.recordings"
            :items="reviewPack?.machine?.items || null"
          />
        </ElCard>
      </div>
    </template>
  </div>
</template>

<script setup lang="ts">
  import { computed, onMounted, ref } from 'vue'
  import { useRoute, useRouter } from 'vue-router'
  import {
    fetchTrainingReviewPack,
    fetchTrainingTimeline,
    type TrainingReviewPack,
    type TrainingTimelineResponse,
    type TrainingTurnItem
  } from '@/api/training'
  import NarrationSubtitle from '@/components/map-guide/NarrationSubtitle.vue'
  import TrainingTimeline from '@/components/training/TrainingTimeline.vue'
  import EvidencePane from '@/components/training/EvidencePane.vue'
  import TimelinePlayer from '@/components/training/TimelinePlayer.vue'
  import SheetStateBadge from '@/components/training/SheetStateBadge.vue'

  const route = useRoute()
  const router = useRouter()
  const sheetId = computed(() => Number(route.params.sheetId || 0))

  const loading = ref(false)
  const timeline = ref<TrainingTimelineResponse | null>(null)
  const reviewPack = ref<TrainingReviewPack | null>(null)
  const currentMaxSeq = ref(0)

  const sealBlocked = computed(
    () => !loading.value && timeline.value != null && timeline.value.sealValid !== true
  )

  const visibleEvents = computed(() =>
    (timeline.value?.events || []).filter((ev) => ev.seq <= currentMaxSeq.value)
  )

  const visibleTurns = computed<TrainingTurnItem[]>(() => {
    const maxTime = visibleEvents.value.reduce((max, ev) => Math.max(max, ev.clientTMs ?? 0), 0)
    return (timeline.value?.turns || []).filter((turn) => turn.tMs == null || turn.tMs <= maxTime)
  })

  import type { NarrationSegment } from '@/types/map-guide'
  const subtitleSegments = computed<NarrationSegment[]>(() =>
    (timeline.value?.turns || []).map((turn) => ({
      id: turn.id,
      text: turn.text,
      emotion: 'neutral',
      spotId: turn.kind
    }))
  )

  const activeSubtitleIndex = computed(() => {
    const turns = visibleTurns.value
    return turns.length > 0 ? turns.length - 1 : -1
  })

  onMounted(async () => {
    if (!sheetId.value) return
    loading.value = true
    try {
      const [tl, pack] = await Promise.all([
        fetchTrainingTimeline(sheetId.value),
        // T-315 D（P0-5）：回放页默认双盲视角；双人齐全/已签发时服务端自动放开全部评分。
        fetchTrainingReviewPack(sheetId.value, false).catch(() => null)
      ])
      timeline.value = tl
      reviewPack.value = pack
      if (tl.sealValid === true && tl.events.length > 0) {
        currentMaxSeq.value = tl.events[0].seq
      }
    } finally {
      loading.value = false
    }
  })
</script>

<style scoped lang="scss">
  .training-replay-page {
    display: flex;
    flex-direction: column;
    gap: 12px;
    padding: 16px;
  }

  .replay-topbar {
    display: flex;
    flex-wrap: wrap;
    gap: 10px;
    align-items: center;
    justify-content: space-between;
  }

  .replay-grid {
    display: grid;
    grid-template-columns: 360px minmax(0, 1fr);
    gap: 12px;
    align-items: start;
  }

  @media (width <= 1024px) {
    .replay-grid {
      grid-template-columns: 1fr;
    }
  }
</style>

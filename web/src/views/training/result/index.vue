<template>
  <div v-loading="loading" class="training-result-page">
    <div class="flex items-center justify-between mb-4">
      <div class="flex items-center gap-2">
        <ElButton size="small" plain @click="router.push('/training/lobby')">← 返回大厅</ElButton>
        <h1 class="text-lg font-semibold"
          >{{ $t('app.navTrainingResult') }} · 答卷 #{{ sheetId }}</h1
        >
      </div>
    </div>

    <div v-if="scoreHidden" class="mt-8">
      <ArtResultPage
        type="fail"
        title="考核成绩等待教员终评签发"
        :message="hiddenMessage"
        icon-code="ri:lock-line"
      >
        <template #default>
          <div class="flex justify-center mt-4">
            <ElButton type="primary" @click="router.push('/training/lobby')">返回实训大厅</ElButton>
          </div>
        </template>
      </ArtResultPage>
    </div>

    <template v-else-if="score">
      <div class="grid grid-cols-1 gap-3 mb-4 md:grid-cols-3">
        <ArtStatsCard
          title="考核总分"
          :count="score.totalScore"
          :decimals="1"
          :description="
            score.layer === 'final' ? `终评签发（${score.signedBy || '教员'}）` : '练习模式机器评分'
          "
          icon="ri:award-line"
          :icon-style="score.sheetPass ? 'bg-emerald-500' : 'bg-rose-500'"
        />
        <ArtStatsCard
          title="达标结论"
          :count="score.sheetPass ? 100 : 0"
          :description="score.sheetPass ? '已达标通过' : '未达标，建议按下方建议复训'"
          icon="ri:shield-check-line"
          :icon-style="score.sheetPass ? 'bg-teal-500' : 'bg-amber-500'"
        />
        <ArtStatsCard
          title="关键错误 / 流程缺陷"
          :count="score.criticalCodes.length + score.processCodes.length"
          :description="`关键错误 ${score.criticalCodes.length} 项 · 流程缺陷 ${score.processCodes.length} 项`"
          icon="ri:alert-line"
          icon-style="bg-blue-500"
        />
      </div>

      <div class="grid grid-cols-1 gap-4 lg:grid-cols-12">
        <ElCard shadow="never" class="lg:col-span-5">
          <template #header>
            <span class="text-sm font-semibold"
              >五维能力雷达（事实 / 冲突 / 查证 / 边界 / 流程）</span
            >
          </template>
          <ArtRadarChart
            height="280px"
            :indicator="radarIndicators"
            :data="radarData"
            show-legend
          />
          <div v-if="score.retrain?.suggestions?.length" class="mt-3">
            <h4 class="text-xs font-semibold mb-2">错在哪一步与复训聚焦建议</h4>
            <div class="flex flex-col gap-2">
              <div
                v-for="(sug, idx) in score.retrain.suggestions"
                :key="idx"
                class="p-2 text-xs rounded bg-amber-50"
              >
                <ElTag size="small" type="danger" class="mr-1">{{ sug.errorType }}</ElTag>
                <span>{{ sug.focus }}</span>
              </div>
            </div>
          </div>
        </ElCard>

        <ElCard shadow="never" class="lg:col-span-7">
          <template #header>
            <span class="text-sm font-semibold">十项子项得分与判定理由</span>
          </template>
          <div class="item-grid">
            <div v-for="key in TRAINING_SCORE_ITEM_KEYS" :key="key" class="item-card">
              <div class="flex items-center justify-between mb-1">
                <strong class="font-mono text-sm">{{ key }}</strong>
                <ElTag size="small" :type="score.items[key]?.pass ? 'success' : 'danger'">
                  {{ score.items[key]?.pass ? '通过' : '未通过' }}
                </ElTag>
              </div>
              <p class="item-reason">
                {{ score.items[key]?.reason || '无补充说明' }}
              </p>
            </div>
          </div>
        </ElCard>
      </div>

      <ElCard shadow="never" class="mt-4">
        <template #header>
          <span class="text-sm font-semibold"
            >作答过程只读时间线（{{ events.length }} 条事件）</span
          >
        </template>
        <TrainingTimeline :events="events" />
      </ElCard>
    </template>
  </div>
</template>

<script setup lang="ts">
  import { computed, onMounted, ref } from 'vue'
  import { useRoute, useRouter } from 'vue-router'
  import {
    fetchTrainingSheetScore,
    fetchTrainingTimeline,
    TRAINING_SCORE_ITEM_KEYS,
    type TrainingEventItem,
    type TrainingScoreItemKey
  } from '@/api/training'
  import TrainingTimeline from '@/components/training/TrainingTimeline.vue'

  type ScoreResponse = Awaited<ReturnType<typeof fetchTrainingSheetScore>>

  const DIMENSION_GROUPS: Array<{ name: string; keys: TrainingScoreItemKey[] }> = [
    { name: '事实口径 (F)', keys: ['F1', 'F2'] },
    { name: '冲突处理 (C)', keys: ['C1', 'C2'] },
    { name: '资料查证 (V)', keys: ['V1', 'V2'] },
    { name: '边界合规 (B)', keys: ['B1', 'B2'] },
    { name: '流程规范 (G)', keys: ['G1', 'G2'] }
  ]

  const route = useRoute()
  const router = useRouter()
  const sheetId = computed(() => Number(route.params.sheetId || 0))

  const loading = ref(false)
  const score = ref<ScoreResponse | null>(null)
  const events = ref<TrainingEventItem[]>([])
  const scoreHidden = ref(false)
  const hiddenMessage = ref('结业考核答卷需经教员双盲复核并签发终评后方可查看成绩。')

  const radarIndicators = DIMENSION_GROUPS.map((g) => ({ name: g.name, max: 100 }))

  const radarData = computed(() => {
    if (!score.value) return []
    const values = DIMENSION_GROUPS.map((group) => {
      const passed = group.keys.filter((k) => score.value?.items?.[k]?.pass === true).length
      return Math.round((passed / group.keys.length) * 100)
    })
    return [{ name: '本次得分率 (%)', value: values }]
  })

  async function loadData() {
    if (!sheetId.value) return
    loading.value = true
    try {
      const [scoreRes, timelineRes] = await Promise.all([
        fetchTrainingSheetScore(sheetId.value).catch((err: unknown) => {
          const status = (err as { code?: number })?.code
          scoreHidden.value = true
          if (status === 403) {
            hiddenMessage.value = '结业考核答卷在教员签发终评前处于防泄分锁定状态，签发后即可查看。'
          } else {
            hiddenMessage.value = '当前答卷暂未生成可展示的评分记录，请稍后再试。'
          }
          return null
        }),
        fetchTrainingTimeline(sheetId.value).catch(() => null)
      ])
      score.value = scoreRes
      events.value = timelineRes?.events || []
    } finally {
      loading.value = false
    }
  }

  onMounted(() => {
    void loadData()
  })
</script>

<style scoped lang="scss">
  .training-result-page {
    max-width: 1320px;
    padding: 20px;
    margin: 0 auto;
  }

  .item-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 10px;
  }

  .item-card {
    padding: 10px 12px;
    border: 1px solid var(--el-border-color-lighter);
    border-radius: 8px;
  }

  .item-reason {
    margin: 0;
    font-size: 12px;
    line-height: 1.5;
    color: var(--art-gray-600);
  }

  @media (width <= 768px) {
    .item-grid {
      grid-template-columns: 1fr;
    }
  }
</style>

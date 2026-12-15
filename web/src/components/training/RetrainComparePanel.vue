<template>
  <div v-loading="loading" class="retrain-compare-panel">
    <ElEmpty v-if="!compare" description="暂无对比数据" />

    <template v-else>
      <ElAlert
        v-if="compare.retest.sheets === 0"
        type="info"
        show-icon
        :closable="false"
        title="待复训完成：该复训任务尚未有已签发的复训答卷，完成签发后将自动生成首测与复训对比图表。"
      />

      <div class="grid grid-cols-1 gap-3 mb-3 md:grid-cols-3">
        <ArtStatsCard
          title="首测均分"
          :count="compare.pre.avgScore"
          :decimals="1"
          :description="`来源已签答卷 ${compare.pre.sheets} 份 · 关键错误 ${compare.pre.criticalCount} 次`"
          icon="ri:history-line"
          icon-style="bg-slate-500"
        />
        <ArtStatsCard
          title="复训均分"
          :count="compare.retest.avgScore"
          :decimals="1"
          :description="`已签复训答卷 ${compare.retest.sheets} 份 · 关键错误 ${compare.retest.criticalCount} 次`"
          icon="ri:award-line"
          icon-style="bg-emerald-500"
        />
        <ArtStatsCard
          title="总分净提升"
          :count="avgScoreDelta"
          :decimals="1"
          :description="compare.retest.sheets > 0 ? '复训均分 − 首测均分' : '待复训签发后统计'"
          icon="ri:rise-line"
          icon-style="bg-blue-500"
        />
      </div>

      <template v-if="compare.retest.sheets > 0">
        <div class="mb-3">
          <h4 class="section-title">十项子项提升量（复训通过率 − 首测通过率，正负发散图）</h4>
          <ArtDualBarCompareChart
            height="240px"
            :x-axis-data="scoreAxisLabels"
            :positive-data="positiveGains"
            :negative-data="negativeGains"
            positive-name="通过率提升 (%)"
            negative-name="通过率回落 (%)"
            :y-axis-min="-100"
            :y-axis-max="100"
            show-legend
            show-data-label
          />
        </div>

        <div class="grid grid-cols-1 gap-4 md:grid-cols-12">
          <div class="md:col-span-5">
            <ArtRingChart height="230px" title="复训平均通过率" :data="ringData" show-percentage />
          </div>
          <div class="md:col-span-7">
            <h4 class="section-title">首测 vs 复训 逐项通过率对照（双正向并列）</h4>
            <div class="bar-list">
              <div v-for="key in TRAINING_SCORE_ITEM_KEYS" :key="key" class="bar-row">
                <span class="bar-key">{{ key }}</span>
                <div class="bar-tracks">
                  <div class="bar-line">
                    <span class="bar-tag">首测</span>
                    <ElProgress
                      :percentage="toPct(compare.pre.items[key]?.rate)"
                      :stroke-width="8"
                      color="#94a3b8"
                    />
                  </div>
                  <div class="bar-line">
                    <span class="bar-tag">复训</span>
                    <ElProgress
                      :percentage="toPct(compare.retest.items[key]?.rate)"
                      :stroke-width="8"
                      color="#10b981"
                    />
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </template>
    </template>
  </div>
</template>

<script setup lang="ts">
  import { computed, ref, watch } from 'vue'
  import {
    fetchTrainingRetrainCompare,
    TRAINING_SCORE_ITEM_KEYS,
    type TrainingRetrainCompare
  } from '@/api/training'

  const props = defineProps<{
    taskId: number | null
  }>()

  const loading = ref(false)
  const compare = ref<TrainingRetrainCompare | null>(null)
  const scoreAxisLabels = [...TRAINING_SCORE_ITEM_KEYS]

  const avgScoreDelta = computed(() => {
    if (!compare.value || compare.value.retest.sheets === 0) return 0
    return Math.round((compare.value.retest.avgScore - compare.value.pre.avgScore) * 100) / 100
  })

  function toPct(rate?: number): number {
    if (rate == null || !Number.isFinite(rate)) return 0
    return Math.max(0, Math.min(100, Math.round(rate * 100)))
  }

  const positiveGains = computed(() =>
    TRAINING_SCORE_ITEM_KEYS.map((key) => {
      const diff =
        ((compare.value?.retest.items[key]?.rate || 0) -
          (compare.value?.pre.items[key]?.rate || 0)) *
        100
      return diff > 0 ? Math.round(diff) : 0
    })
  )

  const negativeGains = computed(() =>
    TRAINING_SCORE_ITEM_KEYS.map((key) => {
      const diff =
        ((compare.value?.retest.items[key]?.rate || 0) -
          (compare.value?.pre.items[key]?.rate || 0)) *
        100
      return diff < 0 ? Math.round(Math.abs(diff)) : 0
    })
  )

  const ringData = computed(() => {
    const items = compare.value?.retest.items
    const values = TRAINING_SCORE_ITEM_KEYS.map((k) => Number(items?.[k]?.rate || 0))
    const avg = values.length > 0 ? values.reduce((s, v) => s + v, 0) / values.length : 0
    const pct = Math.round(avg * 100)
    return [
      { name: '已达标', value: pct },
      { name: '待提升', value: Math.max(0, 100 - pct) }
    ]
  })

  async function loadCompare() {
    if (!props.taskId) {
      compare.value = null
      return
    }
    loading.value = true
    try {
      compare.value = await fetchTrainingRetrainCompare(props.taskId)
    } catch {
      compare.value = null
    } finally {
      loading.value = false
    }
  }

  watch(
    () => props.taskId,
    () => {
      void loadCompare()
    },
    { immediate: true }
  )
</script>

<style scoped lang="scss">
  .retrain-compare-panel {
    display: flex;
    flex-direction: column;
    gap: 12px;
  }

  .section-title {
    margin: 0 0 8px;
    font-size: 13px;
    font-weight: 600;
    color: var(--art-gray-900);
  }

  .bar-list {
    display: flex;
    flex-direction: column;
    gap: 8px;
    max-height: 250px;
    overflow-y: auto;
  }

  .bar-row {
    display: flex;
    gap: 10px;
    align-items: center;
  }

  .bar-key {
    width: 28px;
    font-family: monospace;
    font-size: 12px;
    font-weight: 600;
  }

  .bar-tracks {
    display: flex;
    flex: 1;
    flex-direction: column;
    gap: 3px;
  }

  .bar-line {
    display: grid;
    grid-template-columns: 32px 1fr;
    gap: 6px;
    align-items: center;
  }

  .bar-tag {
    font-size: 11px;
    color: var(--art-gray-500);
  }
</style>

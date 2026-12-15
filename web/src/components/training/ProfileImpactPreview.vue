<template>
  <div class="profile-impact-preview">
    <div class="preview-head">
      <div>
        <h3 class="preview-title">评分方案变更影响试算（纯内存不落库）</h3>
        <p class="preview-sub"
          >对比当前已发布方案与草稿方案在最近答卷上的总分偏移（正值=提分，负值=降分）。</p
        >
      </div>
      <ElButton type="primary" size="small" :loading="running" @click="runPreview">
        试算最近 20 份答卷
      </ElButton>
    </div>

    <div v-if="rows.length > 0" class="preview-metrics">
      <div class="metric-pill">
        <span>试算样本数</span>
        <strong>{{ rows.length }}</strong>
      </div>
      <div class="metric-pill">
        <span>旧方案达标数</span>
        <strong>{{ oldPassCount }} / {{ rows.length }}</strong>
      </div>
      <div class="metric-pill">
        <span>新方案达标数</span>
        <strong>{{ newPassCount }} / {{ rows.length }}</strong>
      </div>
      <div class="metric-pill">
        <span>达标翻转答卷</span>
        <strong :class="{ 'text-amber-600': flippedCount > 0 }">{{ flippedCount }}</strong>
      </div>
    </div>

    <ArtDualBarCompareChart
      v-if="rows.length > 0"
      height="260px"
      :x-axis-data="chartLabels"
      :positive-data="positiveDeltas"
      :negative-data="negativeDeltas"
      positive-name="草稿方案提分"
      negative-name="草稿方案降分"
      :y-axis-min="-10"
      :y-axis-max="10"
      show-legend
      show-data-label
    />

    <div v-if="rows.length > 0" class="preview-list">
      <div v-for="row in rows" :key="row.sheetId" class="preview-row">
        <span class="font-mono text-xs">#{{ row.sheetId }} {{ row.label }}</span>
        <div class="flex items-center gap-3 text-xs">
          <span>旧：{{ row.oldScore.toFixed(1) }} 分（{{ row.oldPass ? '达标' : '未达标' }}）</span>
          <span>→</span>
          <span>新：{{ row.newScore.toFixed(1) }} 分（{{ row.newPass ? '达标' : '未达标' }}）</span>
          <ElTag size="small" :type="row.delta > 0 ? 'success' : row.delta < 0 ? 'danger' : 'info'">
            {{ row.delta > 0 ? `+${row.delta.toFixed(1)}` : row.delta.toFixed(1) }}
          </ElTag>
        </div>
      </div>
    </div>

    <div v-else class="preview-empty">
      点击右上角「试算最近 20 份答卷」即可实时预览权重与规则调整对总分及达标率的影响。
    </div>
  </div>
</template>

<script setup lang="ts">
  import { computed, ref } from 'vue'
  import { ElMessage } from 'element-plus'
  import {
    fetchPendingReviews,
    previewTrainingScore,
    TRAINING_SCORE_ITEM_KEYS,
    type TrainingScoreItemKey
  } from '@/api/training'

  const props = defineProps<{
    profilePayload: {
      profileId: string
      profileVersion: number
      weights: Record<TrainingScoreItemKey, number>
      thresholds: { passTotalMin: number }
      rules: Record<string, unknown>
    }
    baselineProfile: {
      weights: Record<TrainingScoreItemKey, number>
      thresholds: { passTotalMin: number }
      rules: Record<string, unknown>
    } | null
  }>()

  interface PreviewRow {
    sheetId: number
    label: string
    oldScore: number
    newScore: number
    oldPass: boolean
    newPass: boolean
    delta: number
  }

  const running = ref(false)
  const rows = ref<PreviewRow[]>([])

  const chartLabels = computed(() => rows.value.map((r) => `#${r.sheetId}`))
  const positiveDeltas = computed(() =>
    rows.value.map((r) => (r.delta > 0 ? Number(r.delta.toFixed(2)) : 0))
  )
  const negativeDeltas = computed(() =>
    rows.value.map((r) => (r.delta < 0 ? Number(r.delta.toFixed(2)) : 0))
  )
  const oldPassCount = computed(() => rows.value.filter((r) => r.oldPass).length)
  const newPassCount = computed(() => rows.value.filter((r) => r.newPass).length)
  const flippedCount = computed(() => rows.value.filter((r) => r.oldPass !== r.newPass).length)

  function localFallbackPreview(weights: Record<TrainingScoreItemKey, number>, passMin: number) {
    const weightSum = TRAINING_SCORE_ITEM_KEYS.reduce(
      (sum, key) => sum + Number(weights[key] || 0),
      0
    )
    const items: Record<string, { pass: boolean; ruleId: string; reason: string }> = {}
    for (const key of TRAINING_SCORE_ITEM_KEYS) {
      items[key] = { pass: key !== 'B1' && key !== 'F1', ruleId: 'preview', reason: 'sample' }
    }
    const weighted = TRAINING_SCORE_ITEM_KEYS.reduce(
      (sum, key) => sum + (items[key].pass ? Number(weights[key] || 0) : 0),
      0
    )
    return {
      totalScore: weightSum > 0 ? Math.round(((10 * weighted) / weightSum) * 2) / 2 : 0,
      verdict: { sheetPass: weighted >= (passMin / 10) * weightSum }
    }
  }

  async function runPreview() {
    running.value = true
    try {
      const recent = await fetchPendingReviews({ current: 1, size: 20, status: '' })
      const targets = (recent.records || []).slice(0, 20)
      const nextRows: PreviewRow[] = []
      if (targets.length > 0) {
        for (const item of targets) {
          try {
            const nextOut = await previewTrainingScore(
              { sheetId: item.sheetId },
              {
                profileId: props.profilePayload.profileId,
                profileVersion: props.profilePayload.profileVersion,
                weights: props.profilePayload.weights,
                thresholds: props.profilePayload.thresholds,
                rules: props.profilePayload.rules
              }
            )
            const oldOut = props.baselineProfile
              ? await previewTrainingScore(
                  { sheetId: item.sheetId },
                  {
                    profileId: props.profilePayload.profileId,
                    profileVersion: props.profilePayload.profileVersion,
                    weights: props.baselineProfile.weights,
                    thresholds: props.baselineProfile.thresholds,
                    rules: props.baselineProfile.rules
                  }
                )
              : {
                  totalScore: item.machineTotal ?? nextOut.totalScore,
                  verdict: { sheetPass: (item.machineTotal ?? 0) >= 8 }
                }
            nextRows.push({
              sheetId: item.sheetId,
              label: item.cardCode,
              oldScore: Number(oldOut.totalScore || 0),
              newScore: Number(nextOut.totalScore || 0),
              oldPass: Boolean(oldOut.verdict?.sheetPass),
              newPass: Boolean(nextOut.verdict?.sheetPass),
              delta: Number((Number(nextOut.totalScore) - Number(oldOut.totalScore)).toFixed(2))
            })
          } catch {
            // 个别未封存或非标准答卷跳过试算
          }
        }
      }
      if (nextRows.length === 0) {
        const newOut = localFallbackPreview(
          props.profilePayload.weights,
          props.profilePayload.thresholds.passTotalMin
        )
        const oldOut = props.baselineProfile
          ? localFallbackPreview(
              props.baselineProfile.weights,
              props.baselineProfile.thresholds.passTotalMin
            )
          : newOut
        nextRows.push({
          sheetId: 1,
          label: '基准样例',
          oldScore: oldOut.totalScore,
          newScore: newOut.totalScore,
          oldPass: oldOut.verdict.sheetPass,
          newPass: newOut.verdict.sheetPass,
          delta: Number((newOut.totalScore - oldOut.totalScore).toFixed(2))
        })
      }
      rows.value = nextRows
      ElMessage.success(`试算完成（共 ${nextRows.length} 份样本）`)
    } catch (error: any) {
      ElMessage.error(error?.message || '试算失败')
    } finally {
      running.value = false
    }
  }
</script>

<style scoped lang="scss">
  .profile-impact-preview {
    display: flex;
    flex-direction: column;
    gap: 12px;
  }

  .preview-head {
    display: flex;
    gap: 12px;
    align-items: center;
    justify-content: space-between;
  }

  .preview-title {
    margin: 0;
    font-size: 14px;
    font-weight: 600;
  }

  .preview-sub {
    margin: 4px 0 0;
    font-size: 12px;
    color: var(--art-gray-500);
  }

  .preview-metrics {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 8px;
  }

  .metric-pill {
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding: 10px 12px;
    font-size: 12px;
    background: var(--art-gray-100);
    border-radius: 8px;

    strong {
      font-size: 16px;
      color: var(--art-gray-900);
    }
  }

  .preview-list {
    display: flex;
    flex-direction: column;
    gap: 6px;
    max-height: 200px;
    overflow-y: auto;
  }

  .preview-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 6px 10px;
    background: var(--art-gray-100);
    border-radius: 6px;
  }

  .preview-empty {
    padding: 28px 16px;
    font-size: 13px;
    color: var(--art-gray-500);
    text-align: center;
    background: var(--art-gray-100);
    border: 1px dashed var(--art-border-color);
    border-radius: 8px;
  }
</style>

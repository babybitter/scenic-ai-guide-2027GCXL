<template>
  <div class="profile-impact-preview">
    <div class="preview-head">
      <div>
        <h3 class="preview-title">评分方案调整影响预演（只在内存中试算，不会保存）</h3>
        <p class="preview-sub"
          >用最近已交卷的答卷，比较“当前已发布方案”和“正在编辑的草稿方案”各能得多少分。正数表示新方案会提分，负值表示会降分。</p
        >
      </div>
      <ElButton type="primary" size="small" :loading="running" @click="runPreview">
        试算最近 20 份答卷
      </ElButton>
    </div>

    <div v-if="rows.length > 0" class="preview-metrics">
      <div class="metric-pill">
        <span>参与试算的答卷</span>
        <strong>{{ rows.length }}</strong>
      </div>
      <div class="metric-pill">
        <span>现方案达标</span>
        <strong>{{ oldPassCount }} / {{ rows.length }}</strong>
      </div>
      <div class="metric-pill">
        <span>新方案达标</span>
        <strong>{{ newPassCount }} / {{ rows.length }}</strong>
      </div>
      <div class="metric-pill">
        <span>达标结果改变</span>
        <strong :class="{ 'text-amber-600': flippedCount > 0 }">{{ flippedCount }}</strong>
      </div>
    </div>

    <ArtDualBarCompareChart
      v-if="rows.length > 0"
      height="260px"
      :x-axis-data="chartLabels"
      :positive-data="positiveDeltas"
      :negative-data="negativeDeltas"
      positive-name="新方案提分"
      negative-name="新方案降分"
      :y-axis-min="-10"
      :y-axis-max="10"
      show-legend
      show-data-label
    />

    <div v-if="rows.length > 0" class="preview-list">
      <div v-for="row in rows" :key="row.sheetId" class="preview-row">
        <span class="font-mono text-xs">#{{ row.sheetId }} {{ row.label }}</span>
        <div class="flex items-center gap-3 text-xs">
          <span>现方案：{{ row.oldScore.toFixed(1) }} 分（{{ row.oldPass ? '达标' : '未达标' }}）</span>
          <span>→</span>
          <span>新方案：{{ row.newScore.toFixed(1) }} 分（{{ row.newPass ? '达标' : '未达标' }}）</span>
          <ElTag size="small" :type="row.delta > 0 ? 'success' : row.delta < 0 ? 'danger' : 'info'">
            {{ row.delta > 0 ? `+${row.delta.toFixed(1)}` : row.delta.toFixed(1) }}
          </ElTag>
        </div>
      </div>
    </div>

    <div v-else class="preview-empty">
      点击右上角「试算最近 20 份答卷」，即可预览调整权重或规则后，最近答卷的总分和达标率会怎样变化。
    </div>
  </div>
</template>

<script setup lang="ts">
  import { computed, ref } from 'vue'
  import { ElMessage } from 'element-plus'
  import { previewTrainingProfileImpact, type TrainingScoreItemKey } from '@/api/training'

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

  async function runPreview() {
    running.value = true
    try {
      // T-315 D：试算由服务端执行（最近至多 20 份已交卷答卷，纯内存不落库），
      // 草稿与基线用同一样本集对照；不再构造本地虚构样例。
      const preview = await previewTrainingProfileImpact({
        weights: props.profilePayload.weights,
        thresholds: props.profilePayload.thresholds,
        rules: props.profilePayload.rules as Record<string, { enabled?: boolean }>
      })
      if (preview.status === 'no_samples') {
        rows.value = []
        ElMessage.warning(preview.note || '还没有已交卷的答卷可以试算')
        return
      }
      const baselineRows = new Map<number, { total: number; pass: boolean }>()
      if (props.baselineProfile) {
        const baseline = await previewTrainingProfileImpact({
          weights: props.baselineProfile.weights,
          thresholds: props.baselineProfile.thresholds,
          rules: props.baselineProfile.rules as Record<string, { enabled?: boolean }>
        })
        for (const sample of baseline.samples || []) {
          if (sample.error == null) {
            baselineRows.set(sample.sheetId, {
              total: sample.previewTotal,
              pass: sample.previewPass
            })
          }
        }
      }
      const nextRows: PreviewRow[] = []
      for (const sample of preview.samples || []) {
        if (sample.error != null) continue
        const baseline = baselineRows.get(sample.sheetId) || {
          total: sample.previewTotal,
          pass: sample.previewPass
        }
        nextRows.push({
          sheetId: sample.sheetId,
          label: sample.cardCode,
          oldScore: Number(baseline.total || 0),
          newScore: Number(sample.previewTotal || 0),
          oldPass: Boolean(baseline.pass),
          newPass: Boolean(sample.previewPass),
          delta: Number((Number(sample.previewTotal || 0) - Number(baseline.total || 0)).toFixed(2))
        })
      }
      rows.value = nextRows
      const failedCount = preview.summary?.failed ?? 0
      if (preview.status === 'all_failed') {
        ElMessage.warning('试算完成：' + nextRows.length + ' 份答卷按新方案全部未达标，请检查草稿方案是否过严')
      } else if (failedCount > 0) {
        ElMessage.success(
          '试算完成（' + nextRows.length + ' 份答卷，其中 ' + failedCount + ' 份按新方案未达标）'
        )
      } else {
        ElMessage.success('试算完成（共 ' + nextRows.length + ' 份答卷，全部达标）')
      }
    } catch (error: any) {
      ElMessage.error(error?.message || '试算失败，请稍后重试')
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

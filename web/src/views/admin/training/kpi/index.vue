<template>
  <div v-loading="loading" class="training-kpi-page">
    <ElCard shadow="never" class="filter-card">
      <div class="filter-header">
        <div>
          <div class="flex items-center gap-2">
            <h1 class="text-lg font-semibold">{{ $t('app.navTrainingKpi') }}</h1>
            <ElTag v-if="isSimulatedSource" type="warning" effect="dark" size="default">
              模拟联调数据
            </ElTag>
          </div>
          <p class="mt-1 mb-0 text-xs text-gray-500">
            统计已签发答卷的核心实训指标与组间对照趋势；点击任意指标卡片可在下方查看对应答卷明细。
          </p>
        </div>

        <div class="filter-controls">
          <ElSelect
            v-model="filters.sessionId"
            clearable
            filterable
            placeholder="全部场次"
            size="small"
            style="width: 210px"
            @change="loadAll"
          >
            <ElOption
              v-for="sess in sessions"
              :key="sess.id"
              :label="`#${sess.id} · ${sess.title}`"
              :value="sess.id"
            />
          </ElSelect>

          <ElSelect
            v-model="filters.groupLabel"
            clearable
            placeholder="全部分组"
            size="small"
            style="width: 130px"
            @change="loadAll"
          >
            <ElOption label="传统带教对照组" value="control" />
            <ElOption label="数字人实训系统组" value="treatment" />
          </ElSelect>

          <ElSelect
            v-model="filters.scenarioCode"
            clearable
            placeholder="全部场景"
            size="small"
            style="width: 165px"
            @change="loadAll"
          >
            <ElOption
              v-for="item in SCENARIO_OPTIONS"
              :key="item.value"
              :label="item.label"
              :value="item.value"
            />
          </ElSelect>

          <ElSelect
            v-model="filters.bankVersion"
            clearable
            placeholder="全部题库版本"
            size="small"
            style="width: 140px"
            @change="loadAll"
          >
            <ElOption v-for="ver in bankVersions" :key="ver" :label="`v${ver}`" :value="ver" />
          </ElSelect>

          <ElButton type="primary" size="small" :loading="loading" @click="loadAll">
            刷新指标
          </ElButton>
        </div>
      </div>

      <ElAlert
        v-if="isSimulatedSource"
        type="warning"
        show-icon
        :closable="false"
        class="mt-3"
        title="当前统计包含模拟联调导入场次，仅用于功能验证与图表口径校准，严禁作为真实培训成效对外汇报。"
      />
    </ElCard>

    <div class="kpi-cards-grid">
      <div
        v-for="card in kpiCards"
        :key="card.key"
        class="kpi-card-item"
        :class="{ 'is-selected': selectedKpiKey === card.key }"
        @click="selectKpiCard(card)"
      >
        <ArtStatsCard
          :title="card.title"
          :count="card.count"
          :decimals="1"
          :description="card.description"
          :icon="card.icon"
          :icon-style="card.iconStyle"
        />
      </div>
    </div>

    <div class="grid grid-cols-1 gap-3 lg:grid-cols-2">
      <ElCard v-if="trendFirstAnswerSeries.length > 0" shadow="never">
        <ArtLineChartCard
          :value="firstAnswerPct"
          label="首答通过率场次趋势 (%)"
          :percentage="summaryFirstAnswerPct"
          :date="trendDateRange"
          :height="12"
          color="#10b981"
          show-area-color
          :chart-data="trendFirstAnswerSeries"
        />
      </ElCard>
      <ElCard v-else shadow="never">
        <ElEmpty description="完成至少 1 个场次后，这里将展示首次回答达标率的场次变化趋势" :image-size="64" />
      </ElCard>

      <ElCard v-if="trendSheetPassSeries.length > 0" shadow="never">
        <ArtLineChartCard
          :value="sheetPassPct"
          label="整卷通过率场次趋势 (%)"
          :percentage="trendSheetDeltaPct"
          :date="trendDateRange"
          :height="12"
          color="#3b82f6"
          show-area-color
          :chart-data="trendSheetPassSeries"
        />
      </ElCard>
      <ElCard v-else shadow="never">
        <ElEmpty description="完成至少 1 个场次后，这里将展示整卷达标率的场次变化趋势" :image-size="64" />
      </ElCard>
    </div>

    <div class="grid grid-cols-1 gap-3 xl:grid-cols-12">
      <ElCard shadow="never" class="xl:col-span-5">
        <template #header>
          <div class="flex items-center justify-between">
            <span class="text-sm font-semibold"
              >结业考核净提升对比（率看百分点差，降幅看相对下降 %；无对照样本显示暂无可比较数据）</span
            >
            <ElTag size="small" type="info">正=系统组更优</ElTag>
          </div>
        </template>
        <ArtDualBarCompareChart
          height="250px"
          :x-axis-data="deltaAxisLabels"
          :positive-data="deltaPositiveValues"
          :negative-data="deltaNegativeValues"
          positive-name="系统组领先 (pp)"
          negative-name="系统组落后 (pp)"
          :y-axis-min="-50"
          :y-axis-max="50"
          show-legend
          show-data-label
        />
      </ElCard>

      <ElCard shadow="never" class="xl:col-span-4">
        <template #header>
          <span class="text-sm font-semibold">结业考核：传统带教对照组 vs 数字人实训系统组</span>
        </template>
        <div class="group-compare-list">
          <div v-for="item in postCompareRows" :key="item.key" class="compare-row">
            <div class="compare-title">
              <span>{{ item.label }}</span>
              <span class="text-xs text-gray-500">
                对照 {{ item.controlText }} / 系统 {{ item.treatmentText }}
              </span>
            </div>
            <div class="compare-bars">
              <div class="bar-line">
                <span class="bar-tag">对照组</span>
                <ElProgress :percentage="item.controlPct" :stroke-width="8" color="#94a3b8" />
              </div>
              <div class="bar-line">
                <span class="bar-tag">系统组</span>
                <ElProgress :percentage="item.treatmentPct" :stroke-width="8" color="#10b981" />
              </div>
            </div>
          </div>
        </div>
      </ElCard>

      <ElCard shadow="never" class="xl:col-span-3">
        <template #header>
          <span class="text-sm font-semibold">评分信度与复核效率</span>
        </template>
        <ArtRingChart
          height="175px"
          title="双评分人逐项一致率"
          :data="agreementRingData"
          show-percentage
        />
        <div class="efficiency-footer">
          <span>教员复核用时中位数</span>
          <strong>
            {{
              overview?.reviewTimeMedianS != null
                ? `${overview.reviewTimeMedianS.toFixed(1)} 秒`
                : '暂无数据'
            }}
          </strong>
        </div>
      </ElCard>
    </div>

    <KpiDrillTable
      ref="drillRef"
      :filters="drillFilters"
      :active-kpi-label="selectedKpiLabel"
      @clear-passed="clearPassedFilter"
    />
  </div>
</template>

<script setup lang="ts">
  import { computed, onMounted, reactive, ref } from 'vue'
  import {
    fetchTrainingBanks,
    fetchTrainingKpiCompare,
    fetchTrainingKpiOverview,
    fetchTrainingKpiTrend,
    fetchTrainingSessions,
    type TrainingKpiCompare,
    type TrainingKpiOverview,
    type TrainingScenarioCode,
    type TrainingSessionRow
  } from '@/api/training'
  import KpiDrillTable from '@/components/training/KpiDrillTable.vue'

  type KpiCardKey = 'all' | 'firstAnswer' | 'sheetPass' | 'criticalError' | 'transfer' | 'pending'

  const SCENARIO_OPTIONS: Array<{ value: TrainingScenarioCode; label: string }> = [
    { value: 'fact_clarify', label: '事实澄清' },
    { value: 'source_conflict', label: '信源冲突' },
    { value: 'info_gap', label: '信息缺口' },
    { value: 'route_constraint', label: '路线与约束' }
  ]

  const loading = ref(false)
  const sessions = ref<TrainingSessionRow[]>([])
  const bankVersions = ref<string[]>([])
  const overview = ref<TrainingKpiOverview | null>(null)
  const trend = ref<
    Array<{
      sessionId: number
      title: string
      mode: string
      purpose: string
      groupLabel: string
      kpi: TrainingKpiOverview
    }>
  >([])
  const compare = ref<TrainingKpiCompare | null>(null)

  const selectedKpiKey = ref<KpiCardKey>('all')
  const drillPassed = ref<boolean | undefined>(undefined)
  const drillMetric = ref<string | undefined>(undefined)
  const drillRef = ref<InstanceType<typeof KpiDrillTable> | null>(null)

  const filters = reactive({
    sessionId: '' as number | string,
    groupLabel: '',
    scenarioCode: '',
    bankVersion: ''
  })

  function toPct(rate?: number | null): number {
    if (rate == null || !Number.isFinite(rate)) return 0
    return Math.max(0, Math.min(100, Math.round(rate * 1000) / 10))
  }

  function fmtPct(rate?: number | null): string {
    if (rate == null || !Number.isFinite(rate)) return '暂无数据'
    return `${(rate * 100).toFixed(1)}%`
  }

  // T-315 F（P1）：模拟联调数据按导入标记（created_by=sim-import）判定；
  // 标题正则只作为无标记历史数据的回退，不再以标题猜测为主判据。
  const isSimulatedSource = computed(() => {
    const scopedSessions = filters.sessionId
      ? sessions.value.filter((s) => String(s.id) === String(filters.sessionId))
      : sessions.value
    if (scopedSessions.some((s) => (s as Record<string, unknown>).simImported === 1)) return true
    const list =
      trend.value.length > 0
        ? trend.value.map((t) => ({ id: t.sessionId, title: t.title }))
        : scopedSessions.map((s) => ({ id: s.id, title: s.title }))
    return list.some((item) => /模拟|联调|sim/i.test(String(item.title || '')))
  })

  const kpiCards = computed(() => {
    const ov = overview.value
    return [
      {
        key: 'firstAnswer' as const,
        title: '无提示首次回答达标率',
        count: toPct(ov?.firstAnswerPass.rate),
        description: `已签发 ${ov?.firstAnswerPass.total ?? 0} 卷 · 通过 ${ov?.firstAnswerPass.passed ?? 0} 卷`,
        icon: 'ri:flashlight-line',
        iconStyle: 'bg-emerald-500',
        // T-315 F：点击下钻"首答未通过"答卷（G1 未达）。
        passedFilter: false,
        metric: 'firstAnswer'
      },
      {
        key: 'sheetPass' as const,
        title: '答卷整体达标率',
        count: toPct(ov?.sheetPass.rate),
        description: `已签发 ${ov?.sheetPass.total ?? 0} 卷 · 达标 ${ov?.sheetPass.passed ?? 0} 卷`,
        icon: 'ri:checkbox-circle-line',
        iconStyle: 'bg-blue-500',
        passedFilter: true,
        metric: 'sheetPass'
      },
      {
        key: 'criticalError' as const,
        title: '关键错误发生率',
        count: toPct(ov?.criticalError.rate),
        description: `触发关键错误 ${ov?.criticalError.withError ?? 0} / ${ov?.criticalError.total ?? 0} 卷`,
        icon: 'ri:error-warning-line',
        iconStyle: 'bg-rose-500',
        passedFilter: false,
        metric: 'criticalError'
      },
      {
        key: 'transfer' as const,
        title: '正确转交率',
        count: toPct(ov?.correctTransfer.rate),
        description: `需转交 ${ov?.correctTransfer.total ?? 0} 卷 · 正确 ${ov?.correctTransfer.correct ?? 0} 卷`,
        icon: 'ri:share-forward-line',
        iconStyle: 'bg-amber-500',
        // T-315 F：点击下钻"应转但未正确转交"答卷（漏转/错转）。
        passedFilter: false,
        metric: 'correctTransfer'
      },
      {
        key: 'pending' as const,
        title: '待核实事项办结率',
        count: toPct(ov?.pendingClosure.rate),
        description: `已登记 ${ov?.pendingClosure.total ?? 0} 项 · 已办结 ${ov?.pendingClosure.closed ?? 0} 项`,
        icon: 'ri:task-line',
        iconStyle: 'bg-teal-500',
        // T-315 F：点击下钻"已登记未闭环"答卷。
        passedFilter: false,
        metric: 'pendingClosure'
      }
    ]
  })

  const selectedKpiLabel = computed(() => {
    if (selectedKpiKey.value === 'all') return ''
    return kpiCards.value.find((c) => c.key === selectedKpiKey.value)?.title || ''
  })

  const firstAnswerPct = computed(() => toPct(overview.value?.firstAnswerPass.rate))
  const sheetPassPct = computed(() => toPct(overview.value?.sheetPass.rate))
  const summaryFirstAnswerPct = computed(() => {
    const val = compare.value?.summary.firstAnswerPass.value
    return val != null && Number.isFinite(val) ? Math.round(val * 1000) / 10 : 0
  })

  const trendFirstAnswerSeries = computed(() =>
    trend.value.map((item) => toPct(item.kpi.firstAnswerPass.rate))
  )
  const trendSheetPassSeries = computed(() =>
    trend.value.map((item) => toPct(item.kpi.sheetPass.rate))
  )
  const trendSheetDeltaPct = computed(() => {
    const arr = trendSheetPassSeries.value
    if (arr.length < 2) return 0
    return Math.round((arr[arr.length - 1] - arr[0]) * 10) / 10
  })
  const trendDateRange = computed(() => {
    if (trend.value.length === 0) return '暂无场次'
    return `共 ${trend.value.length} 个场次`
  })

  // T-315 F（P1）：组间差单位分口径——首答通过/正确转交/评分一致率是"百分点差"（rateT−rateC），
  // 关键错误降幅/复核提效是"相对降幅百分比"（1−rateT/rateC）。轴标签分别标注单位。
  const deltaAxisLabels = [
    '首次回答达标 (百分点)',
    '关键错误降幅 (%)',
    '正确转交率 (百分点)',
    '复核用时缩短 (%)',
    '双评一致率 (百分点)'
  ]
  const deltaPositiveValues = computed(() => {
    const s = compare.value?.summary
    if (!s) return [0, 0, 0, 0, 0]
    const vals = [
      s.firstAnswerPass.value,
      s.criticalError.value,
      s.correctTransfer.value,
      s.reviewTime.value,
      s.raterAgreement.value
    ]
    return vals.map((v) => (v != null && v > 0 ? Math.round(v * 1000) / 10 : 0))
  })
  const deltaNegativeValues = computed(() => {
    const s = compare.value?.summary
    if (!s) return [0, 0, 0, 0, 0]
    const vals = [
      s.firstAnswerPass.value,
      s.criticalError.value,
      s.correctTransfer.value,
      s.reviewTime.value,
      s.raterAgreement.value
    ]
    return vals.map((v) => (v != null && v < 0 ? Math.round(Math.abs(v) * 1000) / 10 : 0))
  })

  const postCompareRows = computed(() => {
    const post = compare.value?.post
    if (!post) return []
    return [
      {
        key: 'firstAnswerPass',
        label: '无提示首次回答达标率',
        controlPct: toPct(post.control.firstAnswerPass.rate),
        treatmentPct: toPct(post.treatment.firstAnswerPass.rate),
        controlText: fmtPct(post.control.firstAnswerPass.rate),
        treatmentText: fmtPct(post.treatment.firstAnswerPass.rate)
      },
      {
        key: 'criticalError',
        label: '关键错误发生率（越低越好）',
        controlPct: toPct(post.control.criticalError.rate),
        treatmentPct: toPct(post.treatment.criticalError.rate),
        controlText: fmtPct(post.control.criticalError.rate),
        treatmentText: fmtPct(post.treatment.criticalError.rate)
      },
      {
        key: 'correctTransfer',
        label: '正确转交率',
        controlPct: toPct(post.control.correctTransfer.rate),
        treatmentPct: toPct(post.treatment.correctTransfer.rate),
        controlText: fmtPct(post.control.correctTransfer.rate),
        treatmentText: fmtPct(post.treatment.correctTransfer.rate)
      },
      {
        key: 'pendingClosure',
        label: '待核实事项办结率',
        controlPct: toPct(post.control.pendingClosure.rate),
        treatmentPct: toPct(post.treatment.pendingClosure.rate),
        controlText: fmtPct(post.control.pendingClosure.rate),
        treatmentText: fmtPct(post.treatment.pendingClosure.rate)
      }
    ]
  })

  const agreementRingData = computed(() => {
    const pct = toPct(overview.value?.raterAgreement.rate)
    return [
      { name: '双盲一致', value: pct },
      { name: '存在分歧', value: Math.max(0, Math.round((100 - pct) * 10) / 10) }
    ]
  })

  // T-315 F：卡片按对应指标下钻（metric 与 passed 一起传给下钻表）。
  const drillFilters = computed(() => ({
    sessionId: filters.sessionId || undefined,
    scenarioCode: filters.scenarioCode || undefined,
    groupLabel: filters.groupLabel || undefined,
    bankVersion: filters.bankVersion || undefined,
    metric: drillMetric.value,
    passed: drillPassed.value
  }))

  function selectKpiCard(card: (typeof kpiCards.value)[number]) {
    if (selectedKpiKey.value === card.key) {
      selectedKpiKey.value = 'all'
      drillPassed.value = undefined
      drillMetric.value = undefined
    } else {
      selectedKpiKey.value = card.key
      drillPassed.value = card.passedFilter
      drillMetric.value = (card as { metric?: string }).metric
    }
  }

  function clearPassedFilter() {
    selectedKpiKey.value = 'all'
    drillPassed.value = undefined
  }

  async function loadMeta() {
    const [sessRes, bankRes] = await Promise.all([
      fetchTrainingSessions({ current: 1, size: 100 }),
      fetchTrainingBanks({ current: 1, size: 100 })
    ])
    sessions.value = sessRes.records || []
    bankVersions.value = Array.from(
      new Set((bankRes.records || []).map((b) => b.version).filter(Boolean))
    )
  }

  async function loadAll() {
    loading.value = true
    const query = {
      sessionId: filters.sessionId || undefined,
      groupLabel: filters.groupLabel || undefined,
      scenarioCode: filters.scenarioCode || undefined,
      bankVersion: filters.bankVersion || undefined
    }
    try {
      const [ov, tr, cmp] = await Promise.all([
        fetchTrainingKpiOverview(query),
        fetchTrainingKpiTrend({
          groupLabel: query.groupLabel,
          bankVersion: query.bankVersion
        }),
        fetchTrainingKpiCompare({
          sessionId: query.sessionId,
          scenarioCode: query.scenarioCode,
          bankVersion: query.bankVersion
        })
      ])
      overview.value = ov
      trend.value = tr.trend || []
      compare.value = cmp
    } finally {
      loading.value = false
    }
  }

  onMounted(async () => {
    await loadMeta()
    await loadAll()
  })
</script>

<style scoped lang="scss">
  .training-kpi-page {
    display: flex;
    flex-direction: column;
    gap: 12px;
  }

  .filter-header {
    display: flex;
    flex-wrap: wrap;
    gap: 12px;
    align-items: center;
    justify-content: space-between;
  }

  .filter-controls {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    align-items: center;
  }

  .kpi-cards-grid {
    display: grid;
    grid-template-columns: repeat(5, minmax(0, 1fr));
    gap: 12px;
  }

  .kpi-card-item {
    cursor: pointer;
    border-radius: 12px;
    transition:
      transform 0.16s ease,
      box-shadow 0.16s ease;

    &:hover {
      transform: translateY(-2px);
    }

    &.is-selected {
      box-shadow: 0 0 0 2px var(--el-color-primary);
    }
  }

  .group-compare-list {
    display: flex;
    flex-direction: column;
    gap: 14px;
  }

  .compare-title {
    display: flex;
    justify-content: space-between;
    margin-bottom: 4px;
    font-size: 13px;
    font-weight: 500;
  }

  .compare-bars {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }

  .bar-line {
    display: grid;
    grid-template-columns: 42px 1fr;
    gap: 8px;
    align-items: center;
  }

  .bar-tag {
    font-size: 11px;
    color: var(--art-gray-500);
  }

  .efficiency-footer {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding-top: 10px;
    margin-top: 8px;
    font-size: 13px;
    border-top: 1px solid var(--el-border-color-lighter);
  }

  @media (width <= 1280px) {
    .kpi-cards-grid {
      grid-template-columns: repeat(3, minmax(0, 1fr));
    }
  }

  @media (width <= 768px) {
    .kpi-cards-grid {
      grid-template-columns: repeat(1, minmax(0, 1fr));
    }
  }
</style>

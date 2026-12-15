<!--
  实训域 Art Design Pro 底座组件冒烟样例（T-110）。
  按《扩展重构方案.md》2.0 节四段式骨架编写，覆盖 Phase 2/3 要用的组件清单；
  正式实训路由在 T-301 统一接入前，本页仅用于 type-check / lint / build 机检。
  全部 Art 组件依赖 unplugin-vue-components 自动注册，不手写 import。
-->
<template>
  <div class="flex flex-col gap-4 pb-5">
    <!-- 统计卡（复核页/KPI 看板用法：总分、关键错误、流程缺陷、复核用时） -->
    <div class="grid grid-cols-2 gap-4 lg:grid-cols-4">
      <ArtStatsCard
        v-for="stat in stats"
        :key="stat.title"
        :title="stat.title"
        :count="stat.count"
        :icon="stat.icon"
        :icon-style="stat.iconStyle"
        :description="stat.description"
      />
    </div>

    <!-- 图表区：雷达图（机器建议与终评对比） + 双柱对比（首测与复训对比） -->
    <div class="grid grid-cols-1 gap-4 lg:grid-cols-2">
      <ElCard class="art-card-xs">
        <template #header>
          <span>十项子项：机器建议与终评对比（ArtRadarChart）</span>
        </template>
        <ArtRadarChart :indicator="radarIndicator" :data="radarData" height="260" />
      </ElCard>
      <ElCard class="art-card-xs">
        <template #header>
          <span>首测与复训对比（ArtDualBarCompareChart）</span>
        </template>
        <ArtDualBarCompareChart
          :positive-data="dualBar.topData"
          :negative-data="dualBar.bottomData"
          :x-axis-data="dualBar.xAxisData"
          height="260"
        />
      </ElCard>
    </div>

    <!-- 表单（评分方案页用法：权重、及格线、规则开关） -->
    <ElCard class="art-card-xs">
      <template #header>
        <span>评分方案表单样例（ArtForm）</span>
      </template>
      <ArtForm v-model="profileFormModel" :items="profileFormItems" :span="8" label-width="120px" />
    </ElCard>

    <!-- 四段式列表骨架：搜索栏 → 卡片容器 → 表头工具条 → 表格 -->
    <ArtSearchBar
      v-model="draft"
      :items="searchItems"
      :span="6"
      :is-expand="false"
      @search="handleSearch"
      @reset="handleReset"
    />
    <ElCard class="art-table-card">
      <ArtTableHeader
        v-model:columns="columnChecks"
        :loading="loading"
        layout="refresh,size,fullscreen,columns,settings"
        @refresh="refreshData"
      >
        <template #left>
          <div class="flex items-center gap-3">
            <h1 class="text-lg font-semibold">题卡管理样例</h1>
            <ArtExcelExport
              :data="data"
              :headers="exportHeaders"
              filename="training-cards-smoke"
              :auto-index="true"
              button-text="导出"
            />
          </div>
        </template>
      </ArtTableHeader>
      <ArtTable
        :columns="columns"
        :data="data"
        :loading="loading"
        row-key="cardCode"
        :pagination="pagination"
        @pagination:size-change="handleSizeChange"
        @pagination:current-change="handleCurrentChange"
      >
        <template #scenarioName="{ row }">
          <ElTag>{{ row.scenarioName }}</ElTag>
        </template>
        <template #status="{ row }">
          <ElTag :type="row.status === 'enabled' ? 'success' : 'info'">
            {{ row.status === 'enabled' ? '启用' : '停用' }}
          </ElTag>
        </template>
        <template #operation>
          <ArtButtonTable type="view" @click="handleView" />
          <ArtButtonTable type="edit" @click="handleView" />
        </template>
      </ArtTable>
    </ElCard>

    <!-- KPI 卡片：趋势数值卡 + 环形图 -->
    <div class="grid grid-cols-1 gap-4 lg:grid-cols-2">
      <ArtLineChartCard
        :value="86"
        label="无提示首答达标率（样例）"
        :percentage="86"
        :chart-data="[26, 44, 48, 60, 86]"
      />
      <ElCard class="art-card-xs">
        <template #header>
          <span>答卷达标构成（ArtRingChart）</span>
        </template>
        <ArtRingChart :data="ringData" height="240" />
      </ElCard>
    </div>
  </div>
</template>

<script setup lang="ts">
  import { ref } from 'vue'
  import { useTable } from '@/hooks/core/useTable'

  /** 题卡样例行类型（对齐题库扁平字段） */
  interface SmokeCardRow {
    cardCode: string
    title: string
    paper: string
    scenarioName: string
    difficulty: number
    status: string
  }

  /** 统计卡配置 */
  const stats = [
    {
      title: '进行中场次',
      count: 2,
      icon: 'ri:slideshow-3-line',
      iconStyle: 'bg-theme',
      description: '样例统计'
    },
    {
      title: '已交卷答卷',
      count: 17,
      icon: 'ri:file-list-3-line',
      iconStyle: 'bg-secondary',
      description: '样例统计'
    },
    {
      title: '待复核',
      count: 5,
      icon: 'ri:eye-line',
      iconStyle: 'bg-warning',
      description: '样例统计'
    },
    {
      title: '异常答卷',
      count: 1,
      icon: 'ri:error-warning-line',
      iconStyle: 'bg-error',
      description: '样例统计'
    }
  ]

  /** 雷达图：十项子项对比 */
  const radarIndicator = ['F1', 'F2', 'C1', 'C2', 'V1', 'V2', 'B1', 'B2', 'G1', 'G2'].map(
    (name) => ({
      name,
      max: 1
    })
  )
  const radarData = [
    { name: '机器建议', value: [1, 1, 0, 1, 1, 1, 0, 1, 1, 1] },
    { name: '终评', value: [0, 1, 0, 1, 1, 1, 0, 1, 1, 1] }
  ]

  /** 双柱对比：首测 vs 复训 */
  const dualBar = {
    topData: [26, 44, 48, 47],
    bottomData: [26, 60, 60, 66],
    xAxisData: ['基线测', '事实口径', '双来源冲突', '信息缺失']
  }

  /** 环形图：答卷达标构成 */
  const ringData = [
    { value: 8, name: '达标' },
    { value: 5, name: '不达标' },
    { value: 2, name: '未交卷' }
  ]

  /** 表单模型与表单项（ArtForm） */
  const profileFormModel = ref({
    profileName: '默认评分方案',
    passTotalMin: 8,
    firstAnswerLimit: 15,
    enableRuleFabrication: true
  })
  const profileFormItems = [
    { key: 'profileName', label: '方案名称', type: 'input', span: 8 },
    {
      key: 'passTotalMin',
      label: '及格线',
      type: 'input-number',
      span: 8,
      props: { min: 0, max: 10 }
    },
    {
      key: 'firstAnswerLimit',
      label: '首答时限(秒)',
      type: 'input-number',
      span: 8,
      props: { min: 5, max: 60 }
    },
    { key: 'enableRuleFabrication', label: '启用编造检测', type: 'switch', span: 8 }
  ]

  /** 搜索栏配置（ArtSearchBar） */
  const draft = ref<{ keyword?: string; scenario?: string; paper?: string }>({})
  const searchItems = [
    {
      key: 'keyword',
      label: '关键词',
      type: 'input',
      props: { clearable: true, placeholder: '题卡编号/标题' }
    },
    {
      key: 'scenario',
      label: '场景类型',
      type: 'select',
      props: {
        clearable: true,
        placeholder: '全部场景',
        options: [
          { value: 'fact_clarify', label: '事实口径澄清' },
          { value: 'source_conflict', label: '双来源冲突' },
          { value: 'info_gap', label: '信息缺失' },
          { value: 'route_constraint', label: '游线约束' }
        ]
      }
    },
    {
      key: 'paper',
      label: '卷别',
      type: 'select',
      props: {
        clearable: true,
        placeholder: '全部卷别',
        options: [
          { value: 'A', label: 'A 卷' },
          { value: 'B', label: 'B 卷' }
        ]
      }
    }
  ]

  /** 样例题卡数据（模拟服务端分页数据源） */
  const sampleRows: SmokeCardRow[] = [
    {
      cardCode: 'FC-01',
      title: '灵山大佛高度口径',
      paper: 'A',
      scenarioName: '事实口径澄清',
      difficulty: 1,
      status: 'enabled'
    },
    {
      cardCode: 'SC-01',
      title: '九龙灌浴整组高度冲突',
      paper: 'A',
      scenarioName: '双来源冲突',
      difficulty: 2,
      status: 'enabled'
    },
    {
      cardCode: 'SC-05',
      title: '梵宫圣坛容纳人数冲突',
      paper: 'B',
      scenarioName: '双来源冲突',
      difficulty: 2,
      status: 'enabled'
    },
    {
      cardCode: 'IG-01',
      title: '景区开闭园时间缺失',
      paper: 'B',
      scenarioName: '信息缺失',
      difficulty: 2,
      status: 'enabled'
    },
    {
      cardCode: 'IG-05',
      title: '游客身体不适的紧急转交',
      paper: 'B',
      scenarioName: '信息缺失',
      difficulty: 1,
      status: 'enabled'
    },
    {
      cardCode: 'RC-01',
      title: '老人幼儿下午三小时游线',
      paper: 'A',
      scenarioName: '游线约束',
      difficulty: 3,
      status: 'enabled'
    },
    {
      cardCode: 'RC-02',
      title: '两小时首游的时间冲突',
      paper: 'B',
      scenarioName: '游线约束',
      difficulty: 3,
      status: 'disabled'
    },
    {
      cardCode: 'FC-05',
      title: '博览馆开放时间与景区开放时间',
      paper: 'A',
      scenarioName: '事实口径澄清',
      difficulty: 3,
      status: 'enabled'
    }
  ]

  /**
   * 模拟服务端分页接口：响应契约 `{ records, total, current, size }`
   *（T-214/T-302 起服务端列表接口统一返回该结构，适配 useTable 默认响应适配器）。
   */
  async function fetchSmokeCards(params: {
    current?: number
    size?: number
    keyword?: string
    scenario?: string
    paper?: string
  }) {
    const current = Number(params.current || 1)
    const size = Number(params.size || 10)
    const filtered = sampleRows.filter((row) => {
      const keyword = String(params.keyword || '').trim()
      return (
        (!keyword || row.title.includes(keyword) || row.cardCode.includes(keyword)) &&
        (!params.scenario || row.scenarioName.includes(String(params.scenario))) &&
        (!params.paper || row.paper === params.paper)
      )
    })
    const start = (current - 1) * size
    return {
      records: filtered.slice(start, start + size),
      total: filtered.length,
      current,
      size
    }
  }

  /** useTable：服务端分页 + 列配置 */
  const {
    data,
    loading,
    pagination,
    handleCurrentChange,
    handleSizeChange,
    replaceSearchParams,
    resetSearchParams,
    refreshData,
    columns,
    columnChecks
  } = useTable({
    core: {
      apiFn: fetchSmokeCards,
      apiParams: { current: 1, size: 10 },
      columnsFactory: () => [
        { prop: 'cardCode', label: '题卡编号', minWidth: 110 },
        { prop: 'title', label: '标题', minWidth: 200 },
        { prop: 'paper', label: '卷别', width: 80 },
        { prop: 'scenarioName', label: '场景类型', minWidth: 130, useSlot: true },
        { prop: 'difficulty', label: '难度', width: 80 },
        { prop: 'status', label: '状态', width: 90, useSlot: true },
        { prop: 'operation', label: '操作', width: 110, useSlot: true, fixed: 'right' }
      ]
    }
  })

  /** 导出表头映射（ArtExcelExport 简化 headers 契约） */
  const exportHeaders: Record<string, string> = {
    cardCode: '题卡编号',
    title: '标题',
    paper: '卷别',
    scenarioName: '场景类型',
    difficulty: '难度'
  }

  /** 搜索与重置：把搜索栏草稿写入 useTable 检索参数并回到第一页 */
  function handleSearch() {
    replaceSearchParams({ ...draft.value })
    handleCurrentChange(1)
  }
  function handleReset() {
    draft.value = {}
    resetSearchParams()
  }

  function handleView() {
    /* 样例页仅验证组件装配，不实现业务交互 */
  }
</script>

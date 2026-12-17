<template>
  <div v-loading="loading" class="training-result-page">
    <div class="flex flex-wrap items-center justify-between gap-2 mb-4">
      <div class="flex items-center gap-2">
        <ElButton size="small" plain @click="router.push('/training/results')">
          ← 返回我的考核结果
        </ElButton>
        <h1 class="text-lg font-semibold">
          {{ sheetView?.cardTitle || '考核结果与复训建议' }}
          <span class="ml-1 text-xs font-normal text-gray-400">
            （{{ sheetView?.cardCode || `记录 #${sheetId}` }}）
          </span>
        </h1>
      </div>
      <ElTag v-if="sheetView?.bankVersion" size="small" type="info" effect="plain">
        题库版本 v{{ sheetView.bankVersion }}
      </ElTag>
    </div>

    <!-- 结业考核未签发：中性等待状态，绝不显示为考核失败 -->
    <div v-if="scoreHidden" class="mt-8">
      <ElCard shadow="never" class="waiting-card">
        <ElResult
          icon="info"
          title="答卷已提交，等待教员确认成绩"
          :sub-title="hiddenMessage"
        >
          <template #extra>
            <div class="flex flex-wrap justify-center gap-3">
              <ElButton
                v-if="canManageReview"
                type="primary"
                @click="router.push(`/admin/training/sheets/${sheetId}/review`)"
              >
                前往答卷复核并签发
              </ElButton>
              <ElButton v-else type="primary" @click="router.push('/training/lobby')">
                返回我的实训
              </ElButton>
              <ElButton plain @click="router.push('/training/results')">
                查看其他已出分记录
              </ElButton>
            </div>
          </template>
        </ElResult>
      </ElCard>
    </div>

    <template v-else-if="score">
      <!-- 一、核心结论概览（总分 / 是否达标 / 问题汇总） -->
      <div v-if="!loading" class="grid grid-cols-1 gap-3 mb-4 md:grid-cols-3">
        <ElCard shadow="never" class="summary-card">
          <div class="summary-label">本次考核成绩</div>
          <div class="summary-value" :class="score.sheetPass ? 'is-pass' : 'is-fail'">
            {{ score.totalScore.toFixed(1) }} <span class="summary-unit">/ 10 分</span>
          </div>
          <div class="summary-hint">
            {{
              score.layer === 'final'
                ? `教员已确认签发（${score.signedBy || '带教教员'}）`
                : '系统自动评分建议（自主练习即时参考）'
            }}
          </div>
        </ElCard>

        <ElCard shadow="never" class="summary-card">
          <div class="summary-label">是否达到考核要求</div>
          <div class="mt-2 flex items-center gap-2">
            <ElTag :type="score.sheetPass ? 'success' : 'danger'" size="large" effect="dark">
              {{ score.sheetPass ? '已达标' : '未达标' }}
            </ElTag>
          </div>
          <div class="summary-hint">
            {{
              score.sheetPass
                ? '已达到分数线、独立完成首次回答且无关键错误。'
                : '存在关键错误、首次回答未达标或总分未达及格线，建议按下方建议复训。'
            }}
          </div>
        </ElCard>

        <ElCard shadow="never" class="summary-card">
          <div class="summary-label">需要重点改进的问题</div>
          <div class="summary-value" :class="score.criticalCodes.length > 0 ? 'is-fail' : 'is-pass'">
            {{ score.criticalCodes.length + score.processCodes.length }}
            <span class="summary-unit">项</span>
          </div>
          <div class="summary-hint">
            关键错误 {{ score.criticalCodes.length }} 项 · 流程待改进
            {{ score.processCodes.length }} 项
          </div>
        </ElCard>
      </div>

      <!-- 二、通俗解读：表现亮点、扣分原因与下一步练习建议 -->
      <div class="grid grid-cols-1 gap-4 mb-4 lg:grid-cols-12">
        <ElCard shadow="never" class="lg:col-span-6">
          <template #header>
            <div class="flex items-center justify-between">
              <span class="text-sm font-semibold">表现较好的能力与需要改进的问题</span>
              <ElTag size="small" type="info" effect="plain">按真实作答记录生成</ElTag>
            </div>
          </template>

          <div v-if="passedItems.length > 0" class="mb-3">
            <div class="section-mini-title is-good">表现较好的方面</div>
            <ul class="explain-list">
              <li v-for="item in passedItems" :key="item.key">
                <strong>{{ item.name }}：</strong>{{ item.explanation }}
              </li>
            </ul>
          </div>

          <div v-if="failedItems.length > 0">
            <div class="section-mini-title is-bad">需要改进的问题与扣分原因</div>
            <div class="flex flex-col gap-2">
              <div v-for="item in failedItems" :key="item.key" class="issue-box">
                <div class="flex flex-wrap items-center gap-2 mb-1">
                  <strong class="text-sm">{{ item.name }}</strong>
                  <ElTag
                    v-for="code in item.errorCodes"
                    :key="code"
                    size="small"
                    type="danger"
                    effect="plain"
                  >
                    {{ formatErrorCodeLabel(code) }}
                  </ElTag>
                </div>
                <p class="issue-text">{{ item.explanation }}</p>
                <p class="issue-tip">改进建议：{{ item.improveTip }}</p>
              </div>
            </div>
          </div>
          <ElEmpty v-else description="全部十项能力均已通过，表现非常出色" :image-size="48" />
        </ElCard>

        <ElCard shadow="never" class="lg:col-span-6">
          <template #header>
            <span class="text-sm font-semibold">五项核心能力分布与下一步练习建议</span>
          </template>

          <ArtRadarChart
            height="230px"
            :indicator="radarIndicators"
            :data="radarData"
            show-legend
          />
          <p class="mt-1 mb-3 text-xs text-gray-500">
            图表说明：展示事实判断、需求澄清、资料核验、边界处置、沟通收束五个维度的“本维度通过项占比”（每个维度含 2 项评估，50% 表示通过 1 项）。
          </p>

          <div v-if="score.retrain?.suggestions?.length" class="retrain-box">
            <div class="section-mini-title is-warn">下一步针对性练习建议</div>
            <div class="flex flex-col gap-2">
              <div
                v-for="(sug, idx) in score.retrain.suggestions"
                :key="idx"
                class="p-2 text-xs rounded bg-amber-50"
              >
                <ElTag size="small" type="danger" class="mr-1">
                  {{ formatErrorCodeLabel(sug.errorType) }}
                </ElTag>
                <span>{{ sug.focus }}</span>
              </div>
            </div>
          </div>
          <div v-else class="retrain-box is-ok">
            本题无需安排强制复训，可继续在实训大厅挑战其他情景题目以巩固服务规范。
          </div>
        </ElCard>
      </div>

      <!-- 三、可展开的详细评分细则（十项子项与规则依据） -->
      <ElCollapse v-model="expandedPanels" class="mb-4">
        <ElCollapseItem name="items" :title="`查看十项能力逐项评估依据（已通过 ${passedItems.length} / 10 项）`">
          <div class="item-grid">
            <div v-for="key in TRAINING_SCORE_ITEM_KEYS" :key="key" class="item-card">
              <div class="flex flex-wrap items-center justify-between gap-1 mb-1">
                <div class="flex items-center gap-2">
                  <strong class="text-sm">{{ SCORE_ITEM_LABELS[key]?.name || key }}</strong>
                  <span class="text-xs text-gray-400">({{ key }})</span>
                </div>
                <ElTag size="small" :type="score.items[key]?.pass ? 'success' : 'danger'">
                  {{ score.items[key]?.pass ? '通过' : '未通过' }}
                </ElTag>
              </div>
              <p class="item-reason">
                {{
                  buildReadableItemExplanation(key, score.items[key], {
                    firstAnswerLimitMs: sheetView?.firstAnswerLimitMs,
                    tFirstMs: sheetView?.tFirstMs
                  })
                }}
              </p>
              <div v-if="score.items[key]?.ruleId" class="mt-1 text-xs text-gray-400">
                评估依据：{{ formatRuleLabel(score.items[key]?.ruleId) }}
              </div>
            </div>
          </div>
        </ElCollapseItem>

        <ElCollapseItem name="timeline" :title="`查看当时的作答处理过程记录（共 ${events.length} 条记录）`">
          <TrainingTimeline :events="events" />
        </ElCollapseItem>
      </ElCollapse>
    </template>
  </div>
</template>

<script setup lang="ts">
  import { computed, onMounted, ref } from 'vue'
  import { useRoute, useRouter } from 'vue-router'
  import { useUserStore } from '@/store/modules/user'
  import {
    fetchTrainingSheetScore,
    fetchTrainingSheetView,
    fetchTrainingTimeline,
    TRAINING_SCORE_ITEM_KEYS,
    type TrainingEventItem,
    type TrainingScoreItemKey,
    type TrainingSheetView
  } from '@/api/training'
  import TrainingTimeline from '@/components/training/TrainingTimeline.vue'
  import {
    DIMENSION_LABELS,
    SCORE_ITEM_LABELS,
    buildReadableItemExplanation,
    formatErrorCodeLabel,
    formatRuleLabel
  } from '@/utils/training/terminology'

  type ScoreResponse = Awaited<ReturnType<typeof fetchTrainingSheetScore>>

  const DIMENSION_LIST = [
    DIMENSION_LABELS.F,
    DIMENSION_LABELS.C,
    DIMENSION_LABELS.V,
    DIMENSION_LABELS.B,
    DIMENSION_LABELS.G
  ]

  const route = useRoute()
  const router = useRouter()
  const userStore = useUserStore()
  const canManageReview = computed(() =>
    userStore.info?.roles?.some((role) => ['R_INSTRUCTOR', 'R_SUPER'].includes(role))
  )
  const sheetId = computed(() => Number(route.params.sheetId || 0))

  const loading = ref(false)
  const sheetView = ref<TrainingSheetView | null>(null)
  const score = ref<ScoreResponse | null>(null)
  const events = ref<TrainingEventItem[]>([])
  const scoreHidden = ref(false)
  const hiddenMessage = ref(
    '结业考核答卷需经两位评分人独立复核并由教员确认签发后方可展示正式成绩，请稍后回来查看。'
  )
  const expandedPanels = ref<string[]>([])

  const radarIndicators = DIMENSION_LIST.map((d) => ({ name: d.name, max: 100 }))

  const radarData = computed(() => {
    if (!score.value) return []
    const values = DIMENSION_LIST.map((dim) => {
      const itemsMap = score.value?.items as Record<string, { pass?: boolean } | undefined> | undefined
      const passed = dim.keys.filter((k) => itemsMap?.[k]?.pass === true).length
      return Math.round((passed / dim.keys.length) * 100)
    })
    return [{ name: '本维度通过项占比 (%)', value: values }]
  })

  const passedItems = computed(() => {
    if (!score.value) return []
    return TRAINING_SCORE_ITEM_KEYS.filter((k) => score.value?.items?.[k]?.pass === true).map(
      (key) => ({
        key,
        name: SCORE_ITEM_LABELS[key]?.name || key,
        explanation: buildReadableItemExplanation(key, score.value?.items?.[key], {
          firstAnswerLimitMs: sheetView.value?.firstAnswerLimitMs,
          tFirstMs: sheetView.value?.tFirstMs
        })
      })
    )
  })

  const failedItems = computed(() => {
    if (!score.value) return []
    return TRAINING_SCORE_ITEM_KEYS.filter((k) => score.value?.items?.[k]?.pass !== true).map(
      (key) => ({
        key,
        name: SCORE_ITEM_LABELS[key]?.name || key,
        errorCodes: score.value?.items?.[key]?.errorCodes || [],
        explanation: buildReadableItemExplanation(key, score.value?.items?.[key], {
          firstAnswerLimitMs: sheetView.value?.firstAnswerLimitMs,
          tFirstMs: sheetView.value?.tFirstMs
        }),
        improveTip: SCORE_ITEM_LABELS[key]?.improveTip || '请针对本项要求加强练习。'
      })
    )
  })

  async function loadData() {
    if (!sheetId.value) return
    loading.value = true
    try {
      const [viewRes, scoreRes, timelineRes] = await Promise.all([
        fetchTrainingSheetView(sheetId.value).catch(() => null),
        fetchTrainingSheetScore(sheetId.value).catch((err: unknown) => {
          const status = (err as { code?: number })?.code
          scoreHidden.value = true
          if (status === 403) {
            hiddenMessage.value =
              '结业考核答卷在教员复核签发前暂不展示成绩，签发后即可在此查看完整评价与复训建议。'
          } else {
            hiddenMessage.value = '当前答卷正在生成评价记录，请稍后刷新查看。'
          }
          return null
        }),
        fetchTrainingTimeline(sheetId.value).catch(() => null)
      ])
      sheetView.value = viewRes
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

  .waiting-card {
    max-width: 680px;
    margin: 0 auto;
  }

  .summary-card {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .summary-label {
    font-size: 13px;
    color: var(--art-gray-500);
  }

  .summary-value {
    font-size: 28px;
    font-weight: 700;
    line-height: 1.2;

    &.is-pass {
      color: var(--el-color-success);
    }

    &.is-fail {
      color: var(--el-color-danger);
    }
  }

  .summary-unit {
    font-size: 13px;
    font-weight: 400;
    color: var(--art-gray-500);
  }

  .summary-hint {
    font-size: 12px;
    color: var(--art-gray-500);
  }

  .section-mini-title {
    margin-bottom: 8px;
    font-size: 13px;
    font-weight: 600;

    &.is-good {
      color: var(--el-color-success);
    }

    &.is-bad {
      color: var(--el-color-danger);
    }

    &.is-warn {
      color: #b45309;
    }
  }

  .explain-list {
    padding-left: 18px;
    margin: 0;
    font-size: 13px;
    line-height: 1.6;
    color: var(--art-gray-700);
  }

  .issue-box {
    padding: 10px 12px;
    background: rgb(254 242 242 / 70%);
    border: 1px solid rgb(254 202 202 / 80%);
    border-radius: 8px;
  }

  .issue-text {
    margin: 0 0 4px;
    font-size: 13px;
    line-height: 1.5;
    color: var(--art-gray-800);
  }

  .issue-tip {
    margin: 0;
    font-size: 12px;
    color: #047857;
  }

  .retrain-box {
    padding: 10px 12px;
    font-size: 13px;
    background: var(--art-gray-100);
    border-radius: 8px;

    &.is-ok {
      color: #047857;
      background: rgb(16 185 129 / 10%);
    }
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

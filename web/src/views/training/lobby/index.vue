<template>
  <div v-loading="loading" class="training-lobby-page">
    <div class="lobby-header">
      <div>
        <div class="flex items-center gap-2">
          <h1 class="text-xl font-semibold">
            {{ viewHeading }}
          </h1>
          <ElTag v-if="isDemoSession" type="warning" size="small" effect="dark">
            演示学员视图（仅当前标签页有效）
          </ElTag>
        </div>
        <p class="mt-1 text-xs text-gray-500">
          {{ viewSubtitle }}
        </p>
      </div>
      <div class="flex items-center gap-2">
        <ElButton v-if="isDemoSession" size="small" type="warning" plain @click="exitDemoSession">
          退出演示视图
        </ElButton>
        <ElButton v-else-if="canManage" type="primary" plain @click="returnToManagement">
          返回实训管理
        </ElButton>
        <ElButton v-else plain @click="userStore.logOut()">退出登录</ElButton>
        <ElButton size="small" plain :loading="loading" @click="loadData">刷新任务</ElButton>
      </div>
    </div>

    <div v-if="activeView === 'tasks' && !loading" class="grid grid-cols-1 gap-3 mb-4 sm:grid-cols-2 lg:grid-cols-4">
      <ArtStatsCard
        title="待完成实训"
        :count="pendingSheets.length"
        description="待开始或接待进行中"
        icon="ri:edit-box-line"
        icon-style="bg-blue-500"
      />
      <ArtStatsCard
        title="已交卷记录"
        :count="submittedSheets.length"
        description="已封存等待确认或已签发"
        icon="ri:checkbox-circle-line"
        icon-style="bg-emerald-500"
      />
      <ArtStatsCard
        title="待完成复训"
        :count="pendingRetrains.length"
        description="针对薄弱环节再次练习"
        icon="ri:restart-line"
        icon-style="bg-amber-500"
      />
      <ArtStatsCard
        title="参与场次"
        :count="sessions.length"
        description="含自主练习、结业考核与复训"
        icon="ri:calendar-check-line"
        icon-style="bg-teal-500"
      />
    </div>

    <!-- 流程指引条 -->
    <div v-if="activeView === 'tasks'" class="lobby-flow-tip">
      <span class="flow-badge">接待流程</span>
      <span>进入实训</span><span>→</span><span>听取游客问题</span><span>→</span><span>首次回答</span><span>→</span><span>查阅资料与核实</span><span>→</span><span>最终答复并交卷</span><span>→</span><span>查看成绩</span>
    </div>

    <!-- 复训任务区块（在“我的实训”有复训时置顶提示，或在“我的复训任务”视图作为主内容） -->
    <ElCard
      v-if="(activeView === 'retrains' || retrainTasks.length > 0)"
      shadow="never"
      class="mb-4"
    >
      <template #header>
        <div class="flex items-center justify-between">
          <span class="text-base font-semibold">我的复训任务</span>
          <ElTag size="small" type="warning">针对薄弱环节再次练习</ElTag>
        </div>
      </template>
      <ElEmpty v-if="retrainTasks.length === 0" description="暂无需要完成的复训任务，继续保持良好表现" />
      <div v-else class="flex flex-col gap-2">
        <div v-for="task in retrainTasks" :key="task.taskId" class="retrain-item">
          <div class="flex flex-col gap-1">
            <div class="flex flex-wrap items-center gap-2">
              <strong class="text-sm">复训任务 #{{ task.taskId }}</strong>
              <ElTag
                size="small"
                :type="
                  task.status === 'completed'
                    ? 'success'
                    : task.status === 'in_progress'
                      ? 'warning'
                      : 'info'
                "
              >
                {{ RETRAIN_STATUS[task.status] || task.status }}
              </ElTag>
              <ElTag v-for="code in task.errorCodes" :key="code" size="small" type="danger">
                {{ code }}
              </ElTag>
            </div>
            <p class="m-0 text-xs text-gray-500">
              {{ task.focus || '请针对薄弱场景完成复训演练' }}
              <span v-if="task.dueAt"> · 截止：{{ formatTime(task.dueAt) }}</span>
            </p>
          </div>
          <ElButton
            v-if="task.status === 'pending'"
            type="primary"
            size="small"
            :loading="startingTaskId === task.taskId"
            @click="handleStartRetrain(task.taskId)"
          >
            启动复训
          </ElButton>
          <ElTag v-else size="small" type="info">
            已签 {{ task.signedSheetCount }} / {{ task.retrainSheetCount }}
          </ElTag>
        </div>
      </div>
    </ElCard>

    <div v-if="activeView === 'tasks'" class="grid grid-cols-1 gap-4 lg:grid-cols-12">
      <div class="lg:col-span-8">
        <MySheetList title="待开始与进行中的实训任务" :sessions="sessions" :sheets="pendingSheets" />
      </div>

      <div class="lg:col-span-4">
        <ArtDataListCard
          title="最近实训场次"
          subtitle="点击左侧任务卡片开始或继续接待"
          :list="sessionActivityList"
          :max-count="6"
        />
      </div>
    </div>

    <ElCard v-if="activeView === 'results' || (activeView === 'tasks' && submittedSheets.length > 0)" shadow="never" class="mt-4">
      <template #header>
        <div class="flex items-center justify-between">
          <span class="text-base font-semibold">{{ activeView === 'results' ? '我的考核结果与已交卷记录' : '最近已交卷记录' }}</span>
          <span class="text-xs text-gray-500">结业考核需等待教员复核签发后展示正式成绩</span>
        </div>
      </template>
      <ElEmpty v-if="submittedSheets.length === 0" description="暂无已交卷记录，完成任意实训任务后可在此查看成绩与回放" />
      <div v-else class="flex flex-col gap-2">
        <div v-for="sheet in submittedSheets" :key="sheet.id" class="retrain-item">
          <div class="flex flex-col gap-1">
            <div class="flex flex-wrap items-center gap-2">
              <strong class="text-sm">{{ sheet.cardTitle || sheet.cardCode }}</strong>
              <span class="text-xs text-gray-400">({{ sheet.cardCode }})</span>
              <span class="text-xs text-gray-500">{{ sheet.sessionTitle }}</span>
              <ElTag
                v-if="sheet.sessionMode === 'graduation' && sheet.finalTotal == null"
                size="small"
                type="warning"
              >
                等待教员确认成绩
              </ElTag>
              <ElTag
                v-else-if="sheet.finalSheetPass === true"
                size="small"
                type="success"
              >
                已达标 · {{ sheet.finalTotal }} 分
              </ElTag>
              <ElTag
                v-else-if="sheet.finalSheetPass === false"
                size="small"
                type="danger"
              >
                未达标 · {{ sheet.finalTotal }} 分
              </ElTag>
              <ElTag v-else size="small" type="success">已封存</ElTag>
            </div>
            <span class="text-xs text-gray-400">
              交卷时间：{{ formatTime(sheet.submittedAt) }}
            </span>
          </div>
          <ElButton
            type="success"
            size="small"
            plain
            @click="router.push(`/training/results/${sheet.id}`)"
          >
            查看成绩与复训建议
          </ElButton>
        </div>
      </div>
    </ElCard>
  </div>
</template>

<script setup lang="ts">
  import { useUserStore } from '@/store/modules/user'
  import { computed, onMounted, ref } from 'vue'
  import { useRoute, useRouter } from 'vue-router'
  import { ElMessage } from 'element-plus'
  import {
    fetchMyRetrainTasks,
    fetchMyTrainingSessions,
    fetchMyTrainingSheets,
    redeemTrainingDemoTicket,
    startMyRetrainTask,
    type TrainingRetrainTaskRow,
    type TrainingTraineeSessionRow,
    type TrainingTraineeSheetRow
  } from '@/api/training'
  import MySheetList from '@/components/training/MySheetList.vue'

  const RETRAIN_STATUS: Record<string, string> = {
    pending: '待启动',
    in_progress: '复训中',
    completed: '已完成',
    cancelled: '已取消'
  }

  const route = useRoute()
  const router = useRouter()
  const loading = ref(false)
  const userStore = useUserStore()

  const activeView = computed<'tasks' | 'results' | 'retrains'>(() => {
    const tab = route.meta?.lobbyTab
    if (tab === 'results' || tab === 'retrains') return tab
    return 'tasks'
  })

  const viewHeading = computed(() => {
    if (activeView.value === 'results') return '我的考核结果'
    if (activeView.value === 'retrains') return '我的复训任务'
    return '实训大厅 · 我的实训'
  })

  const viewSubtitle = computed(() => {
    if (activeView.value === 'results') {
      return '查看已提交答卷的评分结果、能力表现与改进建议；结业考核在教员确认签发后展示正式成绩。'
    }
    if (activeView.value === 'retrains') {
      return '查看教员为您安排的针对性复训任务，巩固薄弱能力并对比首次与复训提升情况。'
    }
    return '查看老师安排的实训任务，进入模拟游客咨询场景，完成服务接待练习与考核。'
  })
  const canManage = computed(() =>
    userStore.info?.roles?.some((role) => ['R_INSTRUCTOR', 'R_SUPER'].includes(role))
  )
  function returnToManagement() {
    const previous = window.history.state?.back
    const target =
      typeof previous === 'string' && previous.startsWith('/admin/training/')
        ? previous
        : '/admin/training/sessions'
    void router.replace(target)
  }

  const isDemoSession = ref(false)
  const startingTaskId = ref<number | null>(null)
  const sessions = ref<TrainingTraineeSessionRow[]>([])
  const sheets = ref<TrainingTraineeSheetRow[]>([])
  const retrainTasks = ref<TrainingRetrainTaskRow[]>([])

  const pendingSheets = computed(() =>
    sheets.value.filter((s) => s.state !== 'SUBMITTED' && s.state !== 'ABORTED')
  )
  const submittedSheets = computed(() =>
    sheets.value.filter((s) => s.state === 'SUBMITTED' || s.state === 'ABORTED')
  )
  const pendingRetrains = computed(() =>
    retrainTasks.value.filter((t) => t.status === 'pending' || t.status === 'in_progress')
  )

  const sessionActivityList = computed(() =>
    sessions.value.slice(0, 6).map((sess) => ({
      title: sess.title,
      status:
        sess.mySubmittedCount >= sess.mySheetCount && sess.mySheetCount > 0
          ? '已全部交卷'
          : '进行中',
      time: `已完成 ${sess.mySubmittedCount}/${sess.mySheetCount} 张 · v${sess.bankVersion}`,
      class:
        sess.mySubmittedCount >= sess.mySheetCount && sess.mySheetCount > 0
          ? 'bg-emerald-500'
          : 'bg-blue-500',
      icon: 'ri:file-list-3-line'
    }))
  )

  function formatTime(ts?: number | null): string {
    if (!ts) return '-'
    return new Date(ts).toLocaleString('zh-CN', { hour12: false })
  }

  async function loadData() {
    loading.value = true
    try {
      const [sessRes, sheetRes, retrainRes] = await Promise.all([
        fetchMyTrainingSessions({ current: 1, size: 50 }),
        fetchMyTrainingSheets({ current: 1, size: 100 }),
        fetchMyRetrainTasks({ current: 1, size: 50 })
      ])
      sessions.value = sessRes.records || []
      sheets.value = sheetRes.records || []
      retrainTasks.value = retrainRes.records || []
    } finally {
      loading.value = false
    }
  }

  async function handleStartRetrain(taskId: number) {
    startingTaskId.value = taskId
    try {
      const res = await startMyRetrainTask(taskId)
      ElMessage.success(`复训场次已生成（共 ${res.sheets} 张答卷）`)
      if (res.retrainSheetIds.length > 0) {
        router.push(`/training/sheets/${res.retrainSheetIds[0]}`)
      } else {
        await loadData()
      }
    } finally {
      startingTaskId.value = null
    }
  }

  async function bootstrapDemoTicket() {
    const rawTicket = route.query.ticket
    const ticket = Array.isArray(rawTicket) ? rawTicket[0] : rawTicket
    if (ticket && String(ticket).trim()) {
      try {
        const redeemed = await redeemTrainingDemoTicket(String(ticket).trim())
        sessionStorage.setItem('training_demo_token', redeemed.token)
        // T-315 H（P1）：已兑换学员身份持久到本标签页 sessionStorage，顶栏显示演示学员
        //（而非打开票据的管理员身份）；退出演示时一并清除。
        sessionStorage.setItem(
          'training_demo_identity',
          JSON.stringify({
            userName: redeemed.user?.userName || '',
            displayName: redeemed.user?.displayName || ''
          })
        )
        isDemoSession.value = true
        ElMessage.success(`已进入学员 ${redeemed.user?.userName || ''} 的独立演示视图`)
      } catch {
        ElMessage.error('一次性演示票据无效、已过期或已被使用')
      } finally {
        const nextQuery = { ...route.query }
        delete nextQuery.ticket
        router.replace({ path: route.path, query: nextQuery }).catch(() => {})
      }
    } else {
      isDemoSession.value = Boolean(
        typeof sessionStorage !== 'undefined' && sessionStorage.getItem('training_demo_token')
      )
    }
  }

  function exitDemoSession() {
    sessionStorage.removeItem('training_demo_token')
    sessionStorage.removeItem('training_demo_identity')
    isDemoSession.value = false
    ElMessage.info('已清除当前标签页的演示学员令牌')
    if (canManage.value) returnToManagement()
    else userStore.logOut()
  }

  onMounted(async () => {
    await bootstrapDemoTicket()
    await loadData()
  })
</script>

<style scoped lang="scss">
  .training-lobby-page {
    max-width: 1320px;
    padding: 20px;
    margin: 0 auto;
  }

  .lobby-header {
    display: flex;
    flex-wrap: wrap;
    gap: 12px;
    align-items: center;
    justify-content: space-between;
    margin-bottom: 16px;
  }

  .lobby-flow-tip {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    align-items: center;
    padding: 10px 14px;
    margin-bottom: 16px;
    font-size: 13px;
    color: var(--art-gray-700);
    background: var(--el-color-primary-light-9);
    border-radius: 8px;
  }

  .flow-badge {
    padding: 2px 8px;
    font-size: 12px;
    font-weight: 600;
    color: var(--el-color-primary);
    background: #fff;
    border-radius: 999px;
  }

  .retrain-item {
    display: flex;
    flex-wrap: wrap;
    gap: 10px;
    align-items: center;
    justify-content: space-between;
    padding: 10px 12px;
    border: 1px solid var(--el-border-color-lighter);
    border-radius: 8px;
  }
</style>

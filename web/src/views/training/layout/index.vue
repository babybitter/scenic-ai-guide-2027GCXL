<template>
  <div class="training-shell">
    <header class="training-topbar">
      <div class="training-brand" @click="goView('/training/lobby')">
        <span class="training-brand-dot" />
        <span class="training-brand-title">{{ $t('app.navGroupTraining') }}</span>
        <span class="training-brand-sub">· {{ $t('app.navTrainingLobby') }}</span>
      </div>

      <nav class="training-topbar-nav" aria-label="实训大厅导航">
        <ElButton
          size="small"
          :type="activeView === 'tasks' ? 'primary' : 'default'"
          :plain="activeView !== 'tasks'"
          @click="goView('/training/lobby')"
        >
          我的实训
        </ElButton>
        <ElButton
          size="small"
          :type="activeView === 'results' ? 'primary' : 'default'"
          :plain="activeView !== 'results'"
          @click="goView('/training/results')"
        >
          我的考核结果
        </ElButton>
        <ElButton
          size="small"
          :type="activeView === 'retrains' ? 'primary' : 'default'"
          :plain="activeView !== 'retrains'"
          @click="goView('/training/retrains')"
        >
          我的复训任务
          <span v-if="pendingRetrainCount > 0" class="ml-1">({{ pendingRetrainCount }})</span>
        </ElButton>
      </nav>

      <div class="training-topbar-right">
        <span v-if="topbarUserName" class="training-user-chip">
          {{ topbarUserName }}
          <ElTag
            v-if="demoIdentity?.userName"
            size="small"
            type="warning"
            effect="plain"
            class="ml-1"
          >
            演示学员
          </ElTag>
        </span>

        <ElButton v-if="isDemoSession" size="small" type="warning" plain @click="exitDemoSession">
          退出演示视图
        </ElButton>
        <template v-else>
          <ElButton v-if="canManage" size="small" type="primary" plain @click="returnToManagement">
            返回实训管理
          </ElButton>
          <ElButton
            v-if="canVisitGuide"
            size="small"
            plain
            @click="router.push('/guide/experience')"
          >
            AI 导览
          </ElButton>
          <ElButton size="small" text @click="userStore.logOut()">退出登录</ElButton>
        </template>
      </div>
    </header>

    <main class="training-main">
      <RouterView />
    </main>
  </div>
</template>

<script setup lang="ts">
  import { computed, onMounted, ref } from 'vue'
  import { useRoute, useRouter } from 'vue-router'
  import { useUserStore } from '@/store/modules/user'
  import { fetchMyRetrainTasks } from '@/api/training'

  const route = useRoute()
  const router = useRouter()
  const userStore = useUserStore()

  const isDemoSession = ref(false)
  const pendingRetrainCount = ref(0)

  const demoIdentity = computed<{ userName?: string; displayName?: string } | null>(() => {
    if (typeof sessionStorage === 'undefined') return null
    if (!sessionStorage.getItem('training_demo_token')) return null
    try {
      const raw = sessionStorage.getItem('training_demo_identity')
      return raw ? (JSON.parse(raw) as { userName?: string; displayName?: string }) : null
    } catch {
      return null
    }
  })

  const activeView = computed<'tasks' | 'results' | 'retrains'>(() => {
    const tab = route.meta?.lobbyTab
    if (tab === 'results' || tab === 'retrains') return tab
    return 'tasks'
  })

  const canManage = computed(
    () =>
      !isDemoSession.value &&
      userStore.info?.permissions?.some((path) => path === '*' || path === '/admin/training')
  )

  const canVisitGuide = computed(
    () =>
      !isDemoSession.value &&
      (userStore.info?.permissions?.includes('*') ||
        userStore.info?.permissions?.some((p) => p.startsWith('/guide')))
  )

  const topbarUserName = computed(() => {
    if (demoIdentity.value?.userName) return demoIdentity.value.userName
    return userStore.info?.userName || ''
  })

  function goView(path: string) {
    router.push(path)
  }

  function returnToManagement() {
    const previous = window.history.state?.back
    const target =
      typeof previous === 'string' && previous.startsWith('/admin/training/')
        ? previous
        : '/admin/training/sessions'
    void router.replace(target)
  }

  function exitDemoSession() {
    sessionStorage.removeItem('training_demo_token')
    sessionStorage.removeItem('training_demo_identity')
    isDemoSession.value = false
    if (userStore.info?.roles?.some((role) => ['R_INSTRUCTOR', 'R_SUPER'].includes(role))) {
      returnToManagement()
    } else {
      userStore.logOut()
    }
  }

  onMounted(async () => {
    isDemoSession.value = Boolean(
      typeof sessionStorage !== 'undefined' && sessionStorage.getItem('training_demo_token')
    )
    try {
      const res = await fetchMyRetrainTasks()
      pendingRetrainCount.value = (res.records || []).filter((t) =>
        ['pending', 'in_progress'].includes(t.status)
      ).length
    } catch {
      pendingRetrainCount.value = 0
    }
  })
</script>

<style scoped lang="scss">
  .training-shell {
    display: flex;
    flex-direction: column;
    width: 100%;
    height: 100vh;
    overflow: hidden;
    background: var(--art-main-bg-color);
  }

  .training-topbar {
    display: flex;
    flex-shrink: 0;
    flex-wrap: wrap;
    gap: 12px;
    align-items: center;
    justify-content: space-between;
    min-height: 54px;
    padding: 6px 20px;
    background: var(--art-main-bg-color);
    border-bottom: 1px solid var(--art-border-color);
  }

  .training-brand {
    display: flex;
    gap: 8px;
    align-items: center;
    cursor: pointer;
  }

  .training-brand-dot {
    width: 10px;
    height: 10px;
    background: var(--el-color-primary);
    border-radius: 50%;
  }

  .training-brand-title {
    font-size: 15px;
    font-weight: 600;
    color: var(--art-gray-900);
  }

  .training-brand-sub {
    font-size: 13px;
    color: var(--art-gray-500);
  }

  .training-topbar-nav {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    align-items: center;
  }

  .training-topbar-right {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    align-items: center;
  }

  .training-user-chip {
    padding: 4px 10px;
    font-size: 13px;
    color: var(--art-gray-700);
    background: var(--art-gray-200);
    border-radius: 999px;
  }

  .training-main {
    flex: 1;
    min-height: 0;
    overflow: auto;
  }
</style>

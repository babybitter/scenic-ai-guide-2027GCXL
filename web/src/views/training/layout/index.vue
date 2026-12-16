<template>
  <div class="training-shell">
    <header class="training-topbar">
      <div class="training-brand" @click="goLobby">
        <span class="training-brand-dot"></span>
        <span class="training-brand-title">{{ $t('app.navTraining') }}</span>
        <span class="training-brand-sub">{{ $t('app.navTrainingLobby') }}</span>
      </div>
      <div class="training-topbar-right">
        <span v-if="topbarUserName" class="training-user-chip">
          {{ topbarUserName
          }}<ElTag
            v-if="demoIdentity?.userName"
            size="small"
            type="warning"
            effect="plain"
            class="ml-1"
            >演示</ElTag
          >
        </span>
        <ElButton size="small" text @click="goLobby">
          {{ $t('app.navTrainingLobby') }}
        </ElButton>
      </div>
    </header>
    <main class="training-main">
      <RouterView />
    </main>
  </div>
</template>

<script setup lang="ts">
  import { computed } from 'vue'
  import { useRouter } from 'vue-router'
  import { useUserStore } from '@/store/modules/user'

  const router = useRouter()
  const userStore = useUserStore()

  // T-315 H（P1）：演示票据打开的标签页顶栏显示已兑换学员身份（普通教员/管理员
  // 的原身份不受影响）；退出演示后回退原身份。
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

  const topbarUserName = computed(() => {
    if (demoIdentity.value?.userName) return demoIdentity.value.userName
    return userStore.info?.userName || ''
  })

  function goLobby() {
    router.push('/training/lobby')
  }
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
    align-items: center;
    justify-content: space-between;
    height: 52px;
    padding: 0 20px;
    background: var(--art-main-bg-color);
    border-bottom: 1px solid var(--art-border-color);
  }

  .training-brand {
    display: flex;
    gap: 10px;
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
    font-size: 16px;
    font-weight: 600;
    color: var(--art-gray-900);
  }

  .training-brand-sub {
    font-size: 13px;
    color: var(--art-gray-500);
  }

  .training-topbar-right {
    display: flex;
    gap: 12px;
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

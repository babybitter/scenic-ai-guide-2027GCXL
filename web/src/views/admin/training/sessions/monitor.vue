<template>
  <div class="p-4">
    <div class="mb-3">
      <ElButton size="small" plain @click="router.push('/admin/training/sessions')">
        ← 返回场次列表
      </ElButton>
    </div>
    <SessionMonitor :session-id="sessionId" />
  </div>
</template>

<script setup lang="ts">
  import { computed } from 'vue'
  import { useRoute, useRouter } from 'vue-router'
  import SessionMonitor from '@/components/training/SessionMonitor.vue'

  const route = useRoute()
  const router = useRouter()
  const sessionId = computed(() => Number(route.params.sessionId || 0))
</script>

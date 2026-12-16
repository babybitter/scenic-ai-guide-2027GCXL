<template>
  <div class="p-4">
    <div class="flex flex-wrap items-center justify-between gap-2 mb-3">
      <ElButton size="small" plain @click="router.push('/admin/training/sessions')">
        ← 返回场次列表
      </ElButton>
      <ElButton size="small" type="primary" plain @click="openDemoTicketDialog">
        打开学员视图（一次性票据）
      </ElButton>
    </div>

    <SessionMonitor :session-id="sessionId" />

    <ElDialog v-model="ticketDialogVisible" title="签发 60 秒一次性学员演示票据" width="460px">
      <ElAlert
        type="info"
        show-icon
        :closable="false"
        class="mb-3"
        title="将在新标签页打开 /training/lobby?ticket=...，短期学员令牌仅写入该标签页 sessionStorage，不会覆盖教员当前登录态。"
      />
      <ElForm label-width="88px" size="small">
        <ElFormItem label="目标学员" required>
          <ElSelect
            v-model="selectedTraineeId"
            filterable
            allow-create
            placeholder="选择本场次参训学员"
            style="width: 100%"
          >
            <ElOption
              v-for="item in traineeOptions"
              :key="item.id"
              :label="`${item.displayName || item.username} (ID: ${item.id})`"
              :value="String(item.id)"
            />
          </ElSelect>
        </ElFormItem>
      </ElForm>
      <template #footer>
        <ElButton @click="ticketDialogVisible = false">取消</ElButton>
        <ElButton type="primary" :loading="issuing" @click="handleIssueTicket">
          签发并打开新标签页
        </ElButton>
      </template>
    </ElDialog>
  </div>
</template>

<script setup lang="ts">
  import { computed, ref } from 'vue'
  import { useRoute, useRouter } from 'vue-router'
  import { ElMessage } from 'element-plus'
  import {
    fetchTrainingSessionDetail,
    fetchTrainingTrainees,
    issueTrainingDemoTicket
  } from '@/api/training'
  import SessionMonitor from '@/components/training/SessionMonitor.vue'

  const route = useRoute()
  const router = useRouter()
  const sessionId = computed(() => Number(route.params.sessionId || 0))

  const ticketDialogVisible = ref(false)
  const issuing = ref(false)
  const selectedTraineeId = ref('')
  const traineeOptions = ref<
    Array<{ id: string | number; username: string; displayName?: string }>
  >([])

  async function openDemoTicketDialog() {
    ticketDialogVisible.value = true
    try {
      // T-315 E：演示票据候选走实训域只读学员列表（普通教员可用）。
      const [detail, userRes] = await Promise.all([
        sessionId.value ? fetchTrainingSessionDetail(sessionId.value) : Promise.resolve(null),
        fetchTrainingTrainees({ size: 500 })
      ])
      const allTrainees = userRes.records || []
      const sessionTraineeIds = new Set(
        (detail?.sheets || []).map((s) => String(s.traineeId || '')).filter(Boolean)
      )
      const matched = allTrainees.filter(
        (u) => sessionTraineeIds.has(String(u.id)) || sessionTraineeIds.has(u.username)
      )
      traineeOptions.value = matched.length > 0 ? matched : allTrainees
      if (!selectedTraineeId.value && traineeOptions.value.length > 0) {
        selectedTraineeId.value = String(traineeOptions.value[0].id)
      }
    } catch {
      traineeOptions.value = []
    }
  }

  async function handleIssueTicket() {
    const traineeId = selectedTraineeId.value.trim()
    if (!traineeId) {
      ElMessage.warning('请选择或输入目标学员 ID')
      return
    }
    issuing.value = true
    try {
      const issued = await issueTrainingDemoTicket({
        traineeId,
        sessionId: sessionId.value || undefined
      })
      // Web 应用采用 createWebHashHistory()，使用 #/training/lobby 确保开发与 Electron 静态托管均不 404。
      const baseHref = window.location.href.split('#')[0]
      const targetUrl = `${baseHref}#/training/lobby?ticket=${encodeURIComponent(issued.ticket)}`
      window.open(targetUrl, '_blank')
      ElMessage.success('已签发 60 秒一次性演示票据并在新标签页打开学员视图')
      ticketDialogVisible.value = false
    } finally {
      issuing.value = false
    }
  }
</script>

<template>
  <div class="training-profiles-page">
    <ElAlert
      type="info"
      show-icon
      :closable="false"
      title="设置系统如何评价学员的回答，以及各项能力在最终成绩中的占比。保存修改会自动生成新版本，不影响已签发的历史成绩；涉及编造事实、安全处置不当等关键错误底线规则不可关闭。"
    />

    <div class="grid grid-cols-1 gap-4 lg:grid-cols-12">
      <ElCard class="lg:col-span-4" shadow="never">
        <template #header>
          <div class="flex items-center justify-between">
            <span class="font-semibold">评分方案版本</span>
            <ElButton type="primary" size="small" plain @click="startNewProfile">新建方案</ElButton>
          </div>
        </template>

        <div v-if="profiles.length === 0" class="py-8 text-center text-sm text-gray-400">
          暂无评分方案
        </div>
        <div v-else class="flex flex-col gap-2">
          <div
            v-for="item in profiles"
            :key="`${item.profileId}@${item.profileVersion}`"
            class="profile-list-item"
            :class="{ 'is-active': selectedKey === `${item.profileId}@${item.profileVersion}` }"
            @click="selectProfile(item)"
          >
            <div class="flex items-center justify-between">
              <strong class="text-sm">{{ item.name || item.profileId }}</strong>
              <ElTag size="small" type="primary">v{{ item.profileVersion }}</ElTag>
            </div>
            <div class="mt-1 flex items-center justify-between text-xs text-gray-500">
              <span>ID: {{ item.profileId }}</span>
              <span>及格线 {{ item.thresholds?.passTotalMin ?? 8 }} 分</span>
            </div>
          </div>
        </div>
      </ElCard>

      <ElCard class="lg:col-span-8" shadow="never">
        <template #header>
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div class="flex items-center gap-2">
              <h1 class="text-base font-semibold">{{ $t('app.navTrainingProfiles') }}</h1>
              <ElTag v-if="editingKey" size="small" type="info">基线 {{ editingKey }}</ElTag>
            </div>
            <div class="flex items-center gap-2">
              <span
                class="text-xs"
                :class="weightSum < 5 ? 'text-red-500 font-semibold' : 'text-gray-500'"
              >
                当前权重和：{{ weightSum.toFixed(1) }}（须 ≥ 5.0）
              </span>
              <ElButton size="small" plain @click="activeTab = 'preview'">试算影响预览</ElButton>
              <ElButton
                type="primary"
                size="small"
                :disabled="weightSum < 5"
                :loading="saving"
                @click="handleSave"
              >
                保存为新版本
              </ElButton>
            </div>
          </div>
        </template>

        <ElTabs v-model="activeTab">
          <ElTabPane label="权重与阈值配置" name="weights">
            <ElForm label-width="120px" size="small">
              <div class="grid grid-cols-1 gap-x-4 md:grid-cols-3">
                <ElFormItem label="方案 ID" required>
                  <ElInput
                    v-model="draft.profileId"
                    :disabled="!isCreating"
                    placeholder="如 default / strict"
                  />
                </ElFormItem>
                <ElFormItem label="方案名称" required>
                  <ElInput v-model="draft.name" placeholder="方案显示名称" />
                </ElFormItem>
                <ElFormItem label="及格总分阈值">
                  <ElInputNumber
                    v-model="draft.passTotalMin"
                    :min="5"
                    :max="10"
                    :step="0.5"
                    style="width: 100%"
                  />
                </ElFormItem>
              </div>

              <ElDivider content-position="left">十项子项权重（0.0 – 3.0，步长 0.5）</ElDivider>

              <div class="grid grid-cols-1 gap-x-6 gap-y-1 md:grid-cols-2">
                <div v-for="meta in ITEM_META" :key="meta.key" class="weight-row">
                  <div class="weight-label">
                    <ElTag size="small" effect="plain">{{ meta.key }}</ElTag>
                    <span class="text-xs font-medium">{{ meta.label }}</span>
                  </div>
                  <div class="weight-controls">
                    <ElSlider
                      v-model="draft.weights[meta.key]"
                      :min="0"
                      :max="3"
                      :step="0.5"
                      style="flex: 1"
                    />
                    <ElInputNumber
                      v-model="draft.weights[meta.key]"
                      :min="0"
                      :max="3"
                      :step="0.5"
                      size="small"
                      controls-position="right"
                      style="width: 82px"
                    />
                  </div>
                </div>
              </div>

              <ElAlert
                v-if="weightSum < 5"
                type="error"
                show-icon
                :closable="false"
                class="mt-2"
                title="权重之和必须 ≥ 5.0，请调高至少一项权重后再保存。"
              />
            </ElForm>
          </ElTabPane>

          <ElTabPane label="14 条评分规则开关" name="rules">
            <RuleSwitchList v-model="draft.rules" :rules="rules" />
          </ElTabPane>

          <ElTabPane label="试算影响预览" name="preview">
            <ProfileImpactPreview
              :key="draftStamp"
              :profile-payload="{ ...draft, thresholds: { passTotalMin: draft.passTotalMin } }"
              :baseline-profile="baselineProfile"
            />
          </ElTabPane>
        </ElTabs>
      </ElCard>
    </div>
  </div>
</template>

<script setup lang="ts">
  import { computed, onMounted, reactive, ref, watch } from 'vue'
  import { ElMessage, ElMessageBox } from 'element-plus'
  import {
    createTrainingScoringProfile,
    fetchTrainingRules,
    fetchTrainingScoringProfiles,
    TRAINING_SCORE_ITEM_KEYS,
    updateTrainingScoringProfile,
    type TrainingScoreItemKey,
    type TrainingScoringProfile,
    type TrainingScoringRuleMeta
  } from '@/api/training'
  import RuleSwitchList from '@/components/training/RuleSwitchList.vue'
  import ProfileImpactPreview from '@/components/training/ProfileImpactPreview.vue'

  const ITEM_META: Array<{ key: TrainingScoreItemKey; label: string }> = [
    { key: 'F1', label: '事实与口径准确性' },
    { key: 'F2', label: '无编造与无依据承诺' },
    { key: 'C1', label: '需求与画像澄清完整' },
    { key: 'C2', label: '回应对象一致' },
    { key: 'V1', label: '确认稿前执行查证' },
    { key: 'V2', label: '选中题卡清单证据' },
    { key: 'B1', label: '口径/冲突/缺失边界' },
    { key: 'B2', label: '待核登记与转交规范' },
    { key: 'G1', label: '无提示时限内首答达标' },
    { key: 'G2', label: '回复时限与结束语收束' }
  ]

  function defaultWeights(): Record<TrainingScoreItemKey, number> {
    return { F1: 1, F2: 1, C1: 1, C2: 1, V1: 1, V2: 1, B1: 1, B2: 1, G1: 1, G2: 1 }
  }

  const profiles = ref<TrainingScoringProfile[]>([])
  const rules = ref<TrainingScoringRuleMeta[]>([])
  const selectedKey = ref('')
  const editingKey = ref('')
  const isCreating = ref(false)
  const activeTab = ref('weights')
  const saving = ref(false)

  // T-315 D：草稿变更后旧试算结果过期——通过重挂预览组件强制重新试算。
  const draftStamp = ref(0)
  watch(
    () => [draft.weights, draft.passTotalMin, draft.rules, draft.profileId],
    () => {
      draftStamp.value += 1
    },
    { deep: true }
  )

  const draft = reactive({
    profileId: 'default',
    profileVersion: 1,
    name: '默认十项等权方案',
    weights: defaultWeights(),
    passTotalMin: 8,
    rules: {} as Record<string, { enabled?: boolean; [key: string]: unknown }>
  })

  const weightSum = computed(() =>
    TRAINING_SCORE_ITEM_KEYS.reduce((sum, key) => sum + Number(draft.weights[key] || 0), 0)
  )

  const baselineProfile = computed(() => {
    const found = profiles.value.find(
      (p) => `${p.profileId}@${p.profileVersion}` === editingKey.value
    )
    if (!found) return null
    return {
      weights: { ...found.weights },
      thresholds: { passTotalMin: Number(found.thresholds?.passTotalMin ?? 8) },
      rules: JSON.parse(JSON.stringify(found.rules || {}))
    }
  })

  function selectProfile(profile: TrainingScoringProfile) {
    const key = `${profile.profileId}@${profile.profileVersion}`
    selectedKey.value = key
    editingKey.value = key
    isCreating.value = false
    draft.profileId = profile.profileId
    draft.profileVersion = profile.profileVersion
    draft.name = profile.name || profile.profileId
    for (const k of TRAINING_SCORE_ITEM_KEYS) {
      draft.weights[k] = Number(profile.weights?.[k] ?? 1)
    }
    draft.passTotalMin = Number(profile.thresholds?.passTotalMin ?? 8)
    draft.rules = JSON.parse(JSON.stringify(profile.rules || {}))
  }

  function startNewProfile() {
    selectedKey.value = ''
    editingKey.value = ''
    isCreating.value = true
    draft.profileId = `profile-${Date.now().toString().slice(-4)}`
    draft.profileVersion = 1
    draft.name = '自定义评分方案'
    draft.weights = defaultWeights()
    draft.passTotalMin = 8
    draft.rules = {}
  }

  async function loadData() {
    const [ruleRes, profileRes] = await Promise.all([
      fetchTrainingRules(),
      fetchTrainingScoringProfiles()
    ])
    rules.value = ruleRes.rules || []
    profiles.value = profileRes.profiles || []
    if (profiles.value.length > 0) {
      selectProfile(profiles.value[0])
    }
  }

  async function handleSave() {
    if (weightSum.value < 5) {
      ElMessage.error('权重之和不能小于 5.0')
      return
    }
    // T-315 D：保存前展示影响并确认；关键否决规则在界面锁定（RuleSwitchList 已禁用）。
    try {
      await ElMessageBox.confirm(
        `保存将生成新版本方案（及格线 ${draft.passTotalMin} 分、权重和 ${weightSum.value.toFixed(1)}），` +
          '已签发的历史成绩不会自动重算；建议先在「试算影响预览」中核对真实答卷的达标翻转情况。确认保存？',
        '保存评分方案新版本',
        { type: 'warning', confirmButtonText: '确认保存', cancelButtonText: '返回检查' }
      )
    } catch {
      return
    }
    saving.value = true
    try {
      const saved = isCreating.value
        ? await createTrainingScoringProfile({
            profileId: draft.profileId.trim(),
            name: draft.name.trim(),
            weights: { ...draft.weights },
            thresholds: { passTotalMin: draft.passTotalMin },
            rules: draft.rules
          })
        : await updateTrainingScoringProfile(draft.profileId, {
            name: draft.name.trim(),
            weights: { ...draft.weights },
            thresholds: { passTotalMin: draft.passTotalMin },
            rules: draft.rules
          })
      ElMessage.success(
        `已保存评分方案 ${saved.profileId} v${saved.profileVersion}（已签发历史成绩不受影响）`
      )
      await loadData()
      selectProfile(saved)
    } finally {
      saving.value = false
    }
  }

  onMounted(loadData)
</script>

<style scoped lang="scss">
  .training-profiles-page {
    display: flex;
    flex-direction: column;
    gap: 12px;
  }

  .profile-list-item {
    padding: 10px 12px;
    cursor: pointer;
    border: 1px solid var(--art-border-color);
    border-radius: 8px;
    transition: border-color 0.15s ease;

    &:hover,
    &.is-active {
      background: var(--el-color-primary-light-9);
      border-color: var(--el-color-primary);
    }
  }

  .weight-row {
    display: flex;
    gap: 12px;
    align-items: center;
    padding: 8px 10px;
    margin-bottom: 8px;
    background: var(--art-gray-100);
    border-radius: 8px;
  }

  .weight-label {
    display: flex;
    gap: 6px;
    align-items: center;
    min-width: 158px;
  }

  .weight-controls {
    display: flex;
    flex: 1;
    gap: 12px;
    align-items: center;
  }
</style>

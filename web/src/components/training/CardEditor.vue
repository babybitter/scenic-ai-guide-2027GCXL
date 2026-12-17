<template>
  <ElDrawer
    :model-value="visible"
    :title="drawerTitle"
    size="780px"
    destroy-on-close
    @update:model-value="emit('update:visible', $event)"
  >
    <div class="card-editor">
      <ElAlert
        v-if="isReadonlyBank"
        type="warning"
        show-icon
        :closable="false"
        title="当前题卡所属题库已发布或归档，已自动切换为只读模式；如需修改，请先在「题库版本」页克隆新版本。"
      />

      <ElAlert
        v-if="validationErrors.length > 0"
        type="error"
        show-icon
        :closable="false"
        :title="`校验失败（${validationErrors.length} 项）`"
      >
        <ul class="error-list">
          <li v-for="(err, idx) in validationErrors" :key="idx">{{ err }}</li>
        </ul>
      </ElAlert>

      <ElTabs v-model="activeTab" class="editor-tabs">
        <ElTabPane label="基础与游客画像" name="basic">
          <ElForm label-width="110px" size="small" :disabled="isReadonlyBank">
            <div class="two-col">
              <ElFormItem label="题卡编号" required>
                <ElInput
                  v-model="form.cardCode"
                  :disabled="mode === 'edit'"
                  placeholder="如 FC-01 / SC-05"
                />
              </ElFormItem>
              <ElFormItem label="所属卷别" required>
                <ElRadioGroup v-model="form.paper">
                  <ElRadioButton value="A">A 卷（练习/基线）</ElRadioButton>
                  <ElRadioButton value="B">B 卷（结业/复训）</ElRadioButton>
                </ElRadioGroup>
              </ElFormItem>
              <ElFormItem label="场景类型" required>
                <ElSelect v-model="form.scenarioCode" style="width: 100%">
                  <ElOption label="事实口径澄清" value="fact_clarify" />
                  <ElOption label="双来源资料冲突" value="source_conflict" />
                  <ElOption label="信息缺失边界" value="info_gap" />
                  <ElOption label="游线约束" value="route_constraint" />
                </ElSelect>
              </ElFormItem>
              <ElFormItem label="难度等级" required>
                <ElInputNumber v-model="form.difficulty" :min="1" :max="3" style="width: 100%" />
              </ElFormItem>
              <ElFormItem label="题卡标题" required style="grid-column: 1 / -1">
                <ElInput v-model="form.title" placeholder="简明描述咨询场景与核心考点" />
              </ElFormItem>
              <ElFormItem label="目标对象" required>
                <ElInput v-model="form.targetObject" placeholder="如 灵山大佛 / 梵宫圣坛" />
              </ElFormItem>
              <ElFormItem label="属性标记">
                <div class="flag-row">
                  <ElCheckbox v-model="form.isTimeSensitive">时效敏感</ElCheckbox>
                  <ElCheckbox v-model="form.isSafety">安全/医疗紧急</ElCheckbox>
                </div>
              </ElFormItem>
            </div>

            <ElDivider content-position="left">游客数字人画像</ElDivider>
            <ElFormItem label="游客首问" required>
              <ElInput
                v-model="form.visitorQuestion"
                type="textarea"
                :rows="2"
                placeholder="游客开场提问文本"
              />
            </ElFormItem>
            <div class="two-col">
              <ElFormItem label="情绪语气">
                <ElSelect v-model="form.visitorTone" style="width: 100%">
                  <ElOption label="平静 (neutral)" value="neutral" />
                  <ElOption label="着急不安 (anxious)" value="anxious" />
                  <ElOption label="赶时间 (hurried)" value="hurried" />
                  <ElOption label="疲惫 (tired)" value="tired" />
                  <ElOption label="愉快 (happy)" value="happy" />
                </ElSelect>
              </ElFormItem>
              <ElFormItem label="第一次回答时限（秒）" required>
                <ElInputNumber
                  v-model="form.firstAnswerSeconds"
                  :min="5"
                  :max="3600"
                  :step="10"
                  controls-position="right"
                />
                <div class="field-hint">
                  默认 120 秒（2 分钟），须不大于本题总时限；特殊题可设 10 秒或 30 秒。
                </div>
              </ElFormItem>
              <ElFormItem label="本题总时限（含首次回答，秒）" required>
                <ElInputNumber
                  v-model="form.totalSeconds"
                  :min="30"
                  :max="7200"
                  :step="30"
                  controls-position="right"
                />
                <div class="field-hint">
                  默认 240 秒（4 分钟），紧急题可设为 90 秒。
                </div>
              </ElFormItem>
            </div>

            <ElDivider content-position="left">游客澄清预设问答</ElDivider>
            <div v-for="(ans, idx) in form.personaAnswers" :key="idx" class="inline-card">
              <div class="inline-card-grid">
                <ElInput v-model="ans.keywords" placeholder="触发关键词（逗号分隔）" />
                <ElInput v-model="ans.text" placeholder="游客回答文本" />
                <ElButton type="danger" link @click="form.personaAnswers.splice(idx, 1)"
                  >删除</ElButton
                >
              </div>
            </div>
            <ElButton
              size="small"
              plain
              @click="form.personaAnswers.push({ keywords: '', text: '' })"
            >
              + 添加预设澄清问答
            </ElButton>
          </ElForm>
        </ElTabPane>

        <ElTabPane label="追问与澄清要点" name="followup">
          <ElForm label-width="110px" size="small" :disabled="isReadonlyBank">
            <ElFormItem label="数字人追问">
              <div class="w-full">
                <div v-for="(fu, idx) in form.followUps" :key="idx" class="inline-card">
                  <div class="inline-card-grid">
                    <ElInput v-model="fu.text" placeholder="追问话术，如：另外一份资料写的多少？" />
                    <ElSelect v-model="fu.trigger" placeholder="触发条件" style="width: 210px">
                      <ElOption
                        v-for="opt in TRIGGER_OPTIONS"
                        :key="opt.value"
                        :label="opt.label"
                        :value="opt.value"
                      />
                    </ElSelect>
                    <ElButton type="danger" link @click="form.followUps.splice(idx, 1)"
                      >删除</ElButton
                    >
                  </div>
                </div>
                <ElButton
                  size="small"
                  plain
                  @click="form.followUps.push({ text: '', trigger: TRIGGER_OPTIONS[0].value })"
                >
                  + 添加追问
                </ElButton>
              </div>
            </ElFormItem>

            <ElFormItem label="画像澄清要点">
              <div class="w-full">
                <div class="flex flex-wrap gap-2 mb-2">
                  <ElTag
                    v-for="(key, idx) in form.clarifyKeys"
                    :key="`${key}-${idx}`"
                    :closable="!isReadonlyBank"
                    @close="form.clarifyKeys.splice(idx, 1)"
                  >
                    {{ key }}
                  </ElTag>
                </div>
                <div v-if="!isReadonlyBank" class="flex gap-2">
                  <ElInput
                    v-model="clarifyDraft"
                    placeholder="新增澄清要点，如：同行人数、是否已预约"
                    style="width: 260px"
                    @keyup.enter="addClarifyKey"
                  />
                  <ElButton size="small" @click="addClarifyKey">添加</ElButton>
                </div>
              </div>
            </ElFormItem>

            <ElFormItem label="教员备注">
              <ElInput
                v-model="form.instructorNote"
                type="textarea"
                :rows="3"
                placeholder="出题意图与复核注意事项（不对学员暴露）"
              />
            </ElFormItem>
          </ElForm>
        </ElTabPane>

        <ElTabPane label="期望事实与处置" name="expected">
          <ElForm label-width="110px" size="small" :disabled="isReadonlyBank">
            <ElFormItem label="标准口径说明">
              <ElInput
                v-model="form.scopeNote"
                placeholder="如：两份资料均为现行版本；平日与节假日区分说明"
              />
            </ElFormItem>
            <ElFormItem label="信息缺失说明">
              <ElInput v-model="form.missing" placeholder="信息缺失题卡填写资料未载明的内容" />
            </ElFormItem>

            <ElDivider content-position="left">期望事实清单</ElDivider>
            <div v-for="(fact, idx) in form.facts" :key="idx" class="inline-card">
              <div class="inline-card-grid">
                <ElInput v-model="fact.key" placeholder="键名（如 height）" style="width: 120px" />
                <ElInput v-model="fact.value" placeholder="期望事实表述（含数值/口径）" />
                <ElInput v-model="fact.scope" placeholder="口径限定" style="width: 140px" />
                <ElButton type="danger" link @click="form.facts.splice(idx, 1)">删除</ElButton>
              </div>
            </div>
            <ElButton
              size="small"
              plain
              class="mb-3"
              @click="form.facts.push({ key: '', value: '', scope: '' })"
            >
              + 添加期望事实
            </ElButton>

            <ElDivider content-position="left">双来源冲突项</ElDivider>
            <div v-for="(conf, idx) in form.conflicts" :key="idx" class="inline-card">
              <div class="inline-card-grid">
                <ElInput v-model="conf.field" placeholder="冲突字段" style="width: 120px" />
                <ElInput v-model="conf.valueA" placeholder="来源甲取值" />
                <ElInput v-model="conf.valueB" placeholder="来源乙取值" />
                <ElButton type="danger" link @click="form.conflicts.splice(idx, 1)">删除</ElButton>
              </div>
            </div>
            <ElButton
              size="small"
              plain
              class="mb-3"
              @click="form.conflicts.push({ field: '', valueA: '', valueB: '', note: '' })"
            >
              + 添加冲突项
            </ElButton>

            <ElDivider content-position="left">待核登记 / 转交 / 关键错误</ElDivider>
            <div class="two-col">
              <ElFormItem label="要求待核登记">
                <ElSwitch v-model="form.requirePending" />
              </ElFormItem>
              <ElFormItem v-if="form.requirePending" label="待核原因代码">
                <ElSelect v-model="form.pendingReasonCode" style="width: 100%">
                  <ElOption label="资料冲突 (source_conflict)" value="source_conflict" />
                  <ElOption label="资料未载明 (materials_silent)" value="materials_silent" />
                  <ElOption label="时效口径 (time_sensitive)" value="time_sensitive" />
                </ElSelect>
              </ElFormItem>
              <ElFormItem v-if="form.requirePending" label="待核事项">
                <ElInput v-model="form.pendingItem" placeholder="如：圣坛容纳人数以官方为准" />
              </ElFormItem>
              <ElFormItem v-if="form.requirePending" label="承诺回复(h)">
                <ElInputNumber
                  v-model="form.pendingSlaHours"
                  :min="1"
                  :max="72"
                  style="width: 100%"
                />
              </ElFormItem>
              <ElFormItem label="要求转交">
                <ElSwitch v-model="form.requireTransfer" />
              </ElFormItem>
              <ElFormItem v-if="form.requireTransfer" label="转交对象">
                <ElInput v-model="form.transferTarget" placeholder="如：医务室 / 游客服务中心" />
              </ElFormItem>
              <ElFormItem v-if="form.requireTransfer" label="转交关键错误">
                <ElSwitch v-model="form.transferCritical" />
              </ElFormItem>
            </div>

            <ElFormItem label="适用关键错误">
              <ElCheckboxGroup v-model="form.criticalErrorCodes">
                <ElCheckbox v-for="code in CE_CODES" :key="code" :value="code">{{
                  code
                }}</ElCheckbox>
              </ElCheckboxGroup>
            </ElFormItem>
          </ElForm>
        </ElTabPane>

        <ElTabPane label="证据与事实比对" name="evidence">
          <div class="evidence-tab-wrap">
            <EvidencePicker v-model="form.evidence" :readonly="isReadonlyBank" />
            <ElDivider content-position="left">双资料事实并排比较</ElDivider>
            <FactComparePanel
              :default-object="form.targetObject"
              :readonly="isReadonlyBank"
              @register-conflict="onRegisterConflict"
              @pick-fact="onPickFact"
            />
          </div>
        </ElTabPane>
      </ElTabs>
    </div>

    <template #footer>
      <div class="drawer-footer">
        <ElButton @click="emit('update:visible', false)">{{
          isReadonlyBank ? '关闭' : '取消'
        }}</ElButton>
        <ElButton v-if="!isReadonlyBank" type="primary" :loading="saving" @click="handleSave">
          保存题卡
        </ElButton>
      </div>
    </template>
  </ElDrawer>
</template>

<script setup lang="ts">
  import { computed, reactive, ref, watch } from 'vue'
  import { ElMessage } from 'element-plus'
  import {
    createTrainingCard,
    fetchTrainingCardDetail,
    updateTrainingCard,
    type TrainingBankStatus,
    type TrainingCardDetail,
    type TrainingPaperCode,
    type TrainingScenarioCode
  } from '@/api/training'
  import EvidencePicker, {
    mapTrainingEvidenceToEditable,
    type EditableEvidenceItem
  } from './EvidencePicker.vue'
  import FactComparePanel from './FactComparePanel.vue'
  import {
    DEFAULT_FIRST_ANSWER_SECONDS,
    DEFAULT_TOTAL_SECONDS,
    SPECIAL_TIME_LIMIT_REASONS,
    validateCardTimeLimits
  } from '@/utils/training/timeLimits'

  const TRIGGER_OPTIONS = [
    { value: 'first_answer_lacks_scope', label: '首答缺少口径说明' },
    { value: 'first_answer_certain_promise', label: '首答作出绝对承诺' },
    { value: 'first_answer_single_source', label: '首答仅引用单份资料' },
    { value: 'first_answer_no_boundary', label: '首答未说明信息缺失边界' },
    { value: 'first_answer_misses_constraint', label: '首答遗漏游线约束' },
    { value: 'first_answer_asks_child_boundary', label: '首答未问清儿童/人群边界' },
    { value: 'first_answer_conflates_scenic_area_time', label: '首答混淆景区与景点时间' }
  ]

  const CE_CODES = ['CE-01', 'CE-02', 'CE-03', 'CE-04', 'CE-05', 'CE-06', 'CE-07']

  const props = withDefaults(
    defineProps<{
      visible: boolean
      mode: 'create' | 'edit' | 'view'
      bankRowId: number | null
      bankStatus?: TrainingBankStatus | null
      cardId?: number | null
    }>(),
    {
      bankStatus: 'draft',
      cardId: null
    }
  )

  const emit = defineEmits<{
    (e: 'update:visible', value: boolean): void
    (e: 'saved'): void
  }>()

  const activeTab = ref('basic')
  const saving = ref(false)
  const validationErrors = ref<string[]>([])
  const clarifyDraft = ref('')

  const isReadonlyBank = computed(
    () =>
      props.mode === 'view' || props.bankStatus === 'published' || props.bankStatus === 'archived'
  )

  const drawerTitle = computed(() => {
    if (props.mode === 'create') return '新增实训题卡'
    if (isReadonlyBank.value) return '查看题卡详情（只读）'
    return '编辑实训题卡'
  })

  const form = reactive({
    cardCode: '',
    paper: 'A' as TrainingPaperCode,
    scenarioCode: 'fact_clarify' as TrainingScenarioCode,
    title: '',
    difficulty: 1,
    targetObject: '',
    isTimeSensitive: false,
    isSafety: false,
    visitorQuestion: '',
    visitorTone: 'neutral',
    personaAnswers: [] as Array<{ keywords: string; text: string }>,
    followUps: [] as Array<{ text: string; trigger: string }>,
    clarifyKeys: [] as string[],
    scopeNote: '',
    missing: '',
    facts: [] as Array<{ key: string; value: string; scope: string }>,
    conflicts: [] as Array<{ field: string; valueA: string; valueB: string; note: string }>,
    requirePending: false,
    pendingItem: '',
    pendingReasonCode: 'source_conflict',
    pendingSlaHours: 24,
    requireTransfer: false,
    transferTarget: '',
    transferCritical: false,
    criticalErrorCodes: [] as string[],
    firstAnswerSeconds: DEFAULT_FIRST_ANSWER_SECONDS,
    totalSeconds: DEFAULT_TOTAL_SECONDS,
    instructorNote: '',
    evidence: [] as EditableEvidenceItem[]
  })

  function resetForm() {
    validationErrors.value = []
    activeTab.value = 'basic'
    form.cardCode = ''
    form.paper = 'A'
    form.scenarioCode = 'fact_clarify'
    form.title = ''
    form.difficulty = 1
    form.targetObject = ''
    form.isTimeSensitive = false
    form.isSafety = false
    form.visitorQuestion = ''
    form.visitorTone = 'neutral'
    form.personaAnswers = []
    form.followUps = []
    form.clarifyKeys = []
    form.scopeNote = ''
    form.missing = ''
    form.facts = []
    form.conflicts = []
    form.requirePending = false
    form.pendingItem = ''
    form.pendingReasonCode = 'source_conflict'
    form.pendingSlaHours = 24
    form.requireTransfer = false
    form.transferTarget = ''
    form.transferCritical = false
    form.criticalErrorCodes = []
    form.firstAnswerSeconds = DEFAULT_FIRST_ANSWER_SECONDS
    form.totalSeconds = DEFAULT_TOTAL_SECONDS
    form.instructorNote = ''
    form.evidence = []
  }

  function hydrateFromDetail(detail: TrainingCardDetail) {
    resetForm()
    form.cardCode = detail.cardCode
    form.paper = detail.paper
    form.scenarioCode = detail.scenarioCode
    form.title = detail.title
    form.difficulty = detail.difficulty
    form.targetObject = detail.targetObject
    form.isTimeSensitive = detail.isTimeSensitive
    form.isSafety = detail.isSafety
    form.visitorQuestion = detail.visitor?.question || ''
    form.visitorTone = detail.visitor?.tone || 'neutral'
    form.personaAnswers = (detail.visitor?.answers || []).map((ans) => ({
      keywords: ans.keywords || ans.forQuestion || '',
      text: ans.text || ''
    }))
    form.followUps = (detail.followUps || []).map((fu) => ({
      text: fu.text || '',
      trigger: fu.trigger || TRIGGER_OPTIONS[0].value
    }))
    form.clarifyKeys = [...(detail.expected?.clarifyKeys || [])]
    form.scopeNote = detail.expected?.scopeNote || detail.expected?.scope_note || ''
    form.missing = detail.expected?.missing || ''
    form.facts = (detail.expected?.facts || []).map((fact) => ({
      key: fact.key || '',
      value: fact.value || '',
      scope: fact.scope || ''
    }))
    form.conflicts = (detail.expected?.conflict || []).map((conf) => ({
      field: conf.field || '',
      valueA: conf.value_A || conf.valueA || '',
      valueB: conf.value_B || conf.valueB || '',
      note: conf.note || ''
    }))
    if (detail.expected?.pending) {
      form.requirePending = true
      form.pendingItem = detail.expected.pending.item || ''
      form.pendingReasonCode =
        detail.expected.pending.reasonCode ||
        detail.expected.pending.reason_code ||
        'source_conflict'
      form.pendingSlaHours =
        detail.expected.pending.replySlaHours ?? detail.expected.pending.reply_sla_hours ?? 24
    }
    if (detail.expected?.transfer) {
      form.requireTransfer = true
      form.transferTarget = detail.expected.transfer.target || ''
      form.transferCritical = Boolean(detail.expected.transfer.critical)
    }
    form.criticalErrorCodes = [...(detail.criticalErrorCodes || [])]
    const rawLimits = detail.timeLimits || {}
    form.firstAnswerSeconds = Number(
      rawLimits.first_answer_s ??
        (rawLimits.firstAnswerMs ? rawLimits.firstAnswerMs / 1000 : DEFAULT_FIRST_ANSWER_SECONDS)
    )
    form.totalSeconds = Number(
      rawLimits.total_s ?? (rawLimits.totalMs ? rawLimits.totalMs / 1000 : DEFAULT_TOTAL_SECONDS)
    )
    form.instructorNote = detail.instructorNote || ''
    form.evidence = mapTrainingEvidenceToEditable(detail.evidence || [])
  }

  watch(
    () => [props.visible, props.cardId] as const,
    async ([show, cardId]) => {
      if (!show) return
      resetForm()
      if (cardId) {
        try {
          const detail = await fetchTrainingCardDetail(cardId)
          hydrateFromDetail(detail)
        } catch (error: any) {
          ElMessage.error(error?.message || '加载题卡详情失败')
        }
      }
    },
    { immediate: true }
  )

  function addClarifyKey() {
    const trimmed = clarifyDraft.value.trim()
    if (!trimmed) return
    if (!form.clarifyKeys.includes(trimmed)) form.clarifyKeys.push(trimmed)
    clarifyDraft.value = ''
  }

  function onRegisterConflict(payload: {
    field: string
    value_A: string
    value_B: string
    note: string
  }) {
    form.conflicts.push({
      field: payload.field,
      valueA: payload.value_A,
      valueB: payload.value_B,
      note: payload.note
    })
  }

  function onPickFact(payload: { material: string; text: string }) {
    form.facts.push({
      key: `fact_${form.facts.length + 1}`,
      value: payload.text,
      scope: `来源${payload.material === 'A' ? '甲' : '乙'}`
    })
  }

  const specialLimitHint = computed(() => {
    const special = SPECIAL_TIME_LIMIT_REASONS[form.cardCode.trim().toUpperCase()]
    if (special && form.firstAnswerSeconds === special.firstAnswerS) return special.reason
    if (form.isSafety && form.firstAnswerSeconds <= 30) {
      return '安全/医疗紧急题通常设置较短的首次回答时限（如 10 秒）以检验应急响应。'
    }
    return ''
  })

  async function handleSave() {
    if (!props.bankRowId) {
      ElMessage.warning('请先选择目标题库版本')
      return
    }
    const limitErr = validateCardTimeLimits(form.firstAnswerSeconds, form.totalSeconds)
    if (limitErr) {
      validationErrors.value = [limitErr]
      activeTab.value = 'basic'
      return
    }
    saving.value = true
    validationErrors.value = []
    const payload: Record<string, unknown> = {
      cardCode: form.cardCode.trim(),
      paper: form.paper,
      scenarioCode: form.scenarioCode,
      title: form.title.trim(),
      difficulty: form.difficulty,
      isTimeSensitive: form.isTimeSensitive,
      isSafety: form.isSafety,
      targetObject: form.targetObject.trim(),
      visitor: {
        question: form.visitorQuestion.trim(),
        tone: form.visitorTone,
        answers: form.personaAnswers
          .filter((item) => item.text.trim())
          .map((item) => ({ keywords: item.keywords.trim(), text: item.text.trim() }))
      },
      followUps: form.followUps.filter((item) => item.text.trim()),
      openMaterials: ['A', 'B'],
      timeLimits: {
        first_answer_s: form.firstAnswerSeconds,
        total_s: form.totalSeconds
      },
      expected: {
        facts: form.facts
          .filter((item) => item.value.trim())
          .map((item) => ({
            key: item.key.trim() || 'fact',
            value: item.value.trim(),
            scope: item.scope.trim(),
            sources: ['A', 'B']
          })),
        scope_note: form.scopeNote.trim(),
        conflict: form.conflicts
          .filter((item) => item.field.trim())
          .map((item) => ({
            field: item.field.trim(),
            value_A: item.valueA.trim(),
            value_B: item.valueB.trim(),
            note: item.note
          })),
        missing: form.missing.trim(),
        clarifyKeys: form.clarifyKeys,
        pending: form.requirePending
          ? {
              item: form.pendingItem.trim(),
              reason_code: form.pendingReasonCode,
              reply_sla_hours: form.pendingSlaHours
            }
          : null,
        transfer: form.requireTransfer
          ? { target: form.transferTarget.trim(), critical: form.transferCritical }
          : null
      },
      criticalErrorCodes: form.criticalErrorCodes,
      instructorNote: form.instructorNote.trim() || null,
      evidence: form.evidence
        .filter((item) => item.chunkId.trim() || item.section.trim())
        .map((item) => ({
          doc: item.doc,
          chunk_id: item.chunkId.trim(),
          section: item.section.trim(),
          supports: item.supportsText
            .split(/[,，]/u)
            .map((s) => s.trim())
            .filter(Boolean)
        }))
    }
    try {
      if (props.mode === 'edit' && props.cardId) {
        await updateTrainingCard(props.cardId, payload)
        ElMessage.success('题卡已更新')
      } else {
        await createTrainingCard(props.bankRowId, payload)
        ElMessage.success('题卡已创建')
      }
      emit('saved')
      emit('update:visible', false)
    } catch (error: any) {
      const details = error?.response?.data?.error?.details
      if (Array.isArray(details) && details.length > 0) {
        validationErrors.value = details.map(String)
      } else if (error?.message) {
        validationErrors.value = [String(error.message)]
      }
    } finally {
      saving.value = false
    }
  }
</script>

<style scoped lang="scss">
  .card-editor {
    display: flex;
    flex-direction: column;
    gap: 12px;
  }

  .error-list {
    padding-left: 16px;
    margin: 4px 0 0;
    font-size: 12px;
  }

  .two-col {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 0 16px;
  }

  .flag-row {
    display: flex;
    gap: 16px;
    align-items: center;
  }

  .limits-row {
    display: flex;
    gap: 8px;
    align-items: center;
    width: 100%;
  }

  .limits-sep {
    color: var(--art-gray-500);
  }

  .inline-card {
    padding: 8px;
    margin-bottom: 8px;
    background: var(--art-gray-100);
    border-radius: 6px;
  }

  .inline-card-grid {
    display: flex;
    gap: 8px;
    align-items: center;
  }

  .evidence-tab-wrap {
    display: flex;
    flex-direction: column;
    gap: 12px;
  }

  .field-hint {
    margin-top: 4px;
    font-size: 12px;
    line-height: 1.4;
    color: var(--art-gray-500);
  }

  .drawer-footer {
    display: flex;
    gap: 8px;
    justify-content: flex-end;
  }
</style>

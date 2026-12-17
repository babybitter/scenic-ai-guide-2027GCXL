<!-- 登录页面 -->
<template>
  <div class="flex w-full h-screen">
    <LoginLeftView />

    <div class="relative flex-1">
      <AuthTopBar />

      <main class="auth-right-wrap">
        <div class="form">
          <h2 class="title">{{ $t('login.title') }}</h2>
          <p class="sub-title">{{ $t('login.subTitle') }}</p>
          <ElForm
            ref="formRef"
            :model="formData"
            :rules="rules"
            :key="formKey"
            @keyup.enter="handleSubmit"
            style="margin-top: 25px"
          >
            <ElFormItem prop="account">
              <ElSelect
                v-model="formData.account"
                :aria-label="$t('app.roleSelectPlaceholder')"
                :disabled="loading"
                @change="setupAccount"
              >
                <ElOption
                  v-for="account in accounts"
                  :key="account.key"
                  :label="account.label"
                  :value="account.key"
                >
                  <span>{{ account.label }}</span>
                </ElOption>
              </ElSelect>
            </ElFormItem>
            <ElFormItem prop="username">
              <ElInput
                class="custom-height"
                :placeholder="$t('login.placeholder.username')"
                :aria-label="$t('login.placeholder.username')"
                v-model.trim="formData.username"
                @input="clearSavedPassword"
              />
            </ElFormItem>
            <ElFormItem prop="password">
              <ElInput
                class="custom-height"
                :placeholder="$t('login.placeholder.password')"
                :aria-label="$t('login.placeholder.password')"
                v-model="formData.password"
                @focus="selectSavedPassword"
                @input="savedCredential = ''"
                type="password"
                autocomplete="off"
                :show-password="!savedCredential"
              />
            </ElFormItem>

            <!-- 推拽验证 -->
            <div class="relative pb-5 mt-6">
              <div
                class="relative z-[2] overflow-hidden select-none rounded-lg border border-transparent tad-300"
                :class="{ '!border-[#FF4E4F]': !isPassing && isClickPass }"
              >
                <ArtDragVerify
                  ref="dragVerify"
                  v-model:value="isPassing"
                  :text="$t('login.sliderText')"
                  textColor="var(--art-gray-700)"
                  :successText="$t('login.sliderSuccessText')"
                  progressBarBg="var(--main-color)"
                  :background="isDark ? '#26272F' : '#F1F1F4'"
                  handlerBg="var(--default-box-color)"
                />
              </div>
              <p
                class="absolute top-0 z-[1] px-px mt-2 text-xs text-[#f56c6c] tad-300"
                :class="{ 'translate-y-10': !isPassing && isClickPass }"
              >
                {{ $t('login.placeholder.slider') }}
              </p>
            </div>

            <div class="flex-cb mt-2 text-sm">
              <ElCheckbox
                v-model="formData.rememberPassword"
                :disabled="loading"
                @change="onRememberChange"
                >{{ $t('login.rememberPwd') }}</ElCheckbox
              >
              <RouterLink class="text-theme" :to="{ name: 'ForgetPassword' }">{{
                $t('login.forgetPwd')
              }}</RouterLink>
            </div>

            <div style="margin-top: 30px">
              <ElButton
                class="w-full custom-height"
                type="primary"
                @click="handleSubmit"
                :loading="loading"
                v-ripple
              >
                {{ $t('login.btnText') }}
              </ElButton>
            </div>

            <div class="mt-5 text-sm text-gray-600">
              <span>{{ $t('login.noAccount') }}</span>
              <RouterLink class="text-theme" :to="{ name: 'Register' }">{{
                $t('login.register')
              }}</RouterLink>
            </div>
          </ElForm>
        </div>
      </main>
    </div>
  </div>
</template>

<script setup lang="ts">
  import AppConfig from '@/config'
  import { useUserStore } from '@/store/modules/user'
  import { useI18n } from 'vue-i18n'
  import { HttpError } from '@/utils/http/error'
  import { fetchLogin, fetchLoginRoles, type LoginRole } from '@/api/auth'
  import { ElNotification, type FormInstance, type FormRules } from 'element-plus'
  import { useSettingStore } from '@/store/modules/setting'

  defineOptions({ name: 'Login' })

  const settingStore = useSettingStore()
  const { isDark } = storeToRefs(settingStore)
  const { t, locale } = useI18n()
  const formKey = ref(0)

  // 监听语言切换，重置表单
  watch(locale, () => {
    formKey.value++
  })

  const builtins = [
    ['admin', 'super', '管理员'],
    ['operator', 'operator', '运营人员'],
    ['visitor', 'visitor', '游客'],
    ['instructor', 'instructor', '教员'],
    ['trainee', 'trainee', '学员']
  ]
  const loginRoles = ref<LoginRole[]>(
    builtins.map(([roleCode, , roleName]) => ({ roleCode, roleName }))
  )
  const accounts = computed(() =>
    loginRoles.value.map(({ roleCode, roleName }) => {
      const builtin = builtins.find(([code]) => code === roleCode)
      return {
        key: roleCode,
        label: builtin && builtin[2] === roleName ? t('login.roles.' + builtin[1]) : roleName
      }
    })
  )

  // 预填仅限本机演示构建。正式构建没有演示密码，用户成功登录后保存按角色隔离的可撤销凭据。
  const presets = new Map<string, [string, string]>()
  if (
    import.meta.env.MODE === 'development' &&
    ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname)
  ) {
    presets.set('admin', ['admin', 'admin123'])
    presets.set('operator', ['demo-operator', 'Demo@Ops2026'])
    presets.set('visitor', ['demo-visitor', 'Demo@Visit2026'])
    presets.set('instructor', [
      'demo-ins',
      import.meta.env.VITE_DEMO_INSTRUCTOR_PASSWORD || 'Demo@Teach2026'
    ])
    presets.set('trainee', [
      'demo-trainee',
      import.meta.env.VITE_DEMO_TRAINEE_PASSWORD || 'Demo@Learn2026'
    ])
  }
  const savedCredential = ref('')
  const storageKey = (role: string) => 'scenic.login.v1.' + encodeURIComponent(role)

  const dragVerify = ref()

  const userStore = useUserStore()
  const router = useRouter()
  const route = useRoute()
  const isPassing = ref(false)
  const isClickPass = ref(false)

  const systemName = AppConfig.systemInfo.name
  const formRef = ref<FormInstance>()

  const formData = reactive({
    account: '',
    username: '',
    password: '',
    rememberPassword: true
  })

  const rules = computed<FormRules>(() => ({
    username: [{ required: true, message: t('login.placeholder.username'), trigger: 'blur' }],
    password: [{ required: true, message: t('login.placeholder.password'), trigger: 'blur' }]
  }))

  const loading = ref(false)

  async function refreshRoles() {
    try {
      loginRoles.value = await fetchLoginRoles()
      if (!loginRoles.value.some(({ roleCode }) => roleCode === formData.account)) {
        setupAccount(loginRoles.value[0]?.roleCode || '')
      }
    } catch {
      // 旧版服务不提供目录时，仍可使用内置身份登录。
    }
  }

  onMounted(() => {
    setupAccount('admin')
    void refreshRoles()
    window.addEventListener('focus', refreshRoles)
  })
  onBeforeUnmount(() => window.removeEventListener('focus', refreshRoles))

  function selectSavedPassword(event: FocusEvent) {
    if (savedCredential.value && event.target instanceof HTMLInputElement) event.target.select()
  }

  function clearSavedPassword() {
    if (savedCredential.value || formData.password === presets.get(formData.account)?.[1])
      formData.password = ''
    savedCredential.value = ''
  }

  function setupAccount(key: string) {
    formData.account = key
    savedCredential.value = ''
    const [username, password] = presets.get(key) || ['', '']
    Object.assign(formData, { username, password, rememberPassword: true })
    try {
      const data = JSON.parse(localStorage.getItem(storageKey(key)) || 'null')
      if (data?.remember === false) {
        Object.assign(formData, { username: '', password: '', rememberPassword: false })
      } else if (data?.username && Number(data.credential?.split('.')[0]) > Date.now()) {
        savedCredential.value = data.credential
        Object.assign(formData, { username: data.username, password: '••••••••' })
      }
    } catch {
      /* 存储不可用时仍允许手动登录 */
    }
    formRef.value?.clearValidate()
  }

  function onRememberChange() {
    if (formData.rememberPassword) return
    try {
      localStorage.setItem(storageKey(formData.account), JSON.stringify({ remember: false }))
    } catch {
      /* 隐私模式 */
    }
  }

  // 登录
  const handleSubmit = async () => {
    if (!formRef.value || loading.value || !formData.account) return

    try {
      // 表单验证
      const valid = await formRef.value.validate()
      if (!valid) return

      // 拖拽验证
      if (!isPassing.value) {
        isClickPass.value = true
        return
      }

      loading.value = true

      // 登录请求
      const { username, password, account, rememberPassword } = formData

      const { token, refreshToken, credential } = await fetchLogin({
        userName: username,
        password: savedCredential.value ? '' : password,
        credential: savedCredential.value || undefined,
        remember: rememberPassword,
        role: account
      })

      // 验证token
      if (!token) {
        throw new Error('Login failed - no token received')
      }

      if (rememberPassword && credential) {
        try {
          localStorage.setItem(storageKey(account), JSON.stringify({ username, credential }))
        } catch {
          /* 本次登录仍有效 */
        }
      }
      // 存储 token 和登录状态
      userStore.setToken(token, refreshToken)
      userStore.setLoginStatus(true)

      // 登录成功处理
      showLoginSuccessNotice()

      // 获取 redirect 参数，如果存在则跳转到指定页面，否则跳转到首页
      const redirect = route.query.redirect
      const internal =
        typeof redirect === 'string' && /^\/(?![/\\])/.test(redirect) && redirect !== '/'
      const home = ['instructor', 'admin'].includes(account) ? '/admin/training/sessions' : '/'
      router.push(internal ? redirect : home)
    } catch (error) {
      // 处理 HttpError
      if (error instanceof HttpError) {
        if (savedCredential.value && error.code === 401) {
          clearSavedPassword()
          try {
            localStorage.removeItem(storageKey(formData.account))
          } catch {
            /* 隐私模式 */
          }
        }
      } else {
        // 处理非 HttpError
        // ElMessage.error('登录失败，请稍后重试')
        console.error('[Login] Unexpected error:', error)
      }
    } finally {
      loading.value = false
      resetDragVerify()
    }
  }

  // 重置拖拽验证
  const resetDragVerify = () => {
    dragVerify.value.reset()
  }

  // 登录成功提示
  const showLoginSuccessNotice = () => {
    setTimeout(() => {
      ElNotification({
        title: t('login.success.title'),
        type: 'success',
        duration: 2500,
        zIndex: 10000,
        message: `${t('login.success.message')}, ${systemName}!`
      })
    }, 1000)
  }
</script>

<style scoped>
  @import './style.css';
</style>

<style lang="scss" scoped>
  :deep(.el-select__wrapper) {
    height: 40px !important;
  }
</style>

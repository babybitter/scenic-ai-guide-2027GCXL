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
          <section v-if="demoAccounts.length" class="demo-accounts" aria-label="本机演示账号">
            <div class="demo-caption">演示账号 · 点击填入账号和密码</div>
            <button
              v-for="item in demoAccounts"
              :key="item.key"
              type="button"
              :aria-pressed="formData.account === item.key"
              @click="setupAccount(item.key)"
            >
              <strong>{{ item.label }}</strong>
              <code>{{ item.userName }}</code>
              <code>{{ item.password }}</code>
            </button>
          </section>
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
              />
            </ElFormItem>
            <ElFormItem prop="password">
              <ElInput
                class="custom-height"
                :placeholder="$t('login.placeholder.password')"
                :aria-label="$t('login.placeholder.password')"
                v-model.trim="formData.password"
                type="password"
                autocomplete="off"
                show-password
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
              <ElCheckbox v-model="formData.rememberPassword">{{
                $t('login.rememberPwd')
              }}</ElCheckbox>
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
  import { fetchLogin } from '@/api/auth'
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

  type AccountKey = Api.Auth.LoginParams['role']

  export interface Account {
    key: AccountKey
    label: string
    userName: string
    password: string
    roles: string[]
  }

  const isLocal = ['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname)
  const demoPassword = (role: 'instructor' | 'trainee') =>
    isLocal
      ? (role === 'instructor'
          ? import.meta.env.VITE_DEMO_INSTRUCTOR_PASSWORD
          : import.meta.env.VITE_DEMO_TRAINEE_PASSWORD) || ''
      : ''

  const accounts = computed<Account[]>(() => [
    {
      key: 'admin',
      label: t('login.roles.super'),
      userName: 'admin',
      password: 'admin123',
      roles: ['R_SUPER']
    },
    {
      key: 'operator',
      label: t('login.roles.operator'),
      userName: '',
      password: '',
      roles: ['R_OPERATOR']
    },
    {
      key: 'visitor',
      label: t('login.roles.visitor'),
      userName: '',
      password: '',
      roles: ['R_USER']
    },
    {
      key: 'instructor',
      label: t('login.roles.instructor'),
      userName: demoPassword('instructor') ? 'demo-ins' : '',
      password: demoPassword('instructor'),
      roles: ['R_INSTRUCTOR']
    },
    {
      key: 'trainee',
      label: t('login.roles.trainee'),
      userName: demoPassword('trainee') ? 'demo-trainee' : '',
      password: demoPassword('trainee'),
      roles: ['R_TRAINEE']
    }
  ])

  const demoAccounts = computed(() =>
    accounts.value.filter((item) => ['instructor', 'trainee'].includes(item.key) && item.password)
  )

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

  onMounted(() => {
    setupAccount(demoAccounts.value[0]?.key ?? 'admin')
  })

  // 设置账号
  const setupAccount = (key: AccountKey) => {
    const selectedAccount = accounts.value.find((account: Account) => account.key === key)
    formData.account = key
    formData.username = selectedAccount?.userName ?? ''
    formData.password = selectedAccount?.password ?? ''
  }

  // 登录
  const handleSubmit = async () => {
    if (!formRef.value) return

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
      const { username, password } = formData

      const { token, refreshToken } = await fetchLogin({
        userName: username,
        password,
        role: formData.account as AccountKey
      })

      // 验证token
      if (!token) {
        throw new Error('Login failed - no token received')
      }

      // 存储 token 和登录状态
      userStore.setToken(token, refreshToken)
      userStore.setLoginStatus(true)

      // 登录成功处理
      showLoginSuccessNotice()

      // 获取 redirect 参数，如果存在则跳转到指定页面，否则跳转到首页
      const redirect = route.query.redirect as string
      // 管理员与教员默认落到实训场次与监控；学员落到实训大厅；游客落到 AI 导览；运营落到知识库。
      const target =
        redirect === '/training/lobby' && ['instructor', 'admin'].includes(formData.account)
          ? '/admin/training/sessions'
          : redirect && redirect !== '/'
            ? redirect
            : '/'
      router.push(target)
    } catch (error) {
      // 处理 HttpError
      if (error instanceof HttpError) {
        // console.log(error.code)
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
  .demo-accounts {
    margin-top: 16px;
    font-size: 13px;

    .demo-caption {
      margin-bottom: 6px;
      color: var(--el-text-color-secondary);
    }

    button {
      display: grid;
      grid-template-columns: auto 1fr auto;
      gap: 8px;
      align-items: center;
      width: 100%;
      padding: 8px 10px;
      margin-top: 5px;
      color: var(--el-text-color-primary);
      text-align: left;
      cursor: pointer;
      background: var(--el-fill-color-light);
      border: 1px solid var(--el-border-color-lighter);
      border-radius: 8px;

      &:hover,
      &[aria-pressed='true'] {
        background: var(--el-color-primary-light-9);
        border-color: var(--el-color-primary-light-5);
      }

      strong {
        color: var(--el-color-primary);
      }
      code {
        font-size: clamp(11px, 3vw, 13px);
        overflow-wrap: anywhere;
      }
    }
  }

  :deep(.el-select__wrapper) {
    height: 40px !important;
  }
</style>

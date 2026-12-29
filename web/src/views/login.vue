<template>
  <div :class="dialog ? 'login-dialog' : 'login-page'">
    <!-- GitHub 图标 - 右上角 -->
    <a
      v-if="!dialog"
      class="github-link"
      href="https://github.com/MozuGit/Mozu-Plugin"
      target="_blank"
      rel="noreferrer"
    >
      <svg height="32" viewBox="0 0 16 16" width="32" fill="white">
        <path
          d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27s1.36.09 2 .27c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z"
        />
      </svg>
    </a>

    <transition name="screen" mode="out-in">
      <!-- 登录 -->
      <div v-if="!showResetPanel" key="login" class="login-screen">
        <div class="brand">
          <img class="brand-logo" src="/Mo.png" alt="Mozu" />
          <h1 class="brand-title">魔族陌登录</h1>
          <p class="brand-sub">TRSS-Yunzai 修仙插件控制台</p>
        </div>

        <a-form ref="formRef" :model="form" class="login-form" @finish="handleLogin">
          <a-form-item class="field">
            <a-input-password
              v-model:value="form.password"
              placeholder="密码"
              size="large"
              autocomplete="current-password"
            >
              <template #prefix>
                <LockOutlined />
              </template>
            </a-input-password>
          </a-form-item>

          <transition name="reveal">
            <a-form-item v-if="totpRequired" class="field">
              <a-input
                ref="totpInputRef"
                v-model:value="form.token"
                placeholder="6 位动态验证码"
                maxlength="6"
                size="large"
                inputmode="numeric"
                autocomplete="one-time-code"
              >
                <template #prefix>
                  <SafetyOutlined />
                </template>
              </a-input>
            </a-form-item>
          </transition>

          <div class="form-tools">
            <a-button type="link" class="text-link" @click="openResetPanel">忘记密码？</a-button>
          </div>

          <a-form-item class="field">
            <a-button
              type="primary"
              html-type="submit"
              block
              size="large"
              :loading="loading"
              class="gold-black-btn submit-btn"
            >
              登 录
            </a-button>
          </a-form-item>
        </a-form>
      </div>

      <!-- 重置密码 -->
      <div v-else key="reset" class="login-screen reset-screen">
        <button type="button" class="back-link" @click="closeResetPanel">
          <ArrowLeftOutlined />
          <span>返回登录</span>
        </button>

        <div class="brand brand--reset">
          <h1 class="brand-title">忘记密码</h1>
          <p class="brand-sub">验证码会打印到 Yunzai 控制台日志，5 分钟内有效</p>
        </div>

        <a-form :model="resetForm" class="login-form" @finish="handleResetPassword">
          <a-form-item class="field">
            <div class="code-row">
              <a-input
                v-model:value="resetForm.code"
                placeholder="验证码"
                size="large"
                maxlength="8"
                inputmode="numeric"
                autocomplete="one-time-code"
                class="code-input"
                @input="handleCodeInput"
              >
                <template #prefix>
                  <SafetyOutlined />
                </template>
              </a-input>
              <a-button
                type="primary"
                size="large"
                :disabled="countdown > 0 || sendingCode"
                class="gold-black-btn code-btn"
                @click="handleGetCode"
              >
                {{ countdown > 0 ? `${countdown} 秒` : '获取验证码' }}
              </a-button>
            </div>
          </a-form-item>

          <a-form-item class="field">
            <a-input-password
              v-model:value="resetForm.newPassword"
              placeholder="新密码"
              size="large"
              autocomplete="new-password"
            >
              <template #prefix>
                <LockOutlined />
              </template>
            </a-input-password>
          </a-form-item>

          <transition name="reveal">
            <a-form-item v-if="resetTotpRequired" class="field">
              <a-input
                v-model:value="resetForm.token"
                placeholder="TOTP 动态验证码"
                maxlength="6"
                size="large"
                inputmode="numeric"
                autocomplete="one-time-code"
              >
                <template #prefix>
                  <SafetyCertificateOutlined />
                </template>
              </a-input>
            </a-form-item>
          </transition>

          <a-form-item class="field">
            <a-button
              type="primary"
              html-type="submit"
              block
              size="large"
              :loading="resetting"
              class="gold-black-btn submit-btn"
            >
              重置密码
            </a-button>
          </a-form-item>
        </a-form>
      </div>
    </transition>

    <p v-if="!dialog" class="page-foot">Mozu-Plugin · 魔族陌</p>
  </div>
</template>

<script setup>
import { reactive, ref, nextTick, onMounted, onBeforeUnmount } from 'vue'
import { useRouter } from 'vue-router'
import { message } from 'ant-design-vue'
import { LockOutlined, SafetyOutlined, SafetyCertificateOutlined, ArrowLeftOutlined } from '@ant-design/icons-vue'
import { requestRaw, TOKEN_KEY } from '../api/http'

const props = defineProps({ dialog: Boolean })
const emit = defineEmits(['success'])
const router = useRouter()

const loading = ref(false)
const showResetPanel = ref(false)
const sendingCode = ref(false)
const resetting = ref(false)
const countdown = ref(0)
let timer = null

const form = reactive({
  password: '',
  token: ''
})

const formRef = ref()
const totpInputRef = ref()
const totpRequired = ref(false)

const resetForm = reactive({
  code: '',
  newPassword: '',
  token: ''
})

// 启用 2FA 时，重置密码同样需要动态验证码（与登录一致）
const resetTotpRequired = ref(false)

function handleCodeInput(e) {
  let value = e.target.value
  value = value.replace(/[^\d]/g, '')
  if (value.length > 8) {
    value = value.slice(0, 8)
  }
  resetForm.code = value
}

function startCountdown() {
  stopCountdown()
  if (countdown.value <= 0) return
  timer = setInterval(() => {
    countdown.value--
    if (countdown.value <= 0) {
      clearInterval(timer)
      timer = null
      fetchTTL()
    }
  }, 1000)
}

function stopCountdown() {
  if (timer) {
    clearInterval(timer)
    timer = null
  }
}

function openResetPanel() {
  showResetPanel.value = true
  resetForm.code = ''
  resetForm.newPassword = ''
  stopCountdown()
  countdown.value = 0
  fetchTTL()
}

async function fetchTfaStatus() {
  try {
    const data = await requestRaw('/api/login?action=get_code_ttl', {
      method: 'POST',
      auth: false
    })
    if (data?.success) {
      const required = data.totpRequired === true
      totpRequired.value = required
      resetTotpRequired.value = required
    }
  } catch {}
}

async function fetchTTL() {
  try {
    const data = await requestRaw('/api/login?action=get_code_ttl', {
      method: 'POST',
      auth: false
    })
    if (data.success) {
      resetTotpRequired.value = data.totpRequired === true
      if (data.ttl > 0) {
        countdown.value = data.ttl
        startCountdown()
      }
    }
  } catch (e) {}
}

function closeResetPanel() {
  stopCountdown()
  countdown.value = 0
  showResetPanel.value = false
}

// 登录逻辑
async function handleLogin() {
  loading.value = true
  try {
    if (!form.password) return message.error('密码不能为空')
    if (form.password === 'kskbl') return message.info('zdjd')
    if (/'?\s*or\s+1\s*=\s*1/i.test(form.password)) {
      window.location.href = 'https://ys-api.mihoyo.com/event/download_porter/link/ys_cn/official/pc_backup'
      return message.info('哒哒哒哒哒，好想玩原神~')
    }
    const payload = {
      password: form.password
    }
    if (totpRequired.value) {
      if (!/^\d{6}$/.test(form.token)) {
        loading.value = false
        return message.error('请输入 6 位动态验证码')
      }
      payload.token = form.token
    }
    const data = await requestRaw('/api/login', {
      method: 'POST',
      auth: false,
      body: payload
    })

    if (data.success) {
      localStorage.setItem(TOKEN_KEY, data.data.token)
      formRef.value?.resetFields()
      totpRequired.value = false
      message.success('登录成功')
      if (props.dialog) emit('success')
      else router.push('/xiuxian')
    } else {
      const msg = data.message || '登录失败'
      if (data.needTotp === true || msg.includes('TOTP')) {
        totpRequired.value = true
        form.token = ''
        nextTick(() => totpInputRef.value?.focus())
      }
      message.error(msg)
    }
  } catch (e) {
    message.error('网络错误，请重试')
  } finally {
    loading.value = false
  }
}

// 获取验证码
async function handleGetCode() {
  if (countdown.value > 0 || sendingCode.value) return
  sendingCode.value = true
  try {
    const data = await requestRaw('/api/login?action=get_code', {
      method: 'POST',
      auth: false
    })
    if (data.success) {
      message.success('验证码已生成，请查看 Yunzai 控制台日志')
      await fetchTTL()
    } else {
      message.error(data.message || '获取验证码失败')
    }
  } catch (e) {
    message.error('网络错误，请重试')
  } finally {
    sendingCode.value = false
  }
}

// 重置密码
async function handleResetPassword() {
  if (!resetForm.code) {
    message.error('请输入验证码')
    return
  }
  if (!resetForm.newPassword) {
    message.error('请输入新密码')
    return
  }
  if (resetForm.newPassword === 'kskbl') return message.info('zdjd')
  if (resetForm.newPassword.length < 6) {
    message.error('密码不能少于6位')
    return
  }
  if (resetForm.newPassword.length > 128) {
    message.error('密码不能超过128位')
    return
  }
  if (resetTotpRequired.value && !resetForm.token) {
    message.error('请输入 TOTP 动态验证码')
    return
  }
  resetting.value = true
  try {
    const data = await requestRaw('/api/login?action=reset_password', {
      method: 'POST',
      auth: false,
      body: {
        code: resetForm.code,
        newPassword: resetForm.newPassword,
        token: resetForm.token
      }
    })
    if (data.success) {
      message.success(data.message || '密码重置成功，请重新登录')
      resetForm.code = ''
      resetForm.newPassword = ''
      resetForm.token = ''
      stopCountdown()
      closeResetPanel()
    } else {
      // 后端要求 TOTP 时才显示输入框，兼容未启用 2FA 的情况
      if (data.needTotp) resetTotpRequired.value = true
      message.error(data.message || '重置失败')
    }
  } catch (e) {
    message.error('网络错误，请重试')
  } finally {
    resetting.value = false
  }
}

onMounted(() => {
  fetchTfaStatus()
})

onBeforeUnmount(() => {
  stopCountdown()
})
</script>

<style scoped>
.login-dialog {
  display: flex;
  justify-content: center;
  padding: 16px 0 8px;
}

.login-page {
  position: relative;
  z-index: 1;
  min-height: 100vh;
  min-height: 100dvh;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  justify-content: safe center;
  padding: 56px 24px calc(48px + env(safe-area-inset-bottom));
  box-sizing: border-box;
  overflow-x: clip;
}

.github-link {
  position: absolute;
  top: 30px;
  right: 30px;
  z-index: 10;
  transition:
    transform 0.3s ease,
    color 0.3s ease;
  color: var(--lg-text-muted);
}

.github-link:hover {
  transform: scale(1.1);
  color: var(--lg-text);
}

.github-link svg {
  display: block;
  fill: currentColor;
}

.login-screen {
  display: flex;
  flex-direction: column;
  align-items: center;
  width: 100%;
  max-width: 360px;
  min-height: 338px;
}

.brand {
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  animation: fadeUp 0.5s ease-out both;
}

.brand-logo {
  width: 84px;
  height: 84px;
  object-fit: contain;
  margin-bottom: 18px;
}

.brand-title {
  margin: 0;
  font-size: 28px;
  font-weight: 700;
  letter-spacing: 4px;
  color: var(--lg-text);
}

.brand-sub {
  margin: 10px 0 0;
  font-size: 13px;
  line-height: 1.6;
  letter-spacing: 0.3px;
  color: var(--lg-text-muted);
  text-wrap: balance;
}

.login-form {
  width: 100%;
  margin-top: 34px;
  display: flex;
  flex-direction: column;
  gap: 14px;
  animation: fadeUp 0.5s ease-out 0.05s both;
}

.field {
  margin-bottom: 0;
}

.login-form :deep(.ant-form-item) {
  margin-bottom: 0;
}

.login-form :deep(.ant-input-affix-wrapper) {
  height: 44px;
  padding: 0 13px;
  align-items: center;
  background: var(--lg-surface-weak);
}

.login-form :deep(.ant-form-item-control-input-content > .ant-input) {
  height: 44px;
  padding: 0 13px;
  background: var(--lg-surface-weak);
}

.login-form :deep(.ant-input-affix-wrapper > input.ant-input) {
  height: auto;
  padding: 0;
  background: transparent;
}

.login-form :deep(.ant-input) {
  font-size: 15px;
}

.login-form :deep(.ant-input-prefix) {
  margin-inline-end: 9px;
  color: var(--lg-text-muted);
}

.login-form :deep(.ant-btn-lg) {
  height: 44px;
  font-size: 15px;
  font-weight: 600;
}

.form-tools {
  display: flex;
  justify-content: flex-end;
  margin-top: -6px;
}

.text-link {
  height: auto;
  padding: 0;
  font-size: 13px;
  font-weight: 400;
  color: var(--lg-brand-ink);
}

.text-link:hover {
  color: var(--lg-brand);
}

.login-form .submit-btn {
  box-shadow: 0 8px 22px rgba(20, 16, 50, 0.14) !important;
}

html[data-theme='neon'] .login-form .submit-btn {
  box-shadow: 0 8px 26px rgba(255, 79, 216, 0.2) !important;
}

.reset-screen {
  align-items: stretch;
}

.back-link {
  align-self: flex-start;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 22px;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--lg-text-muted);
  font-family: inherit;
  font-size: 13px;
  cursor: pointer;
  transition: color 0.2s ease;
}

.back-link:hover {
  color: var(--lg-brand-ink);
}

.brand--reset {
  align-items: center;
  text-align: center;
}

.brand--reset .brand-title {
  font-size: 24px;
  letter-spacing: 2px;
}

.brand--reset .brand-sub {
  max-width: 300px;
}

.reset-screen .login-form {
  margin-top: 28px;
}

.code-row {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
}

.code-row :deep(.code-input) {
  flex: 1;
  height: 44px;
  min-width: 0;
  background: var(--lg-surface-weak);
}

.code-btn {
  flex: none;
  min-width: 112px;
  padding: 0 12px;
  font-size: 13px !important;
}

.page-foot {
  margin: 40px 0 0;
  font-size: 12px;
  letter-spacing: 0.4px;
  color: var(--lg-text-muted);
}

.screen-enter-active,
.screen-leave-active {
  transition:
    opacity 0.18s ease,
    transform 0.18s ease;
}

.screen-enter-from {
  opacity: 0;
  transform: translateY(10px);
}

.screen-leave-to {
  opacity: 0;
  transform: translateY(-8px);
}

.reveal-enter-active,
.reveal-leave-active {
  overflow: hidden;
  transition:
    max-height 0.24s ease,
    opacity 0.2s ease;
}

.reveal-enter-from,
.reveal-leave-to {
  max-height: 0;
  opacity: 0;
}

.reveal-enter-to,
.reveal-leave-from {
  max-height: 50px;
  opacity: 1;
}

@keyframes fadeUp {
  from {
    opacity: 0;
    transform: translateY(8px);
  }

  to {
    opacity: 1;
    transform: translateY(0);
  }
}

.gold-black-btn {
  background: var(--lg-brand-gradient) !important;
  border: none !important;
  color: var(--lg-on-primary) !important;
  font-weight: 600 !important;
  box-shadow: none !important;
  transition: filter 0.2s ease !important;
}

.gold-black-btn:hover {
  filter: brightness(1.06);
  transform: none;
}

.gold-black-btn:active {
  filter: brightness(0.96);
  transform: none;
}

.gold-black-btn:disabled {
  background: var(--lg-surface-weak) !important;
  color: var(--lg-text-muted) !important;
  box-shadow: none !important;
}

html[data-theme='neon'] .gold-black-btn {
  background: linear-gradient(135deg, #2a1236, #1a1024 58%, #12202a) !important;
  border: 1px solid rgba(255, 79, 216, 0.55) !important;
  color: #f6f2ff !important;
  box-shadow:
    inset 0 1px 0 rgba(79, 227, 255, 0.16),
    0 8px 24px rgba(255, 79, 216, 0.16) !important;
}

@media (max-width: 560px) {
  .login-page {
    padding: 32px 20px calc(28px + env(safe-area-inset-bottom));
  }

  .login-screen {
    max-width: 100%;
    min-height: 0;
  }

  .brand-logo {
    width: 68px;
    height: 68px;
    margin-bottom: 14px;
  }

  .brand-title {
    font-size: 23px;
    letter-spacing: 3px;
  }

  .brand-sub {
    font-size: 12.5px;
  }

  .login-form {
    margin-top: 26px;
  }

  .reset-screen .login-form {
    margin-top: 22px;
  }

  .brand--reset .brand-title {
    font-size: 21px;
  }

  .page-foot {
    margin-top: 28px;
  }

  .github-link {
    top: 16px;
    right: 16px;
  }

  .github-link svg {
    width: 26px;
    height: 26px;
  }
}

@media (max-height: 640px) {
  .brand-logo {
    width: 60px;
    height: 60px;
    margin-bottom: 10px;
  }

  .login-form {
    margin-top: 22px;
  }

  .page-foot {
    margin-top: 22px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .brand,
  .login-form {
    animation: none !important;
  }

  .screen-enter-active,
  .screen-leave-active,
  .reveal-enter-active,
  .reveal-leave-active {
    transition: none !important;
  }
}
</style>

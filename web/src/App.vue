<template>
  <a-config-provider :theme="themeConfig">
    <div class="lg-aurora" aria-hidden="true" />

    <router-view v-if="route.name === 'login'" />
    <a-layout v-else class="app-layout">
      <div v-if="isMobile && !collapsed" class="mobile-overlay" @click="collapsed = true" />

      <a-layout-sider
        v-model:collapsed="collapsed"
        :collapsible="!isMobile"
        :trigger="null"
        :theme="isDark ? 'dark' : 'light'"
        :width="200"
        :breakpoint="'lg'"
        :class="{ 'mobile-sider': isMobile, 'sider-collapsed': collapsed && isMobile, 'app-sider': true }"
      >
        <div class="sider-content">
          <div class="logo">
            <img src="/Mo.png" style="height: 32px" />
            <transition name="fade">
              <span v-if="!collapsed" class="logo-text">魔族陌管理</span>
            </transition>
          </div>

          <a-menu
            :selectedKeys="selectedKeys"
            mode="inline"
            :inline-collapsed="collapsed"
            @click="handleMenuClick"
            class="app-menu"
          >
            <a-menu-item key="xiuxian">
              <AppstoreOutlined />
              <span>魔族陌修仙</span>
            </a-menu-item>
            <a-menu-item key="fayan">
              <BarChartOutlined />
              <span>发言统计</span>
            </a-menu-item>
            <a-menu-item key="settings">
              <SettingOutlined />
              <span>设置</span>
            </a-menu-item>
            <a-menu-item key="about">
              <InfoCircleOutlined />
              <span>关于</span>
            </a-menu-item>
          </a-menu>
        </div>
      </a-layout-sider>

      <a-layout class="app-main">
        <a-layout-content class="app-content">
          <a-button
            v-if="isMobile && collapsed"
            class="mobile-menu-btn"
            shape="circle"
            size="large"
            @click="collapsed = false"
          >
            <MenuOutlined />
          </a-button>

          <router-view v-slot="{ Component }">
            <transition name="page-slide" mode="out-in">
              <component :is="Component" />
            </transition>
          </router-view>
        </a-layout-content>
      </a-layout>
    </a-layout>

    <a-modal
      v-if="route.meta.guest"
      :open="!!loginAction"
      :footer="null"
      :width="424"
      centered
      destroy-on-close
      aria-label="魔族陌登录"
      @cancel="loginAction = null"
    >
      <LoginPage dialog @success="completeLogin" />
    </a-modal>
  </a-config-provider>
</template>

<script setup>
import { computed, ref, watch } from 'vue'
import { useRouter, useRoute } from 'vue-router'
import { theme as antTheme } from 'ant-design-vue'
import {
  AppstoreOutlined,
  BarChartOutlined,
  SettingOutlined,
  MenuOutlined,
  InfoCircleOutlined
} from '@ant-design/icons-vue'
import { useAppearance } from './composables/useAppearance'
import { loginAction } from './composables/useAuthGuard'
import { useMobile } from './composables/useMobile'
import LoginPage from './views/login.vue'

const router = useRouter()
const route = useRoute()

const { primaryColor, primaryTextColor, onPrimaryColor, radiusToken, preset, isDark } = useAppearance()
const { isMobile } = useMobile()
const collapsed = ref(false)

function completeLogin() {
  const resume = loginAction.value
  loginAction.value = null
  resume?.()
}

watch(
  isMobile,
  (value) => {
    collapsed.value = value
  },
  { immediate: true }
)

// 主题主色、圆角与明暗主题跟随外观设置
const themeConfig = computed(() => {
  const tokens = preset.value.tokens
  return {
    algorithm: preset.value.mode === 'dark' ? antTheme.darkAlgorithm : antTheme.defaultAlgorithm,
    token: {
      colorPrimary: primaryColor.value,
      colorInfo: primaryColor.value,
      colorLink: primaryTextColor.value,
      colorTextLightSolid: onPrimaryColor.value,
      colorError: tokens['--lg-danger-fg'],
      colorWarning: tokens['--lg-warn-fg'],
      colorSuccess: tokens['--lg-ok-fg'],
      borderRadius: radiusToken.value,
      colorBgBase: tokens['--lg-bg'],
      colorBgLayout: tokens['--lg-bg'],
      colorBgContainer: tokens['--lg-surface-strong'],
      colorBgElevated: tokens['--lg-surface-strong'],
      colorBgSpotlight: tokens['--lg-text'],
      colorText: tokens['--lg-text'],
      colorTextSecondary: tokens['--lg-text-secondary'],
      colorTextTertiary: tokens['--lg-text-muted'],
      colorTextDescription: tokens['--lg-text-muted'],
      colorBorder: tokens['--lg-line'],
      colorBorderSecondary: tokens['--lg-line-soft'],
      colorFillSecondary: tokens['--lg-surface-weak'],
      colorFillTertiary: tokens['--lg-surface-weak'],
      colorFillQuaternary: tokens['--lg-surface-weak']
    }
  }
})

const selectedKeys = ref([])

const validRouteNames = [
  'xiuxian',
  'xiuxianHome',
  'xiuxianConfig',
  'xiuxianCdk',
  'xiuxianPlayer',
  'xiuxianSect',
  'xiuxianBackup',
  'fayanBackup',
  'settingsAppearance',
  'settingsSecurity',
  'about'
]

const pageTitles = {
  index: '主页',
  xiuxian: '魔族陌修仙',
  settingsAppearance: '外观设置',
  settingsSecurity: '安全设置',
  about: '关于'
}

watch(
  () => route.name,
  (name) => {
    if (name === 'login') document.title = '魔族陌 - 登录'
    if (name && name !== 'login') {
      let subPageTitle = ''
      if (!validRouteNames.includes(name)) {
        router.push('/xiuxian')
        return
      }
      let menuKey = name
      if (
        name === 'xiuxianHome' ||
        name === 'xiuxianConfig' ||
        name === 'xiuxianCdk' ||
        name === 'xiuxianPlayer' ||
        name === 'xiuxianBackup' ||
        name === 'xiuxianSect'
      ) {
        menuKey = 'xiuxian'
        subPageTitle = '魔族陌修仙'
      }
      if (name === 'fayanBackup') {
        menuKey = 'fayan'
        subPageTitle = '发言统计'
      }
      if (name === 'settingsAppearance' || name === 'settingsSecurity') {
        menuKey = 'settings'
      }
      selectedKeys.value = [menuKey]
      document.title = (pageTitles[name] || subPageTitle) + ' - MozuAdmin'

      if (isMobile.value) {
        collapsed.value = true
      }
    }
  },
  { immediate: true }
)

function handleMenuClick({ key }) {
  router.push(`/${key}`)
  if (isMobile.value) {
    collapsed.value = true
  }
}
</script>

<style scoped>
.app-layout {
  min-height: 100vh;
  background: transparent;
}

.app-main,
.app-content {
  background: transparent;
}

.app-content {
  margin: 16px;
  position: relative;
}

.app-sider {
  background: var(--lg-surface-strong) !important;
  border-right: 1px solid var(--lg-line);
  box-shadow: none;
}

.sider-content {
  display: flex;
  flex-direction: column;
  height: 100vh;
}

.logo {
  height: 64px;
  display: flex;
  margin-left: 7px;
  align-items: center;
  padding: 0 16px;
  overflow: hidden;
  white-space: nowrap;
}

.logo img {
  height: 32px;
  flex-shrink: 0;
}

.logo-text {
  margin-left: 20px;
  color: var(--lg-text);
  font-weight: bold;
  white-space: nowrap;
  flex-shrink: 0;
}

.app-menu {
  border-right: 0 !important;
  flex: 1;
  background: transparent !important;
}

.app-menu :deep(.ant-menu-item) {
  color: var(--lg-text-secondary);
  border-radius: var(--lg-radius-sm);
  transition: all 0.25s cubic-bezier(0.2, 0.8, 0.2, 1);
}

.app-menu :deep(.ant-menu-item .anticon) {
  width: 28px;
  height: 28px;
  margin-inline-end: 10px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  box-sizing: border-box;
  border-radius: 9px;
  font-size: 15px;
  color: var(--lg-icon-tile-ink);
  background: var(--lg-icon-tile-bg);
  border: 1px solid var(--lg-icon-tile-border);
}

.app-menu :deep(.ant-menu-inline-collapsed .ant-menu-item .anticon) {
  margin-inline-end: 0;
}

.app-menu :deep(.ant-menu-item:hover) {
  background: var(--lg-surface-weak) !important;
  color: var(--lg-brand) !important;
}

.app-menu :deep(.ant-menu-item-selected) {
  background: rgba(var(--lg-aurora-violet), 0.1) !important;
  color: var(--lg-brand-ink) !important;
  font-weight: 600;
  box-shadow: none;
}

.app-menu :deep(.ant-menu-item-selected::after) {
  display: none;
}

.mobile-menu-btn {
  position: fixed;
  bottom: 16px;
  left: 16px;
  z-index: 998;
  background: var(--lg-surface-strong) !important;
  border: 1px solid var(--lg-line) !important;
  color: var(--lg-text-secondary) !important;
  box-shadow: var(--lg-shadow);
}

.mobile-menu-btn:hover,
.mobile-menu-btn:focus {
  background: var(--lg-surface-weak) !important;
  border-color: var(--lg-brand) !important;
  color: var(--lg-brand) !important;
}

.fade-enter-active,
.fade-leave-active {
  transition: opacity 0.2s ease;
}

.fade-enter-from,
.fade-leave-to {
  opacity: 0;
}

.mobile-sider {
  position: fixed !important;
  left: 0;
  top: 0;
  bottom: 0;
  z-index: 1000;
  height: 100vh;
  transition: transform 0.3s ease !important;
}

.sider-collapsed {
  transform: translateX(-100%);
}

.mobile-overlay {
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  bottom: 0;
  background: var(--lg-overlay);
  z-index: 999;
  animation: fadeIn 0.3s ease;
}

@keyframes fadeIn {
  from {
    opacity: 0;
  }

  to {
    opacity: 1;
  }
}

@media (max-width: 768px) {
  .logo {
    margin-left: 0;
  }

  .app-content {
    margin: 12px;
  }
}
</style>

<template>
  <div class="page-shell">
    <header class="page-hero">
      <span class="page-hero__icon">
        <BarChartOutlined />
      </span>
      <div>
        <h1>魔族陌发言</h1>
        <p>查看发言榜数据，管理发言榜备份</p>
      </div>
    </header>

    <nav class="page-nav" role="tablist" aria-label="发言功能">
      <button
        v-for="tab in tabs"
        :key="tab.key"
        type="button"
        class="page-nav__tab"
        :class="{ active: activeKey === tab.key }"
        role="tab"
        :aria-selected="activeKey === tab.key"
        @click="navigate(tab)"
      >
        <component :is="tab.icon" class="page-nav__icon" />
        <span>{{ tab.label }}</span>
      </button>
    </nav>

    <div class="page-content">
      <router-view v-slot="{ Component }">
        <transition name="page-fade" mode="out-in">
          <div :key="route.name" class="page-transition">
            <component :is="Component" />
          </div>
        </transition>
      </router-view>
    </div>
  </div>
</template>

<script setup>
import { computed } from 'vue'
import { useRouter, useRoute } from 'vue-router'
import { BarChartOutlined, CloudServerOutlined } from '@ant-design/icons-vue'

const router = useRouter()
const route = useRoute()

const tabs = [{ key: 'backup', label: '发言备份', path: '/fayan/backup', icon: CloudServerOutlined }]

const activeKey = computed(() => {
  const path = route.path
  if (path === '/fayan' || path === '/fayan/') return 'backup'
  const current = tabs.find((tab) => path.startsWith(tab.path))
  return current?.key || 'backup'
})

const navigate = (tab) => {
  if (route.path !== tab.path) {
    router.push(tab.path).then(() => {
      window.scrollTo({ top: 0, behavior: 'auto' })
    })
  }
}
</script>

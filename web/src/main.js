import { createApp } from 'vue'
import App from './App.vue'
import router from './router'
import Antd, { message } from 'ant-design-vue'
import 'ant-design-vue/dist/reset.css'
import './styles/liquid-glass.css'
import './styles/appearance.css'
import './styles/page.css'
import { setUnauthorizedHandler } from './api/http'
import { withAuth } from './composables/useAuthGuard'

let redirectingToLogin = false
setUnauthorizedHandler(() => {
  if (redirectingToLogin) return
  redirectingToLogin = true
  message.error('token过期或无效')
  withAuth(router).finally(() => {
    redirectingToLogin = false
  })
})

const app = createApp(App)
app.use(router)
app.use(Antd)
router.isReady().then(() => app.mount('#app'))

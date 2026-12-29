import { createRouter, createWebHashHistory } from 'vue-router'
import login from '../views/login.vue'
import { TOKEN_KEY } from '../api/http'
import { getAuthStatus, loginAction, loginRedirect } from '../composables/useAuthGuard'

const routes = [
  {
    path: '/',
    redirect: '/xiuxian'
  },
  {
    path: '/login',
    name: 'login',
    component: login
  },
  {
    path: '/index',
    name: 'index',
    component: () => import('../views/index.vue')
  },
  {
    path: '/xiuxian',
    component: () => import('../views/xiuxian.vue'),
    children: [
      {
        path: '',
        name: 'xiuxian',
        meta: { guest: true },
        component: () => import('../views/xiuxian/home.vue')
      },
      {
        path: 'home',
        redirect: '/xiuxian'
      },
      {
        path: 'backup',
        name: 'xiuxianBackup',
        component: () => import('../views/xiuxian/backup.vue')
      },
      {
        path: 'config',
        name: 'xiuxianConfig',
        component: () => import('../views/xiuxian/config.vue')
      },
      {
        path: 'cdk',
        name: 'xiuxianCdk',
        component: () => import('../views/xiuxian/cdk.vue')
      },
      {
        path: 'player',
        name: 'xiuxianPlayer',
        component: () => import('../views/xiuxian/player.vue')
      },
      {
        path: 'sect',
        name: 'xiuxianSect',
        component: () => import('../views/xiuxian/sect.vue')
      }
    ]
  },
  {
    path: '/fayan',
    component: () => import('../views/fayan.vue'),
    children: [
      {
        path: '',
        redirect: '/fayan/backup'
      },
      {
        path: 'backup',
        name: 'fayanBackup',
        component: () => import('../views/fayan/backup.vue')
      }
    ]
  },
  {
    path: '/settings',
    component: () => import('../views/settings.vue'),
    children: [
      {
        path: '',
        redirect: '/settings/appearance'
      },
      {
        path: 'appearance',
        name: 'settingsAppearance',
        component: () => import('../views/settings/appearance.vue')
      },
      {
        path: 'security',
        name: 'settingsSecurity',
        component: () => import('../views/settings/security.vue')
      }
    ]
  },
  {
    path: '/about',
    name: 'about',
    meta: { guest: true },
    component: () => import('../views/about.vue')
  }
]

const router = createRouter({
  history: createWebHashHistory(),
  routes
})

router.beforeEach(async (to, from) => {
  if (to.name === 'login') {
    loginAction.value = null
    if (!localStorage.getItem(TOKEN_KEY)) return true
    return (await getAuthStatus()).authenticated ? '/xiuxian' : true
  }
  const { authenticated, allowGuestView } = await getAuthStatus()
  if (authenticated || (allowGuestView && to.meta.guest)) {
    if (from.meta.guest) loginAction.value = null
    return true
  }
  return loginRedirect(from, allowGuestView, () => router.push(to.fullPath))
})

export default router

import { createRouter, createWebHashHistory } from 'vue-router'
import login from '../views/login.vue'

const routes = [
  {
    path: '/',
    redirect: '/login'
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
    component: () => import('../views/about.vue')
  }
]

const router = createRouter({
  history: createWebHashHistory(),
  routes
})

router.beforeEach((to, from, next) => {
  const token = localStorage.getItem('token')
  if (to.path !== '/login' && !token) {
    next('/login')
  } else if (to.path === '/login' && token) {
    next('/xiuxian')
  } else {
    next()
  }
})

export default router

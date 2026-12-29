import { shallowRef } from 'vue'
import { useRouter } from 'vue-router'
import { request, TOKEN_KEY } from '../api/http'

export const loginAction = shallowRef(null)

export async function getAuthStatus() {
  const token = localStorage.getItem(TOKEN_KEY)
  try {
    const status = await request('/api/login?action=status', {
      auth: false,
      signal: AbortSignal.timeout?.(10000),
      headers: token ? { Authorization: `Bearer ${token}` } : {}
    })
    if (token && !status.authenticated && localStorage.getItem(TOKEN_KEY) === token) {
      localStorage.removeItem(TOKEN_KEY)
    }
    return status
  } catch {
    return { allowGuestView: false, authenticated: false }
  }
}

export function loginRedirect(from, allowGuestView, resume) {
  if (!allowGuestView) return '/login'
  loginAction.value = resume
  return from.meta.guest ? false : { name: 'xiuxian', replace: true }
}

export async function withAuth(router, action) {
  const from = router.currentRoute.value
  if (from.name === 'login' || loginAction.value) return
  const { allowGuestView, authenticated } = await getAuthStatus()
  if (router.currentRoute.value !== from) return
  if (authenticated) return action?.()
  const redirect = loginRedirect(from, allowGuestView, action ?? (() => router.push(from.fullPath)))
  if (redirect) return router.replace(redirect)
}

export function useAuthGuard() {
  const router = useRouter()

  const ensureAuth = () => {
    if (localStorage.getItem(TOKEN_KEY)) return true
    withAuth(router)
    return false
  }

  return { ensureAuth, runWithAuth: (action) => withAuth(router, action) }
}

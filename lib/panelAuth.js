import Redis from '#Redis'
import Config from '#Config'

/** 每次请求读取开关 */
export function isGuestViewAllowed() {
  return Config.panel.auth.allow_guest_view === true
}

/** 登录令牌有效期（秒，-1 表示永不过期） */
export const TOKEN_TTL = Config.panel.auth.token_ttl || 60 * 60 * 24 * 7

/** 单个 IP 连续密码错误上限 */
export const MAX_PASSWORD_ATTEMPTS = Config.panel.auth.max_password_attempts || 10

/** 单次验证码允许的尝试次数 */
function parsePositiveInt(value, fallback) {
  if (typeof value === 'number' && Number.isFinite(value)) {
    const number = Math.floor(value)
    return number >= 1 ? number : fallback
  }
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
    const number = Number(value.trim())
    return number >= 1 ? number : fallback
  }
  return fallback
}

export const MAX_CODE_ATTEMPTS = parsePositiveInt(Config.panel.auth.max_code_attempts, 5)

/**
 * @param {string} token
 * @returns {string} Redis 键名
 */
export function tokenKey(token) {
  return `Mozu:panel:token:${token}`
}

/**
 * 从请求头取出 Bearer token
 * @param {import('express').Request} req
 * @returns {string} 空字符串表示没有合法 token
 */
export function getBearerToken(req) {
  const authHeader = req?.headers?.authorization
  if (!authHeader || !authHeader.startsWith('Bearer ')) return ''
  return authHeader.substring(7).trim()
}

/**
 * 校验令牌是否有效（存在即有效，过期由 TTL 负责）
 * @param {string} token
 * @returns {Promise<boolean>}
 */
export async function isTokenValid(token) {
  if (!token) return false
  return (await Redis.exists(tokenKey(token))) === 1
}

/**
 * 注销令牌
 * @param {string} token
 */
export async function revokeToken(token) {
  if (!token) return
  await Redis.del(tokenKey(token))
}

/**
 * 注销全部登录令牌
 * @param {string} [exceptToken] 需要保留的 token
 * @returns {Promise<number>} 被清理的令牌数量
 */
export async function revokeAllTokens(exceptToken = '') {
  const keepKey = exceptToken ? tokenKey(exceptToken) : ''
  const keys = await Redis.keys(tokenKey('*'))
  const staleKeys = keepKey ? keys.filter((key) => key !== keepKey) : keys
  if (staleKeys.length > 0) {
    await Redis.del(...staleKeys)
  }
  return staleKeys.length
}

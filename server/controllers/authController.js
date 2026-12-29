import TwoFactorAuth from '../../lib/TwoFactorAuth.js'
import {
  TOKEN_TTL,
  MAX_PASSWORD_ATTEMPTS,
  MAX_CODE_ATTEMPTS,
  tokenKey,
  getBearerToken,
  isGuestViewAllowed,
  isTokenValid,
  revokeToken,
  revokeAllTokens
} from '../../lib/panelAuth.js'
import { hashPassword, needsRehash, verifyPassword as verifyStoredPassword } from '../../lib/password.js'

import Redis from '#Redis'
import Config from '#Config'
import crypto from 'crypto'

const PASSWORD_MIN_LENGTH = 6
const PASSWORD_MAX_LENGTH = 128
const LOGIN_PASSWORD_MAX_LENGTH = 1024
const MAX_REAUTH_ATTEMPTS = 5
const REAUTH_WINDOW_SECONDS = 300
const MAX_TFA_ATTEMPTS = 5
const TFA_WINDOW_SECONDS = 300
const CODE_LOCK_SECONDS = 300

function safeEqual(a, b) {
  const bufA = Buffer.from(String(a))
  const bufB = Buffer.from(String(b))
  if (bufA.length !== bufB.length) return false
  return crypto.timingSafeEqual(bufA, bufB)
}

function codeKey(ip) {
  return `Mozu:panel:code:${ip}`
}

function codeAttemptKey(ip) {
  return `Mozu:panel:code:${ip}:count`
}

function codeLockKey(ip) {
  return `Mozu:panel:code:lock:${ip}`
}

function reauthErrorKey(ip) {
  return `Mozu:panel:password-change:error:${ip}`
}

function tfaErrorKey(ip) {
  return `Mozu:panel:tfa:error:${ip}`
}

/**
 * 签发登录令牌
 * @returns {Promise<string>}
 */
async function issueToken() {
  const token = crypto.randomBytes(32).toString('hex')
  const ttl = Number(TOKEN_TTL)
  if (ttl === -1) {
    await Redis.set(tokenKey(token), '1')
  } else {
    await Redis.set(tokenKey(token), '1', 'EX', Math.max(1, Math.floor(ttl) || 1))
  }
  return token
}

/**
 * 校验当前密码（用于改密与 2FA 变更等敏感操作）
 * 共用改密错误计数，避免通过 2FA 接口绕过限流暴力猜密码。
 * @param {import('express').Request} req
 * @returns {Promise<{ok: boolean, message?: string}>}
 */
async function verifyCurrentPassword(req) {
  const ip = getIP(req)
  const attemptKey = reauthErrorKey(ip)
  const attempts = parseInt(await Redis.get(attemptKey), 10) || 0
  if (attempts >= MAX_REAUTH_ATTEMPTS) {
    return { ok: false, message: '密码错误次数过多，请稍后再试' }
  }

  const configuredPassword = Config.panel.login.password
  if (!configuredPassword) {
    return { ok: false, message: '未设置访问密码，请先在锅巴面板或配置文件中设置密码' }
  }

  const { password } = req.body || {}
  const currentOk =
    typeof password === 'string' && password.length > 0 && verifyStoredPassword(password, configuredPassword)
  if (!currentOk) {
    const next = await Redis.incr(attemptKey)
    if (next === 1) await Redis.expire(attemptKey, REAUTH_WINDOW_SECONDS)
    return { ok: false, message: '当前密码错误' }
  }

  await Redis.del(attemptKey)
  return { ok: true }
}

/**
 * 2FA 验证码错误计数（用于关闭/启用 2FA 时的防爆破）
 * @param {string} ip
 * @returns {Promise<boolean>} true 表示已锁定
 */
async function isTfaLocked(ip) {
  return (parseInt(await Redis.get(tfaErrorKey(ip)), 10) || 0) >= MAX_TFA_ATTEMPTS
}

/**
 * 记录一次 2FA 验证码错误
 * @param {string} ip
 */
async function recordTfaFailure(ip) {
  const key = tfaErrorKey(ip)
  const attempts = await Redis.incr(key)
  if (attempts === 1) await Redis.expire(key, TFA_WINDOW_SECONDS)
}

// 统一处理登录相关请求
export const handleLogin = async (req, res) => {
  const { action } = req.query

  try {
    // 读取类接口：允许 GET/POST
    if (action === 'status') {
      res.set('Cache-Control', 'no-store')
      return res.json({
        success: true,
        data: {
          allowGuestView: isGuestViewAllowed(),
          authenticated: await isTokenValid(getBearerToken(req))
        }
      })
    }
    if (action === 'get_code_ttl') {
      return await handleGetCodeTTL(req, res)
    }

    // 其余登录相关动作均会写入状态/签发令牌，只允许 POST
    if (req.method !== 'POST') {
      return res.status(405).json({
        success: false,
        message: '请求方法不支持'
      })
    }

    // 处理获取验证码
    if (action === 'get_code') {
      return await handleGetCode(req, res)
    }

    // 处理重置密码
    if (action === 'reset_password') {
      return await handleResetPassword(req, res)
    }

    // 修改访问密码：需要登录
    if (action === 'change_password') {
      return await handleChangePassword(req, res)
    }

    //退出登录
    if (action === 'exit') {
      return await handleExitLogin(req, res)
    }

    // 登录
    return await handleNormalLogin(req, res)
  } catch (error) {
    logger.error(`[魔族陌面版] 登录相关请求处理失败：${error?.message || error}`)
    res.json({
      success: false,
      message: '服务器内部错误'
    })
  }
}

// 获取验证码
const handleGetCode = async (req, res) => {
  const ip = getIP(req)
  if (await Redis.get(codeLockKey(ip))) {
    return res.json({
      success: false,
      message: '验证码尝试次数过多，请稍后再试'
    })
  }
  if (await Redis.get(codeKey(ip))) {
    return res.json({
      success: false,
      message: '获取验证码频繁，请稍后再试'
    })
  }
  const code = String(crypto.randomInt(0, 100000000)).padStart(8, '0')
  logger.info(logger.yellow(`[魔族陌面版][验证码][来自IP：${ip}] ${code}`))
  await Redis.set(codeKey(ip), code, 'EX', 300)
  res.json({
    success: true
  })
}

// 获取验证码剩余时间
const handleGetCodeTTL = async (req, res) => {
  const ip = getIP(req)
  const ttl = await Redis.ttl(codeKey(ip))
  res.json({
    success: true,
    ttl,
    totpRequired: isTotpEnabled()
  })
}

// 重置密码
const handleResetPassword = async (req, res) => {
  const { code, newPassword, token } = req.body || {}

  if (typeof code !== 'string' || !code) {
    return res.json({
      success: false,
      message: '请提供验证码'
    })
  }
  if (typeof newPassword !== 'string' || newPassword.length < PASSWORD_MIN_LENGTH) {
    return res.json({
      success: false,
      message: `新密码至少需要 ${PASSWORD_MIN_LENGTH} 位`
    })
  }
  if (newPassword.length > PASSWORD_MAX_LENGTH) {
    return res.json({
      success: false,
      message: `新密码不能超过 ${PASSWORD_MAX_LENGTH} 位`
    })
  }

  const ip = getIP(req)
  if (await Redis.get(codeLockKey(ip))) {
    return res.json({
      success: false,
      message: '验证码尝试次数过多，请稍后再试'
    })
  }

  const attemptKey = codeAttemptKey(ip)
  const attempts = await Redis.incr(attemptKey)
  if (attempts === 1) await Redis.expire(attemptKey, 300)
  if (attempts > MAX_CODE_ATTEMPTS) {
    await Redis.del(codeKey(ip))
    await Redis.del(attemptKey)
    await Redis.set(codeLockKey(ip), '1', 'EX', CODE_LOCK_SECONDS)
    return res.json({
      success: false,
      message: '验证码连续错误，请稍后再试'
    })
  }

  const savedCode = await Redis.get(codeKey(ip))
  if (!savedCode || !safeEqual(String(code), String(savedCode))) {
    return res.json({
      success: false,
      message: '验证码错误'
    })
  }

  if (isTotpEnabled() && !TwoFactorAuth.verifyToken(Config.panel.login.totp.secret, token)) {
    return res.json({
      success: false,
      message: token ? 'TOTP 验证码错误' : '请输入 TOTP 动态验证码',
      needTotp: true
    })
  }

  const saved = Config.modify('panel', 'login', 'password', hashPassword(newPassword))
  if (!saved) {
    return res.json({
      success: false,
      message: '密码写入失败，请检查 config/panel 目录权限'
    })
  }

  await Redis.del(codeKey(ip))
  await Redis.del(attemptKey)
  await Redis.del('Mozu:panel:totp:secret').catch(() => {})

  let tokensRevoked = true
  try {
    await revokeAllTokens()
  } catch (error) {
    tokensRevoked = false
    logger.warn(`[魔族陌面版] 重置密码后清理旧登录令牌失败：${error?.message || error}`)
  }
  logger.info('[魔族陌面版] 管理员密码已重置，旧登录会话已注销')

  res.json({
    success: true,
    message: tokensRevoked
      ? '密码重置成功，其他设备已退出登录'
      : '密码重置成功，但旧登录令牌清理失败，请手动退出所有设备或重启 Yunzai'
  })
}

// 修改访问密码：登录后
const handleChangePassword = async (req, res) => {
  if (req.method !== 'POST') {
    return res.status(405).json({
      success: false,
      message: '请求方法不支持'
    })
  }

  const auth = await validateToken(req)
  if (!auth.valid) {
    return res.status(401).json({
      success: false,
      message: auth.error
    })
  }

  const { currentPassword, newPassword, token } = req.body || {}

  if (typeof newPassword !== 'string' || newPassword.length < PASSWORD_MIN_LENGTH) {
    return res.json({
      success: false,
      message: `新密码至少需要 ${PASSWORD_MIN_LENGTH} 位`
    })
  }
  if (newPassword.length > PASSWORD_MAX_LENGTH) {
    return res.json({
      success: false,
      message: `新密码不能超过 ${PASSWORD_MAX_LENGTH} 位`
    })
  }

  const ip = getIP(req)
  const attemptKey = reauthErrorKey(ip)
  const attempts = parseInt(await Redis.get(attemptKey), 10) || 0
  if (attempts >= MAX_REAUTH_ATTEMPTS) {
    return res.json({
      success: false,
      message: '密码修改尝试次数过多，请稍后再试'
    })
  }

  const configuredPassword = Config.panel.login.password
  if (!configuredPassword) {
    return res.json({
      success: false,
      message: '未设置访问密码，请先在锅巴面板或配置文件中设置密码'
    })
  }

  const currentOk =
    typeof currentPassword === 'string' &&
    currentPassword.length > 0 &&
    verifyStoredPassword(currentPassword, configuredPassword)
  if (!currentOk) {
    await increasePasswordAttempts(attemptKey)
    return res.json({
      success: false,
      message: '当前密码错误'
    })
  }

  if (isTotpEnabled() && !TwoFactorAuth.verifyToken(Config.panel.login.totp.secret, token)) {
    await increasePasswordAttempts(attemptKey)
    return res.json({
      success: false,
      message: token ? 'TOTP 验证码错误' : '请输入 TOTP 动态验证码'
    })
  }

  if (verifyStoredPassword(newPassword, configuredPassword)) {
    return res.json({
      success: false,
      message: '新密码不能与当前密码相同'
    })
  }

  const saved = Config.modify('panel', 'login', 'password', hashPassword(newPassword))
  if (!saved) {
    return res.json({
      success: false,
      message: '密码写入失败，请检查 config/panel 目录权限'
    })
  }

  await Redis.del(attemptKey)

  const newToken = await issueToken()

  let tokensRevoked = true
  try {
    await revokeAllTokens(newToken)
  } catch (error) {
    tokensRevoked = false
    logger.warn(`[魔族陌面版] 清理旧登录令牌失败：${error?.message || error}`)
  }

  logger.info('[魔族陌面版] 管理员密码已修改，旧登录会话已注销')

  res.json({
    success: true,
    message: tokensRevoked
      ? '密码修改成功，其他设备已退出登录'
      : '密码修改成功，但旧登录令牌清理失败，请手动退出其他设备或重启 Yunzai',
    data: {
      token: newToken
    }
  })
}

async function increasePasswordAttempts(key) {
  const attempts = await Redis.incr(key)
  if (attempts === 1) await Redis.expire(key, REAUTH_WINDOW_SECONDS)
}

// 普通登录
const handleNormalLogin = async (req, res) => {
  const { password, token: totpToken } = req.body || {}
  const ip = getIP(req)
  const errorKey = `Mozu:panel:password:error:${ip}`
  const configuredPassword = Config.panel.login.password
  const totpEnabled = isTotpEnabled()

  if (!configuredPassword) {
    return res.json({
      success: false,
      message: '未设置密码'
    })
  }

  if ((parseInt(await Redis.get(errorKey), 10) || 0) >= MAX_PASSWORD_ATTEMPTS) {
    return res.json({
      success: false,
      message: '登录尝试次数过多，请60秒后重试'
    })
  }

  const passwordOk =
    typeof password === 'string' &&
    password.length > 0 &&
    password.length <= LOGIN_PASSWORD_MAX_LENGTH &&
    verifyStoredPassword(password, configuredPassword)
  const totpOk = !totpEnabled || TwoFactorAuth.verifyToken(Config.panel.login.totp.secret, totpToken)

  if (passwordOk && totpOk) {
    if (needsRehash(configuredPassword)) {
      try {
        if (!Config.modify('panel', 'login', 'password', hashPassword(password))) {
          logger.warn('[魔族陌面版] 旧密码格式迁移写入失败，请检查 config/panel 目录权限')
        }
      } catch (error) {
        logger.warn(`[魔族陌面版] 旧密码格式迁移失败：${error?.message || error}`)
      }
    }

    const token = await issueToken()
    await Redis.del(errorKey)
    res.json({
      success: true,
      message: '登录成功',
      data: {
        token: token
      }
    })
  } else {
    // 密码错误与 TOTP 错误统一计数限流，且不暴露具体是哪一个因子错误
    const attempts = await Redis.incr(errorKey)
    if (attempts === 1) await Redis.expire(errorKey, 60)
    res.json({
      success: false,
      message: totpEnabled ? '密码或动态验证码错误' : '密码错误',
      ...(totpEnabled ? { needTotp: true } : {})
    })
  }
}

// 退出登录
const handleExitLogin = async (req, res) => {
  const token = getBearerToken(req)
  const revoked = await isTokenValid(token)
  if (revoked) await revokeToken(token)
  res.json({
    success: true,
    message: revoked ? '退出登录成功' : '已退出登录'
  })
}

export const handle2FA = async (req, res) => {
  const auth = await validateToken(req)
  if (!auth.valid) {
    return res.status(401).json({
      success: false,
      message: auth.error
    })
  }
  const { action } = req.query

  try {
    // 获取 TOTP 双因素认证状态
    if (action === 'status') {
      return await handleGetTotpStatus(req, res)
    }

    if (!['create', 'enable', 'delete'].includes(action)) {
      return res.status(400).json({
        success: false,
        message: '无效的操作'
      })
    }

    if (req.method !== 'POST') {
      return res.status(405).json({
        success: false,
        message: '请求方法不支持'
      })
    }

    if (action === 'create') return await handleCreateTotp(req, res)
    if (action === 'enable') return await handleEnableTotp(req, res)
    return await handleDeleteTotp(req, res)
  } catch (error) {
    logger.error(`[魔族陌面版] 2FA 操作失败：${error?.message || error}`)
    res.json({
      success: false,
      message: error?.message || '服务器内部错误'
    })
  }
}

const handleGetTotpStatus = async (req, res) => {
  res.json({
    success: true,
    data: {
      enabled: isTotpEnabled()
    }
  })
}

const handleCreateTotp = async (req, res) => {
  if (isTotpEnabled()) {
    return res.status(409).json({
      success: false,
      message: 'TOTP 双因素认证已启用'
    })
  }
  const reauth = await verifyCurrentPassword(req)
  if (!reauth.ok) {
    return res.json({
      success: false,
      message: reauth.message
    })
  }
  const secret = TwoFactorAuth.generateSecret()
  await Redis.set('Mozu:panel:totp:secret', secret.base32, 'EX', 300)
  res.json({
    success: true,
    data: {
      secret: secret.base32,
      otpauth_url: secret.otpauth_url
    }
  })
}

const handleEnableTotp = async (req, res) => {
  if (isTotpEnabled()) {
    return res.status(409).json({
      success: false,
      message: 'TOTP 双因素认证已启用'
    })
  }
  const secret = await Redis.get('Mozu:panel:totp:secret')
  if (!secret) {
    return res.status(400).json({
      success: false,
      message: '密钥未创建或已过期'
    })
  }
  const ip = getIP(req)
  if (await isTfaLocked(ip)) {
    return res.json({
      success: false,
      message: 'TOTP 验证码尝试次数过多，请稍后再试'
    })
  }
  const reauth = await verifyCurrentPassword(req)
  if (!reauth.ok) {
    return res.json({
      success: false,
      message: reauth.message
    })
  }
  const ok = TwoFactorAuth.verifyToken(secret, req.body?.token)
  if (!ok) {
    await recordTfaFailure(ip)
    return res.json({
      success: false,
      message: 'TOTP 验证码错误'
    })
  }
  const saved = saveTotpConfig(true, secret)
  if (!saved) {
    return res.json({
      success: false,
      message: 'TOTP 配置写入失败，请检查 config/panel 目录权限'
    })
  }
  await Redis.del('Mozu:panel:totp:secret')
  await Redis.del(tfaErrorKey(ip))
  try {
    await revokeAllTokens(getBearerToken(req))
  } catch (error) {
    logger.warn(`[魔族陌面版] 启用 2FA 后清理其它登录令牌失败：${error?.message || error}`)
  }
  res.json({
    success: true,
    message: 'TOTP 双因素认证启用成功'
  })
}

const handleDeleteTotp = async (req, res) => {
  if (!isTotpEnabled()) {
    return res.json({
      success: false,
      message: 'TOTP 双因素认证未启用'
    })
  }
  const ip = getIP(req)
  if (await isTfaLocked(ip)) {
    return res.json({
      success: false,
      message: 'TOTP 验证码尝试次数过多，请稍后再试'
    })
  }
  const reauth = await verifyCurrentPassword(req)
  if (!reauth.ok) {
    return res.json({
      success: false,
      message: reauth.message
    })
  }
  const ok = TwoFactorAuth.verifyToken(Config.panel.login.totp.secret, req.body?.token)
  if (!ok) {
    await recordTfaFailure(ip)
    return res.json({
      success: false,
      message: 'TOTP 验证码错误'
    })
  }
  const saved = saveTotpConfig(false, '')
  if (!saved) {
    return res.json({
      success: false,
      message: 'TOTP 配置写入失败，请检查 config/panel 目录权限'
    })
  }
  await Redis.del(tfaErrorKey(ip))
  try {
    await revokeAllTokens(getBearerToken(req))
  } catch (error) {
    logger.warn(`[魔族陌面版] 关闭 2FA 后清理其它登录令牌失败：${error?.message || error}`)
  }
  res.json({
    success: true,
    message: 'TOTP 双因素认证关闭成功'
  })
}

function isTotpEnabled() {
  return Config.panel.login.totp?.enabled === true
}

function saveTotpConfig(enabled, secret) {
  if (enabled) {
    if (!Config.modify('panel', 'login', 'totp.secret', secret)) return false
    return Config.modify('panel', 'login', 'totp.enabled', true)
  }
  if (!Config.modify('panel', 'login', 'totp.enabled', false)) return false
  return Config.modify('panel', 'login', 'totp.secret', '')
}

async function validateToken(req) {
  const token = getBearerToken(req)
  if (!token) {
    return { valid: false, error: '未登录，请先登录' }
  }
  try {
    if (!(await isTokenValid(token))) {
      return { valid: false, error: 'token 无效或已过期' }
    }
    return { valid: true, token }
  } catch (error) {
    return { valid: false, error: '认证服务异常' }
  }
}

/**
 * 取客户端 IP 用于限流
 * @param {import('express').Request} req
 */
function getIP(req) {
  return req.ip || req.socket?.remoteAddress || 'unknown'
}

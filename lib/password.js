import crypto from 'node:crypto'

/** 面板密码哈希与校验 */

const SCRYPT_N = 16384
const SCRYPT_R = 8
const SCRYPT_P = 1
const SALT_LENGTH = 16
const KEY_LENGTH = 64
const PREFIX = 'scrypt'
const PLAIN_PREFIX = 'plain:'
const HASH_SEGMENTS = 6

const LEGACY_SHA256_RE = /^[a-f0-9]{64}$/i

/**
 * @param {unknown} value
 * @returns {string}
 */
function sha256Hex(value) {
  return crypto.createHash('sha256').update(String(value), 'utf8').digest('hex')
}

/**
 * 常量时间字符串比较
 * @param {unknown} left
 * @param {unknown} right
 * @returns {boolean}
 */
function safeEqualText(left, right) {
  const a = Buffer.from(String(left), 'utf8')
  const b = Buffer.from(String(right), 'utf8')
  if (a.length !== b.length) return false
  return crypto.timingSafeEqual(a, b)
}

/**
 * 是否为 scrypt 哈希
 * @param {unknown} stored
 * @returns {boolean}
 */
function isScryptHash(stored) {
  return typeof stored === 'string' && stored.startsWith(`${PREFIX}$`) && stored.split('$').length === HASH_SEGMENTS
}

/**
 * 是否为旧版 SHA-256 摘要
 * @param {unknown} stored
 * @returns {boolean}
 */
function isLegacySha256(stored) {
  return typeof stored === 'string' && LEGACY_SHA256_RE.test(stored)
}

/**
 * 解析 scrypt 参数并校验边界
 * @param {string[]} parts
 * @returns {{ N: number, r: number, p: number, salt: Buffer, expected: Buffer }|null}
 */
function parseScryptHash(parts) {
  if (parts.length !== HASH_SEGMENTS || parts[0] !== PREFIX) return null
  const N = Number(parts[1])
  const r = Number(parts[2])
  const p = Number(parts[3])
  if (![N, r, p].every(Number.isInteger)) return null
  if (N < 1024 || N > 1 << 20 || (N & (N - 1)) !== 0) return null
  if (r < 1 || r > 32 || p < 1 || p > 16) return null

  let salt
  let expected
  try {
    salt = Buffer.from(parts[4], 'hex')
    expected = Buffer.from(parts[5], 'hex')
  } catch {
    return null
  }
  if (salt.length === 0 || expected.length === 0) return null
  return { N, r, p, salt, expected }
}

/**
 * 用 scrypt 哈希密码
 * @param {unknown} password
 * @returns {string}
 */
function hashPassword(password) {
  const salt = crypto.randomBytes(SALT_LENGTH)
  const derived = crypto.scryptSync(String(password), salt, KEY_LENGTH, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P
  })
  return [PREFIX, SCRYPT_N, SCRYPT_R, SCRYPT_P, salt.toString('hex'), derived.toString('hex')].join('$')
}

/**
 * 校验密码与 scrypt 哈希
 * @param {string} password
 * @param {string} stored
 * @returns {boolean}
 */
function verifyScrypt(password, stored) {
  const parsed = parseScryptHash(stored.split('$'))
  if (!parsed) return false
  try {
    const actual = crypto.scryptSync(password, parsed.salt, parsed.expected.length, {
      N: parsed.N,
      r: parsed.r,
      p: parsed.p
    })
    return actual.length === parsed.expected.length && crypto.timingSafeEqual(actual, parsed.expected)
  } catch {
    return false
  }
}

/**
 * 校验输入密码与已存值
 * @param {unknown} input 用户提交的密码
 * @param {unknown} stored 配置中保存的密码
 * @returns {boolean}
 */
function verifyPassword(input, stored) {
  if (typeof stored !== 'string' || stored.length === 0) return false
  if (input === undefined || input === null) return false
  const password = String(input)
  if (password.length === 0) return false

  if (stored.startsWith(PLAIN_PREFIX)) {
    return safeEqualText(password, stored.slice(PLAIN_PREFIX.length))
  }

  if (isScryptHash(stored)) {
    if (verifyScrypt(password, stored)) return true
    const hashedInput = sha256Hex(password)
    return hashedInput !== password && verifyScrypt(hashedInput, stored)
  }

  if (isLegacySha256(stored)) {
    return safeEqualText(sha256Hex(password), stored.toLowerCase())
  }

  return safeEqualText(password, stored)
}

/**
 * 已存密码是否需要迁移为 scrypt
 * @param {unknown} stored
 * @returns {boolean}
 */
function needsRehash(stored) {
  return typeof stored === 'string' && stored.length > 0 && !isScryptHash(stored)
}

export { hashPassword, isScryptHash, needsRehash, sha256Hex, verifyPassword }

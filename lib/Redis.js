import ioredis from 'ioredis'
import Config from '#Config'

/**
 * 解析 Redis 数据库编号
 * @param {unknown} value
 * @returns {number}
 */
function parseDatabase(value) {
  if (typeof value === 'number') {
    return Number.isInteger(value) && value >= 0 && value <= 15 ? value : 0
  }
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
    const number = Number(value.trim())
    return number >= 0 && number <= 15 ? number : 0
  }
  return 0
}

function logWarn(message) {
  try {
    if (typeof logger !== 'undefined' && typeof logger?.warn === 'function') {
      logger.warn(message)
      return
    }
  } catch {}
  console.warn(message)
}

const rawDatabase = Config.config.Redis?.database
const database = parseDatabase(rawDatabase)
const rawDatabaseValid =
  typeof rawDatabase === 'number'
    ? Number.isInteger(rawDatabase) && rawDatabase >= 0 && rawDatabase <= 15
    : typeof rawDatabase === 'string' &&
      /^\d+$/.test(rawDatabase.trim()) &&
      Number(rawDatabase.trim()) >= 0 &&
      Number(rawDatabase.trim()) <= 15

const Redis = new ioredis({
  host: Config.config.Redis?.host || '127.0.0.1',
  port: Config.config.Redis?.port || 6379,
  db: database,
  connectTimeout: Config.config.Redis?.connectTimeout || 10000,
  keepAlive: Config.config.Redis?.keepAlive || 3000,
  noDelay: Config.config.Redis?.noDelay || true
})

if (rawDatabase !== undefined && rawDatabase !== null && !rawDatabaseValid) {
  logWarn(`[Mozu-Plugin][Redis] 非法 database 配置（${rawDatabase}），已回退为 DB0`)
}
if (database !== 0) {
  logWarn(
    `[Mozu-Plugin][Redis] 当前连接 Redis DB${database}；旧版本曾忽略 database 配置并始终使用 DB0，如未见旧数据请先将 database 改回 0 或迁移 DB0 数据`
  )
}

export default Redis

Redis.on('error', (err) => {
  const text = `[Mozu-Plugin][Redis] ${err?.message || err}`
  try {
    if (typeof logger !== 'undefined' && typeof logger?.error === 'function') {
      logger.error(text)
      return
    }
  } catch {}
  console.error(text)
})

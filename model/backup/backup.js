import fs from 'node:fs'
import path from 'node:path'

import Redis from '#Redis'

import { MzbError, MzbFileWritable, decodeRecords, isSupportedType, openMzbBuffer } from './mzb.js'

const MOZU_PREFIX = 'Mozu:'
const BATCH_SIZE = 100

function isMozuKey(key) {
  return typeof key === 'string' && key.startsWith(MOZU_PREFIX)
}

function isMozuPattern(pattern) {
  return typeof pattern === 'string' && pattern.startsWith(MOZU_PREFIX)
}

/**
 * 把单个或一组 pattern 归一化为去重后的数组
 * @param {string|string[]} pattern Redis key 匹配模式
 * @returns {string[]|null} 合法时返回 pattern 数组，否则返回 null
 */
function normalizePatterns(pattern) {
  const list = Array.isArray(pattern) ? pattern : [pattern]
  if (list.length === 0) return null
  const patterns = [...new Set(list)]
  return patterns.every(isMozuPattern) ? patterns : null
}

/**
 * 格式化 pattern 用于日志输出
 * @param {string|string[]} pattern
 * @returns {string}
 */
function formatPatterns(pattern) {
  return Array.isArray(pattern) ? pattern.join(', ') : String(pattern)
}

/**
 * 判断 key 是否匹配本次还原的 pattern
 * @param {string} key
 * @param {string} pattern
 * @returns {boolean}
 */
function keyMatchesPattern(key, pattern) {
  if (typeof key !== 'string' || typeof pattern !== 'string') return false
  const escaped = pattern
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '[\\s\\S]*')
    .replace(/\?/g, '[\\s\\S]')
  return new RegExp(`^${escaped}$`).test(key)
}

function toText(value) {
  if (typeof value === 'string') return value
  if (value === null || value === undefined) return ''
  if (Buffer.isBuffer(value)) return value.toString('utf8')
  return String(value)
}

function writeRecord(writable, record) {
  return new Promise((resolve, reject) => {
    if (writable.destroyed) {
      return reject(new MzbError('备份写入器已关闭'))
    }
    writable.write(record, (error) => (error ? reject(error) : resolve()))
  })
}

function endAsync(writable) {
  return new Promise((resolve, reject) => {
    writable.end((error) => (error ? reject(error) : resolve()))
  })
}

async function scanAllKeys(pattern) {
  return new Promise((resolve, reject) => {
    const keys = new Set()
    const stream = Redis.scanStream({ match: pattern, count: 100 })
    stream.on('data', (batch) => {
      for (const key of batch) keys.add(key)
    })
    stream.on('end', () => resolve([...keys]))
    stream.on('error', reject)
  })
}

const VALUE_GETTERS = {
  string: (key) => Redis.get(key),
  hash: (key) => Redis.hgetall(key),
  list: (key) => Redis.lrange(key, 0, -1),
  set: (key) => Redis.smembers(key),
  zset: (key) => Redis.zrange(key, 0, -1, 'WITHSCORES')
}

/**
 * 把匹配 pattern 的键备份为 .mzb 二进制文件
 * @param {string|string[]} pattern Redis key 匹配模式（可传多个），都必须以 "Mozu:" 开头
 * @param {string} outputFile 输出文件路径
 * @returns {Promise<number|null|false>} 成功返回记录数；pattern 非法返回 null；目录创建失败返回 false
 */
async function backupKeys(pattern, outputFile) {
  const patterns = normalizePatterns(pattern)
  if (!patterns) {
    logger.warn(`backupKeys: 非法 pattern "${formatPatterns(pattern)}"，必须以 "${MOZU_PREFIX}" 开头`)
    return null
  }

  try {
    fs.mkdirSync(path.dirname(outputFile), { recursive: true })
  } catch (err) {
    logger.error(`[Mozu-Plugin][备份] 创建备份目录失败：${path.dirname(outputFile)} —— ${err?.message || err}`)
    return false
  }

  const target = new MzbFileWritable(outputFile, { exclusive: true })
  target.on('error', (error) => {
    logger.error(`[Mozu-Plugin][备份] 写入备份文件失败：${error?.message || error}`)
  })
  const seenKeys = new Set()

  try {
    for (const currentPattern of patterns) {
      for await (const keys of Redis.scanStream({ match: currentPattern, count: 100 })) {
        const validKeys = []
        for (const key of keys) {
          if (!isMozuKey(key) || seenKeys.has(key)) continue
          seenKeys.add(key)
          validKeys.push(key)
        }
        if (validKeys.length === 0) continue

        const pipeline = Redis.pipeline()
        validKeys.forEach((key) => {
          pipeline.type(key)
          pipeline.ttl(key)
        })
        const typeTtlResults = await pipeline.exec()

        const records = await Promise.all(
          validKeys.map(async (key, index) => {
            const type = typeTtlResults[index * 2]?.[1]
            const ttl = typeTtlResults[index * 2 + 1]?.[1]
            if (!isSupportedType(type)) return null
            const value = await VALUE_GETTERS[type](key)
            if (value === null || value === undefined) return null
            return { key, type, ttl: ttl > 0 ? ttl : null, value }
          })
        )

        for (const record of records) {
          if (!record || !isMozuKey(record.key)) continue
          await writeRecord(target, record)
        }
      }
    }

    await endAsync(target)

    return target.totalExported
  } catch (error) {
    if (!target.destroyed) target.destroy(error)
    await new Promise((resolve) => {
      if (target.closed) return resolve()
      target.once('close', resolve)
      const timer = setTimeout(resolve, 1000)
      timer.unref?.()
    })
    if (target.created) {
      try {
        fs.rmSync(outputFile, { force: true })
      } catch {}
    }
    throw target.errored || error
  }
}

/**
 * 还原备份文件
 * @param {string} backupFile 备份文件路径
 * @param {{purge?: boolean, pattern?: string|string[], safetyBackupFile?: string}} [options] 还原选项
 * @returns {Promise<number|null>} 还原的记录数；备份中存在非法 key 时返回 null
 * @throws {Error} 备份为空、损坏、安全快照失败或写入失败时抛出
 */
async function restoreKeys(backupFile, options = {}) {
  const { purge = true, pattern = `${MOZU_PREFIX}*`, safetyBackupFile = '' } = options ?? {}
  const patterns = normalizePatterns(pattern)

  if (!patterns) {
    logger.warn(`restoreKeys: 非法 pattern "${formatPatterns(pattern)}"，必须以 "${MOZU_PREFIX}" 开头`)
    return null
  }

  try {
    const buffer = fs.readFileSync(backupFile)
    const records = decodeMzbBackup(buffer, patterns)
    if (records === null) return null
    if (records.length === 0) throw new Error('备份文件中没有任何记录，已取消还原')

    let snapshotFile = ''
    if (safetyBackupFile) {
      if (typeof safetyBackupFile !== 'string') throw new Error('安全快照文件路径必须是字符串')
      const safetyTarget = safetyBackupFile.trim()
      if (safetyTarget) {
        if (path.resolve(safetyTarget) === path.resolve(backupFile)) {
          throw new Error('安全快照文件不能与待还原的备份文件相同')
        }
        let snapshotResult
        try {
          snapshotResult = await backupKeys(patterns, safetyTarget)
        } catch (error) {
          throw new Error(`还原前安全快照生成失败，已中止还原：${error?.message || error}`, { cause: error })
        }
        if (typeof snapshotResult !== 'number') {
          throw new Error('还原前安全快照生成失败，已中止还原')
        }
        snapshotFile = safetyTarget
      }
    }

    try {
      const restored = await writeRecords(records)
      if (purge) await purgeMissingKeys(new Set(records.map((record) => record.key)), patterns)
      return restored
    } catch (error) {
      if (snapshotFile && error && typeof error === 'object' && !error.safetyBackupFile) {
        error.safetyBackupFile = snapshotFile
      }
      throw error
    }
  } catch (error) {
    logger.error(error)
    throw error
  }
}

/**
 * 解码 .mzb 备份并校验记录数与 key；key 非法返回 null
 * @param {Buffer} buffer 备份文件内容
 * @param {string[]} patterns 允许的 key 模式
 * @returns {object[]|null} 记录数组；存在非法 key 时返回 null
 */
function decodeMzbBackup(buffer, patterns) {
  const { trailer, payload } = openMzbBuffer(buffer)
  const records = Array.from(decodeRecords(payload))

  if (records.length !== trailer.recordCount) {
    throw new MzbError(
      `记录数与文件尾声明不一致（实际 ${records.length}，文件记录 ${trailer.recordCount}），备份文件可能已损坏`
    )
  }

  return validateBackupRecords(records, patterns)
}

/**
 * 校验备份记录并去重
 * @param {object[]} records
 * @param {string[]} patterns
 * @returns {object[]|null}
 */
function validateBackupRecords(records, patterns) {
  const unique = new Map()
  for (const record of records) {
    if (!record || typeof record !== 'object' || Array.isArray(record)) {
      throw new Error('备份文件中存在格式错误的记录')
    }
    if (!isMozuKey(record.key) || !patterns.some((pattern) => keyMatchesPattern(record.key, pattern))) {
      logger.warn(`restoreKeys: 备份文件中存在非法 key "${record?.key}"，必须匹配 "${patterns.join('" 或 "')}"`)
      return null
    }
    if (!isSupportedType(record.type)) {
      throw new Error(`备份文件中存在不支持的记录类型：${record.type}`)
    }
    const { type, value, ttl } = record
    if (type === 'string') {
      if (typeof value !== 'string' && typeof value !== 'number') {
        throw new Error(`备份记录 "${record.key}" 的字符串值格式错误`)
      }
    } else if (type === 'hash') {
      if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw new Error(`备份记录 "${record.key}" 的 hash 值格式错误`)
      }
    } else if (type === 'list' || type === 'set') {
      if (!Array.isArray(value)) throw new Error(`备份记录 "${record.key}" 的 ${type} 值格式错误`)
    } else if (type === 'zset') {
      if (!Array.isArray(value) || value.length % 2 !== 0) {
        throw new Error(`备份记录 "${record.key}" 的 zset 值格式错误`)
      }
      for (let index = 1; index < value.length; index += 2) {
        if (!Number.isFinite(Number(value[index]))) {
          throw new Error(`备份记录 "${record.key}" 的 zset 分值格式错误`)
        }
      }
    }
    if (ttl !== null && ttl !== undefined && !(Number.isInteger(ttl) && ttl > 0)) {
      throw new Error(`备份记录 "${record.key}" 的 TTL 格式错误`)
    }
    if (unique.has(record.key)) {
      logger.warn(`restoreKeys: 备份文件中存在重复 key "${record.key}"，按最后一条记录还原`)
    }
    unique.set(record.key, record)
  }
  return [...unique.values()]
}

async function purgeMissingKeys(backupKeySet, patterns) {
  const existingKeys = new Set()
  for (const pattern of patterns) {
    for (const key of await scanAllKeys(pattern)) {
      if (isMozuKey(key)) existingKeys.add(key)
    }
  }
  const keysToDelete = [...existingKeys].filter((key) => !backupKeySet.has(key))

  let deletedCount = 0
  for (let index = 0; index < keysToDelete.length; index += BATCH_SIZE) {
    const batch = keysToDelete.slice(index, index + BATCH_SIZE)
    if (batch.length > 0) {
      await Redis.unlink(...batch)
      deletedCount += batch.length
    }
  }
  return deletedCount
}

function applyRecord(pipeline, record) {
  const { key, type, ttl, value } = record

  switch (type) {
    case 'string':
      pipeline.set(key, toText(value))
      break
    case 'hash':
      if (value && Object.keys(value).length > 0) pipeline.hset(key, value)
      break
    case 'list':
      if (Array.isArray(value) && value.length > 0) pipeline.rpush(key, ...value.map(toText))
      break
    case 'set':
      if (Array.isArray(value) && value.length > 0) pipeline.sadd(key, ...value.map(toText))
      break
    case 'zset': {
      if (Array.isArray(value) && value.length >= 2) {
        const args = [key]
        for (let index = 0; index + 1 < value.length; index += 2) {
          args.push(toText(value[index + 1]), toText(value[index]))
        }
        pipeline.zadd(...args)
      }
      break
    }
  }

  if (typeof ttl === 'number' && ttl > 0) pipeline.expire(key, ttl)
}

async function writeRecords(records) {
  let restoredCount = 0
  let batch = []

  const flush = async () => {
    if (batch.length === 0) return
    const current = batch
    batch = []

    await Redis.del(...current.map((record) => record.key))

    const pipeline = Redis.pipeline()
    for (const record of current) applyRecord(pipeline, record)
    const results = await pipeline.exec()
    if (Array.isArray(results)) {
      const failed = results.find((item) => Array.isArray(item) && item[0])
      if (failed) throw failed[0]
    }

    restoredCount += current.length
  }

  for (const record of records) {
    batch.push(record)
    if (batch.length >= BATCH_SIZE) await flush()
  }
  await flush()

  return restoredCount
}

export { backupKeys, restoreKeys }

import fs from 'node:fs'
import path from 'node:path'

import Redis from '#Redis'

import {
  MzbError,
  MzbFileWritable,
  decodeRecords,
  isMzbBuffer,
  isSupportedType,
  readHeader,
  readTrailer,
  verifyChecksum
} from './mzb.js'

const MOZU_PREFIX = 'Mozu:'
const BATCH_SIZE = 100

function isMozuKey(key) {
  return typeof key === 'string' && key.startsWith(MOZU_PREFIX)
}

function isMozuPattern(pattern) {
  return typeof pattern === 'string' && pattern.startsWith(MOZU_PREFIX)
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
    const keys = []
    const stream = Redis.scanStream({ match: pattern, count: 100 })
    stream.on('data', (batch) => keys.push(...batch))
    stream.on('end', () => resolve(keys))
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
 * @param {string} pattern Redis key 匹配模式，必须以 "Mozu:" 开头
 * @param {string} outputFile 输出文件路径
 * @returns {Promise<number|null|false>} 成功返回记录数；pattern 非法返回 null；目录创建失败返回 false
 */
async function backupKeys(pattern, outputFile) {
  if (!isMozuPattern(pattern)) {
    logger.warn(`backupKeys: 非法 pattern "${pattern}"，必须以 "${MOZU_PREFIX}" 开头`)
    return null
  }

  try {
    fs.mkdirSync(path.dirname(outputFile), { recursive: true })
  } catch (err) {
    logger.error(`[Mozu-Plugin][备份] 创建备份目录失败：${path.dirname(outputFile)} —— ${err?.message || err}`)
    return false
  }

  const target = new MzbFileWritable(outputFile)
  target.on('error', (error) => {
    logger.error(`[Mozu-Plugin][备份] 写入备份文件失败：${error?.message || error}`)
  })

  try {
    for await (const keys of Redis.scanStream({ match: pattern, count: 100 })) {
      const validKeys = keys.filter(isMozuKey)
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

    await endAsync(target)

    return target.totalExported
  } catch (error) {
    const cleanup = () => {
      try {
        fs.rmSync(outputFile, { force: true })
      } catch {}
    }
    if (target.closed) cleanup()
    else target.once('close', cleanup)
    if (!target.destroyed) target.destroy(error)
    throw error
  }
}

/**
 * 还原备份文件
 * @param {string} backupFile 备份文件路径
 * @param {{purge?: boolean, pattern?: string}} [options] 还原选项
 * @returns {Promise<number|null>} 还原的记录数；key 非法返回 null
 */
async function restoreKeys(backupFile, options = {}) {
  const { purge = true, pattern = `${MOZU_PREFIX}*` } = options

  if (!isMozuPattern(pattern)) {
    logger.warn(`restoreKeys: 非法 pattern "${pattern}"，必须以 "${MOZU_PREFIX}" 开头`)
    return null
  }

  try {
    const buffer = fs.readFileSync(backupFile)
    const restored = isMzbBuffer(buffer)
      ? await restoreMzbBuffer(buffer, { purge, pattern })
      : await restoreJsonBuffer(buffer, { purge, pattern })
    return restored
  } catch (error) {
    logger.error(error)
    throw error
  }
}

async function restoreMzbBuffer(buffer, { purge, pattern }) {
  const header = readHeader(buffer)
  const trailer = readTrailer(buffer)
  verifyChecksum(buffer, header, trailer)

  const backupKeySet = new Set()
  let recordCount = 0
  for (const record of decodeRecords(buffer, header)) {
    if (!isMozuKey(record.key)) {
      logger.warn(`restoreKeys: 备份文件中存在非法 key "${record.key}"，必须以 "${MOZU_PREFIX}" 开头`)
      return null
    }
    backupKeySet.add(record.key)
    recordCount += 1
  }

  if (recordCount !== trailer.recordCount) {
    throw new MzbError(
      `记录数与文件尾声明不一致（实际 ${recordCount}，文件记录 ${trailer.recordCount}），备份文件可能已损坏`
    )
  }

  if (purge) await purgeMissingKeys(backupKeySet, pattern)

  return await writeRecords(decodeRecords(buffer, header))
}

async function restoreJsonBuffer(buffer, { purge, pattern }) {
  let content = buffer.toString('utf8').trim()
  if (!content) throw new Error('备份文件为空')

  if (!content.startsWith('[')) content = '[' + content
  if (!content.endsWith(']')) content = content + ']'
  content = content.replace(/,\s*([}\]])/g, '$1').replace(/,\s*,/g, ',')

  let data
  try {
    data = JSON.parse(content)
  } catch (error) {
    throw new Error(`备份文件不是有效的 JSON：${error?.message || error}`)
  }
  if (!Array.isArray(data)) throw new Error('备份文件不是有效的记录数组')

  const invalidRecord = data.find((record) => !record || !isMozuKey(record.key))
  if (invalidRecord) {
    logger.warn(`restoreKeys: 备份文件中存在非法 key "${invalidRecord?.key}"，必须以 "${MOZU_PREFIX}" 开头`)
    return null
  }

  const backupKeySet = new Set(data.map((record) => record.key))
  if (purge) await purgeMissingKeys(backupKeySet, pattern)

  return await writeRecords(data)
}

async function purgeMissingKeys(backupKeySet, pattern) {
  const existingKeys = await scanAllKeys(pattern)
  const keysToDelete = existingKeys.filter((key) => isMozuKey(key) && !backupKeySet.has(key))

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
    await pipeline.exec()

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

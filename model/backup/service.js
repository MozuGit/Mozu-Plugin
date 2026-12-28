import { unlink } from 'node:fs/promises'
import path from 'node:path'

import { backupKeys, restoreKeys } from './backup.js'
import { listBackupFiles, pruneBackupFiles, resolveBackupFile, resolveUniqueBackupName } from './backupFiles.js'
import { getBackupDir, getBackupTarget } from './targets.js'

/**
 * 解析备份保留数量配置
 * @param {unknown} value 配置值
 * @param {number} [fallback=10] 配置非法时的回退值
 * @returns {number} 保留数量；0 或负数表示不限制
 */
export function getMaxBackupFile(value, fallback = 10) {
  const limit = Number.parseInt(value, 10)
  return Number.isFinite(limit) ? limit : fallback
}

/**
 * 时间戳转 2026-01-01_08-00 格式
 * @param {number|string|Date} [timestamp=Date.now()] 秒级/毫秒级时间戳或 Date 自动兼容
 * @returns {string} 格式化时间
 */
export function formatBackupTime(timestamp = Date.now()) {
  let time = timestamp
  if (typeof time === 'string' && /^\d+$/.test(time.trim())) time = Number(time.trim())
  if (typeof time === 'number') time = String(time).length === 10 ? time * 1000 : time
  const d = time instanceof Date ? time : new Date(time)

  const year = d.getFullYear()
  const month = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  const h = String(d.getHours()).padStart(2, '0')
  const m = String(d.getMinutes()).padStart(2, '0')

  return `${year}-${month}-${day}_${h}-${m}`
}

/**
 * 获取用于展示/还原的备份列表（按修改时间从新到旧）
 * @param {string|object} target 备份类型 key 或目标定义
 * @param {number|string} [maxBackupFile=0] 最多返回数量；0 或负数表示不限制
 * @returns {Promise<{files: string[], visible: string[]}>} files 为全部文件（旧→新），visible 为待展示文件（新→旧）
 */
export async function getBackupFiles(target, maxBackupFile = 0) {
  const files = await listBackupFiles(getBackupDir(target))
  const ordered = files.slice().reverse()
  const limit = Number.parseInt(maxBackupFile, 10)
  const visible = Number.isFinite(limit) && limit > 0 ? ordered.slice(0, limit) : ordered
  return { files, visible }
}

/**
 * 创建备份（自动生成不冲突的文件名），并按上限清理旧备份
 * @param {string|object} target 备份类型 key 或目标定义
 * @param {{name?: string, fallbackName?: string, maxBackupFile?: number|string}} [options] 备份选项
 * @returns {Promise<{fileName: string, filePath: string, count: number, removed: string[]}>}
 * @throws {Error} 无法生成文件名、pattern 非法或写入备份失败时抛出
 */
export async function createBackup(target, options = {}) {
  const resolved = getBackupTarget(target)
  const dir = getBackupDir(resolved)
  const fallbackName = options.fallbackName || `${formatBackupTime(Date.now())}.mzb`
  const fileName = await resolveUniqueBackupName(dir, options.name ?? '', fallbackName)
  if (!fileName) throw new Error('无法生成备份文件名')

  const filePath = path.join(dir, fileName)
  const count = await backupKeys(resolved.patterns, filePath)
  if (typeof count !== 'number') {
    const error = new Error('备份失败，请查看后台日志')
    error.code = 'BACKUP_WRITE_FAILED'
    throw error
  }

  let removed = []
  const keep = Number.parseInt(options.maxBackupFile, 10)
  if (Number.isFinite(keep) && keep > 0) {
    try {
      removed = await pruneBackupFiles(dir, keep)
    } catch (error) {
      logger.warn?.(`${resolved.logPrefix} 清理旧备份失败：${error?.message || error}`)
    }
  }

  return { fileName, filePath, count, removed }
}

/**
 * 从备份文件还原，还原前自动生成安全快照
 * @param {string|object} target 备份类型 key 或目标定义
 * @param {{name?: string, file?: {name: string, path: string}, stamp?: string, safetyPrefix?: string}} [options] 还原选项
 * @returns {Promise<{file: {name: string, path: string}, restored: number, safetyFileName: string, safetyBackupFile: string}>}
 * @throws {Error} 备份不存在、备份为空/损坏、含非法 key、安全快照失败或写入失败时抛出
 */
export async function restoreBackup(target, options = {}) {
  const resolved = getBackupTarget(target)
  const dir = getBackupDir(resolved)
  const file = options.file ?? resolveBackupFile(dir, options.name)
  if (!file) {
    const error = new Error('备份文件不存在')
    error.code = 'BACKUP_NOT_FOUND'
    throw error
  }

  const stamp = options.stamp ?? formatBackupTime(Date.now())
  const prefix = options.safetyPrefix ?? 'pre-restore'
  const safetyFileName = await resolveUniqueBackupName(dir, `${prefix}-${stamp}`, `${prefix}-${stamp}.mzb`)
  if (!safetyFileName) throw new Error('无法生成还原前安全快照文件名，已取消还原')
  const safetyBackupFile = path.join(dir, safetyFileName)

  const restored = await restoreKeys(file.path, {
    purge: true,
    pattern: resolved.patterns,
    safetyBackupFile
  })
  if (typeof restored !== 'number') {
    const error = new Error('备份文件中存在非法 key，已取消还原')
    error.code = 'BACKUP_INVALID_KEY'
    throw error
  }

  return { file, restored, safetyFileName, safetyBackupFile }
}

/**
 * 删除备份文件
 * @param {string|object} target 备份类型 key 或目标定义
 * @param {string|string[]} names 备份文件名或文件名列表
 * @returns {Promise<{targets: {name: string, path: string}[], removed: string[], failed: string[]}>}
 */
export async function removeBackupFiles(target, names) {
  const resolved = getBackupTarget(target)
  const dir = getBackupDir(resolved)
  const list = Array.isArray(names) ? names : [names]
  const targets = list.map((name) => resolveBackupFile(dir, name)).filter((item) => item !== null)
  const results = await Promise.allSettled(targets.map((item) => unlink(item.path)))
  const removed = []
  const failed = []
  results.forEach((result, index) => {
    if (result.status === 'fulfilled') removed.push(targets[index].name)
    else failed.push(targets[index].name)
  })
  return { targets, removed, failed }
}

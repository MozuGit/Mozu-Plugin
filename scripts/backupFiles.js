import fs from 'node:fs'
import { access, readdir, stat, unlink } from 'node:fs/promises'
import path from 'node:path'

import { MZB_EXT } from './mzb.js'

const LEGACY_JSON_EXT = '.json'

const BACKUP_EXTENSIONS = [MZB_EXT, LEGACY_JSON_EXT]
const INVALID_NAME_PATTERN = /[:*?"<>|\\/\u0000-\u001f]/g

/**
 * 去掉路径与非法字符
 * @param {unknown} name 原始名称
 * @returns {string} 安全文件名
 */
function sanitizeBackupName(name) {
  return path
    .basename(String(name ?? '').trim())
    .replace(INVALID_NAME_PATTERN, '-')
    .replace(/^\.+/, '')
    .replace(/[. ]+$/, '')
}

/**
 * 取出不含备份扩展名的主干
 * @param {unknown} name 原始名称
 * @returns {string} 文件名主干
 */
function backupStem(name) {
  const base = sanitizeBackupName(name)
  const extension = path.extname(base).toLowerCase()
  if (BACKUP_EXTENSIONS.includes(extension)) return base.slice(0, -extension.length)
  return base
}

/**
 * 生成新的备份文件名
 * @param {unknown} name 用户输入的名称
 * @param {string} [fallback] 名称为空时的默认文件名
 * @returns {string} 带 .mzb 后缀的文件名
 */
function safeBackupName(name, fallback = '') {
  const stem = backupStem(name)
  if (!stem || stem === '.' || stem === '..') {
    const fallbackStem = backupStem(fallback)
    if (!fallbackStem || fallbackStem === '.' || fallbackStem === '..') return ''
    return fallbackStem + MZB_EXT
  }
  return stem + MZB_EXT
}

/**
 * 判断文件是否已存在
 * @param {string} filePath 文件路径
 * @returns {Promise<boolean>} 是否存在
 */
async function backupFileExists(filePath) {
  try {
    await access(filePath, fs.constants.F_OK)
    return true
  } catch (error) {
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return false
    throw error
  }
}

/**
 * 生成备份目录内不冲突的 .mzb 文件名
 * @param {string} dir 备份目录
 * @param {unknown} name 用户输入的名称
 * @param {string} [fallback] 名称为空/无效时的默认文件名
 * @returns {Promise<string>} 最终文件名；无法生成时返回空字符串
 */
async function resolveUniqueBackupName(dir, name, fallback = '') {
  const baseName = safeBackupName(name, '') || safeBackupName(fallback, '')
  if (!baseName) return ''

  const stem = baseName.endsWith(MZB_EXT) ? baseName.slice(0, -MZB_EXT.length) : baseName
  let candidate = baseName
  let suffix = 2
  while (await backupFileExists(path.join(dir, candidate))) {
    candidate = `${stem}-${suffix}${MZB_EXT}`
    suffix += 1
  }
  return candidate
}

/**
 * 列出备份目录下的备份文件
 * @param {string} dir 备份目录
 * @returns {Promise<string[]>} 文件名列表
 */
async function listBackupFiles(dir) {
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch (error) {
    if (error?.code === 'ENOENT') return []
    throw error
  }
  const files = []
  for (const entry of entries) {
    if (!entry.isFile()) continue
    if (!BACKUP_EXTENSIONS.some((extension) => entry.name.toLowerCase().endsWith(extension))) continue
    let mtime = 0
    try {
      mtime = (await stat(path.join(dir, entry.name))).mtimeMs
    } catch {}
    files.push({ name: entry.name, mtime })
  }
  files.sort((left, right) => left.mtime - right.mtime || left.name.localeCompare(right.name))
  return files.map((file) => file.name)
}

/**
 * 把用户输入解析为实际存在的备份文件
 * @param {string} dir 备份目录
 * @param {unknown} name 用户输入（文件名或主干）
 * @returns {{name: string, path: string}|null} 解析结果
 */
function resolveBackupFile(dir, name) {
  const base = sanitizeBackupName(name)
  if (!base || base === '.' || base === '..') return null

  const extension = path.extname(base).toLowerCase()
  const candidates = BACKUP_EXTENSIONS.includes(extension) ? [base] : BACKUP_EXTENSIONS.map((item) => base + item)

  for (const candidate of candidates) {
    const filePath = path.join(dir, candidate)
    try {
      if (fs.statSync(filePath).isFile()) return { name: candidate, path: filePath }
    } catch {}
  }
  return null
}

/**
 * 保留最近的 keep 个备份文件
 * @param {string} dir 备份目录
 * @param {number|string} keep 保留数量，<=0 表示不限制
 * @returns {Promise<string[]>} 被删除的文件名
 */
async function pruneBackupFiles(dir, keep) {
  const limit = Number.parseInt(keep, 10)
  if (!Number.isFinite(limit) || limit <= 0) return []

  const names = await listBackupFiles(dir)
  if (names.length <= limit) return []

  const entries = await Promise.all(
    names.map(async (name) => {
      try {
        const info = await stat(path.join(dir, name))
        return { name, mtime: info.mtimeMs }
      } catch {
        return { name, mtime: 0 }
      }
    })
  )
  entries.sort((left, right) => left.mtime - right.mtime || left.name.localeCompare(right.name))

  const removed = entries.slice(0, entries.length - limit)
  const results = await Promise.allSettled(removed.map((entry) => unlink(path.join(dir, entry.name))))
  return removed.filter((_, index) => results[index].status === 'fulfilled').map((entry) => entry.name)
}

export {
  BACKUP_EXTENSIONS,
  LEGACY_JSON_EXT,
  MZB_EXT,
  backupStem,
  listBackupFiles,
  pruneBackupFiles,
  resolveBackupFile,
  resolveUniqueBackupName,
  safeBackupName,
  sanitizeBackupName
}

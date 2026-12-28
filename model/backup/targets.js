import path from 'node:path'

import { Version } from '../Config/Version.js'

/**
 * 各模块的备份目标定义
 * patterns 为 Redis key 的 glob 匹配模式，必须全部以 "Mozu:" 开头
 */
export const BACKUP_TARGETS = Object.freeze({
  xiuxian: Object.freeze({
    key: 'xiuxian',
    label: '修仙',
    dirName: 'xiuxian',
    logPrefix: '[魔族陌修仙]',
    patterns: Object.freeze(['Mozu:xiuxian:*'])
  }),
  fayan: Object.freeze({
    key: 'fayan',
    label: '发言榜',
    dirName: 'fayan',
    logPrefix: '[魔族陌发言榜]',
    patterns: Object.freeze(['Mozu:msg:*', 'Mozu:username'])
  })
})

/**
 * 获取备份目标定义
 * @param {string|object} target 备份类型 key 或目标定义
 * @returns {{key: string, label: string, dirName: string, logPrefix: string, patterns: readonly string[]}}
 */
export function getBackupTarget(target) {
  if (typeof target === 'string') {
    const found = Object.hasOwn(BACKUP_TARGETS, target) ? BACKUP_TARGETS[target] : null
    if (!found) throw new Error(`未知的备份类型：${target}`)
    return found
  }
  if (
    target &&
    typeof target === 'object' &&
    typeof target.key === 'string' &&
    typeof target.dirName === 'string' &&
    Array.isArray(target.patterns)
  ) {
    return target
  }
  throw new Error('无效的备份类型')
}

/**
 * 获取备份目录（backup/<dirName>）
 * @param {string|object} target 备份类型 key 或目标定义
 * @returns {string} 绝对路径
 */
export function getBackupDir(target) {
  const resolved = getBackupTarget(target)
  return path.join(Version.Plugin_Path, 'backup', resolved.dirName)
}

/**
 * 获取备份文件的展示路径（不含插件根目录）
 * @param {string|object} target 备份类型 key 或目标定义
 * @param {string} fileName 备份文件名
 * @returns {string} 展示路径，例如 Mozu-Plugin/backup/fayan/2026-01-01_00-00.mzb
 */
export function backupRelativePath(target, fileName) {
  const resolved = getBackupTarget(target)
  return path.join(Version.Plugin_Name, 'backup', resolved.dirName, fileName)
}

import path from 'node:path'

import { getBearerToken, isTokenValid } from '../../lib/panelAuth.js'
import {
  createBackup,
  formatBackupTime,
  getBackupDir,
  listBackupFiles,
  removeBackupFiles,
  resolveBackupFile,
  restoreBackup
} from '../../model/backup/index.js'

/**
 * 校验面板登录令牌
 * @param {import('express').Request} req
 * @returns {Promise<{valid: boolean, token?: string, error?: string}>}
 */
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
 * 获取备份列表
 * @param {string} target 备份目标 key
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 */
const getBackupList = async (target, req, res) => {
  try {
    const backups = await listBackupFiles(getBackupDir(target))
    res.json({
      success: true,
      data: {
        backups
      }
    })
  } catch (error) {
    res.json({ success: false, message: error.message })
  }
}

/**
 * 从备份文件还原
 * @param {string} target 备份目标 key
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 */
const restoreBackupAction = async (target, req, res) => {
  try {
    const { filename } = req.query
    const backup = resolveBackupFile(getBackupDir(target), filename)
    if (!backup) {
      return res.json({ success: false, message: '备份文件不存在' })
    }

    try {
      const { restored, safetyFileName } = await restoreBackup(target, { file: backup })
      return res.json({
        success: true,
        message: `还原成功，还原前快照：${safetyFileName}`,
        data: { filename: backup.name, restored, safetyBackup: safetyFileName }
      })
    } catch (error) {
      const safetyBackup = error?.safetyBackupFile ? path.basename(error.safetyBackupFile) : ''
      return res.json({
        success: false,
        message: safetyBackup
          ? `${error?.message || '还原失败'}（已保留还原前快照 ${safetyBackup}）`
          : error?.message || '还原失败',
        ...(safetyBackup ? { data: { safetyBackup } } : {})
      })
    }
  } catch (error) {
    res.json({ success: false, message: error.message })
  }
}

/**
 * 创建备份
 * @param {string} target 备份目标 key
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 */
const createBackupAction = async (target, req, res) => {
  try {
    const { filename } = req.query
    const { fileName, count } = await createBackup(target, {
      name: filename,
      fallbackName: formatBackupTime(Date.now()) + '.mzb'
    })
    res.json({ success: true, data: { filename: fileName, count } })
  } catch (error) {
    res.json({ success: false, message: error.message })
  }
}

/**
 * 删除备份文件
 * @param {string} target 备份目标 key
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 */
const deleteBackupAction = async (target, req, res) => {
  try {
    const { files } = req.body
    if (!Array.isArray(files) || files.length === 0) {
      return res.json({ success: false, message: '请指定要删除的备份文件' })
    }
    const { targets, removed, failed } = await removeBackupFiles(target, files)
    if (targets.length === 0) {
      return res.json({ success: false, message: '备份文件不存在' })
    }
    if (failed.length > 0) {
      return res.json({
        success: false,
        message: `部分备份删除失败：${failed.join('、')}`,
        data: { removed, failed }
      })
    }
    res.json({ success: true, data: { removed } })
  } catch (error) {
    res.json({ success: false, message: error.message })
  }
}

/**
 * 创建某个备份目标的 HTTP 处理器
 * @param {string} targetKey 备份目标 key（见 model/backup/targets.js 的 BACKUP_TARGETS）
 * @returns {(req: import('express').Request, res: import('express').Response) => Promise<unknown>} express 处理器
 */
export function createBackupHandler(targetKey) {
  return async (req, res) => {
    const auth = await validateToken(req)
    if (!auth.valid) {
      return res.status(401).json({
        success: false,
        message: auth.error
      })
    }
    const { action } = req.query
    try {
      if (action === 'getlist') {
        return await getBackupList(targetKey, req, res)
      }

      if (action === 'restore') {
        return await restoreBackupAction(targetKey, req, res)
      }

      if (action === 'backup') {
        return await createBackupAction(targetKey, req, res)
      }

      if (action === 'delete') {
        return await deleteBackupAction(targetKey, req, res)
      }

      return res.json({ success: false, message: '未知的备份操作' })
    } catch (error) {
      res.json({
        success: false,
        message: error.message
      })
    }
  }
}

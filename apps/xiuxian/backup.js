import path from 'path'

import Config from '#Config'
import { mqqapi } from '../../lib/protocol.js'
import { stripSelfPrefix } from '../../model/QQBot/interface.js'
import { backupKeys, restoreKeys } from '../../scripts/backup.js'
import {
  listBackupFiles,
  pruneBackupFiles,
  resolveBackupFile,
  resolveUniqueBackupName
} from '../../scripts/backupFiles.js'
import { Version } from '../../model/Config/Version.js'
import { Button } from '../../model/xiuxian/index.js'

const BACKUP_PATTERN = 'Mozu:xiuxian:*'
const COMMAND_REG = /#?(?:魔族陌)?修仙备份(还原)?(.*)$/

export class MozuXiuxianBackup extends plugin {
  constructor() {
    super({
      name: '魔族陌:修仙备份',
      event: 'message',
      priority: Config.xiuxian.setting.priority,
      rule: [
        {
          reg: '#?(?:魔族陌)?修仙备份(?:还原)?(.*)$',
          fnc: 'xiuxianBackup'
        }
      ],
      task: [
        {
          cron: Config.xiuxian.setting.cronBackup || '0 0 * * * *',
          name: '修仙定时备份',
          fnc: () => this.cronBackup()
        }
      ]
    })
  }

  async xiuxianBackup(e) {
    if (!['QQBot'].includes(e?.bot?.adapter?.name) || !Config.xiuxian.setting.enable || !this.e.isMaster) return false
    if (Config.xiuxian.setting.group === 1) {
      if (Config.xiuxian.setting.blackGroup.includes(this.e.group_id)) return false
    } else if (Config.xiuxian.setting.group === 2) {
      if (!Config.xiuxian.setting.whiteGroup.includes(this.e.group_id)) return false
    }
    const backupDir = path.join(Version.Plugin_Path, 'backup', 'xiuxian')
    const match = this.e.msg.match(COMMAND_REG)
    const isRestore = match?.[1] === '还原'
    const raw = match?.[2]?.trim()

    if (isRestore) {
      const target = raw ? resolveBackupFile(backupDir, raw) : null
      if (target) {
        await this.handleRestore(backupDir, target)
        return true
      }

      try {
        const files = await listBackupFiles(backupDir)
        const maxBackupFile = getMaxBackupFile()
        const visibleFiles = maxBackupFile > 0 ? files.slice(-maxBackupFile).reverse() : files.slice().reverse()
        const backupItems = await Promise.all(
          visibleFiles.map(async (item) => {
            return item + '\n' + (await mqqapi.command('[点击还原]', '修仙备份还原' + item, true))
          })
        )
        this.sendBackupReply([
          ...(raw ? ['**文件不存在**', '>请确认文件是否存在', '***'] : []),
          '**还原备份文件**',
          visibleFiles.length > 0 ? '>**' + backupItems.join('**\n>**') + '**' : '>暂无备份文件'
        ])
      } catch (error) {
        logger.error(error)
        this.sendBackupReply(['**修仙备份还原失败**', '>获取备份列表失败：' + (error?.message || '未知错误')])
      }
      return true
    }

    await this.handleBackup(backupDir, raw)
    return true
  }

  async handleBackup(backupDir, raw) {
    try {
      const fallbackName = formatTime(Date.now()) + '.mzb'
      const fileName = await resolveUniqueBackupName(backupDir, raw, fallbackName)
      if (!fileName) throw new Error('无法生成备份文件名')

      const filePath = path.join(backupDir, fileName)
      const result = await backupKeys(BACKUP_PATTERN, filePath)
      if (typeof result !== 'number') {
        this.sendBackupReply(['**修仙备份失败**', '>备份失败，请查看后台日志'])
        return
      }

      this.sendBackupReply(['**修仙备份成功**', '>备份' + result + '个键到：', backupRelativePath(fileName)])

      const maxBackupFile = getMaxBackupFile()
      if (maxBackupFile > 0) {
        try {
          await pruneBackupFiles(backupDir, maxBackupFile)
        } catch (error) {
          logger.warn?.(`[魔族陌修仙] 清理旧备份失败：${error?.message || error}`)
        }
      }
    } catch (error) {
      logger.error(error)
      this.sendBackupReply(['**修仙备份失败**', '>备份失败：' + (error?.message || '未知错误'), '>请查看后台日志'])
    }
  }

  async handleRestore(backupDir, target) {
    const stamp = formatTime(Date.now())
    const relativeTarget = backupRelativePath(target.name)
    let safetyFileName = ''

    try {
      safetyFileName = await resolveUniqueBackupName(backupDir, `pre-restore-${stamp}`, `pre-restore-${stamp}.mzb`)
      if (!safetyFileName) throw new Error('无法生成还原前的安全快照文件名')
      const safetyPath = path.join(backupDir, safetyFileName)

      const result = await restoreKeys(target.path, {
        purge: true,
        pattern: BACKUP_PATTERN,
        safetyBackupFile: safetyPath
      })

      if (typeof result !== 'number') {
        this.sendBackupReply(['**修仙备份还原失败**', '>还原失败，请查看后台日志', '来自文件' + relativeTarget])
        return
      }

      this.sendBackupReply([
        '**修仙备份还原成功**',
        '>还原' + result + '个键',
        '来自文件' + relativeTarget,
        '还原前安全快照：' + backupRelativePath(safetyFileName)
      ])
    } catch (error) {
      logger.error(error)
      const snapshotName = error?.safetyBackupFile ? path.basename(error.safetyBackupFile) : ''
      this.sendBackupReply([
        '**修仙备份还原失败**',
        '>还原失败：' + (error?.message || '未知错误'),
        '来自文件' + relativeTarget,
        ...(snapshotName ? ['还原前安全快照：' + backupRelativePath(snapshotName)] : [])
      ])
    }
  }

  async cronBackup() {
    const backupDir = path.join(Version.Plugin_Path, 'backup', 'xiuxian')
    try {
      const fallbackName = formatTime(Date.now()) + '.mzb'
      const fileName = await resolveUniqueBackupName(backupDir, '', fallbackName)
      if (!fileName) throw new Error('无法生成定时备份文件名')

      const filePath = path.join(backupDir, fileName)
      const result = await backupKeys(BACKUP_PATTERN, filePath)
      if (typeof result !== 'number') {
        logger.error('[魔族陌修仙] 定时备份失败，请检查上方目录错误日志')
        return false
      }

      const maxBackupFile = getMaxBackupFile()
      if (maxBackupFile > 0) {
        try {
          await pruneBackupFiles(backupDir, maxBackupFile)
        } catch (error) {
          logger.warn?.(`[魔族陌修仙] 清理旧备份失败：${error?.message || error}`)
        }
      }

      logger.info('[魔族陌修仙] 定时备份成功')
      logger.info('[魔族陌修仙] 备份' + result + '个键到' + backupRelativePath(fileName))
    } catch (error) {
      logger.error(`[魔族陌修仙] 定时备份失败：${error?.message || error}`)
    }
    return false
  }

  sendBackupReply(lines) {
    const selfId = String(this.e?.self_id ?? this.e?.bot?.uin ?? '')
    const sep = typeof this.e?.bot?.adapter?.sep === 'string' ? this.e.bot.adapter.sep : ''
    const userId = stripSelfPrefix(this.e?.user_id, selfId, sep)
    const mention = userId ? '<@' + userId + '>' : ''
    const message = [...(mention ? [mention] : []), '***', ...lines, '***'].join('\n')
    this.e.reply([message, Button.backup])
  }
}

/**
 * 备份文件的展示路径
 * @param {string} fileName 备份文件名
 * @returns {string} 展示路径
 */
function backupRelativePath(fileName) {
  return path.join(Version.Plugin_Name, 'backup', 'xiuxian', fileName)
}

/**
 * 读取备份保留数量配置
 * @returns {number} 保留数量；0 或负数表示不限制，配置非法时回退为 10
 */
function getMaxBackupFile() {
  const limit = Number.parseInt(Config.xiuxian.setting.maxBackupFile, 10)
  return Number.isFinite(limit) ? limit : 10
}

/**
 * 时间戳转 2026-01-01_08-00 格式
 * @param {number} timestamp 秒级/毫秒级时间戳自动兼容
 * @returns {string} 格式化时间
 */
function formatTime(timestamp) {
  const time = timestamp.toString().length === 10 ? timestamp * 1000 : timestamp
  const d = new Date(time)

  const year = d.getFullYear()
  const month = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  const h = String(d.getHours()).padStart(2, '0')
  const m = String(d.getMinutes()).padStart(2, '0')

  return `${year}-${month}-${day}_${h}-${m}`
}

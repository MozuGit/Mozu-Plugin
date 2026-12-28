import path from 'node:path'

import Config from '#Config'
import { mqqapi } from '../../lib/protocol.js'
import { stripSelfPrefix } from '../../model/QQBot/interface.js'
import {
  backupRelativePath,
  createBackup,
  formatBackupTime,
  getBackupFiles,
  getBackupDir,
  getMaxBackupFile,
  resolveBackupFile,
  restoreBackup
} from '../../model/backup/index.js'
import { Button } from '../../model/xiuxian/index.js'

const BACKUP_TARGET = 'xiuxian'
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
    const match = this.e.msg.match(COMMAND_REG)
    const isRestore = match?.[1] === '还原'
    const raw = match?.[2]?.trim()

    if (isRestore) {
      const backupDir = getBackupDir(BACKUP_TARGET)
      const target = raw ? resolveBackupFile(backupDir, raw) : null
      if (target) {
        await this.handleRestore(target)
        return true
      }

      try {
        const maxBackupFile = getMaxBackupFile(Config.xiuxian.setting.maxBackupFile)
        const { visible: visibleFiles } = await getBackupFiles(BACKUP_TARGET, maxBackupFile)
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

    await this.handleBackup(raw)
    return true
  }

  async handleBackup(raw) {
    try {
      const maxBackupFile = getMaxBackupFile(Config.xiuxian.setting.maxBackupFile)
      const result = await createBackup(BACKUP_TARGET, {
        name: raw,
        fallbackName: formatBackupTime(Date.now()) + '.mzb',
        maxBackupFile
      })

      this.sendBackupReply([
        '**修仙备份成功**',
        '>备份' + result.count + '个键到：',
        backupRelativePath(BACKUP_TARGET, result.fileName)
      ])
    } catch (error) {
      logger.error(error)
      if (error?.code === 'BACKUP_WRITE_FAILED') {
        this.sendBackupReply(['**修仙备份失败**', '>备份失败，请查看后台日志'])
        return
      }
      this.sendBackupReply(['**修仙备份失败**', '>备份失败：' + (error?.message || '未知错误'), '>请查看后台日志'])
    }
  }

  async handleRestore(target) {
    const relativeTarget = backupRelativePath(BACKUP_TARGET, target.name)

    try {
      const result = await restoreBackup(BACKUP_TARGET, { file: target })
      const safetyFileName = result.safetyFileName

      this.sendBackupReply([
        '**修仙备份还原成功**',
        '>还原' + result.restored + '个键',
        '来自文件' + relativeTarget,
        '还原前安全快照：' + backupRelativePath(BACKUP_TARGET, safetyFileName)
      ])
    } catch (error) {
      logger.error(error)
      const snapshotName = error?.safetyBackupFile ? path.basename(error.safetyBackupFile) : ''
      this.sendBackupReply([
        '**修仙备份还原失败**',
        '>还原失败：' + (error?.message || '未知错误'),
        '来自文件' + relativeTarget,
        ...(snapshotName ? ['还原前安全快照：' + backupRelativePath(BACKUP_TARGET, snapshotName)] : [])
      ])
    }
  }

  async cronBackup() {
    try {
      const maxBackupFile = getMaxBackupFile(Config.xiuxian.setting.maxBackupFile)
      const result = await createBackup(BACKUP_TARGET, {
        fallbackName: formatBackupTime(Date.now()) + '.mzb',
        maxBackupFile
      })

      logger.info('[魔族陌修仙] 定时备份成功')
      logger.info('[魔族陌修仙] 备份' + result.count + '个键到' + backupRelativePath(BACKUP_TARGET, result.fileName))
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

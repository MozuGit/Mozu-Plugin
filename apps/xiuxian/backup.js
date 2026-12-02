import path from 'path'

import Config from '#Config'
import { mqqapi } from '../../lib/protocol.js'
import { backupKeys, restoreKeys } from '../../scripts/backup.js'
import { listBackupFiles, pruneBackupFiles, resolveBackupFile, safeBackupName } from '../../scripts/backupFiles.js'
import { Version } from '../../model/Config/Version.js'
import { Button } from '../../model/xiuxian/index.js'

const BACKUP_PATTERN = 'Mozu:xiuxian:*'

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
    const match = this.e.msg.match(/#?(?:魔族陌)?修仙备份(?:还原)?(.*)$/)
    const raw = match?.[1]?.trim()

    if (this.e.msg.includes('还原')) {
      const target = raw ? resolveBackupFile(backupDir, raw) : null
      if (target) {
        const result = await restoreKeys(target.path, {
          purge: true,
          pattern: BACKUP_PATTERN
        })
        const message = [
          '<@' + this.e.user_id.replace(`${this.e.self_id}:`, '') + '>',
          '***',
          '**修仙备份还原成功**',
          '>还原' + (typeof result === 'number' ? result + '个键' : '失败，请查看后台日志'),
          '来自文件' + path.join(Version.Plugin_Name, 'backup', 'xiuxian', target.name),
          '***'
        ].join('\n')
        this.e.reply([message, Button.backup])
        return true
      }

      const files = await listBackupFiles(backupDir)
      const maxBackupFile = parseInt(Config.xiuxian.setting.maxBackupFile, 10) || 10
      const visibleFiles = maxBackupFile > 0 ? files.slice(-maxBackupFile).reverse() : files.slice().reverse()
      const backupItems = await Promise.all(
        visibleFiles.map(async (item) => {
          return item + '\n' + (await mqqapi.command('[点击还原]', '修仙备份还原' + item, true))
        })
      )
      const message = [
        '<@' + this.e.user_id.replace(`${this.e.self_id}:`, '') + '>',
        '***',
        ...(raw ? ['**文件不存在**', '>请确认文件是否存在', '***'] : []),
        '**还原备份文件**',
        visibleFiles.length > 0 ? '>**' + backupItems.join('**\n>**') + '**' : '>暂无备份文件',
        '***'
      ].join('\n')
      this.e.reply([message, Button.backup])
      return true
    }

    const fileName = safeBackupName(raw, formatTime(Date.now()) + '.mzb')
    const filePath = path.join(backupDir, fileName)
    const result = await backupKeys(BACKUP_PATTERN, filePath)
    const message = [
      '<@' + this.e.user_id.replace(`${this.e.self_id}:`, '') + '>',
      '***',
      '**修仙备份成功**',
      '>备份' + (typeof result === 'number' ? result + '个键到：' : '失败，请查看后台日志：'),
      path.join(Version.Plugin_Name, 'backup', 'xiuxian', fileName),
      '***'
    ].join('\n')
    this.e.reply([message, Button.backup])

    if (Config.xiuxian.setting.maxBackupFile > 0) {
      await pruneBackupFiles(backupDir, Config.xiuxian.setting.maxBackupFile)
    }
    return true
  }

  async cronBackup() {
    const backupDir = path.join(Version.Plugin_Path, 'backup', 'xiuxian')
    const fileName = formatTime(Date.now()) + '.mzb'
    const filePath = path.join(backupDir, fileName)
    const result = await backupKeys(BACKUP_PATTERN, filePath)

    if (Config.xiuxian.setting.maxBackupFile > 0) {
      await pruneBackupFiles(backupDir, Config.xiuxian.setting.maxBackupFile)
    }

    logger.info('[魔族陌修仙] 定时备份成功')
    logger.info(
      '[魔族陌修仙] 备份' +
        (typeof result === 'number' ? result + '个键到' : '失败，请检查上方目录错误日志') +
        (typeof result === 'number' ? path.join(Version.Plugin_Name, 'backup', 'xiuxian', fileName) : '')
    )
    return false
  }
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

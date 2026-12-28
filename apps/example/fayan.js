import path from 'node:path'

import Redis from '#Redis'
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

const BACKUP_TARGET = 'fayan'
const COMMAND_REG = /^#?(?:魔族陌)?发言(?:榜)?备份(还原)?(.*)$/

/**
 * 去掉展示/发送用 ID 的机器人自身前缀
 * @param {object} e 事件对象
 * @param {unknown} value 需要展示的 ID
 * @returns {string}
 */
function displayId(e, value) {
  if (Array.isArray(value)) value = value[0]
  const selfId = String(e?.self_id ?? e?.bot?.uin ?? '')
  const sep = typeof e?.bot?.adapter?.sep === 'string' ? e.bot.adapter.sep : ''
  return stripSelfPrefix(value, selfId, sep)
}

export class MozuFayan extends plugin {
  constructor() {
    super({
      name: '魔族陌:发言统计',
      dsc: '记录群友发言次数将其排序',
      event: 'message',
      priority: 1145,
      rule: [
        {
          reg: '^#?发言榜(?!备份)(日榜|月榜|周榜)?\s*(\d*)',
          fnc: 'fayan'
        },
        {
          reg: '^#?(清空|清除)(本群|群聊)发言(记录|榜)?$',
          fnc: 'clearAll'
        },
        {
          reg: '^#?清除发言(记录|榜)?',
          fnc: 'clearAt'
        },
        {
          reg: '^#?(?:魔族陌)?发言(?:榜)?备份(?:还原)?(.*)$',
          fnc: 'fayanBackup'
        }
      ],
      task: [
        {
          cron: Config.example.fayan.cronBackup || '0 0 * * * *',
          name: '发言榜定时备份',
          fnc: () => this.cronBackup()
        }
      ]
    })
  }

  async fayan(e) {
    if (!Config.example.fayan.enable || !this.e.group) return false
    const match = this.e.msg.match(/^#?发言榜(?!备份)(日榜|月榜|周榜)?\s*(\d*)/)
    const type = match?.[1] || '日榜'
    const num = match?.[2] || 0
    let date
    switch (type) {
      case '日榜':
        date = await gettoday(num)
        break
      case '月榜':
        date = await getmonth(num)
        break
      case '周榜':
        date = await getweek(num)
        break
    }
    const key = getGroupKey(date, this.e.self_id, this.e.group_id)
    let list = await Redis.zrevrange(key, 0, Config.example.fayan.count - 1, 'WITHSCORES')
    const userIds = list.filter((_, i) => i % 2 === 0)
    if (userIds.length === 0) {
      let message
      let msg = []
      if (['QQBot'].includes(e?.bot?.adapter?.name) && Config.example.fayan.sendMarkdown) {
        msg.push(
          [
            '<@' + displayId(this.e, this.e.user_id) + '>',
            '***',
            '**本群发言榜' + type + '**',
            '>数据仅供参考  请以实际发言为准',
            '日期：' + date,
            '***',
            '>暂无数据',
            '***'
          ].join('\n')
        )
        const Button = segment.button([
          { text: '日榜', input: '发言榜日榜' },
          { text: '月榜', input: '发言榜月榜' },
          { text: '周榜', input: '发言榜周榜' }
        ])
        message = [segment.markdown(msg.join('\n')), Button]
      } else {
        msg.push(
          [
            '本群发言榜' + type,
            '--------',
            '数据仅供参考  请以实际发言为准',
            '日期：' + date,
            '--------',
            '暂无数据'
          ].join('\n')
        )
        message = msg.join('\n')
      }
      return await this.e.reply(message)
    }
    let [score, rank] = await Promise.all([Redis.zscore(key, this.e.user_id), Redis.zrevrank(key, this.e.user_id)])
    const names = await Redis.hmget(`Mozu:username`, ...userIds)
    let message
    let msg = []
    if (['QQBot'].includes(e?.bot?.adapter?.name) && Config.example.fayan.sendMarkdown) {
      msg.push(
        [
          '<@' + displayId(this.e, this.e.user_id) + '>',
          '***',
          '**本群发言榜' + type + '**',
          '>数据仅供参考  请以实际发言为准',
          '日期：' + date,
          '***'
        ].join('\n')
      )
      for (let i = 0; i < list.length; i += 2) {
        msg.push(
          [
            '**No.' +
              (i / 2 + 1) +
              '  ' +
              (await mqqapi.command(names[i / 2], userIds[i / 2].replace(this.e.self_id + ':', ''))) +
              '**',
            '>发言次数：' + list[i + 1] + '次'
          ].join('\n')
        )
      }
      msg.push('***')
      if (rank) {
        msg.push(['**你的发言**', '>排名：第' + (rank + 1) + '名', '发言次数：' + score + '次', '***'].join('\n'))
      }
      const Button = segment.button([
        { text: '日榜', input: '发言榜日榜' },
        { text: '月榜', input: '发言榜月榜' },
        { text: '周榜', input: '发言榜周榜' }
      ])
      message = [segment.markdown(msg.join('\n')), Button]
    } else {
      msg.push(
        ['本群发言榜' + type, '--------', '数据仅供参考  请以实际发言为准', '日期：' + date, '--------'].join('\n')
      )
      for (let i = 0; i < list.length; i += 2) {
        msg.push(['第' + (i / 2 + 1) + '名：' + names[i / 2] + '•' + list[i + 1] + '次'].join('\n'))
      }
      msg.push('--------')
      if (rank) {
        msg.push(['你的排名：第' + (rank + 1) + '名 • ' + score + ' 次', '--------'].join('\n'))
      }
      message = msg.join('\n')
    }
    await this.e.reply(message)
  }

  async clearAll(e) {
    if (!Config.example.fayan.enable || !this.e.group || !this.e.isMaster) return false
    let date = await gettoday()
    let month = await getmonth()
    let week = await getweek()
    const pipeline = Redis.pipeline()
    pipeline.del(getGroupKey(date, this.e.self_id, this.e.group_id))
    pipeline.del(getGroupKey(month, this.e.self_id, this.e.group_id))
    pipeline.del(getGroupKey(week, this.e.self_id, this.e.group_id))
    await pipeline.exec()
    if (['QQBot'].includes(e?.bot?.adapter?.name) && Config.example.fayan.sendMarkdown) {
      const message = segment.markdown(
        ['<@' + displayId(this.e, this.e.user_id) + '>', '***', '**已清除本群所有发言**', '***'].join('\n')
      )
      const Button = segment.button(
        [{ text: '清除本群发言', input: '清除本群发言' }],
        [
          { text: '日榜', input: '发言榜日榜' },
          { text: '月榜', input: '发言榜月榜' },
          { text: '周榜', input: '发言榜周榜' }
        ]
      )
      await this.e.reply([message, Button])
    } else {
      await this.e.reply('已清除本群所有发言')
    }
  }

  async clearAt(e) {
    if (!Config.example.fayan.enable || !this.e.group || !this.e.isMaster) return false
    let date = await gettoday()
    let month = await getmonth()
    let week = await getweek()
    const pipeline = Redis.pipeline()
    const AtQQ = this.e?.at
    if (!AtQQ) {
      if (['QQBot'].includes(e?.bot?.adapter?.name) && Config.example.fayan.sendMarkdown) {
        const message = segment.markdown(
          [
            '<@' + displayId(this.e, this.e.user_id) + '>',
            '***',
            '**未获取到艾特数据**',
            '>正确格式：清除发言 @123',
            '***'
          ].join('\n')
        )
        const Button = segment.button(
          [{ text: '清除发言', input: '清除发言' }],
          [
            { text: '日榜', input: '发言榜日榜' },
            { text: '月榜', input: '发言榜月榜' },
            { text: '周榜', input: '发言榜周榜' }
          ]
        )
        await this.e.reply([message, Button])
      } else {
        await this.e.reply('未获取到艾特数据', true)
      }
      return true
    }
    pipeline.zrem(getGroupKey(date, this.e.self_id, this.e.group_id), AtQQ)
    pipeline.zrem(getGroupKey(month, this.e.self_id, this.e.group_id), AtQQ)
    pipeline.zrem(getGroupKey(week, this.e.self_id, this.e.group_id), AtQQ)
    await pipeline.exec()
    if (['QQBot'].includes(e?.bot?.adapter?.name) && Config.example.fayan.sendMarkdown) {
      const message = segment.markdown(
        [
          '<@' + displayId(this.e, this.e.user_id) + '>',
          '***',
          '**清除发言成功**',
          '>已清除 <@' + displayId(this.e, AtQQ) + '> 的发言记录',
          '***'
        ].join('\n')
      )
      const Button = segment.button(
        [{ text: '清除发言', input: '清除发言' }],
        [
          { text: '日榜', input: '发言榜日榜' },
          { text: '月榜', input: '发言榜月榜' },
          { text: '周榜', input: '发言榜周榜' }
        ]
      )
      await this.e.reply([message, Button])
    } else {
      await this.e.reply('已清除 ' + segment.at(displayId(this.e, AtQQ)) + ' 的发言记录')
    }
  }

  async fayanBackup(e) {
    if (!Config.example.fayan.enable || !this.e.isMaster) return false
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
        const maxBackupFile = getMaxBackupFile(Config.example.fayan.maxBackupFile)
        const { visible: visibleFiles } = await getBackupFiles(BACKUP_TARGET, maxBackupFile)
        const isQQBot = ['QQBot'].includes(this.e?.bot?.adapter?.name)
        const backupItems = await Promise.all(
          visibleFiles.map(async (item) => {
            if (!isQQBot) return item
            return item + '\n' + (await mqqapi.command('[点击还原]', '发言备份还原' + item, true))
          })
        )
        await this.sendBackupReply([
          ...(raw ? ['**文件不存在**', '>请确认文件是否存在', '***'] : []),
          '**还原备份文件**',
          visibleFiles.length > 0 ? '>**' + backupItems.join('**\n>**') + '**' : '>暂无备份文件'
        ])
      } catch (error) {
        logger.error(error)
        await this.sendBackupReply(['**发言榜备份还原失败**', '>获取备份列表失败：' + (error?.message || '未知错误')])
      }
      return true
    }

    await this.handleBackup(raw)
    return true
  }

  async handleBackup(raw) {
    try {
      const maxBackupFile = getMaxBackupFile(Config.example.fayan.maxBackupFile)
      const result = await createBackup(BACKUP_TARGET, {
        name: raw,
        fallbackName: formatBackupTime(Date.now()) + '.mzb',
        maxBackupFile
      })

      await this.sendBackupReply([
        '**发言榜备份成功**',
        '>备份' + result.count + '个键到：',
        backupRelativePath(BACKUP_TARGET, result.fileName)
      ])
    } catch (error) {
      logger.error(error)
      if (error?.code === 'BACKUP_WRITE_FAILED') {
        await this.sendBackupReply(['**发言榜备份失败**', '>备份失败，请查看后台日志'])
        return
      }
      await this.sendBackupReply([
        '**发言榜备份失败**',
        '>备份失败：' + (error?.message || '未知错误'),
        '>请查看后台日志'
      ])
    }
  }

  async handleRestore(target) {
    const relativeTarget = backupRelativePath(BACKUP_TARGET, target.name)

    try {
      const result = await restoreBackup(BACKUP_TARGET, { file: target })
      await this.sendBackupReply([
        '**发言榜备份还原成功**',
        '>还原' + result.restored + '个键',
        '来自文件' + relativeTarget,
        '还原前安全快照：' + backupRelativePath(BACKUP_TARGET, result.safetyFileName)
      ])
    } catch (error) {
      logger.error(error)
      const snapshotName = error?.safetyBackupFile ? path.basename(error.safetyBackupFile) : ''
      await this.sendBackupReply([
        '**发言榜备份还原失败**',
        '>还原失败：' + (error?.message || '未知错误'),
        '来自文件' + relativeTarget,
        ...(snapshotName ? ['还原前安全快照：' + backupRelativePath(BACKUP_TARGET, snapshotName)] : [])
      ])
    }
  }

  async cronBackup() {
    if (!Config.example.fayan.enable) return false
    try {
      const maxBackupFile = getMaxBackupFile(Config.example.fayan.maxBackupFile)
      const result = await createBackup(BACKUP_TARGET, {
        fallbackName: formatBackupTime(Date.now()) + '.mzb',
        maxBackupFile
      })

      logger.info('[魔族陌发言榜] 定时备份成功')
      logger.info('[魔族陌发言榜] 备份' + result.count + '个键到' + backupRelativePath(BACKUP_TARGET, result.fileName))
    } catch (error) {
      logger.error(`[魔族陌发言榜] 定时备份失败：${error?.message || error}`)
    }
    return false
  }

  async sendBackupReply(lines) {
    const markdown = ['QQBot'].includes(this.e?.bot?.adapter?.name) && Config.example.fayan.sendMarkdown
    if (!markdown) {
      const text = lines
        .filter((line) => line !== '***')
        .map((line) =>
          line
            .replace(/\*\*/g, '')
            .split('\n')
            .map((part) => part.replace(/^>\s?/, ''))
            .join('\n')
        )
        .join('\n')
      return await this.e.reply(text)
    }

    const selfId = String(this.e?.self_id ?? this.e?.bot?.uin ?? '')
    const sep = typeof this.e?.bot?.adapter?.sep === 'string' ? this.e.bot.adapter.sep : ''
    const userId = stripSelfPrefix(this.e?.user_id, selfId, sep)
    const mention = userId ? '<@' + userId + '>' : ''
    const message = [...(mention ? [mention] : []), '***', ...lines, '***'].join('\n')
    const Button = segment.button([
      { text: '发言备份', input: '发言备份' },
      { text: '备份还原', input: '发言备份还原' }
    ])
    return await this.e.reply([segment.markdown(message), Button])
  }
}

Bot.on?.('message', async (e) => {
  if (!Config.example.fayan.enable || !e?.group) return false
  let date = await gettoday()
  let month = await getmonth()
  let week = await getweek()
  const pipeline = Redis.pipeline()
  pipeline.zincrby(getGroupKey(date, e.self_id, e.group_id), 1, e.user_id)
  pipeline.zincrby(getGroupKey(month, e.self_id, e.group_id), 1, e.user_id)
  pipeline.zincrby(getGroupKey(week, e.self_id, e.group_id), 1, e.user_id)
  pipeline.hset(`Mozu:username`, e.user_id, e?.nickname || e?.sender?.nickname)
  await pipeline.exec()
})

async function gettoday(num = 0) {
  const currentDate = new Date()
  if (num !== 0) {
    currentDate.setDate(currentDate.getDate() - num)
  }
  const year = currentDate.getFullYear()
  const month = (currentDate.getMonth() + 1).toString().padStart(2, '0')
  const day = currentDate.getDate().toString().padStart(2, '0')
  const date_time = `${year}-${month}-${day}`
  return date_time
}

async function getmonth(num = 0) {
  const currentDate = new Date()
  if (num !== 0) {
    currentDate.setMonth(currentDate.getMonth() - num)
  }
  const year = currentDate.getFullYear()
  const month = (currentDate.getMonth() + 1).toString().padStart(2, '0')
  const date_time = `${year}-${month}`
  return date_time
}

async function getweek(num = 0) {
  const d = new Date()
  d.setDate(d.getDate() - num * 7)
  const day = d.getDay() || 7
  d.setDate(d.getDate() - day + 1)
  const year = d.getFullYear()
  const firstDay = new Date(year, 0, 1)
  const week = Math.ceil(((d - firstDay) / 86400000 + firstDay.getDay() + 1) / 7)
  return `${year}-Week${week.toString().padStart(2, '0')}`
}

function getGroupKey(date, self_id, group_id) {
  return `Mozu:msg:${date}:group:${self_id}:${String(group_id).replace(self_id + ':', '')}`
}

import Redis from '#Redis'
import Config from '#Config'

import { mqqapi } from '../../lib/protocol.js'
import QQBotApi, { stripSelfPrefix } from '../../model/QQBot/interface.js'

export class MozuChosenOne extends plugin {
  constructor() {
    super({
      name: '天选之人',
      dsc: '随机选择一个人禁言',
      event: 'message',
      priority: 1000,
      rule: [
        {
          reg: '^#?天选之人$',
          fnc: 'chosenOne'
        }
      ]
    })
  }

  async chosenOne(e) {
    const ev = e ?? this.e
    if (!['QQBot'].includes(ev?.bot?.adapter?.name) || !Config.example.chosenOne.enable) return false
    const api = new QQBotApi(ev)
    const is_admin = (await api.getGroupBotState(ev.bot, ev.group_id))?.data?.member_role === 'admin'
    if (!ev.isGroup || !is_admin) return false
    const selfId = String(ev?.self_id ?? ev?.bot?.uin ?? '')
    const sep = typeof ev?.bot?.adapter?.sep === 'string' ? ev.bot.adapter.sep : ''
    const stripId = (value) => stripSelfPrefix(value, selfId, sep)
    const group_id = ev.group_id
    const nowMute = await Redis.get(`Mozu:chosenOne:mute:${group_id}`)
    let mmap = await ev.group.getMemberMap()
    let arrMember = Array.from(mmap?.values?.() ?? [])
    if (!arrMember.length) return false
    let random = arrMember[Math.round(Math.random() * (arrMember.length - 1))]
    let who = stripId(random?.user_id ?? random?.raw_user_id ?? random?.member_openid ?? random?.user_openid ?? '')
    let name = random?.nickname ?? random?.card ?? who ?? '未知'
    if (Math.round(Math.random() * 100) <= Config.example.chosenOne.self_add_rate && !ev.isMaster) {
      who = stripId(ev.user_id ?? ev.sender?.user_id)
      name = ev.raw?.author?.username || ev.sender?.nickname || ev.sender?.card || who || '未知'
    }
    if (!who) return false
    const time = Math.floor(Math.random() * (60 - 5 + 1)) + 5
    if (nowMute) await api.muteMember(stripId(nowMute), 0)
    await api.muteMember(who, time)
    await Redis.del(`Mozu:chosenOne:mute:${group_id}`)
    await Redis.set(`Mozu:chosenOne:mute:${group_id}`, who, 'EX', time)
    const displayUser = stripId(ev.user_id ?? ev.sender?.user_id)
    await ev.reply(
      [
        '<@' + displayUser + '>',
        '***',
        '**天选之人**',
        '>幸运儿：**' + name + '**',
        '禁言时间：' + time + ' 秒',
        '我也要玩喵~ ' + (await mqqapi.command('天选之人', '天选之人', true))
      ].join('\n')
    )
    return true
  }
}

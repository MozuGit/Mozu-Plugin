import Redis from '#Redis'
import Config from '#Config'

import GroupAdmin from '../../model/groupAdmin/groupAdmin.js'

Bot?.on('message', async (e) => {
  if (!['QQBot'].includes(e?.bot?.adapter?.name) || !Config.groupAdmin.setting.enable || !e.group) return false
  if (await Redis.sismember(`Mozu:groupAdmin:${e.group_id}:recallSbMsg`, e.user_id.replace(e.bot.uin + ':', ''))) {
    new GroupAdmin(e).recallMsg(e.message_id)
  }
})

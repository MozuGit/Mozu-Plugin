import Redis from '#Redis'
import Config from '#Config'

import GroupAdmin from '../../model/groupAdmin/groupAdmin.js'
import { stripSelfPrefix } from '../../model/QQBot/interface.js'

function logWarn(message) {
  try {
    if (typeof logger !== 'undefined') logger.warn?.(message)
  } catch {}
}

Bot?.on('message', async (e) => {
  if (!['QQBot'].includes(e?.bot?.adapter?.name) || !Config.groupAdmin.setting.enable || !e?.group) return false
  if (e.message_id === undefined || e.message_id === null || e.message_id === '') return false
  const selfId = String(e?.self_id ?? e?.bot?.uin ?? '')
  const sep = typeof e?.bot?.adapter?.sep === 'string' ? e.bot.adapter.sep : ''
  const openid = stripSelfPrefix(e.user_id, selfId, sep)
  if (!openid) return false
  const key = `Mozu:groupAdmin:${e.group_id}:recallSbMsg`
  try {
    if (!(await Redis.sismember(key, openid))) return false
    const ok = await new GroupAdmin(e).recallMsg(e.message_id)
    if (!ok) logWarn(`[魔族陌][群管] 针对撤回失败：${e.message_id}`)
  } catch (error) {
    logWarn(`[魔族陌][群管] 针对撤回异常：${error?.message || error}`)
  }
  return true
})

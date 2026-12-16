import Redis from '#Redis'
import Config from '#Config'

/** 消息索引 zset 保留最近条数 */
const MAX_MESSAGE_RECORDS = 2000
let lastMessageScore = 0
let messageScoreSeq = 0

function nextMessageScore() {
  const now = Date.now()
  if (now > lastMessageScore) {
    lastMessageScore = now
    messageScoreSeq = 0
  } else {
    messageScoreSeq += 1
  }
  return lastMessageScore * 1000 + Math.min(messageScoreSeq, 999)
}

function logWarn(message) {
  try {
    if (typeof logger !== 'undefined') logger.warn?.(message)
  } catch {}
}

Bot?.on('message', async (e) => {
  if (!['QQBot'].includes(e?.bot?.adapter?.name) || !Config.groupAdmin.setting.enable || !e?.group) return false
  if (e.message_id === undefined || e.message_id === null || e.message_id === '') return false
  const groupKey = `Mozu:groupAdmin:${e.group_id}`
  const messageId = String(e.message_id)
  const rawMsgIdx = e?.msg_idx ?? e?.raw?.msg_idx
  const msgIdx = rawMsgIdx === undefined || rawMsgIdx === null || rawMsgIdx === '' ? '' : String(rawMsgIdx)
  const record = msgIdx ? { msg_idx: msgIdx, message_id: messageId } : { message_id: messageId }
  try {
    await Redis.zadd(`${groupKey}:message_id`, nextMessageScore(), JSON.stringify(record))
    if (msgIdx) await Redis.hset(`${groupKey}:message_id_map`, msgIdx, messageId)
    if (typeof Redis.zremrangebyrank === 'function') {
      try {
        await Redis.zremrangebyrank(`${groupKey}:message_id`, 0, -(MAX_MESSAGE_RECORDS + 1))
      } catch (error) {
        logWarn(`[魔族陌][群管] 清理消息索引失败：${error?.message || error}`)
      }
    }
  } catch (error) {
    logWarn(`[魔族陌][群管] 记录群消息失败：${error?.message || error}`)
  }
  return true
})

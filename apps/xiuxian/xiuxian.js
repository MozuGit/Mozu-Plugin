import Config from '#Config'
import { stripSelfPrefix } from '../../model/QQBot/interface.js'
import { RegExp, xiuxianText } from '../../model/xiuxian/index.js'

const MENTION_TAG_RE = /<@!?([^>\s]+)>/g

/**
 * 提取文本中的 at 标记 openid
 * @param {unknown} value 文本
 * @returns {string[]}
 */
function extractMentionIds(value) {
  if (typeof value !== 'string' || !value.includes('<@')) return []
  return [...value.matchAll(MENTION_TAG_RE)].map((match) => match[1])
}

/**
 * 去掉命令首尾的 at 标记
 * @param {unknown} value 原始消息文本
 * @returns {string} 去掉首尾 at 标记并剥离首个 # 后的命令文本
 */
function normalizeCommandMsg(value) {
  let text = String(value ?? '')
  // 前导：允许 `#<@!x>命令`、`<@!x> #命令`、`<@!x>命令` 等形态，保留 # 交给后续统一剥离
  text = text.replace(/^(\s*#?\s*)(?:<@!?[^>\s]+>\s*)+/, '$1')
  text = text.replace(/(?:\s*<@!?[^>\s]+>)+\s*$/, '')
  return text.replace(/^#/, '')
}

/**
 * 解析修仙入口的 at 目标
 * @param {object} e 事件对象
 * @param {string} selfId 机器人 ID
 * @param {string} sep 适配器分隔符
 * @returns {string|string[]|null|undefined}
 */
function resolveXiuxianAt(e, selfId, sep) {
  const rawAt = e?.at
  if (Array.isArray(rawAt)) return rawAt
  const selfValues = [
    selfId,
    e?.bot?.info?.union_openid,
    e?.bot?.info?.member_openid,
    e?.raw?.self_openid,
    e?.raw?.member_openid,
    e?.raw?.qqbot_bot_state?.member_openid,
    e?.group?.bot_state?.member_openid
  ]
  for (const list of [e?.mentions, e?.raw?.mentions]) {
    if (!Array.isArray(list)) continue
    for (const mention of list) {
      if (!mention || typeof mention !== 'object') continue
      if (mention.bot !== true && mention.is_you !== true) continue
      selfValues.push(mention.member_openid, mention.user_openid, mention.id, mention.user_id)
    }
  }
  const selfOpenids = new Set(
    selfValues
      .filter((value) => value !== undefined && value !== null && value !== '')
      .map((value) => stripSelfPrefix(value, selfId, sep))
      .filter(Boolean)
  )
  const isSelf = (openid) => !openid || openid === selfId || selfOpenids.has(openid)
  const isAll = (openid) => openid === 'all' || openid === 'everyone'
  const tagTargets = []
  for (const text of [e?.msg, e?.raw?.content, e?.raw_message]) {
    for (const id of extractMentionIds(text)) {
      const openid = stripSelfPrefix(id, selfId, sep)
      if (!openid || isAll(openid) || isSelf(openid)) continue
      tagTargets.push(openid)
    }
  }
  const mentionLists = [e?.mentions, e?.raw?.mentions]
  const mentions = mentionLists.find((list) => Array.isArray(list) && list.length) ?? []
  const mentionTargets = []
  for (const mention of mentions) {
    if (!mention || typeof mention !== 'object') continue
    if (mention.bot === true || mention.is_you === true || mention.scope === 'all') continue
    const openid = stripSelfPrefix(
      mention.member_openid ?? mention.user_openid ?? mention.id ?? mention.user_id ?? mention.openid,
      selfId,
      sep
    )
    if (!openid || isAll(openid) || isSelf(openid)) continue
    mentionTargets.push(openid)
  }
  let primary
  if (rawAt !== undefined && rawAt !== null && rawAt !== '') {
    if (typeof rawAt === 'string' || typeof rawAt === 'number') {
      const openid = stripSelfPrefix(rawAt, selfId, sep)
      if (!openid || isAll(openid)) {
        primary = undefined
      } else if (isSelf(openid)) {
        primary = null
      } else {
        return openid
      }
    } else {
      primary = undefined
    }
  }
  const fallback = tagTargets.at(-1) ?? mentionTargets[0]
  if (fallback) return fallback
  if (primary === null || rawAt === null) return null
  return undefined
}

export class MozuXiuxian extends plugin {
  constructor() {
    super({
      name: '魔族陌:修仙',
      dsc: '魔族陌修仙',
      event: 'message',
      priority: Config.xiuxian.setting.priority,
      rule: [
        {
          reg: RegExp.xiuxian,
          fnc: 'xiuxian'
        }
      ]
    })
  }

  async xiuxian(e) {
    const ev = e ?? this.e
    if (!['QQBot'].includes(ev?.bot?.adapter?.name) || !Config.xiuxian.setting.enable) return false
    if (Config.xiuxian.setting.group === 1) {
      if (Config.xiuxian.setting.blackGroup.includes(ev.group_id)) return false
    } else if (Config.xiuxian.setting.group === 2) {
      if (!Config.xiuxian.setting.whiteGroup.includes(ev.group_id)) return false
    }
    const selfId = String(ev?.self_id ?? ev?.bot?.uin ?? '')
    const sep = typeof ev?.bot?.adapter?.sep === 'string' ? ev.bot.adapter.sep : ''
    const user_id = stripSelfPrefix(ev?.user_id, selfId, sep)
    if (!user_id) return false
    const at = resolveXiuxianAt(ev, selfId, sep)
    const message = await xiuxianText(normalizeCommandMsg(ev?.msg), user_id, at, ev?.isMaster)
    let lastText = null
    for (let msg of message) {
      if (msg.type && msg.type === 'button') {
        if (lastText !== null) {
          await ev.reply([segment.markdown(lastText), msg])
          lastText = null
        }
      } else {
        if (lastText !== null) {
          await ev.reply(segment.markdown(lastText))
        }
        lastText = msg
      }
    }
    if (lastText !== null) {
      await ev.reply(segment.markdown(lastText))
    }
    return true
  }
}

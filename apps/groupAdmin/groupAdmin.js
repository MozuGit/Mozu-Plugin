import Redis from '#Redis'
import Config from '#Config'

import { mqqapi } from '../../lib/protocol.js'
import GroupAdmin from '../../model/groupAdmin/groupAdmin.js'
import common from '../../model/groupAdmin/common.js'
import { stripSelfPrefix } from '../../model/QQBot/interface.js'
import translateChinaNum from '../../tools/translateChinaNum.js'

const Numreg = '[零一壹二两三四五六七八九十百千万亿\\d]+'

const MAX_RECALL_FETCH = 2050

const MAX_MUTE_SECONDS = 2592000

const DEFAULT_MUTE_UNIT = '分钟'

const TIME_UNITS = [
  { label: '毫秒', seconds: 0.001, aliases: ['毫秒'] },
  { label: '秒', seconds: 1, aliases: ['秒', 'S', 'SEC', 'SECOND'] },
  { label: '分钟', seconds: 60, aliases: ['分钟', '分', 'M', 'MIN', 'MINUTE'] },
  { label: '小时', seconds: 3600, aliases: ['小时', '时', 'H', 'HOUR'] },
  { label: '天', seconds: 86400, aliases: ['天', '日', 'D', 'DAY'] },
  { label: '周', seconds: 604800, aliases: ['周', 'W', 'WEEK'] },
  { label: '月', seconds: 2592000, aliases: ['月', 'MONTH'] },
  { label: '年', seconds: 31536000, aliases: ['年', 'Y', 'YEAR'] }
]
const TIME_UNIT_MAP = new Map()
for (const unit of TIME_UNITS) {
  for (const alias of unit.aliases) TIME_UNIT_MAP.set(alias.toLowerCase(), unit)
}
const TimeUnitReg = [...TIME_UNIT_MAP.keys()].sort((a, b) => b.length - a.length).join('|')

const NUMBER_TOKEN = `[+-]?(?:\\d+(?:\\.\\d+)?|${Numreg})`
const DURATION_TOKEN_RE = new RegExp(`^(${NUMBER_TOKEN})(?:个)?(${TimeUnitReg})?$`, 'i')
const UNIT_ONLY_TOKEN_RE = new RegExp(`^(?:个)?(${TimeUnitReg})$`, 'i')
const DURATION_START_CHARS = '零一壹二两三四五六七八九十百千万亿分时秒天日周月年毫个小半'

const AT_PREFIX = '(?:\\s*<@!?[^>\\s]+>)*\\s*'
const AT_RULE_PREFIX = `^${AT_PREFIX}`

/** 我要自闭正则 */
const Autisticreg = new RegExp(
  `^${AT_PREFIX}#?我要(自闭|禅定)\\s*(${Numreg})?\\s*个?\\s*(${TimeUnitReg})?\\s*(?:<@!?[^>\\s]+>\\s*)*$`,
  'i'
)

export class MozuGroupAdmin extends plugin {
  constructor() {
    super({
      name: '魔族陌:官机群管',
      dsc: '给QQBot适配器添加群管功能',
      event: 'message',
      priority: Config.groupAdmin.setting.priority || 100,
      rule: [
        {
          reg: `${AT_RULE_PREFIX}#禁言(?=$|[\\s@<]|[A-Za-z0-9_+${DURATION_START_CHARS}-])`,
          fnc: 'muteMember'
        },
        {
          reg: `${AT_RULE_PREFIX}#解禁(?=$|[\\s@<]|[A-Za-z0-9_-])`,
          fnc: 'noMuteMember'
        },
        {
          reg: `${AT_RULE_PREFIX}#踢黑?(?=$|[\\s@<]|[A-Za-z0-9_-])`,
          fnc: 'kickMember'
        },
        {
          reg: `${AT_RULE_PREFIX}#解除全部禁言(?=$|[\\s@<])`,
          fnc: 'relieveAllMute'
        },
        {
          reg: `${AT_RULE_PREFIX}#?撤回(?=$|[\\s@<]|\\d)`,
          fnc: 'recallMsg'
        },
        {
          reg: `${AT_RULE_PREFIX}#?(?:取消)?针对撤回(?=$|[\\s@<]|[A-Za-z0-9_-])`,
          fnc: 'recallSbMsg'
        },
        {
          reg: Autisticreg,
          fnc: 'Autistic'
        }
      ]
    })
  }

  async muteMember(e) {
    const ev = e ?? this.e
    if (!['QQBot'].includes(ev?.bot?.adapter?.name) || !Config.groupAdmin.setting.enable || !ev?.group) return false
    if (!checkAdminPermission(ev)) return true
    const ctx = getSelfContext(ev)
    const { targets, duration } = analyzeMuteCommand(ev, ctx)
    if (!targets.length) {
      await ev.reply('未找到可禁言对象')
      return true
    }
    if (duration.error === 'too_large') {
      await ev.reply('禁言时长不能超过 30 天')
      return true
    }
    if (duration.error) {
      await ev.reply('禁言时长必须为大于 0 的有限值')
      return true
    }
    const Ga = new GroupAdmin(ev)
    const muteList = targets.map((at) => ({
      openid: at.member_openid,
      time: duration.seconds,
      username: at.username
    }))
    const ok = await Ga.muteMembers(muteList)
    if (ok) {
      const muteText = []
      for (const mute of muteList) {
        muteText.push(
          ['>群员：**' + (await mqqapi.command(mute.username || mute.openid, mute.openid)) + '**'].join('\n')
        )
      }
      await ev.reply(
        segment.markdown(
          ['**禁言成功**', '>禁言时长：' + duration.display, '***', '**禁言列表**', ...muteText, '***'].join('\n')
        )
      )
    }
    return true
  }

  async noMuteMember(e) {
    const ev = e ?? this.e
    if (!['QQBot'].includes(ev?.bot?.adapter?.name) || !Config.groupAdmin.setting.enable || !ev?.group) return false
    if (!checkAdminPermission(ev)) return true
    const ctx = getSelfContext(ev)
    const { targets } = analyzeUnmuteCommand(ev, ctx)
    if (!targets.length) {
      await ev.reply('未找到可解除禁言对象')
      return true
    }
    const Ga = new GroupAdmin(ev)
    const muteMap = new Map(
      (await Ga.getMuteList()).map((item) => {
        const openid = stripSelfPrefix(item?.member_openid, ctx.selfId, ctx.sep)
        return [openid, { username: item?.username, muteTime: item?.mute_expire_at }]
      })
    )
    const muteList = targets.map((at) => {
      const info = muteMap.get(at.member_openid)
      return {
        openid: at.member_openid,
        time: 0,
        username: info?.username || at.username || at.member_openid,
        muteTime: info?.muteTime
      }
    })
    const ok = await Ga.muteMembers(muteList)
    if (ok) {
      const muteText = []
      for (const mute of muteList) {
        muteText.push(
          [
            '>群员：**' + (await mqqapi.command(mute.username || mute.openid, mute.openid)) + '**',
            '禁言时间剩余：' + (mute.muteTime ? await mqqapi.command(timeDiff(mute.muteTime), mute.muteTime) : '未知')
          ].join('\n')
        )
      }
      await ev.reply(segment.markdown(['**解除禁言成功**', '***', '**解除禁言列表**', ...muteText, '***'].join('\n')))
    }
    return true
  }

  async kickMember(e) {
    const ev = e ?? this.e
    if (!['QQBot'].includes(ev?.bot?.adapter?.name) || !Config.groupAdmin.setting.enable || !ev?.group) return false
    if (!checkAdminPermission(ev)) return true
    const ctx = getSelfContext(ev)
    const { targets, addBlack } = analyzeKickCommand(ev, ctx)
    if (!targets.length) {
      await ev.reply('未找到群成员对象')
      return true
    }
    const Ga = new GroupAdmin(ev)
    const ok = await Ga.kickMembers(targets, addBlack)
    if (ok) {
      const kickText = []
      for (const at of targets) {
        kickText.push(
          ['>已踢出：**' + (await mqqapi.command(at.username || at.member_openid, at.member_openid)) + '**'].join('\n')
        )
      }
      await ev.reply(segment.markdown(['**踢出成功**', '***', '**踢出列表**', ...kickText, '***'].join('\n')))
    }
    return true
  }

  async relieveAllMute(e) {
    const ev = e ?? this.e
    if (!['QQBot'].includes(ev?.bot?.adapter?.name) || !Config.groupAdmin.setting.enable || !ev?.group) return false
    if (!checkAdminPermission(ev)) return true
    const ctx = getSelfContext(ev)
    const Ga = new GroupAdmin(ev)
    const muteList = (await Ga.getMuteList()).map((item) => {
      const openid = stripSelfPrefix(item?.member_openid, ctx.selfId, ctx.sep)
      return {
        openid,
        time: 0,
        username: item?.username || openid,
        muteTime: item?.mute_expire_at
      }
    })
    if (muteList.length) {
      const ok = await Ga.muteMembers(muteList)
      const muteText = []
      for (const mute of muteList) {
        muteText.push(
          [
            '>群员：**' + (await mqqapi.command(mute.username || mute.openid, mute.openid)) + '**',
            '禁言时间剩余：' + (mute.muteTime ? await mqqapi.command(timeDiff(mute.muteTime), mute.muteTime) : '未知')
          ].join('\n')
        )
      }
      if (ok) {
        await ev.reply(
          segment.markdown(['**解除全部禁言成功**', '***', '**解除禁言列表**', ...muteText, '***'].join('\n'))
        )
      }
    }
    return true
  }

  async recallMsg(e) {
    const ev = e ?? this.e
    if (!['QQBot'].includes(ev?.bot?.adapter?.name) || !Config.groupAdmin.setting.enable || !ev?.group) return false
    if (!checkAdminPermission(ev)) return true
    const Ga = new GroupAdmin(ev)
    const groupKey = `Mozu:groupAdmin:${ev.group_id}`
    const number = parseRecallCount(ev)
    if (number) {
      const fetchCount = Math.min(number + 50, MAX_RECALL_FETCH)
      const rawList = await Redis.zrange(`${groupKey}:message_id`, -fetchCount, -1)
      const messageIds = pickRecentMessageIds(rawList, number, ev?.message_id)
      if (!messageIds.length) return true
      await Ga.recallMsg(...messageIds)
    } else {
      const mapKey = `${groupKey}:message_id_map`
      const candidates = getQuotedMsgIdxCandidates(ev)
      if (!candidates.length) return false
      let messageId = ''
      for (const msgIdx of candidates) {
        const found = await Redis.hget(mapKey, msgIdx)
        if (found) {
          messageId = String(found)
          break
        }
      }
      if (!messageId) return false
      const ids = []
      for (const id of [messageId, ev?.message_id]) {
        if (id === undefined || id === null || id === '') continue
        const text = String(id)
        if (!ids.includes(text)) ids.push(text)
      }
      if (!ids.length) return false
      await Ga.recallMsg(ids)
    }
    return true
  }

  async recallSbMsg(e) {
    const ev = e ?? this.e
    if (!['QQBot'].includes(ev?.bot?.adapter?.name) || !Config.groupAdmin.setting.enable || !ev?.group) return false
    if (!checkAdminPermission(ev)) return true
    const ctx = getSelfContext(ev)
    const { targets, isCancel } = analyzeRecallSbCommand(ev, ctx)
    if (!targets.length) {
      await ev.reply('未找到群成员对象')
      return true
    }
    const setKey = `Mozu:groupAdmin:${ev.group_id}:recallSbMsg`
    const openids = targets.map((at) => at.member_openid)
    if (isCancel) {
      await Redis.srem(setKey, ...openids)
    } else {
      await Redis.sadd(setKey, ...openids)
    }
    const members = await Redis.smembers(setKey)
    const currentList = (Array.isArray(members) ? members : []).map(
      (openid) => '>群员：**' + stripSelfPrefix(openid, ctx.selfId, ctx.sep) + '**'
    )
    await ev.reply(
      segment.markdown(
        [
          isCancel ? '**已取消针对撤回**' : '**已开启针对撤回**',
          isCancel ? '>群员撤回消息将不会被自动撤回' : '>群员撤回消息将会被自动撤回',
          '***',
          '**当前针对撤回列表**',
          ...(currentList.length ? currentList : ['>暂无针对撤回群员']),
          '***'
        ].join('\n')
      )
    )
    return true
  }

  async Autistic(e) {
    const ev = e ?? this.e
    if (!['QQBot'].includes(ev?.bot?.adapter?.name) || !Config.groupAdmin.setting.enable || !ev?.group) return false
    if (!common.checkPermission(ev, 'member', 'admin', false)) return true
    const role = resolveMemberRole(ev)
    if (ev.isMaster || role !== 'member') {
      await ev.reply('别自闭啦~~', true)
      return true
    }
    const regRet = Autisticreg.exec(String(ev.msg ?? ''))
    if (!regRet) return false
    const duration = resolveDurationParts(regRet[2] || '5', regRet[3] || '分')
    if (duration.error === 'too_large') {
      await ev.reply('自闭时长不能超过 30 天', true)
      return true
    }
    if (duration.error) {
      await ev.reply('自闭时长必须为大于 0 的有限值', true)
      return true
    }
    const ctx = getSelfContext(ev)
    const openid = stripSelfPrefix(ev.user_id, ctx.selfId, ctx.sep)
    if (!openid) return false
    const Ga = new GroupAdmin(ev)
    const ok = await Ga.muteMembers([{ openid, time: duration.seconds }])
    if (ok) await ev.reply('那我就不手下留情了~', true)
    return true
  }
}

/**
 * 管理员权限校验的安全包装
 * @param {object} e 事件对象
 * @returns {boolean}
 */
function checkAdminPermission(e) {
  try {
    return common.checkPermission(e, 'admin', 'admin')
  } catch {
    try {
      if (typeof e?.reply === 'function') {
        e.reply(['***', '**操作失败**', '>造成的原因如下：', '>- 无法读取发送者或机器人权限信息', '***'].join('\n'))
      }
    } catch {}
    return false
  }
}

/**
 * 取事件中的机器人自身信息
 * @param {object} e 事件对象
 * @returns {{selfId: string, sep: string, selfOpenids: Set<string>}}
 */
function getSelfContext(e) {
  const selfId = String(e?.self_id ?? e?.bot?.uin ?? '')
  const sep = typeof e?.bot?.adapter?.sep === 'string' ? e.bot.adapter.sep : ''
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
  return { selfId, sep, selfOpenids }
}

/**
 * 判断 openid 是否指向机器人自身
 * @param {unknown} openid 已剥离前缀的 openid
 * @param {{selfId: string, selfOpenids: Set<string>}} ctx 上下文
 * @returns {boolean}
 */
function isSelfOpenid(openid, ctx) {
  return !openid || openid === ctx.selfId || ctx.selfOpenids.has(openid)
}

/**
 * 规范化群成员角色
 * @param {unknown} role 角色字段
 * @returns {string}
 */
function normalizeRole(role) {
  return typeof role === 'string' ? role.trim().toLowerCase() : ''
}

/**
 * 是否为主人/管理员/群主等受保护角色
 * @param {unknown} role 角色字段
 * @returns {boolean}
 */
function isProtectedRole(role) {
  return ['owner', 'admin', 'administrator'].includes(normalizeRole(role))
}

/**
 * 安全读取发送者群角色
 * @param {object} e 事件对象
 * @returns {string} 规范化后的角色；无法判断时返回空字符串
 */
function resolveMemberRole(e) {
  const candidates = [
    e?.raw?.author?.member_role,
    e?.raw?.member?.member_role,
    e?.raw?.member_role,
    e?.raw?.author?.role,
    e?.sender?.role,
    e?.sender?.permission,
    e?.member?.role,
    e?.member?.permission
  ]
  for (const candidate of candidates) {
    if (Array.isArray(candidate)) {
      const roles = candidate.map((item) => normalizeRole(item))
      if (roles.includes('owner')) return 'owner'
      if (roles.includes('admin') || roles.includes('administrator')) return 'admin'
      if (roles.includes('member') || roles.includes('normal')) return 'member'
      continue
    }
    const role = normalizeRole(candidate)
    if (role) return role === 'normal' ? 'member' : role
  }
  if (e?.member?.is_owner || e?.sender?.is_owner) return 'owner'
  if (e?.member?.is_admin || e?.sender?.is_admin) return 'admin'
  return ''
}

/**
 * 去掉命令文本中的 at 标记
 * @param {unknown} value 消息文本
 * @returns {string}
 */
function stripMentionTags(value) {
  return String(value ?? '').replace(/<@!?[^>\s]+>/g, ' ')
}

/**
 * 将命令剩余文本切分为 token
 * @param {unknown} value 文本
 * @returns {string[]}
 */
function splitCommandTokens(value) {
  return String(value ?? '')
    .replace(/[，,；;、：]/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
}

/**
 * 解析时间数字与单位
 * @param {unknown} numberText 数字文本
 * @param {unknown} unitText 单位文本
 * @returns {{value: number, unit: string, seconds: number, display: string, error: string}}
 */
function resolveDurationParts(numberText, unitText) {
  const rawNumber = String(numberText ?? '').trim()
  const value = /^[+-]?\d+(?:\.\d+)?$/.test(rawNumber) ? Number(rawNumber) : Number(translateChinaNum(rawNumber))
  const unitKey = String(unitText || DEFAULT_MUTE_UNIT)
    .trim()
    .toLowerCase()
  const unit = TIME_UNIT_MAP.get(unitKey) ?? TIME_UNIT_MAP.get(DEFAULT_MUTE_UNIT)
  const rawSeconds = value * unit.seconds
  const seconds = Math.round(rawSeconds)
  let error = ''
  if (!Number.isFinite(value) || !Number.isFinite(rawSeconds) || value <= 0) {
    error = 'invalid'
  } else if (seconds <= 0) {
    error = 'invalid'
  } else if (seconds > MAX_MUTE_SECONDS) {
    error = 'too_large'
  }
  return {
    value,
    unit: unit.label,
    seconds,
    display: `${Number.isFinite(value) ? value : rawNumber}${unit.label}`,
    error
  }
}

/**
 * 从命令剩余文本中解析禁言时长
 * @param {unknown} text 去掉命令前缀与 at 标记后的文本
 * @returns {{tokens: string[], usedIndexes: Set<number>, duration: object|null}}
 */
function parseDurationFromText(text) {
  const tokens = splitCommandTokens(text)
  const candidates = []
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]
    const full = DURATION_TOKEN_RE.exec(token)
    if (!full) continue
    if (full[2]) {
      candidates.push({ numberText: full[1], unitText: full[2], start: i, end: i })
      continue
    }
    const nextUnit = tokens[i + 1] ? UNIT_ONLY_TOKEN_RE.exec(tokens[i + 1]) : null
    if (nextUnit) {
      candidates.push({ numberText: full[1], unitText: nextUnit[1], start: i, end: i + 1 })
      i += 1
      continue
    }
    candidates.push({ numberText: full[1], unitText: '', start: i, end: i })
  }
  if (!candidates.length) {
    for (let i = 0; i < tokens.length; i++) {
      const unitOnly = UNIT_ONLY_TOKEN_RE.exec(tokens[i])
      if (unitOnly) {
        return {
          tokens,
          usedIndexes: new Set([i]),
          duration: resolveDurationParts('1', unitOnly[1])
        }
      }
    }
    return { tokens, usedIndexes: new Set(), duration: null }
  }
  const chosen = candidates.find((item) => item.unitText) ?? candidates[0]
  const usedIndexes = new Set()
  for (let i = chosen.start; i <= chosen.end; i++) usedIndexes.add(i)
  return {
    tokens,
    usedIndexes,
    duration: resolveDurationParts(chosen.numberText, chosen.unitText)
  }
}

/**
 * 从剩余 token 中提取明文 openid 目标
 * @param {string[]} tokens 剩余 token
 * @param {Set<number>} usedIndexes 已用于时长的 token 下标
 * @param {{selfId: string, sep: string, selfOpenids: Set<string>}} ctx 上下文
 * @param {Set<string>} excluded 被过滤（机器人/管理员等）的 openid
 * @returns {string}
 */
function findPlainIdTarget(tokens, usedIndexes, ctx, excluded) {
  for (let i = 0; i < tokens.length; i++) {
    if (usedIndexes.has(i)) continue
    let token = String(tokens[i] ?? '').trim()
    token = token.replace(/^[<@'"“”‘’]+/, '').replace(/[>'"“”‘’]+$/, '')
    if (!token || token === '个' || token === '黑') continue
    const openid = stripSelfPrefix(token, ctx.selfId, ctx.sep)
    if (!openid || openid === 'all' || openid === 'everyone' || isSelfOpenid(openid, ctx)) continue
    if (excluded?.has(openid)) continue
    if (!/^[A-Za-z0-9_-]{2,}$/.test(openid)) continue
    if (!/[A-Za-z]/.test(openid)) continue
    return openid
  }
  return ''
}

/**
 * 收集事件中的目标群成员
 * @param {object} e 事件对象
 * @param {{selfId: string, sep: string, selfOpenids: Set<string>}} ctx 上下文
 * @param {{excludeProtectedRoles?: boolean}} [options] 选项
 * @returns {{targets: Array<{member_openid: string, username?: string}>, excluded: Set<string>}}
 */
function resolveTargets(e, ctx, options = {}) {
  const { excludeProtectedRoles = true } = options
  const targets = new Map()
  const excluded = new Set()
  const addTarget = (openid, username) => {
    if (targets.has(openid)) return
    const name = typeof username === 'string' && username.trim() ? username.trim() : undefined
    targets.set(openid, { member_openid: openid, username: name })
  }
  const excludeTarget = (openid) => {
    if (!openid) return
    excluded.add(openid)
    targets.delete(openid)
  }
  const mentionLists = [e?.mentions, e?.raw?.mentions]
  const mentions = mentionLists.find((list) => Array.isArray(list) && list.length) ?? []
  for (const mention of mentions) {
    if (!mention || typeof mention !== 'object') continue
    const openid = stripSelfPrefix(
      mention.member_openid ?? mention.user_openid ?? mention.id ?? mention.user_id ?? mention.openid,
      ctx.selfId,
      ctx.sep
    )
    if (!openid || openid === 'all' || openid === 'everyone') continue
    if (isSelfOpenid(openid, ctx)) {
      excludeTarget(openid)
      continue
    }
    if (mention.bot === true || mention.is_you === true || mention.scope === 'all') {
      excludeTarget(openid)
      continue
    }
    if (excludeProtectedRoles && isProtectedRole(mention.member_role ?? mention.role)) {
      excludeTarget(openid)
      continue
    }
    addTarget(openid, mention.member_nickname || mention.username || mention.nickname || mention.name)
  }
  const addTagIds = (text) => {
    if (typeof text !== 'string' || !text.includes('<@')) return
    for (const match of text.matchAll(/<@!?([^>\s]+)>/g)) {
      const openid = stripSelfPrefix(match[1], ctx.selfId, ctx.sep)
      if (!openid || openid === 'all' || openid === 'everyone' || isSelfOpenid(openid, ctx)) continue
      if (excluded.has(openid) || targets.has(openid)) continue
      addTarget(openid)
    }
  }
  addTagIds(e?.raw?.content)
  addTagIds(e?.raw_message)
  addTagIds(e?.msg)
  const atValues = Array.isArray(e?.at) ? e.at : [e?.at]
  for (const value of atValues) {
    if (typeof value !== 'string' && typeof value !== 'number') continue
    const openid = stripSelfPrefix(value, ctx.selfId, ctx.sep)
    if (!openid || openid === 'all' || openid === 'everyone' || isSelfOpenid(openid, ctx)) continue
    if (excluded.has(openid) || targets.has(openid)) continue
    addTarget(openid)
  }
  return { targets: [...targets.values()], excluded }
}

/**
 * 解析禁言命令：目标 + 时长
 * @param {object} e 事件对象
 * @param {{selfId: string, sep: string, selfOpenids: Set<string>}} ctx 上下文
 * @returns {{targets: Array<object>, duration: object}}
 */
function analyzeMuteCommand(e, ctx) {
  const rawMsg = String(e?.msg ?? '')
  const body = stripMentionTags(rawMsg).replace(/^\s*#?\s*禁言/, '')
  const parsed = parseDurationFromText(body)
  const { targets, excluded } = resolveTargets(e, ctx)
  let resolvedTargets = targets
  if (!resolvedTargets.length) {
    const plainOpenid = findPlainIdTarget(parsed.tokens, parsed.usedIndexes, ctx, excluded)
    if (plainOpenid) resolvedTargets = [{ member_openid: plainOpenid }]
  }
  let duration = parsed.duration ?? resolveDurationParts('1', '')
  if (!parsed.duration) {
    const targetTokens = new Set()
    for (const token of parsed.tokens) {
      if (resolvedTargets.some((target) => String(target.member_openid ?? '').includes(String(token)))) {
        targetTokens.add(token)
      }
    }
    const unitPattern = new RegExp(`(?:${TimeUnitReg})`, 'i')
    const unresolvedDuration = parsed.tokens.some((token, index) => {
      const text = String(token ?? '').trim()
      if (!text || parsed.usedIndexes?.has(index) || targetTokens.has(text)) return false
      if (/^[+-]?\d/.test(text)) return true
      return new RegExp(`[${DURATION_START_CHARS}]`).test(text) && unitPattern.test(text)
    })
    if (unresolvedDuration) {
      duration = { ...duration, error: 'invalid' }
    }
  }
  return {
    targets: resolvedTargets,
    duration
  }
}

/**
 * 解析解禁命令目标
 * @param {object} e 事件对象
 * @param {{selfId: string, sep: string, selfOpenids: Set<string>}} ctx 上下文
 * @returns {{targets: Array<object>}}
 */
function analyzeUnmuteCommand(e, ctx) {
  const body = stripMentionTags(e?.msg).replace(/^\s*#?解禁/, '')
  return resolveCommandTargetsFromBody(e, ctx, body)
}

/**
 * 解析踢人命令目标与是否拉黑
 * @param {object} e 事件对象
 * @param {{selfId: string, sep: string, selfOpenids: Set<string>}} ctx 上下文
 * @returns {{targets: Array<object>, addBlack: boolean}}
 */
function analyzeKickCommand(e, ctx) {
  const withoutMentions = stripMentionTags(e?.msg)
  const commandMatch = /^\s*#?踢(黑)?/.exec(withoutMentions)
  const body = withoutMentions.slice(commandMatch?.[0]?.length ?? 0)
  let addBlack = Boolean(commandMatch?.[1])
  // 兼容 `#踢 黑 @某人` 之类把「黑」作为独立参数写在后面的写法，同时避免昵称/ID 中含「黑」误判
  if (!addBlack && splitCommandTokens(body).includes('黑')) addBlack = true
  const { targets } = resolveCommandTargetsFromBody(e, ctx, body)
  return { targets, addBlack }
}

/**
 * 解析针对撤回命令目标与取消标记
 * @param {object} e 事件对象
 * @param {{selfId: string, sep: string, selfOpenids: Set<string>}} ctx 上下文
 * @returns {{targets: Array<object>, isCancel: boolean}}
 */
function analyzeRecallSbCommand(e, ctx) {
  const withoutMentions = stripMentionTags(e?.msg)
  const commandMatch = /^\s*#?(取消)?针对撤回/.exec(withoutMentions)
  const isCancel = Boolean(commandMatch?.[1])
  const body = withoutMentions.slice(commandMatch?.[0]?.length ?? 0)
  const { targets } = resolveCommandTargetsFromBody(e, ctx, body)
  return { targets, isCancel }
}

/**
 * 从 mentions/at 标记/e.at 解析目标
 * @param {object} e 事件对象
 * @param {{selfId: string, sep: string, selfOpenids: Set<string>}} ctx 上下文
 * @param {string} body 去掉命令前缀后的文本
 * @returns {{targets: Array<object>}}
 */
function resolveCommandTargetsFromBody(e, ctx, body) {
  const { targets, excluded } = resolveTargets(e, ctx)
  if (targets.length) return { targets }
  const plainOpenid = findPlainIdTarget(splitCommandTokens(body), new Set(), ctx, excluded)
  return { targets: plainOpenid ? [{ member_openid: plainOpenid }] : [] }
}

/**
 * 解析撤回数量
 * @param {object} e 事件对象
 * @returns {number}
 */
function parseRecallCount(e) {
  const body = stripMentionTags(e?.msg).replace(/^\s*#?撤回/, '')
  const match = /^\s*([+-]?)(\d+)/.exec(body)
  if (!match || match[1] === '-') return 0
  const count = Number.parseInt(match[2], 10)
  return Number.isFinite(count) && count > 0 ? count : 0
}

/**
 * 从消息索引 zset 中取出最近 number 条消息 ID
 * @param {unknown} rawList zrange 结果
 * @param {number} number 需要的条数
 * @param {unknown} currentMessageId 当前命令消息 ID
 * @returns {string[]} 按时间正序排列的消息 ID
 */
function pickRecentMessageIds(rawList, number, currentMessageId) {
  if (!Array.isArray(rawList) || !rawList.length || !number) return []
  const currentId = currentMessageId === undefined || currentMessageId === null ? '' : String(currentMessageId)
  const seen = new Set()
  const picked = []
  for (let i = rawList.length - 1; i >= 0; i--) {
    let record
    try {
      record = JSON.parse(rawList[i])
    } catch {
      continue
    }
    if (!record || typeof record !== 'object') continue
    const id = record.message_id
    if (id === undefined || id === null || id === '') continue
    const text = String(id)
    if (currentId && text === currentId) continue
    if (seen.has(text)) continue
    seen.add(text)
    picked.push(text)
    if (picked.length >= number) break
  }
  return picked.reverse()
}

/**
 * 收集回复撤回时可用于查 message_id_map 的消息索引候选
 * @param {object} e 事件对象
 * @returns {string[]}
 */
function getQuotedMsgIdxCandidates(e) {
  const candidates = []
  const add = (value) => {
    if (value === undefined || value === null) return
    const text = String(value).trim()
    if (text) candidates.push(text)
  }
  const raw = e?.raw
  const elements = Array.isArray(raw?.msg_elements) ? raw.msg_elements : []
  add(elements[0]?.msg_idx)
  add(e?.ref_msg_idx)
  add(raw?.ref_msg_idx)
  const ext = raw?.message_scene?.ext
  if (Array.isArray(ext)) {
    for (const item of ext) {
      if (typeof item === 'string' && item.startsWith('ref_msg_idx=')) add(item.slice('ref_msg_idx='.length))
    }
  }
  return [...new Set(candidates)]
}

/**
 * 计算目标时间与当前时间的时间差
 * @param {string} dateStr - 目标时间字符串
 * @returns {string} 时间差描述
 */
function timeDiff(dateStr) {
  const target = new Date(dateStr)
  const now = new Date()

  let diff = Math.floor(Math.abs(now - target) / 1000)

  const seconds = diff % 60
  diff = Math.floor(diff / 60)
  const minutes = diff % 60
  diff = Math.floor(diff / 60)
  const hours = diff % 24
  const days = Math.floor(diff / 24)

  const parts = []
  if (days) parts.push(`${days} 天`)
  if (hours) parts.push(`${hours} 小时`)
  if (minutes) parts.push(`${minutes} 分钟`)
  if (seconds) parts.push(`${seconds} 秒`)

  return parts.join(' ') || '0 秒'
}

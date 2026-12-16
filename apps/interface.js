import Redis from '#Redis'
import Config from '#Config'
import QQBotApi, { resolveRawGroupId } from '../model/QQBot/interface.js'
import { mqqapi, laTex, qagent } from '../lib/protocol.js'

function hasValue(target, key) {
  return Boolean(target?.[key])
}

function logWarn(message) {
  try {
    if (typeof logger !== 'undefined') logger.warn?.(message)
  } catch {}
}

/**
 * 读取 JSON 缓存
 * @param {string} key
 */
async function readJsonCache(key) {
  try {
    const raw = await Redis.get(key)
    return raw ? JSON.parse(raw) : null
  } catch {
    return null
  }
}

/**
 * 写入 JSON 缓存
 * @param {string} key
 * @param {unknown} value
 */
async function writeJsonCache(key, value) {
  try {
    await Redis.set(key, JSON.stringify(value), 'EX', 3600)
  } catch (error) {
    logWarn(`[魔族陌][Interface] 写入缓存失败：${error?.message || error}`)
  }
}

/**
 * 从接口返回中取有效数据对象
 * @param {unknown} payload
 * @returns {object|null}
 */
function unwrapDataObject(payload) {
  if (!payload || typeof payload !== 'object') return null
  const body = Object.prototype.hasOwnProperty.call(payload, 'data') ? payload.data : payload
  if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length === 0) return null
  return body
}

if (Config.config.Redis.global) global.Redis = Redis
if (Config.config.interface.enable)
  global.Mozu = {
    mqqapi: mqqapi,
    laTex: laTex,
    qagent
  }

export class MozuInterface extends plugin {
  constructor() {
    super({
      name: 'MozuInterface',
      dsc: '魔族陌:调试接口',
      priority: -Infinity
    })
  }

  async accept(e) {
    if (!['QQBot'].includes(e?.bot?.adapter?.name) || !Config.config.interface.enable) return false
    if (!this.e.group) return false
    try {
      const api = new QQBotApi(e)
      const group_id = resolveRawGroupId(this.e)

      //获取机器人详情
      if (!hasValue(this.e, 'getBotInfo')) {
        this.e.getBotInfo = async () => {
          return await api.getBotInfo()
        }
      }

      //获取用户基本信息
      if (!hasValue(this.e, 'getUserInfo')) {
        this.e.getUserInfo = async (user_id) => {
          return await api.getUserInfo(user_id)
        }
      }

      //生成分享链接
      if (!hasValue(this.e, 'generateUrl')) {
        this.e.generateUrl = async (data) => {
          return await api.generateUrl(data)
        }
      }

      //获取群基本信息
      let groupInfo = await readJsonCache(`Mozu:groupinfo:${group_id}`)
      if (!groupInfo) {
        const payload = await api.getGroupInfo()
        groupInfo = unwrapDataObject(payload)
        if (groupInfo) await writeJsonCache(`Mozu:groupinfo:${group_id}`, groupInfo)
      }

      //获取机器人群内状态
      let groupBotState = await readJsonCache(`Mozu:groupbotstate:${group_id}`)
      if (!groupBotState) {
        const payload = await api.getGroupBotState()
        groupBotState = unwrapDataObject(payload)
        if (groupBotState) await writeJsonCache(`Mozu:groupbotstate:${group_id}`, groupBotState)
      }
      if (['admin', 'owner'].includes(groupBotState?.member_role)) this.e.group.is_admin = true

      if (!hasValue(this.e.group, 'info')) {
        this.e.group.info = {
          ...(groupInfo || {}),
          group_bot_state: groupBotState || null
        }
      }

      //获取群成员列表
      if (!hasValue(this.e.group, 'getMemberList')) {
        this.e.group.getMemberList = async () => {
          return await api.getGroupMemberList()
        }
      }

      //获取群成员信息
      if (!hasValue(this.e.group, 'getMemberInfo')) {
        this.e.group.getMemberInfo = async (openid) => {
          return await api.getGroupMemberInfo(openid)
        }
      }

      //获取入群申请列表
      if (!hasValue(this.e.group, 'getJoinList')) {
        this.e.group.getJoinList = async () => {
          return await api.getGroupJoinList()
        }
      }

      //入群申请审批
      if (!hasValue(this.e.group, 'approve')) {
        this.e.group.approve = async (openid, op, rejectMsg = '', addBlack = false, joinRequestId = '') => {
          return await api.approve(openid, op, rejectMsg, addBlack, joinRequestId)
        }
      }

      //撤回群消息
      if (!hasValue(this.e.group, 'recallMsg')) {
        this.e.group.recallMsg = async (message_id) => {
          return await api.recallMsg(message_id)
        }
      }

      //获取群禁言成员列表
      if (!hasValue(this.e.group, 'getGroupMuteList')) {
        this.e.group.getGroupMuteList = async () => {
          return await api.getGroupMuteInfo()
        }
      }

      //设置群成员禁言
      if (!hasValue(this.e.group, 'muteMember')) {
        this.e.group.muteMember = async (openid, time = 0, obj = []) => {
          return await api.muteMember(openid, time, obj)
        }
      }

      //群成员移除
      if (!hasValue(this.e.group, 'kickMember')) {
        this.e.group.kickMember = async (openid, addBlack = false, openids = []) => {
          return await api.kickMember(openid, addBlack, openids)
        }
      }
    } catch (error) {
      logWarn(`[魔族陌][Interface] 群接口初始化失败：${error?.message || error}`)
    }
    return false
  }
}

Bot.on?.('notice.group.member', async (e) => {
  if (!['QQBot'].includes(e?.bot?.adapter?.name) || !Config.config.interface.enable) return false
  try {
    const group_id = resolveRawGroupId(e)
    const groupInfo = await readJsonCache(`Mozu:groupinfo:${group_id}`)
    if (!groupInfo) return false
    const current = Number(groupInfo.group_member_num)
    const delta = ['increase', 'member.increase'].includes(e.sub_type) ? 1 : -1
    groupInfo.group_member_num = (Number.isFinite(current) ? current : 0) + delta
    await writeJsonCache(`Mozu:groupinfo:${group_id}`, groupInfo)
  } catch (error) {
    logWarn(`[魔族陌][Interface] 更新群人数失败：${error?.message || error}`)
  }
  return false
})

import crypto from 'crypto'
import { evaluate } from 'mathjs'

import Redis from '#Redis'
import Config from '#Config'
import openai from '../ai/openai.js'
import notify from './tools/notify.js'

Redis.defineCommand('xiuxianInit', {
  numberOfKeys: 4,
  lua: `
local id = redis.call('HGET', KEYS[1], ARGV[1])
local created = 0
if not id then
  id = redis.call('INCR', KEYS[3])
  redis.call('HSET', KEYS[1], ARGV[1], id)
  redis.call('HSET', KEYS[2], id, ARGV[1])
  created = 1
end
local infoKey = KEYS[4] .. id
if redis.call('EXISTS', infoKey) == 0 then
  local argv = {}
  for i = 2, #ARGV do argv[#argv + 1] = ARGV[i] end
  redis.call('HSET', infoKey, unpack(argv))
end
return { tonumber(id), created }
`
})

Redis.defineCommand('xiuxianRebindId', {
  numberOfKeys: 3,
  lua: `
local forward = KEYS[1]
local reverse = KEYS[2]
local infoPrefix = KEYS[3]
local id = ARGV[1]
local newOpenid = ARGV[2]
local execute = ARGV[3] == '1'

if redis.call('EXISTS', infoPrefix .. id) == 0 then
  return { 'not_id' }
end
local oldOpenid = redis.call('HGET', reverse, id)
if not oldOpenid then
  return { 'not_bound' }
end
if oldOpenid == newOpenid then
  return { 'same_owner' }
end
local existingId = redis.call('HGET', forward, newOpenid)
if existingId == id then
  return { 'mapping_error' }
end
if redis.call('HGET', forward, oldOpenid) ~= id then
  return { 'mapping_error' }
end
if existingId then
  if redis.call('HGET', reverse, existingId) ~= newOpenid then
    return { 'mapping_error' }
  end
  if redis.call('EXISTS', infoPrefix .. existingId) == 0 then
    return { 'mapping_error' }
  end
end
if not execute then
  return { 'need_confirm', oldOpenid, existingId or '' }
end
if existingId then
  redis.call('HSET', forward, oldOpenid, existingId)
  redis.call('HSET', reverse, existingId, oldOpenid)
else
  redis.call('HDEL', forward, oldOpenid)
end
redis.call('HSET', forward, newOpenid, id)
redis.call('HSET', reverse, id, newOpenid)
return { 'ok', oldOpenid, existingId or '' }
`
})

//玩家信息KEY
const PLAYER_INFO_KEY = 'Mozu:xiuxian:playerInfo'
//玩家背包KEY
const PLAYER_BAG_KEY = 'Mozu:xiuxian:playerBag'
//宗门信息KEY
const SECT_INFO_KEY = 'Mozu:xiuxian:sectInfo'
//兑换码生成/删除/使用互斥锁
const XIUXIAN_CDK_LOCK_KEY = 'Mozu:xiuxian:lock:cdks'

export default {
  /**
   * 初始化玩家
   * @param {string} openid - 玩家原始ID
   * @returns 修仙ID
   */
  async init(openid) {
    const [id, created] = await Redis.xiuxianInit(
      'Mozu:xiuxian:openid:forward',
      'Mozu:xiuxian:openid:reverse',
      'Mozu:xiuxian:openid:counter',
      `${PLAYER_INFO_KEY}:`,
      openid,
      '修为',
      0,
      '灵石',
      0,
      '境界',
      0,
      '称号',
      -1,
      '性别',
      '未设置',
      '宗门ID',
      0,
      '签到次数',
      0,
      '注册时间',
      Math.floor(Date.now() / 1000)
    )
    return {
      event: created ? 'user_init' : 'user_login',
      data: { id: parseInt(id, 10) }
    }
  },

  /**
   * 判断玩家是否存在
   * @param {string} openid
   * @returns 玩家是否存在
   */
  async hasPlayer(openid) {
    const exists = await Redis.hget('Mozu:xiuxian:openid:forward', openid)
    return !!exists
  },

  /**
   * 获取玩家信息
   * @param {number} id - 修仙ID
   * @returns 玩家详细信息
   */
  async getUserInfo(id) {
    const key = `${PLAYER_INFO_KEY}:${id}`
    if ((await Redis.exists(`${PLAYER_INFO_KEY}:${id}`)) === 0) {
      return false
    }
    let [cult, ls, realm, signNum, retreatStartTime, sex, titleIndex, titles, arts, sroot, sectId] = await Redis.hmget(
      key,
      '修为',
      '灵石',
      '境界',
      '签到次数',
      '闭关时间',
      '性别',
      '称号',
      '称号列表',
      '功法列表',
      '灵根',
      '宗门ID'
    )
    cult = parseInt(cult, 10) || 0
    ls = parseInt(ls, 10) || 0
    realm = parseInt(realm, 10) || 0
    signNum = parseInt(signNum, 10) || 0
    retreatStartTime = parseInt(retreatStartTime, 10) || 0
    sectId = parseInt(sectId, 10) || 0
    try {
      const parsedArts = JSON.parse(arts || '[]')
      arts = Array.isArray(parsedArts) ? parsedArts : []
    } catch {
      arts = []
    }
    const srootList = Array.isArray(Config.xiuxian?.sroot?.sroot) ? Config.xiuxian.sroot.sroot : []
    sroot = srootList.find((s) => s.id == sroot)
    try {
      const parsedTitles = JSON.parse(titles || '[]')
      titles = Array.isArray(parsedTitles) ? parsedTitles.filter((item) => item && typeof item === 'object') : []
    } catch {
      titles = []
    }
    titleIndex = parseInt(titleIndex, 10) || -1
    const title =
      titleIndex !== -1
        ? titles[titleIndex - 1]?.title
          ? titles[titleIndex - 1].validTime === 0
            ? titles[titleIndex - 1].title
            : titles[titleIndex - 1].validTime > Math.floor(Date.now() / 1000)
              ? titles[titleIndex - 1].title
              : '无'
          : '无'
        : '无'

    const artsMap = new Map(Config.xiuxian.drop.arts.map((art) => [art.id, art]))

    const addition = {
      art: arts.reduce((addition, id) => {
        const art = artsMap.get(id)
        return addition + (art ? art.addition : 0)
      }, 0),
      sroot: sroot?.addition || 0
    }

    const realmName =
      Config.xiuxian.Realm.Realms.length >= realm
        ? Config.xiuxian.Realm.Realms[realm - 1]?.name || '无'
        : Config.xiuxian.Realm.Realms[Config.xiuxian.Realm.Realms.length - 1].name || '未命名'
    const realmName2 = Config.xiuxian.Realm.Realms[realm]?.name
    const realmNeedExp = Config.xiuxian.Realm.Realms[realm]?.value
      ? Math.max(0, (Config.xiuxian.Realm.Realms[realm]?.value || 0) - cult)
      : -1
    const retreatRunTime = getStringTime(Math.floor(Date.now() / 1000) - retreatStartTime)
    const power = (await this.getPower(id)) || 0

    let sectInfo
    if (sectId !== 0) {
      sectInfo = (await this.getSectInfo(sectId)) || { id: 0 }
    } else {
      sectInfo = {
        id: 0
      }
    }

    const realms = {
      realm: parseInt(realm, 10),
      realmName,
      realmName2,
      realmNeedExp
    }
    const retreat = {
      startTime: retreatStartTime,
      runTime: retreatRunTime,
      profit: getProfit(Math.floor(Date.now() / 1000) - retreatStartTime)
    }

    return {
      cult,
      ls,
      signNum,
      realm: realms,
      sex: sex || '未设置',
      title,
      titles,
      sroot,
      addition,
      sectInfo,
      retreat,
      power
    }
  },

  /**
   * 获取玩家背包信息
   * @param {number} id 修仙ID
   * @returns 玩家背包信息
   */
  async getUserBag(id) {
    const { pills, arts } = Config.xiuxian.drop
    let [pillsData, artsData] = await Redis.hmget(`${PLAYER_BAG_KEY}:${id}`, '丹药', '功法')
    pillsData = JSON.parse(pillsData || '[]')
    artsData = JSON.parse(artsData || '[]')
    const Map = {}
    pills.forEach((item) => {
      Map[item.id] = {
        name: item.name,
        cult: item.cult,
        sell_ls: item.sell_ls
      }
    })
    arts.forEach((item) => {
      Map[item.id] = {
        name: item.name,
        rate: item.rate,
        deduct_cult: item.deduct_cult,
        addition: item.addition,
        sell_ls: item.sell_ls
      }
    })
    pillsData = pillsData
      .filter((item) => Map[item.id] !== undefined)
      .map((item) => ({
        ...item,
        name: Map[item.id].name,
        cult: Map[item.id].cult,
        sell_ls: Map[item.id].sell_ls
      }))
      .sort((a, b) => a.id - b.id)
    artsData = artsData
      .filter((item) => Map[item.id] !== undefined)
      .map((item) => ({
        ...item,
        name: Map[item.id].name,
        rate: Map[item.id].rate,
        deduct_cult: Map[item.id].deduct_cult,
        addition: Map[item.id].addition,
        sell_ls: Map[item.id].sell_ls
      }))
      .sort((a, b) => a.id - b.id)
    return {
      pills: pillsData,
      arts: artsData
    }
  },

  /**
   * 获取宗门信息
   * @param {number} sectId - 修仙宗门ID
   * @returns 宗门信息
   */
  async getSectInfo(sectId) {
    if ((await Redis.exists(`${SECT_INFO_KEY}:${sectId}`)) === 0) {
      return false
    }
    const [name, desc, members, owner, exp, level] = await Redis.hmget(
      `${SECT_INFO_KEY}:${sectId}`,
      '宗门名称',
      '宗门简介',
      '宗门成员',
      '宗门宗主',
      '宗门经验',
      '宗门等级'
    )
    let memberList = []
    if (members) {
      try {
        const parsed = JSON.parse(members)
        if (Array.isArray(parsed)) memberList = parsed
      } catch {}
    }
    const sectLevels = Array.isArray(Config.xiuxian?.sect?.sect_level) ? Config.xiuxian.sect.sect_level : []
    const parsedLevel = parseInt(level, 10) || 1
    const levelNum = Math.min(Math.max(parsedLevel, 1), Math.max(sectLevels.length, 1))
    const nextExp = sectLevels[levelNum]?.up_exp || 0
    const levelConfig = sectLevels[levelNum - 1] || {}
    return {
      id: sectId,
      name: name ?? '',
      desc: desc ?? '',
      member: memberList.length,
      owner: owner ?? '',
      exp: exp ?? '0',
      level: String(levelNum),
      max: levelConfig.memberMax ?? 0,
      nextExp
    }
  },

  /**
   * 计算玩家战力
   * @param {number} id - 修仙ID
   * @returns 玩家战力
   */
  async getPower(id) {
    const key = `${PLAYER_INFO_KEY}:${id}`
    let [cult, realm, sroot, arts] = await Redis.hmget(key, '修为', '境界', '灵根', '功法列表')
    cult = parseInt(cult, 10)
    realm = parseInt(realm, 10) || 0.75
    try {
      const parsedArts = JSON.parse(arts || '[]')
      arts = Array.isArray(parsedArts) ? parsedArts : []
    } catch {
      arts = []
    }
    const artsList = Array.isArray(Config.xiuxian?.drop?.arts) ? Config.xiuxian.drop.arts : []
    const srootList = Array.isArray(Config.xiuxian?.sroot?.sroot) ? Config.xiuxian.sroot.sroot : []
    const artsMap = new Map(artsList.map((art) => [art.id, art]))
    const addition =
      arts.reduce((addition, id) => {
        const art = artsMap.get(id)
        return addition + (art ? art.addition : 0)
      }, 0) + (srootList.find((s) => s.id == sroot)?.addition || 0)
    let power = Math.floor(evaluate(Config.xiuxian.xiuxian.powerFormula, { cult: cult, realm: realm }))
    if (addition) power = Math.floor(power + power * (addition / 100))
    if (cult >= 5000) {
      Redis.zadd('Mozu:xiuxian:random:pvp', power, id)
    } else {
      Redis.zrem('Mozu:xiuxian:random:pvp', id)
    }
    return power
  },

  async recordDayActive(openid) {
    Redis.sadd(`Mozu:xiuxian:active:${gettoday()}`, openid)
  },

  /**
   * 获取修仙玩家数和当天玩家数
   * @returns 修仙玩家数
   */
  async getPlayerCount() {
    const count = await Redis.get('Mozu:xiuxian:openid:counter')
    const countDay = await Redis.scard(`Mozu:xiuxian:active:${gettoday()}`)
    return {
      event: 'get_player_count',
      data: {
        count: count,
        countDay: countDay
      }
    }
  },

  /**
   * 修炼
   * @param {number} id - 修仙ID
   * @param {boolean} isMaster - 是否为主人
   * @returns 修炼结果
   */
  async xiulian(id, isMaster) {
    let [cult, last, retreatStart] = await Redis.hmget(`${PLAYER_INFO_KEY}:${id}`, '修为', '上次修炼时间', '闭关时间')
    cult = parseInt(cult, 10)
    last = parseInt(last, 10)
    retreatStart = parseInt(retreatStart, 10) || 0
    if (retreatStart !== 0) {
      return {
        event: 'in_retreat'
      }
    }
    if (
      Math.floor(Date.now() / 1000) - last <= Config.xiuxian.xiuxian.xiulian &&
      !(isMaster && Config.xiuxian.setting.master_no_cd)
    ) {
      const outTime = Config.xiuxian.xiuxian.xiulian - (Math.floor(Date.now() / 1000) - last)
      return {
        event: 'xiulian_cd',
        data: {
          outTime
        }
      }
    }
    const addcult = crypto.randomInt(Config.xiuxian.xiuxian.mincult, Config.xiuxian.xiuxian.maxcult + 1)
    cult += addcult
    Redis.hmset(`${PLAYER_INFO_KEY}:${id}`, {
      修为: cult,
      上次修炼时间: Math.floor(Date.now() / 1000)
    })
    return {
      event: 'xiulian_end',
      data: {
        cult,
        addcult
      }
    }
  },

  /**
   * 开采
   * @param {number} id - 修仙ID
   * @param {*} isMaster - 是否为主人
   * @returns 开采结果
   */
  async kaicai(id, isMaster) {
    let [ls, last, retreatStart] = await Redis.hmget(`${PLAYER_INFO_KEY}:${id}`, '灵石', '上次开采时间', '闭关时间')
    ls = parseInt(ls, 10)
    last = parseInt(last, 10)
    retreatStart = parseInt(retreatStart, 10) || 0
    if (retreatStart !== 0) {
      return {
        event: 'in_retreat'
      }
    }
    if (
      Math.floor(Date.now() / 1000) - last <= Config.xiuxian.xiuxian.kaicai &&
      !(isMaster && Config.xiuxian.setting.master_no_cd)
    ) {
      const outTime = Config.xiuxian.xiuxian.kaicai - (Math.floor(Date.now() / 1000) - last)
      return {
        event: 'kaicai_cd',
        data: {
          outTime
        }
      }
    }
    let addls = crypto.randomInt(Config.xiuxian.xiuxian.minls, Config.xiuxian.xiuxian.maxls + 1)
    ls += addls
    Redis.hmset(`${PLAYER_INFO_KEY}:${id}`, {
      灵石: ls,
      上次开采时间: Math.floor(Date.now() / 1000)
    })
    return {
      event: 'kaicai_end',
      data: {
        ls,
        addls
      }
    }
  },

  /**
   * 修仙签到
   * @param {number} id - 修仙ID
   * @returns 修仙签到结果
   */
  async sign(id) {
    let [cult, ls, signCount, lastDay] = await Redis.hmget(
      `${PLAYER_INFO_KEY}:${id}`,
      '修为',
      '灵石',
      '签到次数',
      '上次签到时间'
    )
    let { cult: addcult, ls: addls } = Config.xiuxian.xiuxian.sign
    const today = gettoday()
    if (lastDay && lastDay === today) {
      return {
        event: 'is_signed'
      }
    }
    cult = parseInt(cult, 10) + addcult
    ls = parseInt(ls, 10) + addls
    signCount = parseInt(signCount, 10) + 1
    await Redis.hmset(`${PLAYER_INFO_KEY}:${id}`, {
      修为: cult,
      灵石: ls,
      签到次数: signCount,
      上次签到时间: today
    })
    return {
      event: 'sign_in_success',
      data: {
        addcult,
        addls
      }
    }
  },

  /**
   * 境界突破
   * @param {number} id - 修仙ID
   * @param {boolean} upAll - 是否一键突破
   * @returns 突破结果
   */
  async realmUp(id, upAll = false) {
    const retreatStart = parseInt(await Redis.hget(`${PLAYER_INFO_KEY}:${id}`, '闭关时间'), 10) || 0
    if (retreatStart !== 0) {
      return {
        event: 'in_retreat'
      }
    }
    let [cult, realm] = await Redis.hmget('Mozu:xiuxian:playerInfo:' + id, '修为', '境界')
    cult = parseInt(cult, 10)
    realm = parseInt(realm, 10)
    const Realms = Config.xiuxian.Realm.Realms
    if (realm >= Realms.length) {
      return {
        event: 'realm_max'
      }
    }
    if (upAll) {
      let cultAll = 0
      let realmUpFailed = undefined
      let realmUpInfo = []
      while (true) {
        if (realm >= Realms.length) {
          if (realmUpFailed) {
            realmUpInfo.push({
              state: 'failed',
              failed_cult: realmUpFailed.failed_cult,
              count: realmUpFailed.count
            })
            realmUpFailed = undefined
          }
          realmUpInfo.push({
            state: 'realm_max'
          })
          break
        }
        if (cult < Realms[realm].value) {
          if (realmUpFailed) {
            realmUpInfo.push({
              state: 'failed',
              failed_cult: realmUpFailed.failed_cult,
              count: realmUpFailed.count
            })
            realmUpFailed = undefined
          }
          realmUpInfo.push({
            state: 'cult_lack',
            value: Realms[realm].value
          })
          break
        }
        if (crypto.randomInt(1, 101) <= Realms[realm].success) {
          if (realmUpFailed) {
            realmUpInfo.push({
              state: 'failed',
              failed_cult: realmUpFailed.failed_cult,
              count: realmUpFailed.count
            })
            realmUpFailed = undefined
          }
          realm++
          realmUpInfo.push({
            state: 'success',
            realm: Realms[realm - 1].name
          })
        } else {
          const failed_cult = Realms[realm].failed
          cult = cult - failed_cult
          cultAll += failed_cult
          if (!realmUpFailed) {
            realmUpFailed = {
              failed_cult: failed_cult,
              count: 1
            }
          } else {
            realmUpFailed.failed_cult = realmUpFailed.failed_cult + failed_cult
            realmUpFailed.count++
          }
        }
      }
      Redis.hmset(`${PLAYER_INFO_KEY}:${id}`, {
        境界: realm,
        修为: cult
      })
      return {
        event: 'realm_up_all',
        data: {
          realmUpInfo: realmUpInfo,
          cult: cultAll
        }
      }
    } else {
      if (cult >= Realms[realm].value) {
        if (crypto.randomInt(1, 101) <= Realms[realm].success) {
          Redis.hset(`${PLAYER_INFO_KEY}:${id}`, '境界', realm + 1)
          return {
            event: 'realm_up',
            data: {
              state: 'success',
              rate: Realms[realm].success,
              cult: Realms[realm].failed
            }
          }
        } else {
          const cultFailed = cult - Realms[realm].failed
          Redis.hset(`${PLAYER_INFO_KEY}:${id}`, '修为', cultFailed)
          return {
            event: 'realm_up',
            data: {
              state: 'failed',
              rate: Realms[realm].success,
              cult: Realms[realm].failed
            }
          }
        }
      } else {
        return {
          event: 'cult_lack'
        }
      }
    }
  },

  /**
   * 开始闭关
   * @param {number} id - 修仙ID
   * @returns 开始闭关结果
   */
  async startRetreat(id) {
    const retreatStart = parseInt(await Redis.hget(`${PLAYER_INFO_KEY}:${id}`, '闭关时间')) || 0
    if (retreatStart === 0) {
      const time = Math.floor(Date.now() / 1000)
      Redis.hset(`${PLAYER_INFO_KEY}:${id}`, '闭关时间', time)
      Redis.zrem('Mozu:xiuxian:random:pvp', id)
      return {
        event: 'start_retreat',
        data: {
          time
        }
      }
    } else {
      return {
        event: 'in_retreat'
      }
    }
  },

  /**
   * 结束闭关
   * @param {number} id - 修仙ID
   * @returns 结束闭关结果
   */
  async stopRetreat(id) {
    let [cult, retreatStart] = await Redis.hmget(`${PLAYER_INFO_KEY}:${id}`, '修为', '闭关时间')
    cult = parseInt(cult, 10)
    retreatStart = parseInt(retreatStart, 10) || 0
    const time = Math.floor(Date.now() / 1000) - retreatStart
    if (retreatStart === 0) {
      return {
        event: 'not_retreat'
      }
    } else {
      const profit = getProfit(time)
      cult = cult + profit.cult
      Redis.hmset(`${PLAYER_INFO_KEY}:${id}`, {
        修为: cult,
        闭关时间: 0
      })
      this.getPower(id) //刷新战力
      return {
        event: 'end_retreat',
        data: {
          addcult: getProfit(time).cult,
          retreatStart,
          retreatRunTime: getStringTime(time)
        }
      }
    }
  },

  /**
   * 切磋
   * @param {number} id - 发起方修仙ID
   * @param {number} id2 - 被动方修仙ID
   * @param {boolean} isMaster - 是否为主人
   * @returns 切磋结果
   */
  async pvp(id, id2, isMaster) {
    if (id === id2) {
      return {
        event: 'self_pvp'
      }
    }
    if ((await Redis.exists(`${PLAYER_INFO_KEY}:${id2}`)) === 0) {
      return {
        event: 'not_id',
        data: {
          event_id: id2
        }
      }
    }
    let [cult, retreatStart, pvp_cd] = await Redis.hmget(`${PLAYER_INFO_KEY}:${id}`, '修为', '闭关时间', '切磋冷却')
    cult = parseInt(cult, 10)
    retreatStart = parseInt(retreatStart, 10) || 0
    pvp_cd = parseInt(pvp_cd, 10) || 0
    if (retreatStart !== 0) {
      return {
        event: 'in_retreat',
        data: {
          event_id: id
        }
      }
    } else if (cult < 5000) {
      return {
        event: 'cult_lack',
        data: {
          event_id: id,
          cult: cult
        }
      }
    } else if (
      Math.floor(Date.now() / 1000) - pvp_cd <= Config.xiuxian.xiuxian.pvp.atk_cd &&
      !(isMaster && Config.xiuxian.setting.master_no_cd)
    ) {
      return {
        event: 'pvp_cd',
        data: {
          event_id: id,
          pvp_cd: Config.xiuxian.xiuxian.pvp.atk_cd - (Math.floor(Date.now() / 1000) - pvp_cd)
        }
      }
    }
    ;[cult, retreatStart, pvp_cd] = await Redis.hmget(`${PLAYER_INFO_KEY}:${id2}`, '修为', '闭关时间', '被切磋冷却')
    cult = parseInt(cult, 10)
    retreatStart = parseInt(retreatStart, 10) || 0
    pvp_cd = parseInt(pvp_cd, 10) || 0
    if (retreatStart !== 0) {
      return {
        event: 'in_retreat',
        data: {
          event_id: id2
        }
      }
    } else if (cult < 5000) {
      return {
        event: 'lack_cult',
        data: {
          event_id: id2,
          cult: cult
        }
      }
    } else if (
      Math.floor(Date.now() / 1000) - pvp_cd <= Config.xiuxian.xiuxian.pvp.def_cd &&
      !(isMaster && Config.xiuxian.setting.master_no_cd)
    ) {
      return {
        event: 'pvp_cd',
        data: {
          event_id: id2,
          pvp_cd: Config.xiuxian.xiuxian.pvp.def_cd - (Math.floor(Date.now() / 1000) - pvp_cd)
        }
      }
    }
    const powerA = await this.getPower(id)
    const powerB = await this.getPower(id2)
    const baseWinRate = powerA / (powerA + powerB)
    const randomFactor = 0.95 + Math.random() * 0.1
    let finalWinRate = baseWinRate * randomFactor
    finalWinRate = Math.max(0.01, Math.min(0.99, finalWinRate))
    const roll = Math.random()
    const isAWin = roll < finalWinRate
    const cultAddA = crypto.randomInt(1000, 5001)
    const cultAddB = crypto.randomInt(1000, 5001)
    const cultA = parseInt(await Redis.hget(`${PLAYER_INFO_KEY}:${id}`, '修为'), 10)
    const cultB = parseInt(await Redis.hget(`${PLAYER_INFO_KEY}:${id2}`, '修为'), 10)
    if (isAWin) {
      await Redis.hmset(`${PLAYER_INFO_KEY}:${id}`, {
        修为: cultA + cultAddA,
        切磋冷却: Math.floor(Date.now() / 1000)
      })
      await Redis.hmset(`${PLAYER_INFO_KEY}:${id2}`, {
        修为: cultB - cultAddB,
        被切磋冷却: Math.floor(Date.now() / 1000)
      })
    } else {
      await Redis.hmset(`${PLAYER_INFO_KEY}:${id}`, {
        修为: cultA - cultAddA,
        切磋冷却: Math.floor(Date.now() / 1000)
      })
      await Redis.hmset(`${PLAYER_INFO_KEY}:${id2}`, {
        修为: cultB + cultAddB,
        被切磋冷却: Math.floor(Date.now() / 1000)
      })
    }
    return {
      event: 'pvp_end',
      data: {
        winner: isAWin,
        powerA,
        powerB,
        cultA: cultAddA,
        cultB: cultAddB,
        finalWinRate
      }
    }
  },

  /**
   * 随机切磋
   * @param {number} id - 修仙ID
   * @param {*} isMaster - 是否为主人
   * @returns 随机切磋结果
   */
  async pvpRandom(id, isMaster) {
    let [cult, retreatStart, pvp_cd] = await Redis.hmget(`${PLAYER_INFO_KEY}:${id}`, '修为', '闭关时间', '切磋冷却')
    cult = parseInt(cult, 10)
    retreatStart = parseInt(retreatStart, 10) || 0
    pvp_cd = parseInt(pvp_cd, 10) || 0
    if (retreatStart !== 0) {
      return {
        event: 'in_retreat'
      }
    }
    if (cult < 5000) {
      return {
        event: 'cult_lack',
        data: {
          cult: cult
        }
      }
    }
    if (
      Math.floor(Date.now() / 1000) - pvp_cd <= Config.xiuxian.xiuxian.pvp.atk_cd &&
      !(isMaster && Config.xiuxian.setting.master_no_cd)
    ) {
      return {
        event: 'pvp_cd',
        data: {
          pvp_cd: Config.xiuxian.xiuxian.pvp.atk_cd - (Math.floor(Date.now() / 1000) - pvp_cd)
        }
      }
    }
    const now = Math.floor(Date.now() / 1000)
    const result = await Redis.zrange('Mozu:xiuxian:random:pvp', 0, -1, 'WITHSCORES')
    const self_power = await this.getPower(id)
    const candidates = []
    for (let i = 0; i < result.length; i += 2) {
      const candidateId = parseInt(result[i], 10)
      if (!Number.isInteger(candidateId) || candidateId === id) continue
      const score = parseInt(result[i + 1], 10)
      if (!Number.isFinite(score)) continue
      candidates.push({ id: candidateId, score })
    }
    if (!candidates.length) {
      return {
        event: 'player_lack'
      }
    }
    const checkPipeline = Redis.pipeline()
    for (const candidate of candidates) {
      checkPipeline.hmget(`${PLAYER_INFO_KEY}:${candidate.id}`, '修为', '闭关时间', '被切磋冷却')
    }
    const checkResults = await checkPipeline.exec()
    const canBypassCd = isMaster && Config.xiuxian.setting.master_no_cd
    const eligible = candidates.filter((candidate, index) => {
      const data = checkResults[index]?.[1]
      if (!Array.isArray(data)) return false
      const [cultRaw, retreatRaw, defCdRaw] = data
      const targetCult = parseInt(cultRaw, 10) || 0
      const targetRetreat = parseInt(retreatRaw, 10) || 0
      const targetDefCd = parseInt(defCdRaw, 10) || 0
      if (targetRetreat !== 0) return false
      if (targetCult < 5000) return false
      if (now - targetDefCd <= Config.xiuxian.xiuxian.pvp.def_cd && !canBypassCd) return false
      return true
    })
    if (!eligible.length) {
      return {
        event: 'player_lack'
      }
    }
    const playerEntries = eligible.flatMap((candidate) => [candidate.id, candidate.score])
    let randomPlayer = null
    let left = 0
    let right = playerEntries.length / 2 - 1
    let matchedIndex = -1
    if (self_power <= playerEntries[1]) {
      randomPlayer = [playerEntries[0], playerEntries[1]]
      matchedIndex = 0
    } else if (self_power >= playerEntries[playerEntries.length - 1]) {
      const lastIdx = playerEntries.length - 2
      randomPlayer = [playerEntries[lastIdx], playerEntries[lastIdx + 1]]
      matchedIndex = lastIdx / 2
    } else {
      while (left <= right) {
        const mid = Math.floor((left + right) / 2)
        const idx = mid * 2
        const score = playerEntries[idx + 1]
        if (score === self_power) {
          randomPlayer = [playerEntries[idx], score]
          matchedIndex = mid
          break
        }
        if (score < self_power) {
          left = mid + 1
        } else {
          right = mid - 1
        }
      }
    }
    if (!randomPlayer) {
      if (right < 0) {
        randomPlayer = [playerEntries[0], playerEntries[1]]
        matchedIndex = 0
      } else if (left >= playerEntries.length / 2) {
        const lastIdx = playerEntries.length - 2
        randomPlayer = [playerEntries[lastIdx], playerEntries[lastIdx + 1]]
        matchedIndex = lastIdx / 2
      } else {
        const lIdx = left * 2
        const rIdx = right * 2
        const lScore = playerEntries[lIdx + 1]
        const rScore = playerEntries[rIdx + 1]
        if (Math.abs(lScore - self_power) < Math.abs(rScore - self_power)) {
          randomPlayer = [playerEntries[lIdx], lScore]
          matchedIndex = left
        } else {
          randomPlayer = [playerEntries[rIdx], rScore]
          matchedIndex = right
        }
      }
    }
    let selectedPlayer = null
    if (matchedIndex >= 0) {
      const randomOffset = Math.floor(Math.random() * 21) - 10
      const newIndex = matchedIndex + randomOffset
      const totalPairs = playerEntries.length / 2

      let startIdx = Math.max(0, newIndex - 5)
      let endIdx = Math.min(totalPairs - 1, newIndex + 4)

      if (newIndex - startIdx < 5) {
        endIdx = Math.min(totalPairs - 1, endIdx + (5 - (newIndex - startIdx)))
      }
      if (endIdx - newIndex < 4) {
        startIdx = Math.max(0, startIdx - (4 - (endIdx - newIndex)))
      }
      const playersInRange = []
      for (let i = startIdx; i <= endIdx; i++) {
        const idx = i * 2
        playersInRange.push({
          id: playerEntries[idx],
          score: playerEntries[idx + 1]
        })
      }
      const randomIndex = Math.floor(Math.random() * playersInRange.length)
      selectedPlayer = playersInRange[randomIndex]
    }
    if (!selectedPlayer || !Number.isFinite(selectedPlayer.score)) {
      return {
        event: 'player_lack'
      }
    }
    const baseWinRate = self_power / (self_power + selectedPlayer.score)
    const randomFactor = 0.95 + Math.random() * 0.1
    let finalWinRate = baseWinRate * randomFactor
    finalWinRate = Math.max(0.01, Math.min(0.99, finalWinRate))
    const roll = Math.random()
    const isSelfWin = roll < finalWinRate
    const cultAddSelf = crypto.randomInt(1000, 5001)
    const cultAddRandom = crypto.randomInt(1000, 5001)
    const self_cult = parseInt(await Redis.hget(`${PLAYER_INFO_KEY}:${id}`, '修为'), 10)
    const random_cult = parseInt(await Redis.hget(`${PLAYER_INFO_KEY}:${selectedPlayer.id}`, '修为'), 10)
    if (isSelfWin) {
      await Redis.hmset(`${PLAYER_INFO_KEY}:${id}`, {
        修为: self_cult + cultAddSelf,
        切磋冷却: Math.floor(Date.now() / 1000),
        切磋次数: (parseInt(await Redis.hget(`${PLAYER_INFO_KEY}:${id}`, '切磋次数'), 10) || 0) + 1
      })
      await Redis.hmset(`${PLAYER_INFO_KEY}:${selectedPlayer.id}`, {
        修为: random_cult - cultAddRandom,
        被切磋冷却: Math.floor(Date.now() / 1000)
      })
    } else {
      await Redis.hmset(`${PLAYER_INFO_KEY}:${id}`, {
        修为: self_cult - cultAddSelf,
        切磋冷却: Math.floor(Date.now() / 1000)
      })
      await Redis.hmset(`${PLAYER_INFO_KEY}:${selectedPlayer.id}`, {
        修为: random_cult + cultAddRandom,
        被切磋冷却: Math.floor(Date.now() / 1000)
      })
    }
    await Promise.all([this.getPower(id), this.getPower(selectedPlayer.id)]) //刷新战力
    return {
      event: 'pvp_end',
      data: {
        winner: isSelfWin,
        self_power,
        random_id: selectedPlayer.id,
        random_power: selectedPlayer.score,
        cultAddSelf,
        cultAddRandom,
        finalWinRate
      }
    }
  },

  /**
   * 获取修仙排行榜
   * @param {string} type - 修仙排行榜类型
   * @param {number} id - 修仙ID
   * @returns 修仙排行榜名单
   */
  async getRank(type, id) {
    const pipeline = Redis.pipeline()
    const idNum = parseInt(await Redis.get('Mozu:xiuxian:openid:counter'))
    switch (type) {
      case '修为':
      case '灵石':
        for (let i = 1; i <= idNum; i++) {
          pipeline.hmget(`${PLAYER_INFO_KEY}:${i}`, type, '称号', '称号列表')
        }
        break
      case '战力':
        for (let i = 1; i <= idNum; i++) {
          pipeline.hmget(`${PLAYER_INFO_KEY}:${i}`, '修为', '境界', '称号', '称号列表', '功法列表', '灵根')
        }
        break
      case '闭关':
        for (let i = 1; i <= idNum; i++) {
          pipeline.hmget(`${PLAYER_INFO_KEY}:${i}`, '闭关时间', '称号', '称号列表')
        }
        break
      case '签到':
      case '切磋':
        for (let i = 1; i <= idNum; i++) {
          pipeline.hmget(`${PLAYER_INFO_KEY}:${i}`, type + '次数', '称号', '称号列表')
        }
        break
    }
    const results = await pipeline.exec()
    const players = []
    switch (type) {
      case '修为':
      case '灵石':
        for (let i = 1; i <= idNum; i++) {
          const value = parseInt(results[i - 1][1][0], 10)
          const titleIndex = parseInt(results[i - 1][1][1], 10) || 0
          const titles = JSON.parse(results[i - 1][1][2] || '[]')
          const title =
            titleIndex !== -1
              ? titles[titleIndex - 1]?.title
                ? titles[titleIndex - 1].validTime === 0
                  ? titles[titleIndex - 1].title
                  : titles[titleIndex - 1].validTime > Math.floor(Date.now() / 1000)
                    ? titles[titleIndex - 1].title
                    : '无'
                : '无'
              : '无'
          if (value > 0) {
            players.push({
              id: i,
              value: value,
              title: title
            })
          }
        }
        break
      case '战力':
        const artsMap = new Map(Config.xiuxian.drop.arts.map((art) => [art.id, art]))
        for (let i = 1; i <= idNum; i++) {
          const cult = parseInt(results[i - 1][1][0], 10)
          const realm = parseInt(results[i - 1][1][1], 10) || 0.75
          const arts = JSON.parse(results[i - 1][1][4] || '[]')
          const addition =
            arts.reduce((addition, id) => {
              const art = artsMap.get(id)
              return addition + (art ? art.addition : 0)
            }, 0) + (Config.xiuxian.sroot.sroot.find((s) => s.id == results[i - 1][1][5])?.addition || 0)
          const power = Math.floor(evaluate(Config.xiuxian.xiuxian.powerFormula, { cult: cult, realm: realm }))
          const value = Math.floor(power + power * (addition / 100))
          const titleIndex = parseInt(results[i - 1][1][2], 10) || 0
          const titles = JSON.parse(results[i - 1][1][3] || '[]')
          const title =
            titleIndex !== -1
              ? titles[titleIndex - 1]?.title
                ? titles[titleIndex - 1].validTime === 0
                  ? titles[titleIndex - 1].title
                  : titles[titleIndex - 1].validTime > Math.floor(Date.now() / 1000)
                    ? titles[titleIndex - 1].title
                    : '无'
                : '无'
              : '无'
          if (value > 0) {
            players.push({
              id: i,
              value: value,
              title: title
            })
          }
        }
        break
      case '闭关':
        const time = Math.floor(Date.now() / 1000)
        for (let i = 1; i <= idNum; i++) {
          const retreat = parseInt(results[i - 1][1][0], 10)
          const titleIndex = parseInt(results[i - 1][1][1], 10) || 0
          const titles = JSON.parse(results[i - 1][1][2] || '[]')
          const title =
            titleIndex !== -1
              ? titles[titleIndex - 1]?.title
                ? titles[titleIndex - 1].validTime === 0
                  ? titles[titleIndex - 1].title
                  : titles[titleIndex - 1].validTime > Math.floor(Date.now() / 1000)
                    ? titles[titleIndex - 1].title
                    : '无'
                : '无'
              : '无'
          if (retreat > 0) {
            const value = time - retreat
            players.push({
              id: i,
              value: value,
              title: title
            })
          }
        }
        break
      case '签到':
      case '切磋':
        for (let i = 1; i <= idNum; i++) {
          const value = parseInt(results[i - 1][1][0], 10)
          const titleIndex = parseInt(results[i - 1][1][1], 10) || 0
          const titles = JSON.parse(results[i - 1][1][2] || '[]')
          const title =
            titleIndex !== -1
              ? titles[titleIndex - 1]?.title
                ? titles[titleIndex - 1].validTime === 0
                  ? titles[titleIndex - 1].title
                  : titles[titleIndex - 1].validTime > Math.floor(Date.now() / 1000)
                    ? titles[titleIndex - 1].title
                    : '无'
                : '无'
              : '无'
          if (value > 0) {
            players.push({
              id: i,
              value: value,
              title: title
            })
          }
        }
        break
    }
    players.sort((a, b) => b.value - a.value)
    const top10Players = players.slice(0, 10)
    const allRanks = top10Players.map((player, index) => ({
      rank: index + 1,
      id: player.id,
      value: player.value,
      title: player.title
    }))
    const targetPlayer = players.find((p) => p.id === id)
    if (!targetPlayer) {
      return {
        event: 'success',
        data: {
          ranks: allRanks
        }
      }
    }
    const rank = players.findIndex((p) => p.id === id) + 1
    return {
      event: 'success',
      data: {
        rank: rank,
        ranks: allRanks,
        value: targetPlayer.value
      }
    }
  },

  /**
   * 猎杀妖兽
   * @param {number} id - 修仙ID
   * @param {Object} beastInfo - 妖兽信息
   * @param {boolean} isMaster - 是否为主人
   * @returns 猎杀妖兽结果
   */
  async huntBeast(id, beastInfo, isMaster) {
    let [cult, ls, last, retreatStart] = await Redis.hmget(
      `${PLAYER_INFO_KEY}:${id}`,
      '修为',
      '灵石',
      '上次猎杀妖兽时间',
      '闭关时间'
    )
    cult = parseInt(cult, 10)
    ls = parseInt(ls, 10)
    last = parseInt(last, 10) || 0
    retreatStart = parseInt(retreatStart, 10) || 0
    if (retreatStart !== 0) {
      return {
        event: 'in_retreat'
      }
    }
    if (
      Math.floor(Date.now() / 1000) - last <= Config.xiuxian.beast.huntBeastCD &&
      !(isMaster && Config.xiuxian.setting.master_no_cd)
    ) {
      const outTime = Config.xiuxian.beast.huntBeastCD - (Math.floor(Date.now() / 1000) - last)
      return {
        event: 'hunt_beast_cd',
        data: {
          outTime
        }
      }
    }
    const power = await this.getPower(id)
    const baseWinRate = power / (power + beastInfo.power)
    const randomFactor = 0.95 + Math.random() * 0.1
    let finalWinRate = baseWinRate * randomFactor
    finalWinRate = Math.max(0.01, Math.min(0.99, finalWinRate))
    const roll = Math.random()
    const isWin = roll < finalWinRate
    if (isWin) {
      cult += beastInfo.reward.cult
      ls += beastInfo.reward.ls
      Redis.hmset(`${PLAYER_INFO_KEY}:${id}`, {
        修为: cult,
        灵石: ls,
        上次猎杀妖兽时间: Math.floor(Date.now() / 1000)
      })
      return {
        event: 'hunt_beast',
        data: {
          state: 'success',
          winRate: (finalWinRate * 100).toFixed(2)
        }
      }
    } else {
      cult = Math.max(0, cult - beastInfo.punishment.cult)
      Redis.hmset(`${PLAYER_INFO_KEY}:${id}`, {
        修为: cult,
        上次猎杀妖兽时间: Math.floor(Date.now() / 1000)
      })
      return {
        event: 'hunt_beast',
        data: {
          state: 'failure',
          winRate: (finalWinRate * 100).toFixed(2)
        }
      }
    }
  },

  /**
   * 探索秘境
   * @param {number} id - 修仙ID
   * @param {Object} secretRealmInfo 秘境信息
   * @param {number} count - 探索次数
   * @returns 探索秘境结果
   */
  async exploreSecretRealm(id, secretRealmInfo, count = 1) {
    const limitRealm = Config.xiuxian.drop.secretRealm_limit[secretRealmInfo.level] || 0
    let [ls, realm, retreatStart] = await Redis.hmget(`${PLAYER_INFO_KEY}:${id}`, '灵石', '境界', '闭关时间')
    ls = parseInt(ls, 10)
    realm = parseInt(realm, 10)
    retreatStart = parseInt(retreatStart, 10) || 0
    if (retreatStart !== 0) {
      return {
        event: 'in_retreat'
      }
    }
    if (realm < limitRealm) {
      return {
        event: 'limit_realm'
      }
    }
    if (ls < secretRealmInfo.cost_ls * count) {
      return {
        event: 'lack_ls',
        data: {
          need_ls: secretRealmInfo.cost_ls * count
        }
      }
    }
    let pills = []
    let arts = []
    const pillPool = Array.isArray(secretRealmInfo.pills) ? secretRealmInfo.pills.filter(Boolean) : []
    const artPool = Array.isArray(secretRealmInfo.arts) ? secretRealmInfo.arts.filter(Boolean) : []
    const dropRateRaw = Number(secretRealmInfo.drop_rate)
    const dropRate = Number.isFinite(dropRateRaw) ? Math.min(100, Math.max(0, dropRateRaw)) : 0
    const cost = secretRealmInfo.cost_ls * count
    const newLs = ls - cost
    for (let i = 0; i < count; i++) {
      if (crypto.randomInt(1, 101) > dropRate) continue
      const preferPill = crypto.randomInt(1, 101) <= 70
      if (preferPill && pillPool.length) {
        pills.push(pillPool[crypto.randomInt(0, pillPool.length)])
      } else if (artPool.length) {
        arts.push(artPool[crypto.randomInt(0, artPool.length)])
      } else if (pillPool.length) {
        pills.push(pillPool[crypto.randomInt(0, pillPool.length)])
      }
    }
    const playerKey = `${PLAYER_INFO_KEY}:${id}`
    const bagKey = `${PLAYER_BAG_KEY}:${id}`
    if (pills.length !== 0 || arts.length !== 0) {
      const bagType = await Redis.type(bagKey)
      if (bagType !== 'none' && bagType !== 'hash') throw new Error('背包数据格式异常')
      let [pillsData, artsData] = await Redis.hmget(bagKey, '丹药', '功法')
      const parseBag = (raw) => {
        try {
          const parsed = JSON.parse(raw || '[]')
          return Array.isArray(parsed) ? parsed.filter((item) => item && typeof item === 'object') : []
        } catch {
          return []
        }
      }
      pillsData = parseBag(pillsData)
      artsData = parseBag(artsData)
      for (const pill of pills) {
        const pillData = pillsData.find((p) => p.id === pill.id)
        if (pillData) {
          pillData.count = pillData.count + 1
        } else {
          pillsData.push({ id: pill.id, count: 1 })
        }
      }
      for (const art of arts) {
        const artData = artsData.find((a) => a.id === art.id)
        if (artData) {
          artData.count = artData.count + 1
        } else {
          artsData.push({ id: art.id, count: 1 })
        }
      }
      const results = await Redis.multi()
        .hset(playerKey, '灵石', newLs)
        .hmset(bagKey, {
          丹药: JSON.stringify(pillsData),
          功法: JSON.stringify(artsData)
        })
        .exec()
      if (!Array.isArray(results)) throw new Error('秘境奖励写入失败')
      const failed = results.find((item) => Array.isArray(item) && item[0])
      if (failed) throw failed[0]
    } else {
      await Redis.hset(playerKey, '灵石', newLs)
    }
    return {
      event: 'explore_secret_realm',
      data: {
        need_ls: cost,
        pills: pills,
        arts: arts
      }
    }
  },

  /**
   * 使用丹药
   * @param {number} id - 修仙ID
   * @param {number} pillId - 丹药ID
   * @param {number} count - 使用数量
   * @param {boolean} pillAll - 使用全部
   * @returns 使用丹药结果
   */
  async usePill(id, pillId, count = 1, pillAll = false) {
    let [cult, retreatStart] = await Redis.hmget(`${PLAYER_INFO_KEY}:${id}`, '修为', '闭关时间')
    cult = parseInt(cult, 10)
    retreatStart = parseInt(retreatStart, 10) || 0
    if (retreatStart !== 0) {
      return {
        event: 'in_retreat'
      }
    }
    if (pillAll) {
      const pillsData = (await this.getUserBag(id)).pills
      let usePills = []
      const addcult = pillsData.reduce((acc, item) => {
        usePills.push({
          id: item.id,
          name: item.name,
          cultAll: item.cult * item.count,
          count: item.count
        })
        return (acc += item.cult * item.count)
      }, 0)
      Redis.hset(`${PLAYER_BAG_KEY}:${id}`, '丹药', '[]')
      Redis.hset(`${PLAYER_INFO_KEY}:${id}`, '修为', cult + addcult)
      return {
        event: 'use_pill_all',
        data: {
          addcult: addcult,
          usePills: usePills.sort((a, b) => a.id - b.id)
        }
      }
    } else {
      const pills = Config.xiuxian.drop.pills
      const pillsData = JSON.parse((await Redis.hget(`${PLAYER_BAG_KEY}:${id}`, '丹药')) || '[]')
      const pill = pillsData.find((p) => p.id === pillId)
      if (pill) {
        const pillInfo = pills.find((p) => p.id === pill.id)
        if (pillInfo) {
          if (pill.count >= count) {
            pill.count = pill.count - count
            const addcult = count * pillInfo.cult
            if (pill.count === 0) {
              const index = pillsData.findIndex((p) => p.id === pill.id)
              pillsData.splice(index, 1)
            }
            Redis.hset(`${PLAYER_BAG_KEY}:${id}`, '丹药', JSON.stringify(pillsData))
            Redis.hset(`${PLAYER_INFO_KEY}:${id}`, '修为', cult + addcult)
            return {
              event: 'use_pill',
              data: {
                addcult: addcult,
                count: pill.count,
                pill: pillInfo
              }
            }
          } else {
            return {
              event: 'lack_pill_count',
              data: {
                pill: { ...pillInfo, count: pill.count }
              }
            }
          }
        } else {
          return {
            event: 'no_pill'
          }
        }
      } else {
        return {
          event: 'no_pill'
        }
      }
    }
  },

  /**
   * 出售丹药
   * @param {number} id - 修仙ID
   * @param {number} pillId - 丹药ID
   * @param {number} count - 出售数量
   * @param {boolean} pillAll - 出售全部
   * @returns 出售丹药结果
   */
  async sellPill(id, pillId, count = 1, pillAll = false) {
    let [ls, retreatStart] = await Redis.hmget(`${PLAYER_INFO_KEY}:${id}`, '灵石', '闭关时间')
    ls = parseInt(ls, 10)
    retreatStart = parseInt(retreatStart, 10) || 0
    if (retreatStart !== 0) {
      return {
        event: 'in_retreat'
      }
    }
    if (pillAll) {
      const pillsData = (await this.getUserBag(id)).pills
      let sellPills = []
      const addls = pillsData.reduce((acc, item) => {
        sellPills.push({
          id: item.id,
          name: item.name,
          lsAll: item.sell_ls * item.count,
          count: item.count
        })
        return (acc += item.sell_ls * item.count)
      }, 0)
      Redis.hset(`${PLAYER_BAG_KEY}:${id}`, '丹药', '[]')
      Redis.hset(`${PLAYER_INFO_KEY}:${id}`, '灵石', ls + addls)
      return {
        event: 'sell_pill_all',
        data: {
          addls: addls,
          sellPills: sellPills.sort((a, b) => a.id - b.id)
        }
      }
    } else {
      const pills = Config.xiuxian.drop.pills
      const pillsData = JSON.parse((await Redis.hget(`${PLAYER_BAG_KEY}:${id}`, '丹药')) || '[]')
      const pill = pillsData.find((p) => p.id === pillId)
      if (pill) {
        const pillInfo = pills.find((p) => p.id === pill.id)
        if (pillInfo) {
          if (pill.count >= count) {
            pill.count = pill.count - count
            const addls = count * pillInfo.sell_ls
            if (pill.count === 0) {
              const index = pillsData.findIndex((p) => p.id === pill.id)
              pillsData.splice(index, 1)
            }
            Redis.hset(`${PLAYER_BAG_KEY}:${id}`, '丹药', JSON.stringify(pillsData))
            Redis.hset(`${PLAYER_INFO_KEY}:${id}`, '灵石', ls + addls)
            return {
              event: 'sell_pill',
              data: {
                addls: addls,
                count: pill.count,
                pill: pillInfo
              }
            }
          } else {
            return {
              event: 'lack_pill_count',
              data: {
                pill: { ...pillInfo, count: pill.count }
              }
            }
          }
        } else {
          return {
            event: 'no_pill'
          }
        }
      } else {
        return {
          event: 'no_pill'
        }
      }
    }
  },

  /**
   * 学习功法
   * @param {number} id - 修仙ID
   * @param {number} artId - 功法ID
   * @param {boolean} artAll - 一键学习功法
   * @returns 学习功法结果
   */
  async learnArt(id, artId, artAll = false) {
    let [cult, arts, retreatStart] = await Redis.hmget(`${PLAYER_INFO_KEY}:${id}`, '修为', '功法列表', '闭关时间')
    cult = parseInt(cult, 10)
    arts = new Set(JSON.parse(arts || '[]'))
    retreatStart = parseInt(retreatStart, 10) || 0
    if (retreatStart !== 0) {
      return {
        event: 'in_retreat'
      }
    }
    if (artAll) {
      const artsData = JSON.parse((await Redis.hget(`${PLAYER_BAG_KEY}:${id}`, '功法')) || '[]')
      let haslearnArts = []
      let learnArts = []
      let learnArtsIns = []
      let deduct_cult = 0
      for (const art of [...artsData]) {
        if (arts.has(art.id)) {
          haslearnArts.push(art.id)
        } else {
          const artInfo = Config.xiuxian.drop.arts.find((a) => a.id === art.id)
          if (!artInfo) continue
          let count = art.count
          for (let i = 0; i < art.count; i++) {
            count--
            if (crypto.randomInt(1, 101) <= artInfo.rate) {
              arts.add(art.id)
              learnArts.push({
                id: art.id,
                addition: artInfo.addition
              })
              break
            } else {
              learnArtsIns.push({
                id: art.id,
                count: 1,
                deduct_cult: artInfo.deduct_cult
              })
              deduct_cult += artInfo.deduct_cult
            }
          }
          if (count === 0) {
            const index = artsData.findIndex((a) => a.id === art.id)
            artsData.splice(index, 1)
          } else {
            const artData = artsData.find((a) => a.id === art.id)
            artData.count = count
          }
        }
      }
      Redis.hmset(`${PLAYER_INFO_KEY}:${id}`, {
        功法列表: JSON.stringify([...arts]),
        修为: cult - deduct_cult
      })
      Redis.hset(`${PLAYER_BAG_KEY}:${id}`, '功法', JSON.stringify(artsData))
      return {
        event: 'learn_art_all',
        data: {
          haslearnArts: haslearnArts.sort((a, b) => a.id - b.id),
          learnArts: learnArts.sort((a, b) => a.id - b.id),
          learnArtsIns: learnArtsIns.sort((a, b) => a.id - b.id)
        }
      }
    } else {
      if (arts.has(artId)) {
        return {
          event: 'learned_art'
        }
      }
      const artsData = JSON.parse((await Redis.hget(`${PLAYER_BAG_KEY}:${id}`, '功法')) || '[]')
      const artData = artsData.find((a) => a.id === artId)
      if (artData) {
        artData.count = artData.count - 1
        const artInfo = Config.xiuxian.drop.arts.find((a) => a.id === artData.id)
        if (artInfo) {
          let state
          if (crypto.randomInt(1, 101) <= artInfo.rate) {
            arts.add(artId)
            state = true
            Redis.hset(`${PLAYER_INFO_KEY}:${id}`, '功法列表', JSON.stringify([...arts]))
          } else {
            state = false
            Redis.hset(`${PLAYER_INFO_KEY}:${id}`, '修为', cult - artInfo.deduct_cult)
          }
          Redis.hset(`${PLAYER_BAG_KEY}:${id}`, '功法', JSON.stringify(artsData))
          return {
            event: 'learn_art',
            data: {
              state,
              artInfo
            }
          }
        } else {
          return {
            event: 'no_art'
          }
        }
      } else {
        return {
          event: 'no_art'
        }
      }
    }
  },

  /**
   * 出售功法
   * @param {number} id - 修仙ID
   * @param {number} artId - 功法ID
   * @param {number} count - 出售数量
   * @param {boolean} artAll - 出售全部
   * @returns 出售功法结果
   */
  async sellArt(id, artId, count = 1, artAll = false) {
    let [ls, retreatStart] = await Redis.hmget(`${PLAYER_INFO_KEY}:${id}`, '灵石', '闭关时间')
    ls = parseInt(ls, 10)
    retreatStart = parseInt(retreatStart, 10) || 0
    if (retreatStart !== 0) {
      return {
        event: 'in_retreat'
      }
    }
    if (artAll) {
      const artsData = (await this.getUserBag(id)).arts
      let sellArt = []
      const addls = artsData.reduce((acc, item) => {
        sellArt.push({
          id: item.id,
          name: item.name,
          lsAll: item.sell_ls * item.count,
          count: item.count
        })
        return (acc += item.sell_ls * item.count)
      }, 0)
      Redis.hset(`${PLAYER_BAG_KEY}:${id}`, '功法', '[]')
      Redis.hset(`${PLAYER_INFO_KEY}:${id}`, '灵石', ls + addls)
      return {
        event: 'sell_art_all',
        data: {
          addls: addls,
          sellArts: sellArt.sort((a, b) => a.id - b.id)
        }
      }
    } else {
      const arts = Config.xiuxian.drop.arts
      const artsData = JSON.parse((await Redis.hget(`${PLAYER_BAG_KEY}:${id}`, '功法')) || '[]')
      const art = artsData.find((p) => p.id === artId)
      if (art) {
        const artInfo = arts.find((p) => p.id === art.id)
        if (artInfo) {
          if (art.count >= count) {
            art.count = art.count - count
            const addls = count * artInfo.sell_ls
            if (art.count === 0) {
              const index = artsData.findIndex((p) => p.id === art.id)
              artsData.splice(index, 1)
            }
            Redis.hset(`${PLAYER_BAG_KEY}:${id}`, '功法', JSON.stringify(artsData))
            Redis.hset(`${PLAYER_INFO_KEY}:${id}`, '灵石', ls + addls)
            return {
              event: 'sell_art',
              data: {
                addls: addls,
                count: art.count,
                art: artInfo
              }
            }
          } else {
            return {
              event: 'lack_art_count',
              data: {
                art: { ...artInfo, count: art.count }
              }
            }
          }
        } else {
          return {
            event: 'no_art'
          }
        }
      } else {
        return {
          event: 'no_art'
        }
      }
    }
  },

  /**
   * 获取灵根
   * @param {number} id - 修仙ID
   * @returns 获取灵根结果
   */
  async obtainSroot(id) {
    let [ls, sroot, retreatStart] = await Redis.hmget(`${PLAYER_INFO_KEY}:${id}`, '灵石', '灵根', '闭关时间')
    ls = parseInt(ls, 10)
    sroot = parseInt(sroot, 10) || 0
    retreatStart = parseInt(retreatStart, 10) || 0
    if (retreatStart !== 0) {
      return {
        event: 'in_retreat'
      }
    }
    if (!sroot) {
      if (ls >= Config.xiuxian.sroot.obtain_sroot_ls) {
        const srootList = Config.xiuxian.sroot.sroot.filter((item) => item.level === 'five_elements')
        sroot = srootList[crypto.randomInt(0, srootList.length)]
        Redis.hmset(`${PLAYER_INFO_KEY}:${id}`, {
          灵石: ls - Config.xiuxian.sroot.obtain_sroot_ls,
          灵根: sroot.id
        })
        return {
          event: 'obtain_sroot',
          data: {
            sroot: sroot
          }
        }
      } else {
        return {
          event: 'lack_ls'
        }
      }
    } else {
      return {
        event: 'is_sroot'
      }
    }
  },

  /**
   * 洗灵根
   * @param {number} id - 修仙ID
   * @param {number} count - 洗灵根次数
   * @returns 洗灵根结果
   */
  async washSroot(id, count = 1) {
    let [ls, sroot, washsroot, retreatStart] = await Redis.hmget(
      `${PLAYER_INFO_KEY}:${id}`,
      '灵石',
      '灵根',
      '洗灵根',
      '闭关时间'
    )
    ls = parseInt(ls, 10)
    sroot = parseInt(sroot, 10) || 0
    washsroot = JSON.parse(washsroot || '[]')
    retreatStart = parseInt(retreatStart, 10) || 0
    if (retreatStart !== 0) {
      return {
        event: 'in_retreat'
      }
    }
    if (sroot) {
      if (!washsroot.length) {
        if (ls >= Config.xiuxian.sroot.wash_sroot_ls * count) {
          const srootList = Config.xiuxian.sroot.sroot
          for (let i = 0; i < count; i++) {
            const random = crypto.randomInt(1, 101)
            const pushSroot = function (level) {
              const randomSrootList = srootList.filter((item) => item.level === level)
              if (!randomSrootList.length) return false
              washsroot.push(randomSrootList[crypto.randomInt(0, randomSrootList.length)])
              return true
            }
            if (random <= Config.xiuxian.sroot.root_drop.five_elements) {
              pushSroot('five_elements')
            } else if (
              random <=
              Config.xiuxian.sroot.root_drop.five_elements + Config.xiuxian.sroot.root_drop.advanced
            ) {
              pushSroot('advanced')
            } else if (
              random <=
              Config.xiuxian.sroot.root_drop.five_elements +
                Config.xiuxian.sroot.root_drop.advanced +
                Config.xiuxian.sroot.root_drop.supreme
            ) {
              pushSroot('supreme')
            } else if (
              random <=
              Config.xiuxian.sroot.root_drop.five_elements +
                Config.xiuxian.sroot.root_drop.advanced +
                Config.xiuxian.sroot.root_drop.supreme +
                Config.xiuxian.sroot.root_drop.mozumo
            ) {
              pushSroot('mozumo')
            }
          }
          Redis.hmset(`${PLAYER_INFO_KEY}:${id}`, {
            灵石: ls - Config.xiuxian.sroot.wash_sroot_ls * count,
            洗灵根: JSON.stringify(washsroot)
          })
          return {
            event: 'wash_sroot',
            data: {
              sroot: Config.xiuxian.sroot.sroot.find((s) => s.id == sroot),
              washsroot: washsroot
            }
          }
        } else {
          return {
            event: 'lack_ls'
          }
        }
      } else {
        return {
          event: 'select_sroot',
          data: {
            sroot: Config.xiuxian.sroot.sroot.find((s) => s.id == sroot),
            washsroot: washsroot
          }
        }
      }
    } else {
      return {
        event: 'not_sroot'
      }
    }
  },

  /**
   * 替换灵根
   * @param {number} id - 修仙ID
   * @param {number} srootIndex - 选择灵根索引
   * @returns 替换灵根结果
   */
  async replaceSroot(id, srootIndex) {
    let [sroot, washsroot, retreatStart] = await Redis.hmget(`${PLAYER_INFO_KEY}:${id}`, '灵根', '洗灵根', '闭关时间')
    sroot = parseInt(sroot, 10) || 0
    washsroot = JSON.parse(washsroot || '[]')
    retreatStart = parseInt(retreatStart, 10) || 0
    if (retreatStart !== 0) {
      return {
        event: 'in_retreat'
      }
    }
    if (sroot) {
      if (washsroot.length) {
        if (srootIndex) {
          if (washsroot.length >= srootIndex) {
            sroot = washsroot[srootIndex - 1]
            Redis.hmset(`${PLAYER_INFO_KEY}:${id}`, {
              灵根: sroot.id,
              洗灵根: '[]'
            })
            return {
              event: 'replace_sroot',
              data: {
                sroot: sroot
              }
            }
          } else {
            return {
              event: 'invaild_sroot'
            }
          }
        } else {
          Redis.hset(`${PLAYER_INFO_KEY}:${id}`, '洗灵根', '[]')
          return {
            event: 'cancel_replace_sroot'
          }
        }
      } else {
        return {
          event: 'not_select_sroot'
        }
      }
    } else {
      return {
        event: 'not_sroot'
      }
    }
  },

  /**
   * 发起双修
   * @param {number} id - 修仙ID
   * @param {number} targetId - 目标修仙ID
   * @param {boolean} isMaster - 是否为主人
   * @returns 发起双修结果
   */
  async beginForTwo(id, targetId, isMaster = false) {
    if (Number(id) === Number(targetId)) {
      return { event: 'self_fortwo' }
    }

    let [sex, retreatStart, twoInfo] = await Redis.hmget(`${PLAYER_INFO_KEY}:${id}`, '性别', '闭关时间', '双修信息')
    if (!sex || sex === '未设置') return { event: 'not_sex' }
    retreatStart = parseInt(retreatStart, 10) || 0
    twoInfo = safeParse(twoInfo)
    if (retreatStart !== 0) return { event: 'in_retreat' }

    if ((await Redis.exists(`${PLAYER_INFO_KEY}:${targetId}`)) === 0) {
      return { event: 'not_id' }
    }
    if (
      twoInfo.date === gettoday() &&
      twoInfo.count >= Config.xiuxian.xiuxian.fortwo.max_count &&
      !(isMaster && Config.xiuxian.setting.master_no_cd)
    ) {
      return { event: 'fortwo_max_count' }
    }
    const nowTime = Math.floor(Date.now() / 1000)
    const lastTime = Number(twoInfo.lastTime) || 0
    if (nowTime - lastTime <= Config.xiuxian.xiuxian.fortwo.cd && !(isMaster && Config.xiuxian.setting.master_no_cd)) {
      return {
        event: 'fortwo_cd',
        data: { outTime: Config.xiuxian.xiuxian.fortwo.cd - (nowTime - lastTime) }
      }
    }
    const lockKey = `Mozu:xiuxian:fortwo_lock:${targetId}`
    const token = `${id}:${Date.now()}:${Math.random()}`
    const locked = await Redis.set(lockKey, token, 'NX', 'EX', 5)
    if (!locked) return { event: 'fortwo_lock' }
    try {
      const fresh = safeParse(await Redis.hget(`${PLAYER_INFO_KEY}:${targetId}`, '双修信息'))
      if (
        fresh.date === gettoday() &&
        fresh.count >= Config.xiuxian.xiuxian.fortwo.max_count &&
        !(isMaster && Config.xiuxian.setting.master_no_cd)
      ) {
        return { event: 'target_fortwo_max_count' }
      }
      const freshLast = Number(fresh.lastTime) || 0
      if (
        nowTime - freshLast <= Config.xiuxian.xiuxian.fortwo.cd &&
        !(isMaster && Config.xiuxian.setting.master_no_cd)
      ) {
        return {
          event: 'target_fortwo_cd',
          data: { outTime: Config.xiuxian.xiuxian.fortwo.cd - (nowTime - freshLast) }
        }
      }
      fresh.beginForTwoList = getFortwoList(fresh).filter((item) => item.expire_time > nowTime)
      if (fresh.beginForTwoList.find((item) => item.id === id)) {
        return { event: 'already_begin_fortwo' }
      }
      fresh.beginForTwoList.push({
        id,
        time: nowTime,
        expire_time: nowTime + Config.xiuxian.xiuxian.fortwo.expire_time
      })
      await Redis.hmset(`${PLAYER_INFO_KEY}:${targetId}`, { 双修信息: JSON.stringify(fresh) })
      return { event: 'begin_fortwo' }
    } finally {
      try {
        const cur = await Redis.get(lockKey)
        if (cur === token) await Redis.del(lockKey)
      } catch (e) {}
    }
  },

  /**
   * 接受双修
   * @param {number} id - 修仙ID
   * @param {number} targetId - 目标修仙ID
   * @param {boolean} isMaster - 是否为主人
   * @returns 接受双修结果
   */
  async acceptForTwo(id, targetId = 0, isMaster = false) {
    let [cult, sex, retreatStart, twoInfo] = await Redis.hmget(
      `${PLAYER_INFO_KEY}:${id}`,
      '修为',
      '性别',
      '闭关时间',
      '双修信息'
    )
    if (!sex || sex === '未设置') return { event: 'not_sex' }
    cult = parseInt(cult, 10) || 0
    retreatStart = parseInt(retreatStart, 10) || 0
    twoInfo = safeParse(twoInfo)
    if (retreatStart !== 0) return { event: 'in_retreat' }
    if (
      twoInfo.date === gettoday() &&
      twoInfo.count >= Config.xiuxian.xiuxian.fortwo.max_count &&
      !(isMaster && Config.xiuxian.setting.master_no_cd)
    ) {
      return { event: 'fortwo_max_count' }
    }
    const nowTime = Math.floor(Date.now() / 1000)
    const lastTime = Number(twoInfo.lastTime) || 0
    if (nowTime - lastTime <= Config.xiuxian.xiuxian.fortwo.cd && !(isMaster && Config.xiuxian.setting.master_no_cd)) {
      return {
        event: 'fortwo_cd',
        data: { outTime: Config.xiuxian.xiuxian.fortwo.cd - (nowTime - lastTime) }
      }
    }
    if (!targetId) {
      const lockKey = `Mozu:xiuxian:fortwo_lock:${id}`
      const token = `${id}:${Date.now()}:${Math.random()}`
      const locked = await Redis.set(lockKey, token, 'NX', 'EX', 5)
      if (!locked) return { event: 'fortwo_lock' }
      try {
        const fresh = safeParse(await Redis.hget(`${PLAYER_INFO_KEY}:${id}`, '双修信息'))
        fresh.beginForTwoList = getFortwoList(fresh).filter((item) => item.expire_time > nowTime)
        await Redis.hmset(`${PLAYER_INFO_KEY}:${id}`, { 双修信息: JSON.stringify(fresh) })
        return { event: 'fortwo_list', data: { fortwoList: fresh.beginForTwoList } }
      } finally {
        try {
          const cur = await Redis.get(lockKey)
          if (cur === token) await Redis.del(lockKey)
        } catch (e) {}
      }
    }
    if ((await Redis.exists(`${PLAYER_INFO_KEY}:${targetId}`)) === 0) {
      return { event: 'not_id' }
    }
    const sortedIds = [Number(id), Number(targetId)].sort((a, b) => a - b)
    const lockKeys = sortedIds.map((x) => `Mozu:xiuxian:fortwo_lock:${x}`)
    const token = `${id}:${targetId}:${Date.now()}:${Math.random()}`
    const acquired = []
    try {
      for (const k of lockKeys) {
        const ok = await Redis.set(k, token, 'NX', 'EX', 5)
        if (!ok) {
          for (const a of acquired) {
            try {
              const cur = await Redis.get(a)
              if (cur === token) await Redis.del(a)
            } catch (e) {}
          }
          return { event: 'fortwo_lock' }
        }
        acquired.push(k)
      }
      const [cultFresh, twoInfoFresh] = await Redis.hmget(`${PLAYER_INFO_KEY}:${id}`, '修为', '双修信息')
      cult = parseInt(cultFresh, 10) || 0
      twoInfo = safeParse(twoInfoFresh)
      if (
        twoInfo.date === gettoday() &&
        twoInfo.count >= Config.xiuxian.xiuxian.fortwo.max_count &&
        !(isMaster && Config.xiuxian.setting.master_no_cd)
      ) {
        return { event: 'fortwo_max_count' }
      }
      const lastFresh = Number(twoInfo.lastTime) || 0
      if (
        nowTime - lastFresh <= Config.xiuxian.xiuxian.fortwo.cd &&
        !(isMaster && Config.xiuxian.setting.master_no_cd)
      ) {
        return {
          event: 'fortwo_cd',
          data: { outTime: Config.xiuxian.xiuxian.fortwo.cd - (nowTime - lastFresh) }
        }
      }
      twoInfo.beginForTwoList = getFortwoList(twoInfo)
      const targetIndex = twoInfo.beginForTwoList.findIndex((item) => item.id === targetId)
      if (targetIndex === -1) return { event: 'not_fortwo' }
      if (twoInfo.beginForTwoList[targetIndex].expire_time < nowTime) {
        twoInfo.beginForTwoList.splice(targetIndex, 1)
        await Redis.hmset(`${PLAYER_INFO_KEY}:${id}`, { 双修信息: JSON.stringify(twoInfo) })
        return { event: 'fortwo_expired' }
      }
      let [targetCult, targetSex, targetRetreatStart, targetTwoInfo] = await Redis.hmget(
        `${PLAYER_INFO_KEY}:${targetId}`,
        '修为',
        '性别',
        '闭关时间',
        '双修信息'
      )
      targetCult = parseInt(targetCult, 10) || 0
      targetRetreatStart = parseInt(targetRetreatStart, 10) || 0
      targetTwoInfo = safeParse(targetTwoInfo)
      if (targetRetreatStart !== 0) return { event: 'target_in_retreat' }
      if (
        targetTwoInfo.date === gettoday() &&
        targetTwoInfo.count >= Config.xiuxian.xiuxian.fortwo.max_count &&
        !(isMaster && Config.xiuxian.setting.master_no_cd)
      ) {
        return { event: 'target_fortwo_max_count' }
      }
      const targetLast = Number(targetTwoInfo.lastTime) || 0
      if (
        nowTime - targetLast <= Config.xiuxian.xiuxian.fortwo.cd &&
        !(isMaster && Config.xiuxian.setting.master_no_cd)
      ) {
        return {
          event: 'target_fortwo_cd',
          data: { outTime: Config.xiuxian.xiuxian.fortwo.cd - (nowTime - targetLast) }
        }
      }
      let rate = Config.xiuxian.xiuxian.fortwo.rate
      if (sex === targetSex) rate = Config.xiuxian.xiuxian.fortwo.same_sex_rate
      const calcTwoRatios = (c, t) => {
        const total = c + t
        if (total <= 0) return 50
        const raw = (c / total) * 100
        return Math.min(72, Math.max(28, raw))
      }
      let addCult = 0
      let targetAddCult = 0
      const ref = Config.xiuxian.xiuxian.fortwo.cult_reference
      const min = Math.max(1, Math.floor(ref * 0.8))
      const max = Math.max(min + 1, Math.floor(ref * 1.2))
      const allAddCult = crypto.randomInt(min, max) * 2
      if (crypto.randomInt(1, 101) <= rate) {
        const myRatio = calcTwoRatios(cult, targetCult)
        addCult = Math.floor((allAddCult * myRatio) / 100)
        targetAddCult = allAddCult - addCult
      } else {
        const targetRatio = calcTwoRatios(targetCult, cult)
        const share = Math.floor((allAddCult * targetRatio) / 100)
        addCult = -share
        targetAddCult = -(allAddCult - share)
      }
      const today = gettoday()
      if (twoInfo.date !== today) {
        twoInfo.date = today
        twoInfo.count = 0
      }
      twoInfo.lastTime = nowTime
      twoInfo.count++
      twoInfo.beginForTwoList.splice(targetIndex, 1)

      if (targetTwoInfo.date !== today) {
        targetTwoInfo.date = today
        targetTwoInfo.count = 0
      }
      targetTwoInfo.lastTime = nowTime
      targetTwoInfo.count++

      await Redis.hmset(`${PLAYER_INFO_KEY}:${id}`, {
        修为: cult + addCult,
        双修信息: JSON.stringify(twoInfo)
      })
      await Redis.hmset(`${PLAYER_INFO_KEY}:${targetId}`, {
        修为: targetCult + targetAddCult,
        双修信息: JSON.stringify(targetTwoInfo)
      })

      return {
        event: 'accept_fortwo',
        data: { addCult, targetAddCult }
      }
    } finally {
      for (const k of acquired) {
        try {
          const cur = await Redis.get(k)
          if (cur === token) await Redis.del(k)
        } catch (e) {}
      }
    }
  },

  /**
   * 创建宗门
   * @param {number} id - 修仙ID
   * @returns 创建宗门结果
   */
  async createSect(id) {
    let [ls, sectId, retreatStart] = await Redis.hmget(`${PLAYER_INFO_KEY}:${id}`, '灵石', '宗门ID', '闭关时间')
    ls = parseInt(ls, 10)
    sectId = parseInt(sectId, 10) || 0
    retreatStart = parseInt(retreatStart, 10) || 0
    if (retreatStart !== 0) {
      return {
        event: 'in_retreat'
      }
    }
    if (sectId !== 0) {
      return {
        event: 'in_sect',
        data: {
          sectId
        }
      }
    }
    if (ls >= Config.xiuxian.sect.create_sect_ls) {
      const sectCount = await Redis.incr('Mozu:xiuxian:sectid:counter')
      Redis.hmset(`${SECT_INFO_KEY}:${sectCount}`, {
        宗门名称: '修仙宗门',
        宗门简介: '未设置',
        宗门成员: JSON.stringify([id]),
        宗门宗主: id,
        宗门经验: 0,
        宗门等级: 1,
        宗门成员等级: JSON.stringify([{ id: id, permission: 10 }])
      })
      Redis.hmset(`${PLAYER_INFO_KEY}:${id}`, {
        灵石: ls - Config.xiuxian.sect.create_sect_ls,
        宗门ID: sectCount
      })
      return {
        event: 'create_sect',
        data: {
          sectId: sectCount
        }
      }
    } else {
      return {
        event: 'lack_ls',
        data: {
          ls
        }
      }
    }
  },

  /**
   * 获取当前玩家下的宗门成员
   * @param {number} id - 修仙ID
   * @returns 宗门成员信息
   */
  async sectMember(id) {
    let sectId = parseInt(await Redis.hget(`${PLAYER_INFO_KEY}:${id}`, '宗门ID'), 10) || 0
    if (sectId === 0) {
      return {
        event: 'no_sect'
      }
    }
    let memberPermission = parseJsonArray(await Redis.hget(`${SECT_INFO_KEY}:${sectId}`, '宗门成员等级'))
    memberPermission = memberPermission
      .filter((item) => item && typeof item === 'object')
      .sort((a, b) => (b.permission ?? 0) - (a.permission ?? 0))
    return {
      event: 'members_list',
      data: {
        members: memberPermission
      }
    }
  },

  /**
   * 加入宗门
   * @param {*} id - 修仙ID
   * @param {*} joinID - 宗门ID
   * @returns 加入宗门结果
   */
  async joinSect(id, joinID) {
    let sectId = parseInt(await Redis.hget(`${PLAYER_INFO_KEY}:${id}`, '宗门ID'), 10) || 0
    if (sectId !== 0) {
      return {
        event: 'in_sect',
        data: {
          sectId
        }
      }
    }
    if ((await Redis.exists(`${SECT_INFO_KEY}:${joinID}`)) === 0) {
      return {
        event: 'not_sectid'
      }
    }
    let [level, members, memberPermission, noAudit] = await Redis.hmget(
      `${SECT_INFO_KEY}:${joinID}`,
      '宗门等级',
      '宗门成员',
      '宗门成员等级',
      '无需审核状态'
    )
    level = parseInt(level, 10)
    members = parseJsonArray(members)
    const memberNum = members.length
    const memberMax = getSectLevelConfig(level).memberMax ?? 0
    memberPermission = parseMemberPermission(memberPermission)
    noAudit = parseInt(noAudit, 10) || 0
    if (memberNum >= memberMax) {
      return {
        event: 'member_full',
        data: {
          memberNum,
          memberMax
        }
      }
    }
    if (noAudit) {
      members = new Set(members)
      members.add(id)
      memberPermission.push({ id: id, permission: 1 })
      await Redis.hmset(`${SECT_INFO_KEY}:${joinID}`, {
        宗门成员: JSON.stringify([...members]),
        宗门成员等级: JSON.stringify(memberPermission)
      })
      await Redis.hset(`${PLAYER_INFO_KEY}:${id}`, '宗门ID', joinID)
      return {
        event: 'join_sect_success',
        data: {
          sectId: joinID
        }
      }
    } else {
      let memberAudit = new Set(parseJsonArray(await Redis.hget(`${SECT_INFO_KEY}:${joinID}`, '待审核成员')))
      memberAudit.add(id)
      await Redis.hset(`${SECT_INFO_KEY}:${joinID}`, '待审核成员', JSON.stringify([...memberAudit]))
      return {
        event: 'join_sect_audit'
      }
    }
  },

  /**
   * 宗门升级
   * @param {number} id - 修仙ID
   * @returns 宗门升级结果
   */
  async sectUp(id) {
    const sectId = parseInt(await Redis.hget(`${PLAYER_INFO_KEY}:${id}`, '宗门ID'), 10)
    if ((await Redis.exists(`${SECT_INFO_KEY}:${sectId}`)) === 0) {
      return {
        event: 'no_sect'
      }
    }
    let [exp, level, membersPermission] = await Redis.hmget(
      `${SECT_INFO_KEY}:${sectId}`,
      '宗门经验',
      '宗门等级',
      '宗门成员等级'
    )
    exp = parseInt(exp, 10)
    level = parseInt(level, 10)
    membersPermission = parseMemberPermission(membersPermission)
    if (!hasSectPermission(membersPermission, id, 7)) {
      return {
        event: 'no_permission'
      }
    }
    const sectLevels = Array.isArray(Config.xiuxian?.sect?.sect_level) ? Config.xiuxian.sect.sect_level : []
    if (sectLevels.length > level) {
      if (exp >= (sectLevels[level]?.up_exp ?? 0)) {
        level++
        if (Config.xiuxian.sect.sect_up_reset) {
          Redis.hmset(`${SECT_INFO_KEY}:${sectId}`, {
            宗门经验: 0,
            宗门等级: level
          })
        } else {
          Redis.hset(`${SECT_INFO_KEY}:${sectId}`, '宗门等级', level)
        }
        return {
          event: 'sect_level_up'
        }
      } else {
        return {
          event: 'sect_exp_lack'
        }
      }
    } else {
      return {
        event: 'sect_level_max'
      }
    }
  },

  /**
   * 宗门签到
   * @param {number} id - 修仙ID
   * @returns 宗门签到结果
   */
  async signSect(id) {
    let [cult, ls, lastDay, sectId] = await Redis.hmget(
      `${PLAYER_INFO_KEY}:${id}`,
      '修为',
      '灵石',
      '宗门上次签到时间',
      '宗门ID'
    )
    if ((await Redis.exists(`${SECT_INFO_KEY}:${sectId}`)) === 0) {
      return {
        event: 'no_sect'
      }
    }
    let [exp, level] = await Redis.hmget(`${SECT_INFO_KEY}:${sectId}`, '宗门经验', '宗门等级')
    exp = parseInt(exp, 10)
    level = parseInt(level, 10)
    let { cult: addcult, ls: addls, sectExp } = getSectLevelConfig(level).sign || { cult: 0, ls: 0, sectExp: 0 }
    const today = gettoday()
    if (lastDay && lastDay === today) {
      return {
        event: 'is_signed'
      }
    }
    cult = parseInt(cult, 10) + addcult
    ls = parseInt(ls, 10) + addls
    exp = exp + sectExp
    await Redis.hmset(`${PLAYER_INFO_KEY}:${id}`, {
      修为: cult,
      灵石: ls,
      宗门上次签到时间: today
    })
    await Redis.hset(`${SECT_INFO_KEY}:${sectId}`, '宗门经验', exp)
    return {
      event: 'sign_in_success',
      data: {
        addcult,
        addls,
        sectExp
      }
    }
  },

  /**
   * 获取宗门列表
   * @returns 宗门列表信息（随机10个）
   */
  async listSect() {
    const sectCount = parseInt(await Redis.get('Mozu:xiuxian:sectid:counter'), 10) || 0
    let sectList = []
    const sectNum = sectCount > 10 ? 10 : sectCount
    const sectArr = Array.from({ length: sectCount }, (_, i) => i + 1)
    for (let i = 0; i < sectNum; i++) {
      const ran = crypto.randomInt(0, sectCount - i)
      sectList.push(sectArr.splice(ran, 1)[0])
    }
    if (sectList.length === 0) {
      return {
        event: 'not_sects'
      }
    }
    const pipeline = Redis.pipeline()
    for (let sectId of sectList) {
      pipeline.hmget(`${SECT_INFO_KEY}:${sectId}`, '宗门名称', '宗门简介', '宗门成员', '宗门宗主', '宗门等级')
    }
    const results = await pipeline.exec()
    const sectLevels = Config.xiuxian.sect?.sect_level || []
    const maxLevel = sectLevels.length > 0 ? sectLevels.length : 1
    let sectInfos = []
    for (let i = 0; i < sectList.length; i++) {
      const values = results[i]?.[1]
      if (!Array.isArray(values)) {
        continue
      }
      const [name, desc, members, owner, rawLevel] = values
      if (name === null || name === undefined || String(name).trim() === '') {
        continue
      }
      let memberNum = 0
      if (members !== null && members !== undefined && members !== '') {
        try {
          const memberList = JSON.parse(members)
          if (Array.isArray(memberList)) {
            memberNum = memberList.length
          }
        } catch {
          memberNum = 0
        }
      }
      const rawLevelText = rawLevel === null || rawLevel === undefined ? '' : String(rawLevel).trim()
      const parsedLevel = /^\d+$/.test(rawLevelText) ? parseInt(rawLevelText, 10) : NaN
      let level
      let levelConfig
      if (Number.isInteger(parsedLevel) && parsedLevel >= 1 && parsedLevel <= sectLevels.length) {
        level = rawLevel
        levelConfig = sectLevels[parsedLevel - 1]
      } else {
        level = Number.isInteger(parsedLevel) && parsedLevel > sectLevels.length ? maxLevel : 1
        levelConfig = sectLevels[level - 1]
      }
      sectInfos.push({
        id: sectList[i],
        name,
        desc: desc ?? '',
        memberNum,
        owner: owner ?? '',
        level,
        memberMax: levelConfig?.memberMax ?? 0
      })
    }
    return {
      event: 'get_list_sect_success',
      data: {
        sectInfos
      }
    }
  },

  /**
   * 宗门审核
   * @param {number} id - 修仙ID
   * @returns 宗门审核结果
   */
  async auditSect(id) {
    const sectId = await Redis.hget(`${PLAYER_INFO_KEY}:${id}`, '宗门ID')
    if ((await Redis.exists(`${SECT_INFO_KEY}:${sectId}`)) === 0) {
      return {
        event: 'no_sect'
      }
    }
    let [membersPermission, memberAudit] = await Redis.hmget(`${SECT_INFO_KEY}:${sectId}`, '宗门成员等级', '待审核成员')
    membersPermission = parseMemberPermission(membersPermission)
    memberAudit = parseJsonArray(memberAudit)
    if (!hasSectPermission(membersPermission, id, 7)) {
      return {
        event: 'no_permission'
      }
    }
    const pipeline = Redis.pipeline()
    for (let member of memberAudit) {
      pipeline.hmget(`${PLAYER_INFO_KEY}:${member}`, '修为', '境界')
    }
    const result = await pipeline.exec()
    let membersList = []
    for (let i = 0; i < result.length; i++) {
      const values = result[i][1]
      membersList.push({
        id: memberAudit[i],
        cult: values[0],
        realm: Config.xiuxian.Realm.Realms[values[1] - 1]?.name || '无'
      })
    }
    return {
      event: 'audit_list',
      data: {
        membersList: membersList || []
      }
    }
  },

  /**
   * 宗门审核成员
   * @param {number} id - 修仙ID
   * @param {number} auditId - 审核ID
   * @param {boolean} approved - 通过/拒绝
   * @param {boolean} auditAll - 是否操作全部
   * @returns 宗门审核成员状态
   */
  async auditSectMember(id, auditId, approved, auditAll = false) {
    const sectId = await Redis.hget(`${PLAYER_INFO_KEY}:${id}`, '宗门ID')
    if ((await Redis.exists(`${SECT_INFO_KEY}:${sectId}`)) === 0) {
      return {
        event: 'no_sect'
      }
    }
    let [level, members, membersPermission, memberAudit] = await Redis.hmget(
      `${SECT_INFO_KEY}:${sectId}`,
      '宗门等级',
      '宗门成员',
      '宗门成员等级',
      '待审核成员'
    )
    members = parseJsonArray(members)
    let memberNum = members.length
    const memberMax = getSectLevelConfig(level).memberMax ?? 0
    membersPermission = parseMemberPermission(membersPermission)
    memberAudit = parseJsonArray(memberAudit)
    if (!hasSectPermission(membersPermission, id, 7)) {
      return {
        event: 'no_permission'
      }
    }
    if (memberNum >= memberMax && approved) {
      return {
        event: 'member_max'
      }
    }
    if (auditAll) {
      if (memberAudit.length === 0) {
        return {
          event: 'no_member_audit'
        }
      }
      if (approved) {
        const pipeline = Redis.pipeline()
        for (let member of memberAudit) {
          pipeline.hget(`${PLAYER_INFO_KEY}:${member}`, '宗门ID')
        }
        const results = await pipeline.exec()
        let hasSect = []
        const sectIds = results.map(([err, sectId]) => sectId)
        memberAudit = memberAudit.filter((_, index) => {
          const _sectId = sectIds[index]
          if (_sectId && _sectId !== '0') hasSect.push(_sectId)
          return !_sectId || _sectId === '0'
        })
        let addMembers = []
        while (memberAudit.length > 0 && memberNum < memberMax) {
          const member = memberAudit.shift()
          addMembers.push(member)
          members.push(member)
          memberNum++
        }
        for (let member of addMembers) {
          pipeline.hset(`${PLAYER_INFO_KEY}:${member}`, '宗门ID', sectId)
          membersPermission.push({ id: member, permission: 1 })
        }
        pipeline.hmset(`${SECT_INFO_KEY}:${sectId}`, {
          宗门成员: JSON.stringify(members),
          待审核成员: JSON.stringify(memberAudit),
          宗门成员等级: JSON.stringify(membersPermission)
        })
        await pipeline.exec()
        return {
          event: 'sect_audit_all_agreed',
          data: {
            addMembers: addMembers,
            hasSect: hasSect.length
          }
        }
      } else {
        await Redis.hset(`${SECT_INFO_KEY}:${sectId}`, '待审核成员', '[]')
        return {
          event: 'sect_audit_all_refused',
          data: {
            refusedMembers: memberAudit
          }
        }
      }
    } else {
      if (approved) {
        if (memberAudit.includes(auditId)) {
          const _sectId = await Redis.hget(`${PLAYER_INFO_KEY}:${auditId}`, '宗门ID')
          if (_sectId && _sectId !== '0') {
            await Redis.hset(
              `${SECT_INFO_KEY}:${sectId}`,
              '待审核成员',
              JSON.stringify(memberAudit.filter((item) => item !== auditId))
            )
            return {
              event: 'member_has_sect'
            }
          }
          members.push(auditId)
          membersPermission.push({ id: auditId, permission: 1 })
          await Redis.hset(`${PLAYER_INFO_KEY}:${auditId}`, '宗门ID', sectId)
          await Redis.hmset(`${SECT_INFO_KEY}:${sectId}`, {
            宗门成员: JSON.stringify(members),
            待审核成员: JSON.stringify(memberAudit.filter((item) => item !== auditId)),
            宗门成员等级: JSON.stringify(membersPermission)
          })
          return {
            event: 'member_agreed'
          }
        } else {
          return {
            event: 'not_member'
          }
        }
      } else {
        if (memberAudit.includes(auditId)) {
          await Redis.hset(
            `${SECT_INFO_KEY}:${sectId}`,
            '待审核成员',
            JSON.stringify(memberAudit.filter((item) => item !== auditId))
          )
          return {
            event: 'member_refused'
          }
        } else {
          return {
            event: 'not_member'
          }
        }
      }
    }
  },

  /**
   * 退出宗门
   * @param {number} id - 修仙ID
   * @returns 退出宗门结果
   */
  async exitSect(id) {
    const sectId = await Redis.hget(`${PLAYER_INFO_KEY}:${id}`, '宗门ID')
    if ((await Redis.exists(`${SECT_INFO_KEY}:${sectId}`)) === 0) {
      return {
        event: 'no_sect'
      }
    }
    let [members, memberPermission] = await Redis.hmget(`${SECT_INFO_KEY}:${sectId}`, '宗门成员', '宗门成员等级')
    members = parseJsonArray(members)
    memberPermission = parseMemberPermission(memberPermission)
    const member = memberPermission.find((member) => member.id === id)
    if (member && Number(member.permission) !== 10) {
      members = members.filter((item) => item !== id)
      memberPermission = memberPermission.filter((member) => member.id !== id)
      Redis.hmset(`${SECT_INFO_KEY}:${sectId}`, {
        宗门成员: JSON.stringify(members),
        宗门成员等级: JSON.stringify(memberPermission)
      })
      Redis.hset(`${PLAYER_INFO_KEY}:${id}`, '宗门ID', '0')
      return {
        event: 'sect_exit'
      }
    } else {
      return {
        event: 'sect_owner'
      }
    }
  },

  /**
   * 转让宗门
   * @param {number} id - 修仙ID
   * @param {number} transfer_id - 转让ID
   * @param {boolean} confirmed - 是否确认
   * @returns 转让宗门结果
   */
  async transferSect(id, transfer_id, confirmed = false) {
    const sectId = await Redis.hget(`${PLAYER_INFO_KEY}:${id}`, '宗门ID')
    if ((await Redis.exists(`${SECT_INFO_KEY}:${sectId}`)) === 0) {
      return {
        event: 'no_sect'
      }
    }
    let [members, memberPermission] = await Redis.hmget(`${SECT_INFO_KEY}:${sectId}`, '宗门成员', '宗门成员等级')
    members = parseJsonArray(members)
    memberPermission = parseMemberPermission(memberPermission)
    if (hasSectPermission(memberPermission, id, 10)) {
      if (!members.some((member) => String(member) === String(transfer_id))) {
        return {
          event: 'not_transfer_id'
        }
      }
      if (confirmed) {
        const member = memberPermission.find((member) => String(member.id) === String(id))
        const transfer_member = memberPermission.find((member) => String(member.id) === String(transfer_id))
        if (!member || !transfer_member) {
          return {
            event: 'not_transfer_id'
          }
        }
        member.permission = 1
        transfer_member.permission = 10
        Redis.hmset(`${SECT_INFO_KEY}:${sectId}`, {
          宗门宗主: transfer_id,
          宗门成员等级: JSON.stringify(memberPermission)
        })
        return {
          event: 'sect_transfer'
        }
      } else {
        return {
          event: 'no_confirmed'
        }
      }
    } else {
      return {
        event: 'no_permission'
      }
    }
  },

  /**
   * 供奉宗门
   * @param {number} id - 修仙ID
   * @param {number} lsNum - 供奉灵石数量
   * @returns 供奉宗门结果
   */
  async sectEnshrined(id, lsNum) {
    let [ls, sectId] = await Redis.hmget(`${PLAYER_INFO_KEY}:${id}`, '灵石', '宗门ID')
    ls = parseInt(ls, 10)
    lsNum = parseInt(lsNum, 10)
    if ((await Redis.exists(`${SECT_INFO_KEY}:${sectId}`)) === 0) {
      return {
        event: 'no_sect'
      }
    }
    if (ls < lsNum) {
      return {
        event: 'lack_ls',
        data: {
          ls: lsNum
        }
      }
    }
    if (lsNum >= 0 && lsNum % 10 === 0) {
      ls = ls - lsNum
      let [exp, memberContribution] = await Redis.hmget(`${SECT_INFO_KEY}:${sectId}`, '宗门经验', '宗门贡献')
      exp = parseInt(exp, 10) + lsNum / 10
      memberContribution = parseJsonArray(memberContribution).filter((item) => item && typeof item === 'object')
      const member = memberContribution.find((member) => member.id === id)
      if (!member) {
        memberContribution.push({ id: id, contribution: lsNum })
      } else {
        member.contribution = (Number(member.contribution) || 0) + lsNum
      }
      Redis.hmset(`${SECT_INFO_KEY}:${sectId}`, {
        宗门经验: exp,
        宗门贡献: JSON.stringify(memberContribution)
      })
      Redis.hset(`${PLAYER_INFO_KEY}:${id}`, '灵石', ls)
      return {
        event: 'sect_enshrined',
        data: {
          addExp: lsNum / 10,
          addContribution: lsNum
        }
      }
    } else {
      return {
        event: 'invalid_lsNum'
      }
    }
  },

  /**
   * 宗门商店（未完善）
   * @param {number} id - 修仙ID
   * @param {number} page - 商品页数
   * @returns 待更新
   */
  async sectStore(id, page = 0) {
    const sectId = await Redis.hget(`${PLAYER_INFO_KEY}:${id}`, '宗门ID')
    if ((await Redis.exists(`${SECT_INFO_KEY}:${sectId}`)) === 0) {
      return {
        event: 'no_sect'
      }
    }
    let products = {}
    try {
      const parsed = JSON.parse((await Redis.hget(`${PLAYER_INFO_KEY}:${id}`, '宗门商品购买数量')) || '{}')
      products = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
    } catch {
      products = {}
    }
    if (products?.date !== gettoday()) {
      products.date = gettoday()
      products.data = {}
      Redis.hset(`${PLAYER_INFO_KEY}:${id}`, '宗门商品购买数量', JSON.stringify(products))
    }
    return {
      event: 'sect_store',
      data: {
        products: products
      }
    }
  },

  /**
   * 设置宗门无需/需要审核
   * @param {number} id - 修仙ID
   * @param {boolean} noAudit - 无需审核
   * @returns 设置结果
   */
  async sectSetAudit(id, noAudit) {
    const sectId = await Redis.hget(`${PLAYER_INFO_KEY}:${id}`, '宗门ID')
    if ((await Redis.exists(`${SECT_INFO_KEY}:${sectId}`)) === 0) {
      return {
        event: 'no_sect'
      }
    }
    const membersPermission = parseMemberPermission(await Redis.hget(`${SECT_INFO_KEY}:${sectId}`, '宗门成员等级'))
    if (hasSectPermission(membersPermission, id, 9)) {
      Redis.hset(`${SECT_INFO_KEY}:${sectId}`, '无需审核状态', noAudit ? 1 : 0)
      return {
        event: 'sect_set_audit_success'
      }
    } else {
      return {
        event: 'no_permission'
      }
    }
  },

  /**
   * 设置宗门名称
   * @param {number} id - 修仙ID
   * @param {string} sectName - 需设置宗门名称的文本
   * @returns 设置宗门名称结果
   */
  async sectSetName(id, sectName) {
    const sectId = await Redis.hget(`${PLAYER_INFO_KEY}:${id}`, '宗门ID')
    if ((await Redis.exists(`${SECT_INFO_KEY}:${sectId}`)) === 0) {
      return {
        event: 'no_sect'
      }
    }
    const memberPermission = parseMemberPermission(await Redis.hget(`${SECT_INFO_KEY}:${sectId}`, '宗门成员等级'))
    if (hasSectPermission(memberPermission, id, 10)) {
      if (Config.xiuxian.sect.sect_validation.name.newline || !/[\r\n\u2028\u2029]/.test(sectName)) {
        if (
          sectName.length <= Config.xiuxian.sect.sect_validation.name.max ||
          Config.xiuxian.sect.sect_validation.name.max === -1
        ) {
          if (sectName.length >= Config.xiuxian.sect.sect_validation.name.min) {
            switch (Config.xiuxian.sect.sect_validation.audit.mode) {
              case 1:
                const value = await openai.aiAuditText(sectName)
                if (value === '否') {
                  notify.sectAuditName(sectId, sectName, true)
                  Redis.hset(`${SECT_INFO_KEY}:${sectId}`, '宗门名称', sectName)
                  return {
                    event: 'sect_set_name_success'
                  }
                } else if (value === '是') {
                  return {
                    event: 'sect_set_name_illegal'
                  }
                }
              default:
                Redis.hset(`Mozu:xiuxian:audit:sect:name`, sectId, sectName)
                await notify.sectAuditName(sectId, sectName)
                return {
                  event: 'sect_name_audit'
                }
              case 2:
                for (const key of Config.xiuxian.sect.sect_validation.audit.keywords) {
                  if (sectName.includes(key)) {
                    return {
                      event: 'sect_set_name_illegal'
                    }
                  }
                }
              //未匹配到违禁词，直接穿透
              case 3:
                Redis.hset(`${SECT_INFO_KEY}:${sectId}`, '宗门名称', sectName)
                return {
                  event: 'sect_set_name_success'
                }
            }
          } else {
            return {
              event: 'min_name'
            }
          }
        } else {
          return {
            event: 'max_name'
          }
        }
      } else {
        return {
          event: 'not_allowed_newline'
        }
      }
    } else {
      return {
        event: 'no_permission'
      }
    }
  },

  /**
   * 设置宗门简介
   * @param {number} id - 修仙ID
   * @param {string} sectDesc - 需设置宗门简介的文本
   * @returns 设置宗门简介结果
   */
  async sectSetDesc(id, sectDesc) {
    const sectId = await Redis.hget(`${PLAYER_INFO_KEY}:${id}`, '宗门ID')
    if ((await Redis.exists(`${SECT_INFO_KEY}:${sectId}`)) === 0) {
      return {
        event: 'no_sect'
      }
    }
    const memberPermission = parseMemberPermission(await Redis.hget(`${SECT_INFO_KEY}:${sectId}`, '宗门成员等级'))
    if (hasSectPermission(memberPermission, id, 10)) {
      if (Config.xiuxian.sect.sect_validation.desc.newline || !/[\r\n\u2028\u2029]/.test(sectDesc)) {
        if (
          sectDesc.length <= Config.xiuxian.sect.sect_validation.desc.max ||
          Config.xiuxian.sect.sect_validation.desc.max === -1
        ) {
          if (sectDesc.length >= Config.xiuxian.sect.sect_validation.desc.min) {
            switch (Config.xiuxian.sect.sect_validation.audit.mode) {
              case 1:
                const value = await openai.aiAuditText(sectDesc)
                if (value === '否') {
                  notify.sectAuditDesc(sectId, sectDesc, true)
                  Redis.hset(`${SECT_INFO_KEY}:${sectId}`, '宗门简介', sectDesc)
                  return {
                    event: 'sect_set_desc_success'
                  }
                } else if (value === '是') {
                  return {
                    event: 'sect_set_desc_illegal'
                  }
                }
              default:
                Redis.hset(`Mozu:xiuxian:audit:sect:desc`, sectId, sectDesc)
                await notify.sectAuditDesc(sectId, sectDesc)
                return {
                  event: 'sect_desc_audit'
                }
              case 2:
                for (const key of Config.xiuxian.sect.sect_validation.audit.keywords) {
                  if (sectDesc.includes(key)) {
                    return {
                      event: 'sect_set_desc_illegal'
                    }
                  }
                }
              //未匹配到违禁词，直接穿透
              case 3:
                Redis.hset(`${SECT_INFO_KEY}:${sectId}`, '宗门简介', sectDesc)
                return {
                  event: 'sect_set_desc_success'
                }
            }
          } else {
            return {
              event: 'min_desc'
            }
          }
        } else {
          return {
            event: 'max_desc'
          }
        }
      } else {
        return {
          event: 'not_allowed_newline'
        }
      }
    } else {
      return {
        event: 'no_permission'
      }
    }
  },

  /**
   * 宗门名称审核
   * @param {boolean} isMaster - 是否为主人
   * @param {boolean} approved - 通过/拒绝
   * @param {boolean} auditAll - 全部审核
   * @param {number} sectId - 宗门ID
   * @returns 宗门名称审核结果
   */
  async sectNameAudit(isMaster, approved = 0, auditAll = false, sectId = false) {
    if (isMaster) {
      const sectAuditName = (await Redis.hgetall('Mozu:xiuxian:audit:sect:name')) || {}
      switch (approved) {
        case 1:
        case 2:
          if (auditAll) {
            const pipeline = Redis.pipeline()
            if (approved === 1) {
              for (const [id, name] of Object.entries(sectAuditName)) {
                pipeline.hset(`${SECT_INFO_KEY}:${id}`, '宗门名称', name)
              }
            }
            pipeline.del('Mozu:xiuxian:audit:sect:name')
            await pipeline.exec()
            return {
              event: 'sect_name_audit_all_success'
            }
          } else {
            if (sectId in sectAuditName) {
              if (approved === 1) Redis.hset(`${SECT_INFO_KEY}:${sectId}`, '宗门名称', sectAuditName[sectId])
              Redis.hdel('Mozu:xiuxian:audit:sect:name', sectId)
              return {
                event: 'sect_name_audit_success'
              }
            } else {
              return {
                event: 'not_sect_id'
              }
            }
          }
        default:
          return {
            event: 'sect_name_audit_list',
            data: {
              sectAuditName: sectAuditName
            }
          }
      }
    } else {
      return {
        event: 'no_permission'
      }
    }
  },

  /**
   * 宗门简介审核
   * @param {boolean} isMaster - 是否为主人
   * @param {boolean} approved - 通过/拒绝
   * @param {boolean} auditAll - 全部审核
   * @param {number} sectId - 宗门ID
   * @returns 宗门简介审核结果
   */
  async sectDescAudit(isMaster, approved = 0, auditAll = false, sectId = false) {
    if (isMaster) {
      const sectAuditDesc = (await Redis.hgetall('Mozu:xiuxian:audit:sect:desc')) || {}
      switch (approved) {
        case 1:
        case 2:
          if (auditAll) {
            const pipeline = Redis.pipeline()
            if (approved === 1) {
              for (const [id, desc] of Object.entries(sectAuditDesc)) {
                pipeline.hset(`${SECT_INFO_KEY}:${id}`, '宗门简介', desc)
              }
            }
            pipeline.del('Mozu:xiuxian:audit:sect:desc')
            await pipeline.exec()
            return {
              event: 'sect_desc_audit_all_success'
            }
          } else {
            if (sectId in sectAuditDesc) {
              if (approved === 1) Redis.hset(`${SECT_INFO_KEY}:${sectId}`, '宗门简介', sectAuditDesc[sectId] || '无')
              Redis.hdel('Mozu:xiuxian:audit:sect:desc', sectId)
              return {
                event: 'sect_desc_audit_success'
              }
            } else {
              return {
                event: 'not_sect_id'
              }
            }
          }
        default:
          return {
            event: 'sect_desc_audit_list',
            data: {
              sectAuditDesc: sectAuditDesc
            }
          }
      }
    } else {
      return {
        event: 'no_permission'
      }
    }
  },

  /**
   * 宗门名称简介重置
   * @param {number} sectId - 宗门ID
   * @param {boolean} isMaster - 是否为主人
   * @param {'名称'|'简介'} type - 重置类型
   * @returns 宗门重置结果
   */
  async sectReset(sectId, isMaster, type) {
    if (isMaster) {
      if ((await Redis.exists(`${SECT_INFO_KEY}:${sectId}`)) === 0) {
        return {
          event: 'no_sect'
        }
      }
      if (type === '名称') {
        Redis.hset(`${SECT_INFO_KEY}:${sectId}`, '宗门名称', '修仙宗门')
      } else if (type === '简介') {
        Redis.hset(`${SECT_INFO_KEY}:${sectId}`, '宗门简介', '未设置')
      }
      return {
        event: 'sect_reset'
      }
    } else {
      return {
        event: 'no_permission'
      }
    }
  },

  /**
   * 设置性别
   * @param {number} id - 修仙ID
   * @param {'男'|'女'} sexType - 性别类型
   * @returns 设置性别结果
   */
  async setSex(id, sexType) {
    const sex = await Redis.hget(`${PLAYER_INFO_KEY}:${id}`, '性别')
    if (sex !== '未设置') {
      return {
        event: 'in_is_sex'
      }
    }
    if (sexType !== '男' && sexType !== '女') {
      return {
        event: 'invalid_sex'
      }
    }
    Redis.hset(`${PLAYER_INFO_KEY}:${id}`, '性别', sexType)
    return {
      event: 'set_sex_success',
      data: {
        sex: sexType
      }
    }
  },

  /**
   * 设置称号
   * @param {number} id - 修仙ID
   * @param {number} titleIndex - 称号索引
   * @returns 设置称号结果
   */
  async setTitle(id, titleIndex) {
    let [titles, title] = await Redis.hmget(`${PLAYER_INFO_KEY}:${id}`, '称号列表', '称号')
    titles = JSON.parse(titles || '[]')
    titleIndex = parseInt(titleIndex, 10)
    if (!Number.isInteger(titleIndex) || titleIndex < 1 || titleIndex > titles.length) {
      return {
        event: 'invalid_title'
      }
    }
    title = titles[titleIndex - 1]?.title || '无'
    Redis.hset(`${PLAYER_INFO_KEY}:${id}`, '称号', titleIndex)
    return {
      event: 'set_title_success',
      data: {
        title: title
      }
    }
  },

  /**
   * 生成兑换码
   * @param {string} msg - 原始消息
   * @param {boolean} isMaster - 是否为主人
   * @returns 生成兑换码结果
   */
  async genCdkey(msg, isMaster) {
    if (!isMaster) return { event: 'no_permissions' }
    return await withXiuxianLocks([XIUXIAN_CDK_LOCK_KEY], () => this._genCdkey(msg, true))
  },

  async _genCdkey(msg, isMaster) {
    if (!isMaster) {
      return {
        event: 'no_permissions'
      }
    }
    const commandMsg = msg.replace(/文本:[^\s]*/g, '')
    const quantities = [...commandMsg.matchAll(/数量:(\d+)/g)].map((m) => parseInt(m[1], 10))
    const quantity = quantities.length === 0 ? 1 : quantities.reduce((a, b) => a + b, 0)
    const cdkText = [...msg.matchAll(/文本:([^\s]*)/g)].map((m) => m[1].trim()).filter(Boolean)
    const value = {
      genera: commandMsg.includes('通用'),
      forceSetting: commandMsg.includes('强制设置'),
      cultList: [...commandMsg.matchAll(/修为:(-?\d+)/g)]
        .map((m) => parseInt(m[1], 10))
        .filter((n) => Number.isSafeInteger(n)),
      lsList: [...commandMsg.matchAll(/灵石:(-?\d+)/g)]
        .map((m) => parseInt(m[1], 10))
        .filter((n) => Number.isSafeInteger(n))
    }
    const cdkSet = new Set()
    if (cdkText.length) {
      for (const text of cdkText) {
        cdkSet.add(text)
      }
    } else {
      while (cdkSet.size < quantity) {
        cdkSet.add(genCdkString())
      }
    }
    const cdks = [...cdkSet]
    const pipeline = Redis.pipeline()
    for (let cdk of cdks) {
      const cdkKey = `Mozu:xiuxian:cdk:${cdk}`
      pipeline.del(cdkKey)
      pipeline.hset(cdkKey, 'value', JSON.stringify(value))
    }
    pipeline.sadd('Mozu:xiuxian:cdks', cdks)
    await pipeline.exec()
    return {
      event: 'gen_cdk_success',
      data: {
        cdks
      }
    }
  },

  /**
   * 删除兑换码
   * @param {string} msg - 原始消息
   * @param {boolean} isMaster - 是否为主人
   * @returns 删除兑换码结果
   */
  async delCdkey(msg, isMaster) {
    if (!isMaster) return { event: 'no_permissions' }
    return await withXiuxianLocks([XIUXIAN_CDK_LOCK_KEY], () => this._delCdkey(msg, true))
  },

  async _delCdkey(msg, isMaster) {
    if (!isMaster) {
      return {
        event: 'no_permissions'
      }
    }
    const rawMsg = String(msg ?? '').trim()
    const commandMsg = rawMsg.startsWith('#') ? rawMsg.slice(1) : rawMsg
    if (commandMsg === '删除全部兑换码') {
      const cdks = await Redis.smembers('Mozu:xiuxian:cdks')
      const pipeline = Redis.pipeline()
      for (let cdk of cdks) {
        pipeline.del(`Mozu:xiuxian:cdk:${cdk}`)
      }
      pipeline.del('Mozu:xiuxian:cdks')
      await pipeline.exec()
      return {
        event: 'del_cdks',
        data: {
          cdkList: cdks
        }
      }
    }
    let cdkText = commandMsg.replace(/^删除(?:全部)?兑换码/, '').trim()
    if (!cdkText) {
      return {
        event: 'invalid_cdks'
      }
    }
    let cdkList = cdkText
      .split(/\n/)
      .map((cdk) => cdk.trim())
      .filter((cdk) => cdk.length > 0)
    if (!cdkList.length) {
      return {
        event: 'invalid_cdks'
      }
    }
    cdkList = [...new Set(cdkList)]
    const pipeline = Redis.pipeline()
    for (const cdk of cdkList) {
      pipeline.del(`Mozu:xiuxian:cdk:${cdk}`)
      pipeline.srem('Mozu:xiuxian:cdks', cdk)
    }
    await pipeline.exec()
    return {
      event: 'del_cdks',
      data: {
        cdkList
      }
    }
  },

  /**
   * 使用兑换码
   * @param {number} id - 修仙ID
   * @param {string} user_id - 玩家原始ID
   * @param {string} cdk - 兑换码
   * @returns 使用兑换码结果
   */
  async useCdkey(id, user_id, cdk) {
    return await withXiuxianLocks([XIUXIAN_CDK_LOCK_KEY, `Mozu:xiuxian:lock:player:${id}`], () =>
      this._useCdkey(id, user_id, cdk)
    )
  },

  async _useCdkey(id, user_id, cdk) {
    if ((await Redis.exists(`Mozu:xiuxian:cdk:${cdk}`)) === 0) {
      return {
        event: 'invalid_cdk'
      }
    }
    let [value, used, useId, useTime] = await Redis.hmget(
      `Mozu:xiuxian:cdk:${cdk}`,
      'value',
      '使用状态',
      '使用ID',
      '使用时间'
    )
    try {
      value = JSON.parse(value)
    } catch {
      return {
        event: 'invalid_cdk'
      }
    }
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return {
        event: 'invalid_cdk'
      }
    }
    value.cultList = normalizeCdkRewardList(value.cultList)
    value.lsList = normalizeCdkRewardList(value.lsList)
    used = !!parseInt(used, 10)
    const addcult = sumSafeIntegers(value.cultList)
    const addls = sumSafeIntegers(value.lsList)
    if (addcult === null || addls === null) {
      return {
        event: 'invalid_cdk'
      }
    }
    let [cult, ls] = await Redis.hmget(`${PLAYER_INFO_KEY}:${id}`, '修为', '灵石')
    cult = parseInt(cult, 10)
    ls = parseInt(ls, 10)
    if (!value.genera && used) {
      return {
        event: 'cdk_used',
        data: {
          useId,
          useTime
        }
      }
    } else if (value.genera) {
      useId = parseCdkUseList(useId)
      useTime = parseCdkUseList(useTime)
      if (useId.length === 0) {
        useTime = []
      } else if (useTime.length < useId.length) {
        useTime = useTime.concat(Array(useId.length - useTime.length).fill(0))
      } else if (useTime.length > useId.length) {
        useTime = useTime.slice(0, useId.length)
      }
      const index = useId.findIndex((item) => String(item) === String(user_id))
      if (index !== -1) {
        return {
          event: 'cdk_used',
          data: {
            useTime: useTime[index] ?? 0
          }
        }
      } else {
        useId.push(user_id)
        useTime.push(Math.floor(Date.now() / 1000))
        const cdkFields = {
          使用ID: JSON.stringify(useId),
          使用时间: JSON.stringify(useTime)
        }
        const playerFields = value.forceSetting
          ? { 修为: addcult || cult, 灵石: addls || ls }
          : { 修为: addcult + cult, 灵石: addls + ls }
        await commitCdkeyChange(`Mozu:xiuxian:cdk:${cdk}`, cdkFields, `${PLAYER_INFO_KEY}:${id}`, playerFields)
        if (value.forceSetting) {
          return {
            event: 'cdk_use_force_success',
            data: {
              cult: playerFields.修为,
              ls: playerFields.灵石
            }
          }
        } else {
          return {
            event: 'cdk_use_success',
            data: {
              cult: value.cultList,
              ls: value.lsList
            }
          }
        }
      }
    } else {
      const cdkFields = {
        使用状态: 1,
        使用ID: user_id,
        使用时间: Math.floor(Date.now() / 1000)
      }
      const playerFields = value.forceSetting
        ? { 修为: addcult || cult, 灵石: addls || ls }
        : { 修为: addcult + cult, 灵石: addls + ls }
      await commitCdkeyChange(`Mozu:xiuxian:cdk:${cdk}`, cdkFields, `${PLAYER_INFO_KEY}:${id}`, playerFields)
      if (value.forceSetting) {
        return {
          event: 'cdk_use_force_success',
          data: {
            cult: playerFields.修为,
            ls: playerFields.灵石
          }
        }
      } else {
        return {
          event: 'cdk_use_success',
          data: {
            cult: value.cultList,
            ls: value.lsList
          }
        }
      }
    }
  },

  /**
   * 切换ID
   * 慎用！！！！
   * 注意：使用前需双方退出宗门
   * @param {number} id - 切换ID
   * @param {number} switch_id - 切换ID
   * @param {boolean} isMaster - 是否为主人
   * @returns 切换结果
   */
  async switchId(id, switch_id, isMaster) {
    if (!isMaster) {
      return {
        event: 'no_permissions'
      }
    }
    if ((await Redis.exists(`${PLAYER_INFO_KEY}:${switch_id}`)) !== 0) {
      const open_id = await Redis.hget('Mozu:xiuxian:openid:reverse', id)
      const open_switchid = await Redis.hget('Mozu:xiuxian:openid:reverse', switch_id)

      const multi = Redis.multi()
      const tempKey = `Mozu:xiuxian:temp:${Date.now()}`
      multi.rename(`${PLAYER_INFO_KEY}:${id}`, tempKey)
      multi.rename(`${PLAYER_INFO_KEY}:${switch_id}`, `${PLAYER_INFO_KEY}:${id}`)
      multi.rename(tempKey, `${PLAYER_INFO_KEY}:${switch_id}`)

      multi.hset('Mozu:xiuxian:openid:forward', open_id, switch_id)
      multi.hset('Mozu:xiuxian:openid:forward', open_switchid, id)
      multi.hset('Mozu:xiuxian:openid:reverse', switch_id, open_id)
      multi.hset('Mozu:xiuxian:openid:reverse', id, open_switchid)

      await multi.exec()
      return {
        event: 'switch_success'
      }
    } else {
      return {
        event: 'not_switch_id'
      }
    }
  },

  /**
   * 换绑修仙ID
   * @param {number} id - 要换绑的修仙ID
   * @param {string} newOpenid - 新 玩家 的 openid
   * @param {boolean} isMaster - 是否为主人
   * @param {boolean} confirmed - 是否已确认
   * @returns 换绑结果
   */
  async rebindId(id, newOpenid, isMaster, confirmed = false) {
    if (!isMaster) {
      return {
        event: 'no_permissions'
      }
    }
    const targetId = Number(id)
    if (!Number.isSafeInteger(targetId) || targetId <= 0) {
      return {
        event: 'invalid_id'
      }
    }
    const openid = String(newOpenid ?? '').trim()
    if (!openid || /\s/.test(openid)) {
      return {
        event: 'invalid_openid'
      }
    }

    const result = await Redis.xiuxianRebindId(
      'Mozu:xiuxian:openid:forward',
      'Mozu:xiuxian:openid:reverse',
      `${PLAYER_INFO_KEY}:`,
      String(targetId),
      openid,
      confirmed ? '1' : '0'
    )
    const [code, oldOpenid, existingId] = Array.isArray(result) ? result : []
    if (code === 'ok') {
      return {
        event: 'rebind_success',
        data: {
          id: targetId,
          oldOpenid,
          newOpenid: openid,
          existingId: existingId ? Number(existingId) : null
        }
      }
    }
    if (code === 'need_confirm') {
      return {
        event: 'need_confirm',
        data: {
          id: targetId,
          oldOpenid,
          newOpenid: openid,
          existingId: existingId ? Number(existingId) : null
        }
      }
    }
    if (['not_id', 'not_bound', 'same_owner', 'mapping_error'].includes(code)) {
      return {
        event: code
      }
    }
    return {
      event: 'rebind_failed'
    }
  },

  /**
   * 互换两个修仙ID的 QQ 绑定（修仙ID 下的数据保持不变）
   * @param {number} id - 第一个修仙ID
   * @param {number} targetId - 第二个修仙ID
   * @param {boolean} isMaster - 是否为主人
   * @param {boolean} confirmed - 是否已确认
   * @returns 换绑结果
   */
  async swapBindings(id, targetId, isMaster, confirmed = false) {
    if (!isMaster) {
      return {
        event: 'no_permissions'
      }
    }
    const sourceId = Number(id)
    const otherId = Number(targetId)
    if (!Number.isSafeInteger(sourceId) || sourceId <= 0 || !Number.isSafeInteger(otherId) || otherId <= 0) {
      return {
        event: 'invalid_id'
      }
    }
    if (sourceId === otherId) {
      return {
        event: 'same_owner'
      }
    }
    const otherOpenid = await Redis.hget('Mozu:xiuxian:openid:reverse', String(otherId))
    if (!otherOpenid) {
      return {
        event: (await Redis.exists(`${PLAYER_INFO_KEY}:${otherId}`)) ? 'not_bound' : 'not_id'
      }
    }
    return await this.rebindId(sourceId, otherOpenid, isMaster, confirmed)
  }
}

function gettoday() {
  const currentDate = new Date()
  const year = currentDate.getFullYear()
  const month = (currentDate.getMonth() + 1).toString().padStart(2, '0')
  const day = currentDate.getDate().toString().padStart(2, '0')
  const date_time = `${year}-${month}-${day}`
  return date_time
}

function getStringTime(time) {
  const hours = Math.floor(time / 3600)
  const minutes = Math.floor((time % 3600) / 60)
  const seconds = time % 60
  const timeText = `${hours}小时${minutes}分${seconds}秒`
  return timeText
}

function getProfit(time) {
  let hours = Math.floor(time / 3600)
  const hoursMax = parseInt(Config.xiuxian.xiuxian.retreat.max, 10)
  if (hoursMax !== 0) {
    if (hours > hoursMax) {
      hours = hoursMax
    }
  }
  const cult = hours * parseInt(Config.xiuxian.xiuxian.retreat.cult, 10)
  return { cult }
}

function genCdkString(length = 16) {
  const cdk = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'
  let result = ''
  const bytes = crypto.randomBytes(16)
  for (let i = 0; i < length; i++) {
    result += cdk[bytes[i] % cdk.length]
  }
  return result
}

function safeParse(s) {
  try {
    return JSON.parse(s || '{}')
  } catch {
    return {}
  }
}

/**
 * 解析兑换码使用记录/时间，兼容 JSON 数组、标量旧数据、空值与损坏值
 * @param {*} raw - Redis 中读取的原始字段值
 * @returns {Array} 解析后的数组
 */
function parseCdkUseList(raw) {
  if (raw === null || raw === undefined) {
    return []
  }
  const text = String(raw).trim()
  if (!text) {
    return []
  }
  try {
    const parsed = JSON.parse(text)
    if (Array.isArray(parsed)) {
      return parsed
    }
    if (parsed === null || parsed === undefined || parsed === '') {
      return []
    }
    return [parsed]
  } catch {
    return [text]
  }
}

/**
 * 规范化兑换码奖励列表
 * @param {*} raw - value 中的 cultList/lsList
 * @returns {number[]} 安全整数数组
 */
function normalizeCdkRewardList(raw) {
  if (!Array.isArray(raw)) return []
  const list = []
  for (const item of raw) {
    if (typeof item !== 'number' && typeof item !== 'string') continue
    if (typeof item === 'string' && item.trim() === '') continue
    const number = Number(item)
    if (Number.isSafeInteger(number)) list.push(number)
  }
  return list
}

/**
 * 安全求和
 * @param {number[]} list
 * @returns {number|null}
 */
function sumSafeIntegers(list) {
  let sum = 0
  for (const value of list) {
    if (!Number.isSafeInteger(value) || !Number.isSafeInteger(sum + value)) return null
    sum += value
  }
  return sum
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * 安全解析 JSON 数组
 * @param {unknown} raw
 * @param {unknown[]} [fallback]
 * @returns {unknown[]}
 */
function parseJsonArray(raw, fallback = []) {
  if (raw === null || raw === undefined || raw === '') return fallback
  try {
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed : fallback
  } catch {
    return fallback
  }
}

/**
 * 取宗门等级配置
 * @param {unknown} level
 * @returns {object}
 */
function getSectLevelConfig(level) {
  const levels = Array.isArray(Config.xiuxian?.sect?.sect_level) ? Config.xiuxian.sect.sect_level : []
  if (levels.length === 0) return {}
  const parsed = parseInt(level, 10)
  if (!Number.isInteger(parsed) || parsed < 1) return levels[0]
  return levels[Math.min(parsed, levels.length) - 1]
}

/**
 * 安全解析宗门成员等级数组
 * @param {unknown} raw
 * @returns {Array<{id?: unknown, permission?: number}>}
 */
function parseMemberPermission(raw) {
  return parseJsonArray(raw).filter((item) => item && typeof item === 'object')
}

/**
 * 判断宗门成员是否拥有至少 minPermission 的权限
 * @param {Array<{id?: unknown, permission?: unknown}>} list
 * @param {unknown} id
 * @param {number} minPermission
 * @param {number} [maxPermission]
 * @returns {boolean}
 */
function hasSectPermission(list, id, minPermission, maxPermission = 10) {
  const target = String(id)
  const item = (Array.isArray(list) ? list : []).find((entry) => String(entry?.id) === target)
  const permission = Number(item?.permission)
  return Number.isFinite(permission) && permission >= minPermission && permission <= maxPermission
}

/**
 * 归一化双修邀请列表
 * @param {object} twoInfo
 * @returns {object[]}
 */
function getFortwoList(twoInfo) {
  if (!Array.isArray(twoInfo?.beginForTwoList)) return []
  return twoInfo.beginForTwoList.filter((item) => item && typeof item === 'object')
}

/**
 * 获取一组有序 Redis 锁
 * @param {string[]} keys
 * @param {{waitMs?: number, ttlMs?: number}} [options]
 * @returns {Promise<{keys: string[], token: string}|null>}
 */
async function acquireXiuxianLocks(keys, { waitMs = 3000, ttlMs = 5000 } = {}) {
  const sortedKeys = [...new Set(keys)].sort()
  const token = `${process.pid}:${Date.now()}:${crypto.randomBytes(8).toString('hex')}`
  const deadline = Date.now() + waitMs
  while (Date.now() < deadline) {
    const acquired = []
    let failed = false
    for (const key of sortedKeys) {
      let ok = false
      try {
        ok = Boolean(await Redis.set(key, token, 'NX', 'PX', ttlMs))
      } catch {
        ok = false
      }
      if (!ok) {
        failed = true
        break
      }
      acquired.push(key)
    }
    if (!failed) return { keys: sortedKeys, token }
    await releaseXiuxianLocks({ keys: acquired, token })
    await sleep(40 + Math.floor(Math.random() * 60))
  }
  return null
}

/**
 * 释放锁
 * @param {{keys: string[], token: string}|null} lock
 */
async function releaseXiuxianLocks(lock) {
  if (!lock?.keys?.length) return
  const script = "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end"
  for (const key of lock.keys) {
    try {
      await Redis.eval(script, 1, key, lock.token)
    } catch {
      try {
        if ((await Redis.get(key)) === lock.token) await Redis.del(key)
      } catch {}
    }
  }
}

/**
 * 在锁内执行 fn；拿锁超时返回 cdk_busy
 * @param {string[]} keys
 * @param {Function} fn
 * @param {{waitMs?: number, ttlMs?: number}} [options]
 */
async function withXiuxianLocks(keys, fn, options) {
  const lock = await acquireXiuxianLocks(keys, options)
  if (!lock) return { event: 'cdk_busy' }
  try {
    return await fn()
  } finally {
    await releaseXiuxianLocks(lock)
  }
}

/**
 * 原子提交兑换码使用记录与玩家奖励（Redis MULTI/EXEC）
 * @param {string} cdkKey
 * @param {Record<string, unknown>} cdkFields
 * @param {string} playerKey
 * @param {Record<string, unknown>} playerFields
 */
async function commitCdkeyChange(cdkKey, cdkFields, playerKey, playerFields) {
  const results = await Redis.multi().hmset(cdkKey, cdkFields).hmset(playerKey, playerFields).exec()
  if (!Array.isArray(results)) throw new Error('兑换码结果写入失败')
  const failed = results.find((item) => Array.isArray(item) && item[0])
  if (failed) throw failed[0]
}

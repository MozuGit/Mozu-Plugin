import { rm, cp } from 'fs/promises'
import path from 'path'
import { unlink } from 'node:fs/promises'

import Redis from '#Redis'
import Config from '#Config'
import { getBearerToken, isTokenValid } from '../../lib/panelAuth.js'
import { backupKeys, restoreKeys } from '../../scripts/backup.js'
import { listBackupFiles, resolveBackupFile, resolveUniqueBackupName } from '../../scripts/backupFiles.js'
import { Version } from '../../model/Config/Version.js'
import {
  buildDailyTrend,
  buildMonthlyTrend,
  countNewPlayers,
  getMonthDayKeys,
  getTrendAverage,
  parseActiveRange
} from '../utils/xiuxianActive.js'

import xiuxianElements from '../../guoba/schemas/xiuxian.js'

const ROOT_DROP_KEYS = ['five_elements', 'advanced', 'supreme', 'mozumo']

export const getInfo = async (req, res) => {
  try {
    const auth = await validateToken(req)
    if (!auth.valid) {
      return res.status(401).json({
        success: false,
        message: auth.error
      })
    }
    const playerCount = parseInt(await Redis.get('Mozu:xiuxian:openid:counter'), 10)
    const sectCount = parseInt(await Redis.get('Mozu:xiuxian:sectid:counter'), 10)
    const pipeline = Redis.pipeline()
    for (let i = 0; i < 10; i++) {
      pipeline.scard(`Mozu:xiuxian:active:${gettoday(i)}`)
    }
    const results = await pipeline.exec()
    const todayActive = results.map(([err, result]) => (err ? 0 : result)).reverse()
    const data = {
      playerCount: playerCount,
      todayActive: todayActive,
      sectCount: sectCount
    }

    const range = parseActiveRange(req.query.range)
    if (range !== null) {
      let trend
      if (range === 10) {
        trend = todayActive.map((active, index) => {
          const date = gettoday(9 - index)
          return {
            date,
            label: date.slice(5),
            active: Math.round(active || 0),
            type: 'day'
          }
        })
      } else if (range === 365) {
        trend = await buildMonthlyTrend(Redis)
      } else {
        trend = await buildDailyTrend(Redis, range)
      }
      data.range = range
      data.trend = trend
      data.average = getTrendAverage(trend)
      try {
        data.yesterdayNewPlayers = await countNewPlayers(Redis, playerCount)
      } catch {
        data.yesterdayNewPlayers = 0
      }
    }

    res.json({
      success: true,
      data: data
    })
  } catch (error) {
    res.json({ success: false, message: error.message })
  }
}

export const getActivePlayers = async (req, res) => {
  try {
    const auth = await validateToken(req)
    if (!auth.valid) {
      return res.status(401).json({
        success: false,
        message: auth.error
      })
    }
    const month = typeof req.query.month === 'string' ? req.query.month.trim() : ''
    let openids
    if (/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
      const [year, monthIndex] = month.split('-').map(Number)
      openids = await Redis.sunion(...getMonthDayKeys(year, monthIndex - 1))
    } else {
      openids = await Redis.smembers(`Mozu:xiuxian:active:${req.query.date ? req.query.date : gettoday()}`)
    }
    const pipeline = Redis.pipeline()
    for (const openid of openids) {
      pipeline.hget('Mozu:xiuxian:openid:forward', openid)
    }
    const results = await pipeline.exec()
    const data = openids.map((openid, index) => {
      return [openid, results[index][1]]
    })
    res.json({
      success: true,
      data: {
        players: data
      }
    })
  } catch (error) {
    res.json({ success: false, message: error.message })
  }
}

export const handleConfig = async (req, res) => {
  const auth = await validateToken(req)
  if (!auth.valid) {
    return res.status(401).json({
      success: false,
      message: auth.error
    })
  }
  const { action } = req.query
  try {
    if (action === 'get_config') {
      return await getConfig(req, res)
    }

    if (action === 'get_config_elements') {
      return await getConfigElements(req, res)
    }

    if (action === 'save_config') {
      return await saveConfig(req, res)
    }

    if (action === 'reset') {
      return await resetConfig(req, res)
    }

    if (action === 'get_groups') {
      return await getGroups(req, res)
    }

    return res.status(400).json({
      success: false,
      message: '未知的配置操作'
    })
  } catch (error) {
    res.json({
      success: false,
      message: error.message
    })
  }
}

const getConfig = async (req, res) => {
  try {
    res.json({
      success: true,
      data: {
        config: Config.getCfg().xiuxian
      }
    })
  } catch (error) {
    res.json({ success: false, message: error.message })
  }
}

const getConfigElements = async (req, res) => {
  try {
    res.json({
      success: true,
      data: {
        elements: xiuxianElements
      }
    })
  } catch (error) {
    res.json({ success: false, message: error.message })
  }
}

const saveConfig = async (req, res) => {
  try {
    const xiuxianData = req.body
    if (!isPlainObject(xiuxianData)) {
      return res.status(400).json({
        success: false,
        message: '请求体格式错误'
      })
    }

    const validationError = validateXiuxianConfigData(xiuxianData)
    if (validationError) {
      return res.json({
        success: false,
        message: validationError
      })
    }

    let saved = true
    const writeGroup = (file, data) => {
      if (!isPlainObject(data)) return
      const allowed = pickAllowedConfig(data, file)
      if (allowed === null) {
        saved = false
        return
      }
      for (const key of Object.keys(allowed)) {
        if (!Config.modify('xiuxian', file, key, allowed[key])) saved = false
      }
    }

    // setting / sect / title / beast
    for (const file of ['setting', 'sect', 'title', 'beast']) {
      writeGroup(file, xiuxianData[file])
    }

    // xiuxian.yaml
    writeGroup('xiuxian', xiuxianData.xiuxian)

    // Realm.yaml
    const hasRealm = xiuxianData.Realm !== undefined || xiuxianData.realm !== undefined
    if (hasRealm) {
      const realms = xiuxianData.Realm?.Realms ?? xiuxianData.realm
      if (!Config.modify('xiuxian', 'Realm', 'Realms', realms)) saved = false
    }

    // drop.yaml
    if (isPlainObject(xiuxianData.drop)) {
      const drop = pickAllowedConfig(xiuxianData.drop, 'drop')
      if (drop === null) {
        saved = false
      } else {
        if (Array.isArray(drop.secretRealms)) {
          const cleanRealms = drop.secretRealms.map((realm) => {
            const { pills, arts, ...cleanRealm } = realm
            return cleanRealm
          })
          if (!Config.modify('xiuxian', 'drop', 'secretRealms', cleanRealms)) saved = false
        }
        for (const key of Object.keys(drop)) {
          if (key === 'secretRealms') continue
          if (!Config.modify('xiuxian', 'drop', key, drop[key])) saved = false
        }
      }
    }

    // sroot.yaml
    writeGroup('sroot', xiuxianData.sroot)

    if (!saved) {
      return res.json({
        success: false,
        message: '配置写入失败，请检查 config/xiuxian 目录权限'
      })
    }

    res.json({
      success: true,
      message: '保存成功喵~'
    })
  } catch (error) {
    res.json({ success: false, message: error.message })
  }
}

/**
 * 判断是否为普通对象
 * @param {unknown} value
 * @returns {boolean}
 */
function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/**
 * 只保留默认配置中已存在的顶层 key
 * @param {object} data
 * @param {string} file
 * @returns {object}
 */
function pickAllowedConfig(data, file) {
  const defaults = Config.getDefSet('xiuxian', file)
  // 默认模板缺失/为空时不能静默跳过写入并返回成功
  if (!isPlainObject(defaults) || Object.keys(defaults).length === 0) return null
  const result = {}
  for (const key of Object.keys(data)) {
    if (Object.prototype.hasOwnProperty.call(defaults, key)) {
      result[key] = data[key]
    }
  }
  return result
}

/**
 * 校验修仙配置提交数据
 * @param {object} data
 * @returns {string|null} 错误提示，null 表示通过
 */
function validateXiuxianConfigData(data) {
  if (data.Realm !== undefined || data.realm !== undefined) {
    const realms = data.Realm?.Realms ?? data.realm
    if (!Array.isArray(realms) || realms.length === 0) return '境界配置不能为空'
    if (realms.some((realm) => !isPlainObject(realm) || typeof realm.name !== 'string' || !realm.name.trim())) {
      return '境界配置格式错误'
    }
  }

  if (data.drop !== undefined) {
    if (!isPlainObject(data.drop)) return '掉落配置格式错误'
    if (hasRepeatedId(data.drop.pills, data.drop.arts)) return '物品ID重复'
    if (data.drop.pills !== undefined && !Array.isArray(data.drop.pills)) return '丹药配置格式错误'
    if (data.drop.arts !== undefined && !Array.isArray(data.drop.arts)) return '功法配置格式错误'
    if (data.drop.secretRealms !== undefined) {
      if (!Array.isArray(data.drop.secretRealms) || data.drop.secretRealms.some((realm) => !isPlainObject(realm))) {
        return '秘境配置格式错误'
      }
    }
  }

  if (data.sroot !== undefined) {
    if (!isPlainObject(data.sroot)) return '灵根配置格式错误'
    if (data.sroot.sroot !== undefined) {
      if (!Array.isArray(data.sroot.sroot)) return '灵根配置格式错误'
      if (hasRepeatedId(data.sroot.sroot)) return '灵根ID重复'
    }
    if (data.sroot.root_drop !== undefined) {
      if (!isPlainObject(data.sroot.root_drop)) return '灵根概率配置格式错误'
      const rootDrop = data.sroot.root_drop
      const keys = Object.keys(rootDrop)
      if (
        keys.length !== ROOT_DROP_KEYS.length ||
        ROOT_DROP_KEYS.some((key) => !Object.prototype.hasOwnProperty.call(rootDrop, key))
      ) {
        return '灵根概率配置格式错误'
      }
      const values = Object.values(rootDrop)
      if (values.some((value) => typeof value !== 'number' || !Number.isFinite(value) || value < 0)) {
        return '灵根概率配置格式错误'
      }
      const total = values.reduce((sum, value) => sum + value, 0)
      if (total !== 100) return '灵根概率总和不等于100'
    }
  }

  return null
}

const resetConfig = async (req, res) => {
  try {
    const srcPath = path.join(Version.Plugin_Path, 'config', 'xiuxian', 'default')
    const destPath = path.join(Version.Plugin_Path, 'config', 'xiuxian', 'config')

    await rm(destPath, { recursive: true, force: true })
    await cp(srcPath, destPath, { recursive: true })
    const reloaded = await Config.reload('xiuxian')
    if (!reloaded) {
      return res.json({
        success: false,
        message: '重置完成，但配置缓存重载失败，请重启 Yunzai 使配置生效'
      })
    }

    res.json({ success: true, message: '重置修仙配置成功喵~' })
  } catch (error) {
    res.json({ success: false, message: error.message })
  }
}

const getGroups = async (req, res) => {
  try {
    const result = Array.from(Bot.gl.values())
      .filter((item) => item.group_id !== 'stdin')
      .map((item) => ({
        groupId: item.group_id,
        name: item.group_name || item.nickname || item.group_id
      }))
    res.json({
      success: true,
      data: {
        groups: result
      }
    })
  } catch (error) {
    res.json({ success: false, message: error.message })
  }
}

/**
 * 解析安全整数
 * @param {unknown} value
 * @returns {number|null}
 */
function toSafeInteger(value) {
  if (typeof value === 'number') return Number.isSafeInteger(value) ? value : null
  if (typeof value === 'string' && /^-?\d+$/.test(value.trim())) {
    const number = Number(value.trim())
    return Number.isSafeInteger(number) ? number : null
  }
  return null
}

/**
 * 解析非负整数并规范为字符串
 * @param {unknown} value
 * @returns {string|null}
 */
function toNonNegativeIntString(value) {
  if (typeof value === 'number') {
    return Number.isFinite(value) && Number.isInteger(value) && value >= 0 ? String(value) : null
  }
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
    return value.trim().replace(/^0+(?=\d)/, '')
  }
  return null
}

/**
 * 校验并规范化玩家称号列表
 * @param {unknown} value
 * @returns {Array<{title: string, getTime: number, validTime: number}>|null}
 */
function parseTitles(value) {
  if (!Array.isArray(value) || value.length > 100) return null
  const titles = []
  for (const item of value) {
    if (!isPlainObject(item) || typeof item.title !== 'string') return null
    const title = item.title.trim()
    if (!title || title.length > 100) return null
    const getTime = toSafeInteger(item.getTime ?? 0)
    const validTime = toSafeInteger(item.validTime ?? 0)
    if (getTime === null || validTime === null || getTime < 0 || validTime < 0) return null
    titles.push({ title, getTime, validTime })
  }
  return titles
}

function hasRepeatedId(...args) {
  const seen = new Set()
  for (const arr of args) {
    if (!Array.isArray(arr)) continue
    for (const item of arr) {
      if (!item?.id) continue
      if (seen.has(item.id)) {
        return true
      }
      seen.add(item.id)
    }
  }
  return false
}

export const handleCdk = async (req, res) => {
  const auth = await validateToken(req)
  if (!auth.valid) {
    return res.status(401).json({
      success: false,
      message: auth.error
    })
  }
  const { action } = req.query
  try {
    if (action === 'getlist') {
      return await getCdkList(req, res)
    }

    if (action === 'delete') {
      return await deleteCdks(req, res)
    }

    if (action === 'add' || action === 'modify') {
      return await addCdk(req, res, action === 'modify' ? 'modify' : 'add')
    }

    return res.status(400).json({
      success: false,
      message: '未知的兑换码操作'
    })
  } catch (error) {
    res.json({
      success: false,
      message: error.message
    })
  }
}

const getCdkList = async (req, res) => {
  try {
    const cdks = await Redis.smembers('Mozu:xiuxian:cdks')
    const pipeline = Redis.pipeline()
    for (const cdk of cdks) {
      pipeline.hgetall(`Mozu:xiuxian:cdk:${cdk}`)
    }
    const results = await pipeline.exec()
    const cdkInfos = []
    const staleNames = []
    results.forEach(([, result], index) => {
      const info = result || {}
      if (Object.keys(info).length === 0) {
        staleNames.push(cdks[index])
        return
      }
      cdkInfos.push({
        ...info,
        name: cdks[index]
      })
    })
    if (staleNames.length > 0) {
      await Redis.srem('Mozu:xiuxian:cdks', ...staleNames)
    }
    res.json({
      success: true,
      data: {
        cdks: cdkInfos
      }
    })
  } catch (error) {
    res.json({ success: false, message: error.message })
  }
}

const addCdk = async (req, res, action = 'add') => {
  try {
    const body = req.body || {}
    const rawName = typeof body.name === 'string' ? body.name : ''
    const trimmedName = rawName.trim()
    if (!trimmedName) {
      return res.json({ success: false, message: '兑换码不能为空' })
    }
    if (rawName.length > 256) {
      return res.json({ success: false, message: '兑换码不能超过 256 个字符' })
    }
    if (action === 'add' && /[\u0000-\u001f\u007f]/.test(rawName)) {
      return res.json({ success: false, message: '兑换码不能包含换行或控制字符' })
    }

    let name = trimmedName
    if (action === 'modify' && rawName !== trimmedName && (await Redis.exists(`Mozu:xiuxian:cdk:${rawName}`))) {
      name = rawName
    }
    if (action === 'add') {
      const candidates = rawName !== trimmedName ? [rawName, trimmedName] : [trimmedName]
      for (const candidate of candidates) {
        if ((await Redis.exists(`Mozu:xiuxian:cdk:${candidate}`)) === 1) {
          return res.json({ success: false, message: '兑换码已存在，请直接编辑或先删除' })
        }
      }
      const existingMembers = await Redis.smembers('Mozu:xiuxian:cdks')
      if (existingMembers.some((member) => String(member).trim() === trimmedName)) {
        return res.json({ success: false, message: '兑换码已存在，请直接编辑或先删除' })
      }
    }

    const key = `Mozu:xiuxian:cdk:${name}`
    const existing = await Redis.hgetall(key)
    const exists = Object.keys(existing || {}).length > 0
    if (action === 'modify' && !exists) {
      return res.json({ success: false, message: '兑换码不存在' })
    }

    let existingValue = {}
    if (existing?.value) {
      try {
        const parsed = JSON.parse(existing.value)
        if (isPlainObject(parsed)) existingValue = parsed
      } catch {}
    }

    const toBoolean = (value, fallback) => {
      if (value === undefined) return fallback
      if (typeof value === 'boolean') return value
      if (value === 1 || value === '1' || value === 'true') return true
      if (value === 0 || value === '0' || value === 'false') return false
      return fallback
    }
    const genera = toBoolean(body.genera, Boolean(existingValue.genera))
    const forceSetting = toBoolean(body.forceSetting, Boolean(existingValue.forceSetting))

    const normalizeRewardList = (value, fallback) => {
      if (value === undefined) return fallback
      if (!Array.isArray(value) || value.length > 1000) return null
      const list = []
      for (const item of value) {
        if (typeof item !== 'number' && typeof item !== 'string') return null
        if (typeof item === 'string' && item.trim() === '') return null
        const number = Number(item)
        if (!Number.isSafeInteger(number)) return null
        list.push(number)
      }
      return list
    }
    const cultList = normalizeRewardList(
      body.cultList,
      Array.isArray(existingValue.cultList) ? existingValue.cultList : []
    )
    const lsList = normalizeRewardList(body.lsList, Array.isArray(existingValue.lsList) ? existingValue.lsList : [])
    if (cultList === null || lsList === null) {
      return res.json({ success: false, message: '修为/灵石奖励必须为安全整数数组' })
    }
    const rewardSum = [...cultList, ...lsList].reduce((sum, value) => sum + value, 0)
    if (!Number.isSafeInteger(rewardSum)) {
      return res.json({ success: false, message: '修为/灵石奖励总和超出安全范围' })
    }

    const normalizeUseStatus = (value, fallback) => {
      if (value === undefined) return fallback
      if (value === 1 || value === '1' || value === true) return '1'
      if (value === 0 || value === '0' || value === false || value === '') return '0'
      return null
    }
    const normalizeUsageText = (value, fallback) => {
      if (value === undefined) return fallback
      if (typeof value !== 'string') return null
      return value
    }
    const useStatus = normalizeUseStatus(body.useStatus, existing?.['使用状态'] ?? '0')
    const useId = normalizeUsageText(body.useId, existing?.['使用ID'] ?? '')
    const useTime = normalizeUsageText(body.useTime, existing?.['使用时间'] ?? '')
    if (useStatus === null || useId === null || useTime === null) {
      return res.json({ success: false, message: '使用状态/使用人/使用时间格式错误' })
    }

    await Redis.hmset(key, {
      value: JSON.stringify({ genera, forceSetting, cultList, lsList }),
      使用状态: useStatus,
      使用ID: useId,
      使用时间: useTime
    })
    await Redis.sadd('Mozu:xiuxian:cdks', name)
    res.json({
      success: true
    })
  } catch (error) {
    res.json({ success: false, message: error.message })
  }
}

const deleteCdks = async (req, res) => {
  try {
    const { list } = req.body || {}
    if (!Array.isArray(list)) {
      return res.json({ success: false, message: '请提供要删除的兑换码列表' })
    }
    const rawNames = [...new Set(list.filter((item) => typeof item === 'string' && item.trim()))]
    const resolvedNames = []
    for (const rawName of rawNames) {
      let name = rawName
      if (rawName !== rawName.trim() && (await Redis.exists(`Mozu:xiuxian:cdk:${rawName}`)) === 0) {
        name = rawName.trim()
      }
      resolvedNames.push(name)
    }
    const names = [...new Set(resolvedNames)]
    if (names.length === 0) {
      return res.json({ success: false, message: '请指定要删除的兑换码' })
    }
    let touched = 0
    for (const cdk of names) {
      if (
        (await Redis.exists(`Mozu:xiuxian:cdk:${cdk}`)) === 1 ||
        (await Redis.sismember('Mozu:xiuxian:cdks', cdk)) === 1
      ) {
        touched += 1
      }
    }
    if (touched === 0) {
      return res.json({ success: false, message: '兑换码不存在' })
    }
    const pipeline = Redis.pipeline()
    for (const cdk of names) {
      pipeline.del(`Mozu:xiuxian:cdk:${cdk}`)
      pipeline.srem('Mozu:xiuxian:cdks', cdk)
    }
    await pipeline.exec()
    res.json({
      success: true
    })
  } catch (error) {
    res.json({ success: false, message: error.message })
  }
}

export const handlePlayer = async (req, res) => {
  const auth = await validateToken(req)
  if (!auth.valid) {
    return res.status(401).json({
      success: false,
      message: auth.error
    })
  }
  const { action } = req.query
  try {
    if (action === 'getlist') {
      return await getPlayerList(req, res)
    }

    if (action === 'modify') {
      return await modifyPlayer(req, res)
    }

    if (action === 'getrealm') {
      return await getRealm(req, res)
    }

    if (action === 'getsroot') {
      return await getSroot(req, res)
    }

    return res.status(400).json({
      success: false,
      message: '未知的玩家操作'
    })
  } catch (error) {
    res.json({
      success: false,
      message: error.message
    })
  }
}

const getPlayerList = async (req, res) => {
  try {
    const page = parseInt(req.query.page, 10)
    const start = (Number.isInteger(page) && page > 0 ? page : 0) * 10 + 1
    const id = parseInt(await Redis.get('Mozu:xiuxian:openid:counter'), 10)
    if (!Number.isInteger(id) || id < start) {
      return res.json({
        success: true,
        data: {
          players: [],
          playerCount: Number.isInteger(id) ? id : 0
        }
      })
    }
    const end = Math.min(start + 10, id + 1)
    const pipeline = Redis.pipeline()
    for (let i = start; i < end; i++) {
      pipeline.hgetall(`Mozu:xiuxian:playerInfo:${i}`)
    }
    const results = await pipeline.exec()
    const playerInfos = results.map(([, result], index) => {
      const info = result || {}
      let titles = []
      try {
        const parsed = JSON.parse(info.称号列表 || '[]')
        if (Array.isArray(parsed)) titles = parsed
      } catch {}
      return {
        id: start + index,
        cult: info.修为,
        ls: info.灵石,
        realm: info.境界,
        sex: info.性别,
        titleIndex: info.称号,
        titles,
        sroot: info.灵根
      }
    })
    res.json({
      success: true,
      data: {
        players: playerInfos,
        playerCount: id
      }
    })
  } catch (error) {
    res.json({ success: false, message: error.message })
  }
}

const modifyPlayer = async (req, res) => {
  try {
    const id = toSafeInteger(req.query.id)
    if (id === null || id <= 0) {
      return res.json({ success: false, message: '修仙ID格式错误' })
    }
    const key = `Mozu:xiuxian:playerInfo:${id}`
    if ((await Redis.exists(key)) === 0) {
      return res.json({ success: false, message: '修仙玩家不存在' })
    }

    const body = req.body || {}
    const updates = {}

    if (body.cult !== undefined) {
      const value = toNonNegativeIntString(body.cult)
      if (value === null) return res.json({ success: false, message: '修为格式错误' })
      updates.修为 = value
    }
    if (body.ls !== undefined) {
      const value = toNonNegativeIntString(body.ls)
      if (value === null) return res.json({ success: false, message: '灵石格式错误' })
      updates.灵石 = value
    }
    if (body.realm !== undefined) {
      const value = toSafeInteger(body.realm)
      const realmList = Array.isArray(Config.xiuxian?.Realm?.Realms) ? Config.xiuxian.Realm.Realms : []
      if (value === null || value < 0 || value > realmList.length) {
        return res.json({ success: false, message: '境界值超出范围' })
      }
      updates.境界 = String(value)
    }
    if (body.sroot !== undefined) {
      const value = toSafeInteger(body.sroot)
      const srootList = Array.isArray(Config.xiuxian?.sroot?.sroot) ? Config.xiuxian.sroot.sroot : []
      const valid =
        value !== null && value >= 0 && (value === 0 || srootList.some((item) => Number(item?.id) === value))
      if (!valid) return res.json({ success: false, message: '灵根值不存在' })
      updates.灵根 = String(value)
    }
    if (body.sex !== undefined) {
      if (!['男', '女', '未设置'].includes(body.sex)) {
        return res.json({ success: false, message: '性别格式错误' })
      }
      updates.性别 = body.sex
    }

    let titleCount = null
    if (body.titles !== undefined) {
      const titles = parseTitles(body.titles)
      if (!titles) return res.json({ success: false, message: '称号列表格式错误' })
      updates.称号列表 = JSON.stringify(titles)
      titleCount = titles.length
    }
    if (body.titleIndex !== undefined) {
      const value = toSafeInteger(body.titleIndex)
      if (value === null || value < -1) return res.json({ success: false, message: '当前称号格式错误' })
      if (titleCount === null) {
        let existingTitles = []
        try {
          const parsed = JSON.parse((await Redis.hget(key, '称号列表')) || '[]')
          if (Array.isArray(parsed)) existingTitles = parsed
        } catch {}
        titleCount = existingTitles.length
      }
      if (value > titleCount) {
        return res.json({ success: false, message: '当前称号索引超出范围' })
      }
      updates.称号 = String(value)
    }

    if (Object.keys(updates).length === 0) {
      return res.json({ success: false, message: '没有可更新的字段' })
    }

    await Redis.hmset(key, updates)
    res.json({ success: true })
  } catch (error) {
    res.json({ success: false, message: error.message })
  }
}

const getRealm = async (req, res) => {
  try {
    const realms = Array.isArray(Config.xiuxian?.Realm?.Realms) ? Config.xiuxian.Realm.Realms : []
    const data = realms
      .filter((realm) => realm && typeof realm === 'object' && typeof realm.name === 'string')
      .map((realm) => realm.name)
    res.json({
      success: true,
      data: ['无', ...data]
    })
  } catch (error) {
    res.json({ success: false, message: error.message })
  }
}

const getSroot = async (req, res) => {
  try {
    const data = [{ id: 0, name: '无' }]
    const sroots = Array.isArray(Config.xiuxian?.sroot?.sroot) ? Config.xiuxian.sroot.sroot : []
    sroots.forEach((realm) => {
      if (realm && typeof realm === 'object') {
        data.push({
          id: realm.id,
          name: realm.name
        })
      }
    })
    res.json({
      success: true,
      data: data
    })
  } catch (error) {
    res.json({ success: false, message: error.message })
  }
}

export const handleSect = async (req, res) => {
  const auth = await validateToken(req)
  if (!auth.valid) {
    return res.status(401).json({
      success: false,
      message: auth.error
    })
  }
  const { action } = req.query
  try {
    if (action === 'getlist') {
      return await getSectList(req, res)
    }

    if (action === 'modify') {
      return await modifySect(req, res)
    }

    return res.status(400).json({
      success: false,
      message: '未知的宗门操作'
    })
  } catch (error) {
    res.json({
      success: false,
      message: error.message
    })
  }
}

const getSectList = async (req, res) => {
  try {
    const page = Math.max(0, parseInt(req.query.page, 10) || 0)
    const start = page * 10 + 1
    const rawSectCount = parseInt(await Redis.get('Mozu:xiuxian:sectid:counter'), 10)
    const sectCount = Number.isInteger(rawSectCount) && rawSectCount > 0 ? rawSectCount : 0
    const maxLevel = Config.xiuxian.sect.sect_level.length
    if (sectCount === 0 || sectCount < start) {
      return res.json({
        success: true,
        data: {
          sects: [],
          sectCount,
          max_level: maxLevel
        }
      })
    }
    const end = Math.min(start + 10, sectCount + 1)
    const pipeline = Redis.pipeline()
    for (let i = start; i < end; i++) {
      pipeline.hgetall(`Mozu:xiuxian:sectInfo:${i}`)
    }
    const results = await pipeline.exec()
    const sectInfos = []
    results.forEach(([, result], index) => {
      const info = result || {}
      // 计数器空洞/缺失记录不展示空行
      if (Object.keys(info).length === 0) return
      sectInfos.push({
        id: start + index,
        name: info.宗门名称,
        level: info.宗门等级,
        desc: info.宗门简介,
        exp: info.宗门经验,
        noAudit: info.无需审核状态
      })
    })
    res.json({
      success: true,
      data: {
        sects: sectInfos,
        sectCount: sectCount,
        max_level: maxLevel
      }
    })
  } catch (error) {
    res.json({ success: false, message: error.message })
  }
}

const modifySect = async (req, res) => {
  try {
    const sectId = toSafeInteger(req.query.sectid)
    if (sectId === null || sectId <= 0) {
      return res.json({ success: false, message: '宗门ID格式错误' })
    }
    const key = `Mozu:xiuxian:sectInfo:${sectId}`
    if ((await Redis.exists(key)) === 0) {
      return res.json({ success: false, message: '宗门不存在' })
    }

    const body = req.body || {}
    const updates = {}
    if (body.name !== undefined) {
      if (typeof body.name !== 'string' || !body.name.trim() || body.name.trim().length > 100) {
        return res.json({ success: false, message: '宗门名称格式错误' })
      }
      updates.宗门名称 = body.name.trim()
    }
    if (body.level !== undefined) {
      const level = toSafeInteger(body.level)
      const maxLevel = Config.xiuxian.sect.sect_level.length
      if (level === null || level < 1 || level > maxLevel) {
        return res.json({ success: false, message: `宗门等级需在 1-${maxLevel} 之间` })
      }
      updates.宗门等级 = String(level)
    }
    if (body.desc !== undefined) {
      if (typeof body.desc !== 'string' || body.desc.length > 1000) {
        return res.json({ success: false, message: '宗门简介格式错误' })
      }
      updates.宗门简介 = body.desc || '未设置'
    }
    if (body.exp !== undefined) {
      const exp = toNonNegativeIntString(body.exp)
      if (exp === null) return res.json({ success: false, message: '宗门经验格式错误' })
      updates.宗门经验 = exp
    }
    if (body.noAudit !== undefined) {
      const value =
        body.noAudit === true || body.noAudit === 1 || body.noAudit === '1'
          ? '1'
          : body.noAudit === false || body.noAudit === 0 || body.noAudit === '0'
            ? '0'
            : null
      if (value === null) return res.json({ success: false, message: '无需审核状态格式错误' })
      updates.无需审核状态 = value
    }
    if (Object.keys(updates).length === 0) {
      return res.json({ success: false, message: '没有可更新的字段' })
    }

    await Redis.hmset(key, updates)
    res.json({ success: true })
  } catch (error) {
    res.json({ success: false, message: error.message })
  }
}

export const handleBackup = async (req, res) => {
  const auth = await validateToken(req)
  if (!auth.valid) {
    return res.status(401).json({
      success: false,
      message: auth.error
    })
  }
  const { action } = req.query
  try {
    if (action === 'getlist') {
      return await getBackupList(req, res)
    }

    if (action === 'restore') {
      return await restoreBackup(req, res)
    }

    if (action === 'backup') {
      return await Backup(req, res)
    }

    if (action === 'delete') {
      return await deleteBackup(req, res)
    }

    return res.json({ success: false, message: '未知的备份操作' })
  } catch (error) {
    res.json({
      success: false,
      message: error.message
    })
  }
}

const BACKUP_PATTERN = 'Mozu:xiuxian:*'

function getBackupDir() {
  return path.join(Version.Plugin_Path, 'backup', 'xiuxian')
}

const getBackupList = async (req, res) => {
  try {
    const backups = await listBackupFiles(getBackupDir())
    res.json({
      success: true,
      data: {
        backups
      }
    })
  } catch (error) {
    res.json({ success: false, message: error.message })
  }
}

const restoreBackup = async (req, res) => {
  try {
    const { filename } = req.query
    const backupDir = getBackupDir()
    const target = resolveBackupFile(backupDir, filename)
    if (!target) {
      return res.json({ success: false, message: '备份文件不存在' })
    }

    const stamp = formatTime(Date.now())
    const safetyFileName = await resolveUniqueBackupName(backupDir, `pre-restore-${stamp}`, `pre-restore-${stamp}.mzb`)
    if (!safetyFileName) {
      return res.json({ success: false, message: '无法生成还原前安全快照文件名，已取消还原' })
    }

    try {
      const restored = await restoreKeys(target.path, {
        purge: true,
        pattern: BACKUP_PATTERN,
        safetyBackupFile: path.join(backupDir, safetyFileName)
      })
      if (typeof restored !== 'number') {
        return res.json({ success: false, message: '备份文件中存在非法 key，已取消还原' })
      }
      res.json({
        success: true,
        message: `还原成功，还原前快照：${safetyFileName}`,
        data: { filename: target.name, restored, safetyBackup: safetyFileName }
      })
    } catch (error) {
      const safetyBackup = error?.safetyBackupFile ? path.basename(error.safetyBackupFile) : ''
      return res.json({
        success: false,
        message: safetyBackup
          ? `${error?.message || '还原失败'}（已保留还原前快照 ${safetyBackup}）`
          : error?.message || '还原失败',
        ...(safetyBackup ? { data: { safetyBackup } } : {})
      })
    }
  } catch (error) {
    res.json({ success: false, message: error.message })
  }
}

const Backup = async (req, res) => {
  try {
    const { filename } = req.query
    const backupDir = getBackupDir()
    const fileName = await resolveUniqueBackupName(backupDir, filename, formatTime(Date.now()) + '.mzb')
    if (!fileName) {
      return res.json({ success: false, message: '无法生成备份文件名' })
    }
    const filePath = path.join(backupDir, fileName)
    const result = await backupKeys(BACKUP_PATTERN, filePath)
    if (typeof result !== 'number') {
      return res.json({ success: false, message: '备份失败，请查看后台日志' })
    }
    res.json({ success: true, data: { filename: fileName, count: result } })
  } catch (error) {
    res.json({ success: false, message: error.message })
  }
}

const deleteBackup = async (req, res) => {
  try {
    const { files } = req.body
    if (!Array.isArray(files) || files.length === 0) {
      return res.json({ success: false, message: '请指定要删除的备份文件' })
    }
    const backupDir = getBackupDir()
    const targets = files.map((file) => resolveBackupFile(backupDir, file)).filter((target) => target !== null)
    if (targets.length === 0) {
      return res.json({ success: false, message: '备份文件不存在' })
    }
    const results = await Promise.allSettled(targets.map((target) => unlink(target.path)))
    const removed = []
    const failed = []
    results.forEach((result, index) => {
      if (result.status === 'fulfilled') removed.push(targets[index].name)
      else failed.push(targets[index].name)
    })
    if (failed.length > 0) {
      return res.json({
        success: false,
        message: `部分备份删除失败：${failed.join('、')}`,
        data: { removed, failed }
      })
    }
    res.json({ success: true, data: { removed } })
  } catch (error) {
    res.json({ success: false, message: error.message })
  }
}

async function validateToken(req) {
  const token = getBearerToken(req)
  if (!token) {
    return { valid: false, error: '未登录，请先登录' }
  }
  try {
    if (!(await isTokenValid(token))) {
      return { valid: false, error: 'token 无效或已过期' }
    }
    return { valid: true, token }
  } catch (error) {
    return { valid: false, error: '认证服务异常' }
  }
}

function gettoday(num = 0) {
  const currentDate = new Date()
  currentDate.setDate(currentDate.getDate() - num)
  const year = currentDate.getFullYear()
  const month = (currentDate.getMonth() + 1).toString().padStart(2, '0')
  const day = currentDate.getDate().toString().padStart(2, '0')
  const date_time = `${year}-${month}-${day}`
  return date_time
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

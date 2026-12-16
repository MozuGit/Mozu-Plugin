import _ from 'lodash'
import fs from 'fs/promises'
import path from 'node:path'
import { unflatten } from 'flat'

import Config from '#Config'
import { Version } from '../../model/Config/Version.js'
import { hashPassword } from '../../lib/password.js'
import { revokeAllTokens } from '../../lib/panelAuth.js'

import RedisConfig from './Redis.js'
import panel from './panel.js'
import xiuxian from './xiuxian.js'
import openai from './openai.js'
import _interface from './interface.js'
import example from './example.js'
import groupAdmin from './groupAdmin.js'

export const schemas = [...RedisConfig, ...panel, ...xiuxian, ...groupAdmin, ...example, ...openai, ..._interface]

const ROOT_DROP_KEYS = ['five_elements', 'advanced', 'supreme', 'mozumo']

export function getConfigData() {
  const config = Config.getCfg()
  const panel = config.panel
  return {
    ...config,
    panel: {
      ...panel,
      login: {
        ...panel?.login,
        password: '',
        totp: {
          ...panel?.login?.totp,
          secret: ''
        }
      }
    }
  }
}

export function setConfigData(data, { Result }) {
  const nested = unflatten(data)
  const loginData = nested.panel?.login
  const passwordUpdated = Boolean(loginData?.password)
  if (loginData) {
    if (loginData.password) {
      loginData.password = hashPassword(loginData.password)
    } else {
      loginData.password = Config.panel.login.password
    }
    const currentTotp = Config.panel.login.totp || {}
    const submittedTotp = loginData.totp || {}
    loginData.totp = {
      enabled: submittedTotp.enabled ?? currentTotp.enabled ?? false,
      secret: submittedTotp.secret || currentTotp.secret || ''
    }
  }
  const xiuxianError = validateXiuxianConfig(nested.xiuxian)
  if (xiuxianError) {
    return Result.error(xiuxianError)
  }
  batchModifyConfig([
    { dir: 'config', file: 'Redis', data: nested.config?.Redis },
    { dir: 'config', file: 'openai', data: nested.config?.openai },
    { dir: 'config', file: 'interface', data: nested.config?.interface },
    { dir: 'groupAdmin', file: 'setting', data: nested.groupAdmin?.setting },
    { dir: 'example', file: 'makeMessage', data: nested.example?.makeMessage },
    { dir: 'example', file: 'fayan', data: nested.example?.fayan },
    { dir: 'example', file: 'like', data: nested.example?.like },
    { dir: 'example', file: 'chosenOne', data: nested.example?.chosenOne },
    { dir: 'panel', file: 'login', data: loginData },
    { dir: 'panel', file: 'auth', data: nested.panel?.auth }
  ])
  handleXiuxianConfig(nested.xiuxian)
  if (passwordUpdated) {
    revokeAllTokens().catch((error) => {
      logger.warn(`[魔族陌面版] 锅巴修改密码后清理旧登录令牌失败：${error?.message || error}`)
    })
  }
  return Result.ok({}, '保存成功喵~')
}

function batchModifyConfig(configs) {
  for (const { dir, file, data } of configs) {
    if (!data || typeof data !== 'object') continue

    Object.keys(data).forEach((key) => {
      Config.modify(dir, file, key, data[key])
    })
  }
}

function validateXiuxianConfig(xiuxianData) {
  if (!xiuxianData) return
  if (xiuxianData.Realm !== undefined || xiuxianData.realm !== undefined) {
    const realms = xiuxianData.Realm?.Realms ?? xiuxianData.realm
    if (!Array.isArray(realms) || realms.length === 0) return '境界配置不能为空'
    if (realms.some((realm) => !isPlainObject(realm) || typeof realm.name !== 'string' || !realm.name.trim())) {
      return '境界配置格式错误'
    }
  }
  if (xiuxianData.drop !== undefined) {
    if (!isPlainObject(xiuxianData.drop)) return '掉落配置格式错误'
    if (hasRepeatedId(xiuxianData.drop.pills, xiuxianData.drop.arts)) {
      return '物品ID重复'
    }
    if (xiuxianData.drop.pills !== undefined && !Array.isArray(xiuxianData.drop.pills)) return '丹药配置格式错误'
    if (xiuxianData.drop.arts !== undefined && !Array.isArray(xiuxianData.drop.arts)) return '功法配置格式错误'
    if (xiuxianData.drop.secretRealms !== undefined) {
      if (
        !Array.isArray(xiuxianData.drop.secretRealms) ||
        xiuxianData.drop.secretRealms.some((realm) => !isPlainObject(realm))
      ) {
        return '秘境配置格式错误'
      }
    }
  }
  if (xiuxianData.sroot !== undefined) {
    if (!isPlainObject(xiuxianData.sroot)) return '灵根配置格式错误'
    if (xiuxianData.sroot.sroot !== undefined) {
      if (!Array.isArray(xiuxianData.sroot.sroot)) return '灵根配置格式错误'
      if (hasRepeatedId(xiuxianData.sroot.sroot)) {
        return '灵根ID重复'
      }
    }
    if (xiuxianData.sroot.root_drop !== undefined) {
      if (!isPlainObject(xiuxianData.sroot.root_drop)) return '灵根概率配置格式错误'
      const rootDrop = xiuxianData.sroot.root_drop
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
      if (values.reduce((sum, value) => sum + value, 0) !== 100) {
        return '灵根概率总和不等于100'
      }
    }
  }
}

function handleXiuxianConfig(xiuxianData) {
  if (!xiuxianData) return
  const configMappings = [
    { file: 'setting', data: xiuxianData.setting },
    { file: 'sect', data: xiuxianData.sect },
    { file: 'title', data: xiuxianData.title },
    { file: 'beast', data: xiuxianData.beast }
  ]
  for (const { file, data } of configMappings) {
    if (data && typeof data === 'object') {
      Object.keys(data).forEach((key) => {
        Config.modify('xiuxian', file, key, data[key])
      })
    }
  }
  if (xiuxianData.xiuxian && typeof xiuxianData.xiuxian === 'object') {
    Object.keys(xiuxianData.xiuxian).forEach((key) => {
      if (key === 'range') {
        const rangeData = xiuxianData.xiuxian.range
        if (rangeData && typeof rangeData === 'object') {
          Config.modify('xiuxian', 'xiuxian', 'range', rangeData)
        }
      } else {
        Config.modify('xiuxian', 'xiuxian', key, xiuxianData.xiuxian[key])
      }
    })
  }
  if (xiuxianData.Realm !== undefined || xiuxianData.realm !== undefined) {
    const realms = xiuxianData.Realm?.Realms ?? xiuxianData.realm
    Config.modify('xiuxian', 'Realm', 'Realms', realms)
  }
  if (xiuxianData.drop) {
    if (Array.isArray(xiuxianData.drop.secretRealms)) {
      const cleanRealms = xiuxianData.drop.secretRealms.map((realm) => {
        const { pills, arts, ...cleanRealm } = realm
        return cleanRealm
      })
      Config.modify('xiuxian', 'drop', 'secretRealms', cleanRealms)
    }
    const keysToSkip = ['secretRealms', 'pills', 'arts']
    Object.keys(xiuxianData.drop).forEach((key) => {
      if (!keysToSkip.includes(key)) {
        Config.modify('xiuxian', 'drop', key, xiuxianData.drop[key])
      }
    })
    if (xiuxianData.drop.pills) {
      Config.modify('xiuxian', 'drop', 'pills', xiuxianData.drop.pills)
    }
    if (xiuxianData.drop.arts) {
      Config.modify('xiuxian', 'drop', 'arts', xiuxianData.drop.arts)
    }
  }
  if (xiuxianData.sroot) {
    Object.keys(xiuxianData.sroot).forEach((key) => {
      Config.modify('xiuxian', 'sroot', key, xiuxianData.sroot[key])
    })
  }
}

export const actions = {
  resetxxConfig: async (params, { Result }) => {
    try {
      const srcPath = path.join(Version.Plugin_Path, 'config', 'xiuxian', 'default')
      const destPath = path.join(Version.Plugin_Path, 'config', 'xiuxian', 'config')

      await fs.rm(destPath, { recursive: true, force: true })
      await fs.cp(srcPath, destPath, { recursive: true })
      await Config.reload('xiuxian')

      return Result.ok({}, '重置修仙配置成功喵~')
    } catch (error) {
      return Result.error('重置配置失败: ' + error.message)
    }
  },
  forceClose: async (params, { Result }) => {
    try {
      Config.modify('panel', 'login', 'totp.enabled', false)
      Config.modify('panel', 'login', 'totp.secret', '')
      try {
        await revokeAllTokens()
      } catch (error) {
        logger.warn(`[魔族陌面版] 强制关闭 TOTP 后清理旧登录令牌失败：${error?.message || error}`)
      }
      return Result.ok({}, '强制关闭TOTP成功喵~')
    } catch (error) {
      return Result.error('强制关闭失败: ' + error.message)
    }
  }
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

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

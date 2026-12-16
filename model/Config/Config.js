import fs from 'node:fs'
import path from 'node:path'

import chokidar from 'chokidar'
import _ from 'lodash'

import { Version } from './Version.js'
import { YamlReader } from './YamlReader.js'

const SAFE_CONFIG_NAME_RE = /^[A-Za-z0-9_-]+$/
const UNSAFE_CONFIG_SEGMENTS = new Set(['__proto__', 'prototype', 'constructor'])

/**
 * 校验配置 key
 * @param {unknown} keyPath
 * @returns {boolean}
 */
function isSafeConfigKey(keyPath) {
  if (typeof keyPath !== 'string' || keyPath.length === 0 || keyPath.length > 200) return false
  return keyPath.split('.').every((segment) => {
    return (
      segment.length > 0 &&
      segment.length <= 100 &&
      SAFE_CONFIG_NAME_RE.test(segment) &&
      !UNSAFE_CONFIG_SEGMENTS.has(segment)
    )
  })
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
 * 递归合并默认配置与用户配置
 * @param {unknown} defaults
 * @param {unknown} user
 * @returns {unknown}
 */
function mergeConfig(defaults, user) {
  if (!isPlainObject(defaults)) return user ?? defaults ?? {}
  if (!isPlainObject(user)) return user ?? defaults
  const result = { ...defaults }
  for (const key of Object.keys(user)) {
    if (UNSAFE_CONFIG_SEGMENTS.has(key)) continue
    const userValue = user[key]
    if (userValue === null || userValue === undefined) {
      if (Object.prototype.hasOwnProperty.call(defaults, key)) {
        result[key] = defaults[key]
      } else {
        delete result[key]
      }
      continue
    }
    if (isPlainObject(defaults[key]) && isPlainObject(userValue)) {
      result[key] = mergeConfig(defaults[key], userValue)
    } else {
      result[key] = userValue
    }
  }
  return result
}

function logConfigWarn(message) {
  try {
    if (typeof logger !== 'undefined') logger.warn?.(message)
    else console.warn(message)
  } catch {}
}

let yzCfg
try {
  yzCfg = (await import(Version.Plugin_Path + '/../../lib/config/config.js')).default
} catch (e) {
  logger.error(`[${Version.Plugin_Name}]未获取到config.js ${logger.yellow('通知所有主人')} 将无法使用`)
}

class Cfg {
  constructor() {
    this.configCache = {}
    this.watcher = {}
    this.initCfg()
  }

  /** 配置根目录 */
  get cfgRoot() {
    return path.join(Version.Plugin_Path, 'config')
  }

  /** 自动获取全部配置文件夹 */
  get dirCfgNames() {
    const root = this.cfgRoot
    if (!fs.existsSync(root)) {
      return []
    }
    return fs
      .readdirSync(root, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
      .map((entry) => entry.name)
      .filter(
        (name) =>
          this.isDirectory(path.join(root, name, 'default')) || this.isDirectory(path.join(root, name, 'config'))
      )
      .sort()
  }

  /** 判断路径是否为文件夹 */
  isDirectory(dirPath) {
    try {
      return fs.statSync(dirPath).isDirectory()
    } catch {
      return false
    }
  }

  /** 初始化配置 */
  initCfg(dirCfgName = null) {
    const names = dirCfgName ? [dirCfgName] : this.dirCfgNames
    for (const dirName of names) {
      if (!this.dirCfgNames.includes(dirName)) continue
      const dirCfgPath = path.join(this.cfgRoot, dirName, 'config')
      const defCfgPath = path.join(this.cfgRoot, dirName, 'default')
      if (!fs.existsSync(dirCfgPath)) {
        fs.mkdirSync(dirCfgPath, { recursive: true })
      }
      if (!fs.existsSync(defCfgPath)) {
        continue
      }
      fs.readdirSync(defCfgPath)
        .filter((file) => file.endsWith('.yaml'))
        .forEach((file) => {
          const name = path.basename(file, '.yaml')
          const userCfgPath = path.join(dirCfgPath, file)
          if (!fs.existsSync(userCfgPath)) {
            fs.copyFileSync(path.join(defCfgPath, file), userCfgPath)
          }
          this.watch(userCfgPath, name, dirName)
        })
    }
  }

  /** 读取默认或用户配置 */
  getDefOrConfig(dirCfgName, name) {
    return mergeConfig(this.getDefSet(dirCfgName, name), this.getConfig(dirCfgName, name))
  }

  /** 默认配置 */
  getDefSet(dirCfgName, name) {
    return this.getYaml(dirCfgName, 'default', name)
  }

  /** 用户配置 */
  getConfig(dirCfgName, name) {
    return this.getYaml(dirCfgName, 'config', name)
  }

  /** 获取 YAML 配置 */
  getYaml(dirCfgName, type, name) {
    let filePath = path.join(Version.Plugin_Path, 'config', dirCfgName, type, `${name}.yaml`)
    let key = `${dirCfgName}.${type}.${name}`
    if (this.configCache[key]) return this.configCache[key]
    if (!fs.existsSync(filePath)) {
      this.configCache[key] = {}
      return this.configCache[key]
    }
    try {
      this.configCache[key] = new YamlReader(filePath).jsonData
      this.watch(filePath, name, dirCfgName)
    } catch (error) {
      console.error(`读取配置文件失败: ${filePath}`, error)
      this.configCache[key] = {}
    }
    return this.configCache[key]
  }

  /** 监听配置文件 */
  watch(file, name, dirCfgName) {
    let key = `${dirCfgName}.config.${name}`
    if (this.watcher[key]) return
    const watcher = chokidar.watch(file, { persistent: true })
    this.watcher[key] = watcher
    watcher.on('error', (error) => {
      logConfigWarn(`[Mozu-Plugin][Config] 监听配置文件失败：${file} —— ${error?.message || error}`)
    })
    watcher.on(
      'change',
      _.debounce(async () => {
        try {
          const oldConfig = _.cloneDeep(this.configCache[key] || {})
          const nextConfig = new YamlReader(file).jsonData
          this.configCache[key] = nextConfig
          const changes = this.findDifference(oldConfig, nextConfig)
          for (const changeKey in changes) {
            const value = changes[changeKey]
          }
        } catch (error) {
          logConfigWarn(`[Mozu-Plugin][Config] 重新读取配置失败，保留旧配置：${file} —— ${error?.message || error}`)
        }
      }, 500)
    )
  }

  /**
   * 重新加载指定模块的配置
   * @param {string} dirCfgName
   * @returns {Promise<boolean>}
   */
  async reload(dirCfgName) {
    if (typeof dirCfgName !== 'string' || !this.dirCfgNames.includes(dirCfgName)) return false
    const prefix = `${dirCfgName}.`
    const closing = []
    for (const key of Object.keys(this.watcher)) {
      if (!key.startsWith(prefix)) continue
      const watcher = this.watcher[key]
      delete this.watcher[key]
      try {
        closing.push(Promise.resolve(watcher?.close?.()))
      } catch {}
    }
    await Promise.allSettled(closing)
    for (const key of Object.keys(this.configCache)) {
      if (key.startsWith(prefix)) delete this.configCache[key]
    }
    this.initCfg(dirCfgName)
    return true
  }

  /** 获取所有配置 */
  getCfg() {
    let result = {}
    for (const dirCfgName of this.dirCfgNames) {
      const defCfgPath = path.join(Version.Plugin_Path, 'config', dirCfgName, 'default')
      const dirCfgPath = path.join(Version.Plugin_Path, 'config', dirCfgName, 'config')
      if (!fs.existsSync(defCfgPath)) continue
      const files = fs.readdirSync(defCfgPath).filter((file) => file.endsWith('.yaml'))
      for (const file of files) {
        const name = path.basename(file, '.yaml')
        const userCfgPath = path.join(dirCfgPath, file)
        if (!fs.existsSync(userCfgPath)) {
          fs.copyFileSync(path.join(defCfgPath, file), userCfgPath)
        }
        if (!result[dirCfgName]) {
          result[dirCfgName] = {}
        }
        result[dirCfgName][name] = this.getDefOrConfig(dirCfgName, name)
      }
    }
    return result
  }

  /** 修改配置 */
  modify(dirCfgName, name, key, value) {
    if (!this.dirCfgNames.includes(dirCfgName)) return false
    if (typeof name !== 'string' || !SAFE_CONFIG_NAME_RE.test(name)) return false
    if (!isSafeConfigKey(key)) return false
    if (value === undefined) return false

    const configDir = path.resolve(this.cfgRoot, dirCfgName, 'config')
    const filePath = path.resolve(configDir, `${name}.yaml`)
    if (path.dirname(filePath) !== configDir) return false

    if (!fs.existsSync(filePath)) {
      const defaultDir = path.resolve(this.cfgRoot, dirCfgName, 'default')
      const defFilePath = path.resolve(defaultDir, `${name}.yaml`)
      if (path.dirname(defFilePath) !== defaultDir) return false
      if (fs.existsSync(defFilePath)) {
        const dirPath = path.dirname(filePath)
        if (!fs.existsSync(dirPath)) {
          fs.mkdirSync(dirPath, { recursive: true })
        }
        fs.copyFileSync(defFilePath, filePath)
      } else {
        return false
      }
    }
    new YamlReader(filePath).set(key, value)
    delete this.configCache[`${dirCfgName}.config.${name}`]
    return true
  }

  findDifference(obj1, obj2) {
    return _.reduce(
      obj1,
      (result, value, key) => {
        if (!_.isEqual(value, obj2[key])) {
          result[key] = { oldValue: value, newValue: obj2[key] }
        }
        return result
      },
      _.reduce(
        obj2,
        (result, value, key) => {
          if (!(key in obj1)) {
            result[key] = { oldValue: undefined, newValue: value }
          }
          return result
        },
        {}
      )
    )
  }
}

export default new Proxy(new Cfg(), {
  get(target, prop) {
    if (prop === 'masterQQ') {
      return yzCfg?.masterQQ
    }
    if (prop in target) {
      return typeof target[prop] === 'function' ? target[prop].bind(target) : target[prop]
    }

    if (typeof prop === 'string' && target.dirCfgNames.includes(prop)) {
      const dirCfgName = prop
      return new Proxy(
        {},
        {
          get(_, fileName) {
            if (typeof fileName !== 'string') return undefined
            if (fileName === 'then') return undefined
            return target.getDefOrConfig(dirCfgName, fileName)
          }
        }
      )
    }

    return undefined
  }
})

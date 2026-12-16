/** 旧版 JSON 备份解析 */

const EMPTY_BACKUP_MESSAGE = '备份文件为空'

/**
 * 把文本或 Buffer 统一成字符串
 * @param {unknown} content 备份文件内容
 * @returns {string} 文本
 */
function toText(content) {
  if (typeof content === 'string') return content
  if (Buffer.isBuffer(content)) return content.toString('utf8')
  if (content === null || content === undefined) return ''
  return String(content)
}

/**
 * 按旧逻辑补齐外层数组括号
 * @param {unknown} content 文本或 Buffer
 * @returns {string} 补齐括号后的文本；空内容返回空字符串
 */
function normalizeJsonText(content) {
  let text = toText(content).trim()
  if (!text) return ''
  if (!text.startsWith('[')) text = '[' + text
  if (!text.endsWith(']')) text = text + ']'
  return text
}

/**
 * 移除字符串外部的多余/尾随逗号
 * @param {string} text 已补齐外层括号的文本
 * @returns {string} 修复后的文本
 */
function repairJsonText(text) {
  const source = String(text ?? '')
  let output = ''
  let inString = false

  for (let index = 0; index < source.length; index += 1) {
    const char = source[index]

    if (inString) {
      output += char
      if (char === '\\') {
        if (index + 1 < source.length) {
          output += source[index + 1]
          index += 1
        }
      } else if (char === '"') {
        inString = false
      }
      continue
    }

    if (char === '"') {
      inString = true
      output += char
      continue
    }

    if (char === ',') {
      let next = index + 1
      while (next < source.length && /\s/.test(source[next])) next += 1
      const following = source[next]
      if (following === '}' || following === ']' || following === ',') continue
    }

    output += char
  }

  return output
}

/**
 * 解析旧版 JSON 备份内容为记录数组
 * @param {string|Buffer} content 备份文件内容
 * @returns {any[]} 记录数组
 * @throws {Error} 内容为空、不是有效 JSON 或不是数组时抛出清晰错误
 */
function parseJsonRecords(content) {
  const text = normalizeJsonText(content)
  if (!text) throw new Error(EMPTY_BACKUP_MESSAGE)

  let data
  try {
    data = JSON.parse(text)
  } catch (directError) {
    const repaired = repairJsonText(text)
    try {
      data = JSON.parse(repaired)
    } catch (repairError) {
      throw new Error(`备份文件不是有效的 JSON：${repairError?.message || repairError}`, { cause: directError })
    }
  }

  if (!Array.isArray(data)) throw new Error('备份文件不是有效的记录数组')
  return data
}

export { parseJsonRecords, repairJsonText }

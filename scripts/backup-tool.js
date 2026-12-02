import fs from 'node:fs'
import path from 'node:path'

import {
  MzbError,
  MZB_EXT,
  buildMzbBuffer,
  decodeRecords,
  isMzbBuffer,
  readHeader,
  readTrailer,
  verifyChecksum
} from './mzb.js'

const USAGE = `用法：node scripts/backup-tool.js <命令> [参数]

  inspect <file>                            查看格式、记录数、类型分布与 CRC 状态
  dump <file> [--pretty] [--out <file>]     导出为 JSON 记录数组（支持 .mzb 与旧版 .json）
  pack <in.json> <out.mzb> [--created 时间] 把 JSON 记录数组打包成 .mzb
  verify <file>                             仅校验备份文件完整性
  convert <dir> [--delete] [--force]        批量把目录里的 .json 转成 .mzb

时间可写毫秒时间戳、秒级时间戳或 ISO 字符串；不写则使用当前时间。`

function formatTime(timestamp) {
  return new Date(timestamp).toLocaleString('zh-CN', { hour12: false })
}

function formatSize(bytes) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`
}

function parseTimestamp(value) {
  if (value === undefined || value === null || value === '') return Date.now()
  if (/^\d+$/.test(String(value))) {
    const number = Number(value)
    return number > 1e12 ? number : number * 1000
  }
  const time = Date.parse(String(value))
  if (!Number.isFinite(time)) throw new Error(`无法解析时间：${value}`)
  return time
}

function parseArgs(args) {
  const positional = []
  const flags = new Set()
  const values = {}

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]
    if (arg === '--out' || arg === '--created') {
      values[arg] = args[index + 1]
      index += 1
    } else if (arg.startsWith('--')) {
      flags.add(arg)
    } else {
      positional.push(arg)
    }
  }
  return { positional, flags, values }
}

function normalizeJsonRecords(content) {
  let text = String(content ?? '').trim()
  if (!text) throw new Error('备份文件为空')
  if (!text.startsWith('[')) text = '[' + text
  if (!text.endsWith(']')) text = text + ']'
  text = text.replace(/,\s*([}\]])/g, '$1').replace(/,\s*,/g, ',')

  let records
  try {
    records = JSON.parse(text)
  } catch (error) {
    throw new Error(`不是有效的 JSON 记录数组：${error?.message || error}`)
  }
  if (!Array.isArray(records)) throw new Error('不是有效的 JSON 记录数组')
  return records
}

function readBackupFile(filePath) {
  const buffer = fs.readFileSync(filePath)

  if (!isMzbBuffer(buffer)) {
    return {
      format: 'json',
      buffer,
      header: null,
      trailer: null,
      records: normalizeJsonRecords(buffer.toString('utf8'))
    }
  }

  const header = readHeader(buffer)
  const trailer = readTrailer(buffer)
  verifyChecksum(buffer, header, trailer)

  const records = Array.from(decodeRecords(buffer, header))
  if (records.length !== trailer.recordCount) {
    throw new MzbError(`记录数与文件尾声明不一致 备份文件可能已损坏`)
  }
  return { format: 'mzb', buffer, header, trailer, records }
}

function describeTypes(records) {
  const stats = new Map()
  for (const record of records) {
    const type = String(record?.type ?? 'unknown')
    stats.set(type, (stats.get(type) ?? 0) + 1)
  }
  return [...stats.entries()].map(([type, count]) => `${type} ${count}`).join(' · ') || '无'
}

function sampleKeys(records) {
  return records
    .slice(0, 5)
    .map((record) => String(record?.key ?? ''))
    .filter(Boolean)
    .join('、')
}

function commandInspect(args) {
  const { positional } = parseArgs(args)
  const [file] = positional
  if (!file) throw new Error('请指定要查看的备份文件')

  const filePath = path.resolve(file)
  const info = readBackupFile(filePath)

  if (info.format === 'json') {
    console.log(`文件：${filePath}`)
    console.log('格式：旧版 JSON（仍可直接还原）')
    console.log(`记录数：${info.records.length}`)
    console.log(`大小：${formatSize(info.buffer.length)}`)
    console.log(`类型分布：${describeTypes(info.records)}`)
    console.log(`带 TTL：${info.records.filter((record) => record?.ttl).length}`)
    console.log(`示例 key：${sampleKeys(info.records) || '无'}`)
    return
  }

  const checksum = verifyChecksum(info.buffer, info.header, info.trailer)
  console.log(`文件：${filePath}`)
  console.log(`格式：MZB v${info.header.version}（自定义二进制）`)
  console.log(`创建时间：${formatTime(info.header.createdAt)}`)
  console.log(`记录数：${info.records.length}（文件尾声明 ${info.trailer.recordCount}）`)
  console.log(
    `大小：${formatSize(info.buffer.length)}（payload ${formatSize(info.header.payloadEnd - info.header.payloadStart)}）`
  )
  console.log(`CRC32：通过（0x${checksum.toString(16).padStart(8, '0')}）`)
  console.log(`类型分布：${describeTypes(info.records)}`)
  console.log(`带 TTL：${info.records.filter((record) => record?.ttl).length}`)
  console.log(`示例 key：${sampleKeys(info.records) || '无'}`)
}

function commandVerify(args) {
  const { positional } = parseArgs(args)
  const [file] = positional
  if (!file) throw new Error('请指定要校验的备份文件')

  const filePath = path.resolve(file)
  const buffer = fs.readFileSync(filePath)

  if (!isMzbBuffer(buffer)) {
    const records = normalizeJsonRecords(buffer.toString('utf8'))
    console.log(`✓ ${path.basename(filePath)}：旧版 JSON，${records.length} 条记录`)
    return
  }

  const header = readHeader(buffer)
  const trailer = readTrailer(buffer)
  verifyChecksum(buffer, header, trailer)

  let recordCount = 0
  for (const _record of decodeRecords(buffer, header)) recordCount += 1
  if (recordCount !== trailer.recordCount) {
    throw new MzbError(
      `记录数与文件尾声明不一致（实际 ${recordCount}，文件记录 ${trailer.recordCount}），备份文件可能已损坏`
    )
  }
  console.log(`✓ ${path.basename(filePath)}：MZB v${header.version}，${recordCount} 条记录，CRC32 校验通过`)
}

function commandDump(args) {
  const { positional, flags, values } = parseArgs(args)
  const [file] = positional
  if (!file) throw new Error('请指定要导出的备份文件')

  const info = readBackupFile(path.resolve(file))
  const text = JSON.stringify(info.records, null, flags.has('--pretty') ? 2 : 0)

  if (values['--out']) {
    const target = path.resolve(values['--out'])
    fs.writeFileSync(target, text + '\n')
    console.log(`已导出 ${info.records.length} 条记录到 ${target}`)
    return
  }
  console.log(text)
}

function commandPack(args) {
  const { positional, values } = parseArgs(args)
  const [inputFile, outputFile] = positional
  if (!inputFile || !outputFile) throw new Error('用法：pack <in.json> <out.mzb> [--created 时间]')

  const createdAt = parseTimestamp(values['--created'])
  const records = normalizeJsonRecords(fs.readFileSync(path.resolve(inputFile), 'utf8'))
  const buffer = buildMzbBuffer(records, { createdAt })

  const target = path.resolve(outputFile)
  fs.mkdirSync(path.dirname(target), { recursive: true })
  fs.writeFileSync(target, buffer)

  const header = readHeader(buffer)
  const trailer = readTrailer(buffer)
  verifyChecksum(buffer, header, trailer)
  console.log(`✓ 已打包 ${records.length} 条记录到 ${target}（${formatSize(buffer.length)}）`)
}

function commandConvert(args) {
  const { positional, flags } = parseArgs(args)
  const [dir] = positional
  if (!dir) throw new Error('用法：convert <dir> [--delete] [--force]')

  const deleteSource = flags.has('--delete')
  const force = flags.has('--force')
  const sourceDir = path.resolve(dir)

  const names = fs
    .readdirSync(sourceDir)
    .filter((name) => name.toLowerCase().endsWith('.json'))
    .sort((left, right) => left.localeCompare(right))

  if (names.length === 0) {
    console.log(`${sourceDir} 下没有 .json 备份`)
    return
  }

  let converted = 0
  let skipped = 0
  let failed = 0

  for (const name of names) {
    const source = path.join(sourceDir, name)
    const target = path.join(sourceDir, name.replace(/\.json$/i, '') + MZB_EXT)

    if (!force && fs.existsSync(target)) {
      skipped += 1
      console.log(`- 跳过 ${name}（${path.basename(target)} 已存在）`)
      continue
    }

    try {
      const records = normalizeJsonRecords(fs.readFileSync(source, 'utf8'))
      const createdAt = fs.statSync(source).mtimeMs
      fs.writeFileSync(target, buildMzbBuffer(records, { createdAt }))
      if (deleteSource) fs.unlinkSync(source)
      converted += 1
      console.log(`✓ ${name} → ${path.basename(target)}（${records.length} 条记录）`)
    } catch (error) {
      failed += 1
      console.error(`✗ ${name}：${error?.message || error}`)
    }
  }

  console.log(`\n完成：转换 ${converted} 个，跳过 ${skipped} 个，失败 ${failed} 个`)
  if (failed > 0) process.exitCode = 1
}

async function main() {
  const [, , command, ...rest] = process.argv
  const commands = {
    inspect: commandInspect,
    dump: commandDump,
    pack: commandPack,
    verify: commandVerify,
    convert: commandConvert,
    help: () => console.log(USAGE)
  }

  if (!command || command === '--help' || command === '-h') {
    console.log(USAGE)
    return
  }

  const handler = commands[command]
  if (!handler) {
    console.error(`未知命令：${command}\n`)
    console.log(USAGE)
    process.exitCode = 1
    return
  }

  await handler(rest)
}

main().catch((error) => {
  console.error(`[mzb] ${error?.message || error}`)
  process.exitCode = 1
})

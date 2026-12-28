import fs from 'node:fs'
import path from 'node:path'

import { MzbError, decodeRecords, openMzbBuffer } from '../model/backup/mzb.js'

const USAGE = `用法：node scripts/backup-tool.js <命令> [参数]

  inspect <file>                        查看格式、记录数、类型分布与 CRC 状态
  dump <file> [--pretty] [--out <file>] 导出为 JSON 记录数组（仅供查看）
  verify <file>                         仅校验备份文件完整性`

function formatTime(timestamp) {
  return new Date(timestamp).toLocaleString('zh-CN', { hour12: false })
}

function formatSize(bytes) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`
}

function parseArgs(args) {
  const positional = []
  const flags = new Set()
  const values = {}

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]
    if (arg === '--out') {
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

function readBackupFile(filePath) {
  const buffer = fs.readFileSync(filePath)
  const { header, trailer, payload, checksum } = openMzbBuffer(buffer)
  const records = Array.from(decodeRecords(payload))
  if (records.length !== trailer.recordCount) {
    throw new MzbError(`记录数与文件尾声明不一致 备份文件可能已损坏`)
  }
  return { buffer, header, trailer, checksum, records }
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

  const checksum = info.checksum
  console.log(`文件：${filePath}`)
  console.log(`格式：MZB v${info.header.version}（自定义二进制）`)
  console.log(`创建时间：${formatTime(info.header.createdAt)}`)
  console.log(`混淆：${info.header.obfuscated ? '已启用（XOR 流，随机 nonce）' : '未启用'}`)
  console.log(`记录数：${info.records.length}（文件尾声明 ${info.trailer.recordCount}）`)
  console.log(
    `大小：${formatSize(info.buffer.length)}（payload ${formatSize(info.header.payloadEnd - info.header.payloadStart)}）`
  )
  console.log(
    info.header.hasChecksum && typeof checksum === 'number'
      ? `CRC32：通过（0x${checksum.toString(16).padStart(8, '0')}）`
      : 'CRC32：未启用 CRC（文件未写入校验值）'
  )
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

  const { header, trailer, payload } = openMzbBuffer(buffer)

  let recordCount = 0
  for (const _record of decodeRecords(payload)) recordCount += 1
  if (recordCount !== trailer.recordCount) {
    throw new MzbError(
      `记录数与文件尾声明不一致（实际 ${recordCount}，文件记录 ${trailer.recordCount}），备份文件可能已损坏`
    )
  }
  const checksumStatus = header.hasChecksum ? 'CRC32 校验通过' : '未启用 CRC（仅校验结构与记录数）'
  console.log(
    `✓ ${path.basename(filePath)}：MZB v${header.version}，${recordCount} 条记录，${checksumStatus}` +
      (header.obfuscated ? '，混淆数据解混淆正常' : '')
  )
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

async function main() {
  const [, , command, ...rest] = process.argv
  const commands = {
    inspect: commandInspect,
    dump: commandDump,
    verify: commandVerify,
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

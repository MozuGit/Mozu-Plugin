import fs from 'node:fs'
import { open } from 'node:fs/promises'
import { Writable } from 'node:stream'

const MZB_EXT = '.mzb'
const MAGIC = Buffer.from('MOZUBK', 'latin1')
const END_MAGIC = Buffer.from('MZEND\u0000\u0000\u0000', 'latin1')
const FORMAT_VERSION = 1
const HEADER_SIZE = 24
const TRAILER_SIZE = 16
const FLAG_CRC32 = 1
const MAX_UINT32 = 0xffffffff
const MAX_VARUINT = Number.MAX_SAFE_INTEGER

const TYPE_TO_TAG = { string: 1, hash: 2, list: 3, set: 4, zset: 5 }
const TAG_TO_TYPE = ['', 'string', 'hash', 'list', 'set', 'zset']

class MzbError extends Error {
  constructor(message) {
    super(message)
    this.name = 'MzbError'
  }
}

function isSupportedType(type) {
  return typeof type === 'string' && Object.hasOwn(TYPE_TO_TAG, type)
}

/* ---------------------------------- CRC32 --------------------------------- */

const CRC32_TABLE = new Uint32Array(256)
for (let index = 0; index < 256; index += 1) {
  let value = index
  for (let bit = 0; bit < 8; bit += 1) {
    value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1
  }
  CRC32_TABLE[index] = value >>> 0
}

class Crc32 {
  constructor() {
    this.state = 0xffffffff
  }

  update(buffer) {
    let state = this.state
    for (let index = 0; index < buffer.length; index += 1) {
      state = CRC32_TABLE[(state ^ buffer[index]) & 0xff] ^ (state >>> 8)
    }
    this.state = state >>> 0
    return this
  }

  digest() {
    return (this.state ^ 0xffffffff) >>> 0
  }
}

function crc32(buffer) {
  return new Crc32().update(buffer).digest()
}

/* ---------------------------------- 编码 ---------------------------------- */

function toText(value) {
  if (typeof value === 'string') return value
  if (value === null || value === undefined) return ''
  if (Buffer.isBuffer(value)) return value.toString('utf8')
  return String(value)
}

function toHashEntries(value) {
  if (Array.isArray(value)) {
    const entries = []
    for (let index = 0; index + 1 < value.length; index += 2) {
      entries.push([toText(value[index]), toText(value[index + 1])])
    }
    return entries
  }
  if (value && typeof value === 'object') {
    return Object.entries(value).map(([field, fieldValue]) => [field, toText(fieldValue)])
  }
  return []
}

class ByteWriter {
  constructor(initialSize = 256) {
    this.buffer = Buffer.allocUnsafe(Math.max(32, initialSize))
    this.length = 0
  }

  _ensure(size) {
    if (this.length + size <= this.buffer.length) return
    let nextSize = this.buffer.length * 2
    while (nextSize < this.length + size) nextSize *= 2
    const next = Buffer.allocUnsafe(nextSize)
    this.buffer.copy(next, 0, 0, this.length)
    this.buffer = next
  }

  u8(value) {
    this._ensure(1)
    this.buffer[this.length] = value & 0xff
    this.length += 1
    return this
  }

  u32(value) {
    this._ensure(4)
    this.buffer.writeUInt32LE(value >>> 0, this.length)
    this.length += 4
    return this
  }

  f64(value) {
    this._ensure(8)
    this.buffer.writeDoubleLE(Number(value), this.length)
    this.length += 8
    return this
  }

  varuint(value) {
    let rest = Math.trunc(Number(value))
    if (!Number.isSafeInteger(rest) || rest < 0) throw new MzbError(`变长整数取值非法：${value}`)
    this._ensure(8)
    do {
      let byte = rest % 128
      rest = Math.floor(rest / 128)
      if (rest > 0) byte |= 0x80
      this.buffer[this.length] = byte
      this.length += 1
    } while (rest > 0)
    return this
  }

  bytes(value) {
    const buffer = Buffer.isBuffer(value) ? value : Buffer.from(String(value), 'utf8')
    this._ensure(buffer.length)
    buffer.copy(this.buffer, this.length)
    this.length += buffer.length
    return this
  }

  string(value) {
    const buffer = Buffer.isBuffer(value) ? value : Buffer.from(String(value ?? ''), 'utf8')
    this.varuint(buffer.length)
    return this.bytes(buffer)
  }

  toBuffer() {
    return this.buffer.subarray(0, this.length)
  }
}

function createHeader(createdAt = Date.now()) {
  const header = Buffer.alloc(HEADER_SIZE)
  MAGIC.copy(header, 0)
  header.writeUInt16LE(FORMAT_VERSION, 6)
  header.writeUInt16LE(FLAG_CRC32, 8)
  const time = Number(createdAt)
  header.writeDoubleLE(Number.isFinite(time) ? time : Date.now(), 10)
  return header
}

function createTrailer(checksum, recordCount) {
  const trailer = Buffer.alloc(TRAILER_SIZE)
  trailer.writeUInt32LE(checksum >>> 0, 0)
  trailer.writeUInt32LE(recordCount >>> 0, 4)
  END_MAGIC.copy(trailer, 8)
  return trailer
}

/**
 * 把单条备份记录编码为 payload 片段
 * @param {{key: string, type: string, ttl: number|null, value: any}} record 备份记录
 * @returns {Buffer} 编码后的字节
 */
function encodeRecord(record) {
  const { key, type, ttl, value } = record ?? {}
  const tag = isSupportedType(type) ? TYPE_TO_TAG[type] : 0
  if (!tag) throw new MzbError(`不支持的 Redis 类型：${type ?? 'unknown'}（key: ${key ?? 'unknown'}）`)
  if (typeof key !== 'string' || key.length === 0) throw new MzbError('备份记录缺少 key')

  const writer = new ByteWriter(256)
  writer.string(key)
  writer.u8(tag)

  const ttlSeconds =
    typeof ttl === 'number' && Number.isFinite(ttl) && ttl > 0 ? Math.min(Math.floor(ttl), MAX_UINT32) : 0
  writer.u8(ttlSeconds > 0 ? 1 : 0)
  if (ttlSeconds > 0) writer.u32(ttlSeconds)

  switch (type) {
    case 'string': {
      writer.string(toText(value))
      break
    }
    case 'hash': {
      const entries = toHashEntries(value)
      writer.varuint(entries.length)
      for (const [field, fieldValue] of entries) {
        writer.string(field)
        writer.string(fieldValue)
      }
      break
    }
    case 'list':
    case 'set': {
      const items = Array.isArray(value) ? value.map(toText) : []
      writer.varuint(items.length)
      for (const item of items) writer.string(item)
      break
    }
    case 'zset': {
      const items = Array.isArray(value) ? value : []
      const count = Math.floor(items.length / 2)
      writer.varuint(count)
      for (let index = 0; index < count; index += 1) {
        writer.string(toText(items[index * 2]))
        writer.string(toText(items[index * 2 + 1]))
      }
      break
    }
    default:
      throw new MzbError(`不支持的 Redis 类型：${type}`)
  }

  return writer.toBuffer()
}

/* ---------------------------------- 解码 ---------------------------------- */

class ByteReader {
  constructor(buffer, offset = 0, limit = buffer.length) {
    this.buffer = buffer
    this.offset = offset
    this.limit = Math.min(limit, buffer.length)
  }

  get remaining() {
    return this.limit - this.offset
  }

  _need(size) {
    if (size < 0 || this.offset + size > this.limit) {
      throw new MzbError(`备份数据不完整：偏移 ${this.offset} 处需要 ${size} 字节，仅剩 ${this.remaining} 字节`)
    }
  }

  u8() {
    this._need(1)
    const value = this.buffer[this.offset]
    this.offset += 1
    return value
  }

  u32() {
    this._need(4)
    const value = this.buffer.readUInt32LE(this.offset)
    this.offset += 4
    return value
  }

  f64() {
    this._need(8)
    const value = this.buffer.readDoubleLE(this.offset)
    this.offset += 8
    return value
  }

  bytes(size) {
    this._need(size)
    const value = this.buffer.subarray(this.offset, this.offset + size)
    this.offset += size
    return value
  }

  string() {
    return this.bytes(this.varuint()).toString('utf8')
  }

  varuint() {
    let result = 0
    let scale = 1
    for (let index = 0; index < 8; index += 1) {
      const byte = this.u8()
      result += (byte & 0x7f) * scale
      if (result > MAX_VARUINT) throw new MzbError(`备份数据中的变长整数溢出（偏移 ${this.offset}）`)
      if ((byte & 0x80) === 0) return result
      scale *= 128
    }
    throw new MzbError(`备份数据中的变长整数格式非法（偏移 ${this.offset}）`)
  }
}

function readHeader(buffer) {
  if (!Buffer.isBuffer(buffer)) throw new MzbError('备份数据必须是 Buffer')
  if (buffer.length < HEADER_SIZE + TRAILER_SIZE) throw new MzbError('备份文件过小，不是有效的 .mzb 备份')
  if (!buffer.subarray(0, MAGIC.length).equals(MAGIC)) throw new MzbError('文件头不匹配：不是 .mzb 备份文件')

  const version = buffer.readUInt16LE(6)
  if (version !== FORMAT_VERSION) throw new MzbError(`不支持的备份格式版本：${version}（当前支持 ${FORMAT_VERSION}）`)

  const flags = buffer.readUInt16LE(8)
  return {
    version,
    flags,
    hasChecksum: (flags & FLAG_CRC32) !== 0,
    createdAt: buffer.readDoubleLE(10),
    headerSize: HEADER_SIZE,
    trailerSize: TRAILER_SIZE,
    payloadStart: HEADER_SIZE,
    payloadEnd: buffer.length - TRAILER_SIZE
  }
}

function readTrailer(buffer) {
  if (buffer.length < HEADER_SIZE + TRAILER_SIZE) throw new MzbError('备份文件过小，不是有效的 .mzb 备份')
  const offset = buffer.length - TRAILER_SIZE
  if (!buffer.subarray(offset + 8, offset + TRAILER_SIZE).equals(END_MAGIC)) {
    throw new MzbError('文件尾标记缺失：备份文件可能被截断或损坏')
  }
  return {
    payloadCrc32: buffer.readUInt32LE(offset),
    recordCount: buffer.readUInt32LE(offset + 4)
  }
}

function verifyChecksum(buffer, header, trailer) {
  if (!header.hasChecksum) return null
  const actual = crc32(buffer.subarray(header.payloadStart, header.payloadEnd))
  if (actual !== trailer.payloadCrc32) {
    const expectedText = trailer.payloadCrc32.toString(16).padStart(8, '0')
    const actualText = actual.toString(16).padStart(8, '0')
    throw new MzbError(`CRC32 校验失败（文件记录 0x${expectedText}，实际 0x${actualText}），备份文件可能已损坏`)
  }
  return actual
}

function isMzbBuffer(buffer) {
  return Buffer.isBuffer(buffer) && buffer.length >= MAGIC.length && buffer.subarray(0, MAGIC.length).equals(MAGIC)
}

function readValue(reader, type) {
  if (type === 'string') return reader.string()

  const count = reader.varuint()
  if (count > reader.remaining) {
    throw new MzbError(`记录元素数量超出文件范围（声明 ${count}，剩余 ${reader.remaining} 字节）`)
  }

  if (type === 'hash') {
    const hash = {}
    for (let index = 0; index < count; index += 1) {
      const field = reader.string()
      const fieldValue = reader.string()
      Object.defineProperty(hash, field, { value: fieldValue, enumerable: true, configurable: true, writable: true })
    }
    return hash
  }

  const items = new Array(type === 'zset' ? count * 2 : count)
  if (type === 'zset') {
    for (let index = 0; index < count; index += 1) {
      items[index * 2] = reader.string()
      items[index * 2 + 1] = reader.string()
    }
    return items
  }

  for (let index = 0; index < count; index += 1) items[index] = reader.string()
  return items
}

/**
 * 逐条解码 payload 中的记录
 * @param {Buffer} buffer 备份文件内容
 * @param {ReturnType<typeof readHeader>} [header] 已解析的文件头
 */
function* decodeRecords(buffer, header = readHeader(buffer)) {
  const reader = new ByteReader(buffer, header.payloadStart, header.payloadEnd)
  while (reader.offset < reader.limit) {
    const key = reader.string()
    const tag = reader.u8()
    const type = TAG_TO_TYPE[tag]
    if (!type) throw new MzbError(`未知的记录类型标记：${tag}（偏移 ${reader.offset - 1}）`)

    const hasTtl = reader.u8()
    if (hasTtl !== 0 && hasTtl !== 1) throw new MzbError(`非法的 TTL 标记：${hasTtl}（偏移 ${reader.offset - 1}）`)
    const ttl = hasTtl === 1 ? reader.u32() : null

    const value = readValue(reader, type)
    yield { key, type, ttl: ttl && ttl > 0 ? ttl : null, value }
  }
}

/**
 * 读取并校验一个 .mzb 文件
 * @param {string} filePath 文件路径
 */
function readMzbFile(filePath) {
  const buffer = fs.readFileSync(filePath)
  const header = readHeader(buffer)
  const trailer = readTrailer(buffer)
  verifyChecksum(buffer, header, trailer)

  const records = Array.from(decodeRecords(buffer, header))
  if (records.length !== trailer.recordCount) {
    throw new MzbError(
      `记录数与文件尾声明不一致（实际 ${records.length}，文件记录 ${trailer.recordCount}），备份文件可能已损坏`
    )
  }
  return { header, trailer, records }
}

/**
 * 在内存中构建完整的 .mzb 文件内容
 * @param {Iterable<object>} records 备份记录
 * @param {{createdAt?: number}} [options] 选项
 */
function buildMzbBuffer(records, { createdAt = Date.now() } = {}) {
  const chunks = [createHeader(createdAt)]
  const checksum = new Crc32()
  let recordCount = 0

  for (const record of records) {
    if (recordCount >= MAX_UINT32) throw new MzbError('备份记录数超出格式上限')
    const chunk = encodeRecord(record)
    checksum.update(chunk)
    chunks.push(chunk)
    recordCount += 1
  }

  chunks.push(createTrailer(checksum.digest(), recordCount))
  return Buffer.concat(chunks)
}

/* -------------------------------- 流式写入器 ------------------------------- */

async function writeFully(handle, buffer) {
  let offset = 0
  while (offset < buffer.length) {
    const { bytesWritten } = await handle.write(buffer, offset, buffer.length - offset)
    if (!bytesWritten) throw new MzbError('写入备份文件失败：未写入任何字节')
    offset += bytesWritten
  }
}

class MzbFileWritable extends Writable {
  constructor(filePath, options = {}) {
    super({ objectMode: true })
    this.filePath = filePath
    this.createdAt = options.createdAt ?? Date.now()
    this.handle = null
    this.checksum = new Crc32()
    this.totalExported = 0
  }

  _construct(callback) {
    this._open()
      .then(() => callback())
      .catch((error) => callback(error))
  }

  async _open() {
    this.handle = await open(this.filePath, 'w')
    await writeFully(this.handle, createHeader(this.createdAt))
  }

  _write(record, _encoding, callback) {
    this._writeRecord(record)
      .then(() => callback())
      .catch((error) => callback(error))
  }

  async _writeRecord(record) {
    const chunk = encodeRecord(record)
    await writeFully(this.handle, chunk)
    this.checksum.update(chunk)
    this.totalExported += 1
  }

  _final(callback) {
    this._finish()
      .then(() => callback())
      .catch((error) => callback(error))
  }

  async _finish() {
    if (this.totalExported > MAX_UINT32) throw new MzbError('备份记录数超出格式上限')
    await writeFully(this.handle, createTrailer(this.checksum.digest(), this.totalExported))
    await this.handle.sync()
    await this._close()
  }

  _destroy(error, callback) {
    this._close()
      .then(() => callback(error))
      .catch(() => callback(error))
  }

  async _close() {
    if (!this.handle) return
    const handle = this.handle
    this.handle = null
    await handle.close().catch(() => {})
  }
}

export {
  Crc32,
  MzbError,
  MzbFileWritable,
  MZB_EXT,
  buildMzbBuffer,
  crc32,
  decodeRecords,
  encodeRecord,
  isMzbBuffer,
  isSupportedType,
  readHeader,
  readMzbFile,
  readTrailer,
  verifyChecksum
}

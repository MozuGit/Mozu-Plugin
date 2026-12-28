/**
 * MZB（Mozu Backup）—— 备份文件自定义二进制格式
 *
 * 文件布局（整数均为小端 little-endian）：
 *
 *   Header 24 字节
 *     0   6  magic        "MOZUBK"
 *     6   2  version      u16，当前为 1
 *     8   2  flags        u16，bit0 = 带 CRC32，bit1 = payload 已混淆
 *    10   8  createdAt    f64，毫秒时间戳
 *    18   6  nonce        混淆盐（未混淆时为 0）
 *
 *   Payload：记录依次排列，无分隔符（flags bit1 为 1 时整段经 XOR 流混淆）
 *     varuint keyLen | key(UTF-8)
 *     u8      type       1=string 2=hash 3=list 4=set 5=zset
 *     u8      hasTtl     1=有 TTL，0=永久
 *     u32     ttl        仅 hasTtl=1 时存在，单位秒
 *     value（按 type 编码）
 *       string : varuint len | 内容(UTF-8)
 *       hash   : varuint count | count × (varuint 字段长 | 字段 | varuint 值长 | 值)
 *       list   : varuint count | count × (varuint 成员长 | 成员)
 *       set    : 同 list
 *       zset   : varuint count | count × (varuint 成员长 | 成员 | varuint 分值长 | 分值)
 *
 *   Trailer 16 字节
 *     0   4  payloadCrc32   u32，payload 的 CRC32（按解混淆后的明文计算）
 *     4   4  recordCount    u32，记录条数
 *     8   8  endMagic       "MZEND\0\0\0"
 *
 * 变长无符号整数（varuint）采用 LEB128 编码，最多 8 字节。
 *
 * 混淆（obfuscation）：只用于避免备份文件被 strings / 文本编辑器直接读懂，不是加密。
 * 每个文件写入随机 6 字节 nonce，用 xorshift32 生成密钥流对 payload 逐字节 XOR；
 * 种子由 nonce 与固定常量混合得到，算法就是本文件源码，不能用于保密。
 * 未混淆的文件（flags bit1 为 0）仍按明文读取，保证旧备份兼容。
 *
 * 本模块只依赖 node:fs / node:stream / node:crypto，不连接 Redis，可被脚本工具单独复用。
 */
import { randomBytes } from 'node:crypto'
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
const FLAG_OBFUSCATED = 2
const NONCE_OFFSET = 18
const NONCE_SIZE = 6

/**
 * 把非空自定义 nonce 归一化为固定 6 字节
 * @param {Buffer|number[]|string|null|undefined} nonce
 * @returns {Buffer|null}
 */
function normalizeNonce(nonce) {
  if (!nonce) return null
  const source = Buffer.isBuffer(nonce) ? nonce : Buffer.from(nonce)
  if (source.length === NONCE_SIZE) return Buffer.from(source)
  const normalized = Buffer.alloc(NONCE_SIZE)
  source.copy(normalized, 0, 0, Math.min(source.length, NONCE_SIZE))
  return normalized
}
const MAX_UINT32 = 0xffffffff
const MAX_VARUINT = Number.MAX_SAFE_INTEGER
const OBFUSCATION_SEED = 'Mozu-Plugin/MZB/v1'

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

/* ------------------------------- 混淆（XOR 流） ------------------------------ */

function fnv1a(bytes, seed = 0x811c9dc5) {
  let hash = seed >>> 0
  for (let index = 0; index < bytes.length; index += 1) {
    hash ^= bytes[index]
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash >>> 0
}

/**
 * XOR 密钥流：xorshift32 生成器
 */
class Obfuscator {
  constructor(nonce) {
    const salt = normalizeNonce(nonce) ?? Buffer.alloc(0)
    const seed = fnv1a(Buffer.concat([Buffer.from(OBFUSCATION_SEED, 'utf8'), salt]))
    this.state = seed || 0x9e3779b9
    this.offset = 0
    this.stream = 0
  }

  _step() {
    let state = this.state
    state ^= state << 13
    state >>>= 0
    state ^= state >>> 17
    state ^= state << 5
    state >>>= 0
    this.state = state || 0x6d2b79f5
    return this.state
  }

  update(buffer) {
    for (let index = 0; index < buffer.length; index += 1) {
      if ((this.offset & 3) === 0) this.stream = this._step()
      buffer[index] ^= (this.stream >>> ((this.offset & 3) * 8)) & 0xff
      this.offset += 1
    }
    return buffer
  }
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

function createHeader(createdAt = Date.now(), nonce = null) {
  const header = Buffer.alloc(HEADER_SIZE)
  MAGIC.copy(header, 0)
  header.writeUInt16LE(FORMAT_VERSION, 6)

  let flags = FLAG_CRC32
  if (nonce) {
    flags |= FLAG_OBFUSCATED
    normalizeNonce(nonce).copy(header, NONCE_OFFSET, 0, NONCE_SIZE)
  }
  header.writeUInt16LE(flags, 8)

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
  const obfuscated = (flags & FLAG_OBFUSCATED) !== 0
  return {
    version,
    flags,
    hasChecksum: (flags & FLAG_CRC32) !== 0,
    obfuscated,
    nonce: obfuscated ? Buffer.from(buffer.subarray(NONCE_OFFSET, NONCE_OFFSET + NONCE_SIZE)) : null,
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

/**
 * 取出去混淆后的 payload 明文
 * @param {Buffer} buffer 备份文件内容
 * @param {ReturnType<typeof readHeader>} header 已解析的文件头
 * @returns {Buffer} payload 明文（未混淆时是原 buffer 的视图）
 */
function payloadPlaintext(buffer, header) {
  const payload = buffer.subarray(header.payloadStart, header.payloadEnd)
  if (!header.obfuscated) return payload
  return new Obfuscator(header.nonce).update(Buffer.from(payload))
}

function verifyChecksum(payload, trailer) {
  const actual = crc32(payload)
  if (actual !== trailer.payloadCrc32) {
    const expectedText = trailer.payloadCrc32.toString(16).padStart(8, '0')
    const actualText = actual.toString(16).padStart(8, '0')
    throw new MzbError(`CRC32 校验失败（文件记录 0x${expectedText}，实际 0x${actualText}），备份文件可能已损坏`)
  }
  return actual
}

/**
 * 解析并校验备份文件
 * @param {Buffer} buffer 备份文件内容
 * @returns {{header: object, trailer: object, payload: Buffer, checksum: number|null}} 解析结果
 */
function openMzbBuffer(buffer) {
  const header = readHeader(buffer)
  const trailer = readTrailer(buffer)
  const payload = payloadPlaintext(buffer, header)
  const checksum = header.hasChecksum ? verifyChecksum(payload, trailer) : null
  return { header, trailer, payload, checksum }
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
 * @param {Buffer} payload 已解混淆的 payload 明文
 */
function* decodeRecords(payload) {
  const reader = new ByteReader(payload)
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
  const { header, trailer, payload, checksum } = openMzbBuffer(fs.readFileSync(filePath))

  const records = Array.from(decodeRecords(payload))
  if (records.length !== trailer.recordCount) {
    throw new MzbError(
      `记录数与文件尾声明不一致（实际 ${records.length}，文件记录 ${trailer.recordCount}），备份文件可能已损坏`
    )
  }
  return { header, trailer, records, checksum }
}

/**
 * 在内存中构建完整的 .mzb 文件内容
 * @param {Iterable<object>} records 备份记录
 * @param {{createdAt?: number, obfuscate?: boolean, nonce?: Buffer|number[]}} [options] 选项
 */
function buildMzbBuffer(records, { createdAt = Date.now(), obfuscate = true, nonce = null } = {}) {
  const salt = obfuscate ? normalizeNonce(nonce) || randomBytes(NONCE_SIZE) : null
  const chunks = [createHeader(createdAt, salt)]
  const checksum = new Crc32()
  const obfuscator = salt ? new Obfuscator(salt) : null
  let recordCount = 0

  for (const record of records) {
    if (recordCount >= MAX_UINT32) throw new MzbError('备份记录数超出格式上限')
    const chunk = encodeRecord(record)
    checksum.update(chunk)
    if (obfuscator) obfuscator.update(chunk)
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
    this.exclusive = options.exclusive === true
    this.created = false
    this.createdAt = options.createdAt ?? Date.now()
    this.nonce = options.obfuscate === false ? null : normalizeNonce(options.nonce) || randomBytes(NONCE_SIZE)
    this.obfuscator = this.nonce ? new Obfuscator(this.nonce) : null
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
    this.handle = await open(this.filePath, this.exclusive ? 'wx' : 'w')
    this.created = true
    await writeFully(this.handle, createHeader(this.createdAt, this.nonce))
  }

  _write(record, _encoding, callback) {
    this._writeRecord(record)
      .then(() => callback())
      .catch((error) => callback(error))
  }

  async _writeRecord(record) {
    const chunk = encodeRecord(record)
    this.checksum.update(chunk)
    if (this.obfuscator) this.obfuscator.update(chunk)
    await writeFully(this.handle, chunk)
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
  openMzbBuffer,
  payloadPlaintext,
  readHeader,
  readMzbFile,
  readTrailer,
  verifyChecksum
}

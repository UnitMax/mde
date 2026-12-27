import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { crc32, deflateRaw, inflateRaw } from 'node:zlib'

const deflate = promisify(deflateRaw)
const inflate = promisify(inflateRaw) as (data: Buffer, options: { maxOutputLength: number }) => Promise<Buffer>

const LOCAL = 0x04034b50
const CENTRAL = 0x02014b50
const END = 0x06054b50
/** Names are UTF-8. */
const FLAGS = 0x0800
const STORED = 0
const DEFLATED = 8
/** What the plain format can address; MDE keeps at most 200 MiB of attachments. */
const SIZE_LIMIT = 0xffffffff
const COUNT_LIMIT = 0xffff

export interface ZipEntry {
  /** The path inside the archive, with forward slashes. */
  name: string
  modified: Date
  /** Read when its turn comes, so only one file is held in memory. */
  read(): Promise<Buffer>
}

/** A time in the archive's format: two seconds at a time, from 1980 on. */
function dosTime(date: Date): [time: number, day: number] {
  const year = Math.max(1980, date.getFullYear())
  return [
    (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1),
    ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate(),
  ]
}

/** The fields both headers of an entry have, from the version needed to the length of the name. */
function fields(method: number, modified: Date, crc: number, packed: number, size: number, name: Buffer): Buffer {
  const [time, day] = dosTime(modified)
  const out = Buffer.alloc(24)
  out.writeUInt16LE(20, 0)
  out.writeUInt16LE(FLAGS, 2)
  out.writeUInt16LE(method, 4)
  out.writeUInt16LE(time, 6)
  out.writeUInt16LE(day, 8)
  out.writeUInt32LE(crc, 10)
  out.writeUInt32LE(packed, 14)
  out.writeUInt32LE(size, 18)
  out.writeUInt16LE(name.length, 22)
  return out
}

const uint32 = (value: number): Buffer => { const out = Buffer.alloc(4); out.writeUInt32LE(value); return out }

/**
 * Writes a ZIP file of the entries and reads it back, so that it is known to hold them when this resolves. It is made
 * under another name and gets its own once it is whole. Only this account can read it.
 */
export async function writeZip(path: string, entries: readonly ZipEntry[]): Promise<void> {
  if (entries.length > COUNT_LIMIT) throw new Error('Too many files for one ZIP file.')
  const partial = join(dirname(path), `.mde-${randomUUID()}.part`)
  // Only a file we successfully created belongs to us to clean up.
  const file = await fs.open(partial, 'wx', 0o600)
  try {
    const sums = new Map<string, number>()
    try {
      const directory: Buffer[] = []
      let offset = 0
      const write = async (...parts: Buffer[]): Promise<void> => {
        for (const part of parts) {
          await file.writeFile(part)
          offset += part.length
        }
        if (offset > SIZE_LIMIT) throw new Error('The files are too large for one ZIP file.')
      }
      for (const entry of entries) {
        const data = await entry.read()
        const small = await deflate(data)
        const [method, packed] = small.length < data.length ? [DEFLATED, small] : [STORED, data]
        const name = Buffer.from(entry.name, 'utf8')
        const crc = crc32(data)
        sums.set(entry.name, crc)
        const shared = fields(method, entry.modified, crc, packed.length, data.length, name)
        // Made on Unix, so that the rights in the upper half are read: a file only its owner can read and write.
        const central = Buffer.concat([uint32(CENTRAL), Buffer.from([20, 3]), shared, Buffer.alloc(8), uint32((0o100600 << 16) >>> 0), uint32(offset), name])
        directory.push(central)
        await write(uint32(LOCAL), shared, Buffer.alloc(2), name, packed)
      }
      const start = offset
      await write(...directory)
      const end = Buffer.alloc(22)
      end.writeUInt32LE(END, 0)
      end.writeUInt16LE(entries.length, 8)
      end.writeUInt16LE(entries.length, 10)
      end.writeUInt32LE(offset - start, 12)
      end.writeUInt32LE(start, 16)
      await write(end)
      await file.sync()
    } finally {
      await file.close()
    }
    const read = new Map<string, number>()
    for await (const { name, data } of readZip(partial)) read.set(name, crc32(data))
    if (read.size !== entries.length || [...sums].some(([name, crc]) => read.get(name) !== crc)) throw new Error('The ZIP file could not be read back.')
    await fs.rename(partial, path)
  } catch (error) {
    await fs.rm(partial, { force: true }).catch(() => undefined)
    throw error
  }
}

/** The files of a ZIP file written by `writeZip`, one at a time. Throws when it is not whole. */
export async function* readZip(path: string): AsyncGenerator<{ name: string; data: Buffer }> {
  const file = await fs.open(path, 'r')
  const damaged = (): Error => new Error('The ZIP file is damaged.')
  const read = async (length: number, position: number): Promise<Buffer> => {
    const out = Buffer.alloc(length)
    let done = 0
    while (done < length) {
      const { bytesRead } = await file.read(out, done, length - done, position + done)
      if (bytesRead === 0) throw damaged()
      done += bytesRead
    }
    return out
  }
  try {
    const { size } = await file.stat()
    if (size < 22) throw damaged()
    const end = await read(22, size - 22)
    if (end.readUInt32LE(0) !== END) throw damaged()
    const directory = await read(end.readUInt32LE(12), end.readUInt32LE(16))
    let at = 0
    for (let left = end.readUInt16LE(10); left > 0; left -= 1) {
      if (at + 46 > directory.length || directory.readUInt32LE(at) !== CENTRAL) throw damaged()
      const method = directory.readUInt16LE(at + 10)
      const crc = directory.readUInt32LE(at + 16)
      const packed = directory.readUInt32LE(at + 20)
      const whole = directory.readUInt32LE(at + 24)
      const nameLength = directory.readUInt16LE(at + 28)
      const offset = directory.readUInt32LE(at + 42)
      const name = directory.toString('utf8', at + 46, at + 46 + nameLength)
      at += 46 + nameLength + directory.readUInt16LE(at + 30) + directory.readUInt16LE(at + 32)
      const local = await read(30, offset)
      if (local.readUInt32LE(0) !== LOCAL) throw damaged()
      const raw = await read(packed, offset + 30 + local.readUInt16LE(26) + local.readUInt16LE(28))
      const data = method === STORED ? raw : await inflate(raw, { maxOutputLength: Math.max(1, whole) }).catch(() => { throw damaged() })
      if (data.length !== whole || crc32(data) !== crc) throw damaged()
      yield { name, data }
    }
  } finally {
    await file.close()
  }
}

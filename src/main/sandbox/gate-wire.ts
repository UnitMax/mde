import type { SandboxNetworkEvent } from '@shared/sandbox'

/**
 * The messages between MDE and a sandbox's gate. sandbox/gate/src/gate-messages.ads has the gate's side and describes
 * the format. This and the gate's tests are checked with the examples in sandbox/proxy/testdata/wire.json.
 */
export const GATE_PROTOCOL = 1
const MAX_MESSAGE = 16_384

/** What the gate enforces. Hosts are normalized before they get here. */
export interface GateRules {
  allow: Array<{ host: string; port: number; private?: boolean }>
  deny: Array<{ host: string; port: number }>
  /** The model endpoints: the only destinations of the model helper, and closed to everything else. */
  models: Array<{ host: string; port: number }>
  /** `auth` is the value of the Proxy-Authorization header, or empty. */
  upstream?: { host: string; port: number; auth: string }
  bypass: string[]
  askSeconds: number
  /** Bytes; 0 for no limit. */
  uploadLimit: number
  direct: boolean
}

export type GateMessage =
  | { type: 'hello'; version: number; run: string }
  | { type: 'state'; revision: bigint; uploaded: number }
  | { type: 'rejected'; revision: bigint; reason: string }
  | { type: 'event'; event: Omit<SandboxNetworkEvent, 'time'>; age: number; uploaded: number }
  | { type: 'question'; id: string; left: number; via: NonNullable<SandboxNetworkEvent['via']>; model: boolean; host: string; port: number; provider: string; method: string; path: string }
  | { type: 'question-gone'; id: string }
  | { type: 'answer-result'; id: string; taken: boolean }
  | { type: 'external-result'; request: number; reason: string | null }

/** Why the gate refused or ended something, by its number (sandbox/proxy/wire.go). */
const REASONS = [
  '', 'denied by a rule', 'not allowed', 'model host: only through the broker', 'upload limit reached', 'denied', 'no answer', 'client left',
  'the destination resolves to a local or private address', 'the destination’s address could not be looked up',
  'the destination could not be reached', 'the upstream proxy did not open a tunnel', 'network access is paused until MDE confirms the rules',
  'not a model endpoint of this sandbox', 'not an inference request', 'invalid request', 'too many connections',
  'the network rules changed', 'the network log is full until MDE has read it',
]
const KINDS = [undefined, 'allow', 'block', 'ask', 'end', 'limit'] as const
const VIAS = ['connect', 'http', 'broker', 'reviewer'] as const

function reasonText(reason: number, detail = 0): string {
  const text = REASONS[reason] ?? 'refused'
  return reason === 11 && detail ? `${text} (it answered ${detail})` : text
}

class Writer {
  private readonly parts: Buffer[] = []
  constructor(type: number) { this.u8(type) }
  u8(value: number): this { this.parts.push(Buffer.from([value])); return this }
  u16(value: number): this { const part = Buffer.alloc(2); part.writeUInt16BE(value); this.parts.push(part); return this }
  u32(value: number): this { const part = Buffer.alloc(4); part.writeUInt32BE(value); this.parts.push(part); return this }
  u64(value: bigint): this { const part = Buffer.alloc(8); part.writeBigUInt64BE(value); this.parts.push(part); return this }
  text(value: string, long = false): this {
    const bytes = Buffer.from(value, 'utf8')
    if (long) this.u16(bytes.length)
    else this.u8Length(bytes.length)
    this.parts.push(bytes)
    return this
  }
  private u8Length(length: number): void {
    if (length > 255) throw new Error('A name is too long for the sandbox’s gate.')
    this.u8(length)
  }
  done(): Buffer {
    const body = Buffer.concat(this.parts)
    if (body.length > MAX_MESSAGE) throw new Error('A message is too long for the sandbox’s gate.')
    const size = Buffer.alloc(2)
    size.writeUInt16BE(body.length)
    return Buffer.concat([size, body])
  }
}

/** A request's ID as MDE shows and stores it: `c` and 16 hexadecimal digits. */
function idText(id: bigint): string {
  return `c${id.toString(16).padStart(16, '0')}`
}

function idNumber(id: string): bigint {
  if (!/^c[0-9a-f]{16}$/.test(id)) throw new Error('Invalid connection ID.')
  return BigInt(`0x${id.slice(1)}`)
}

const LIST = { allow: 0, deny: 1, model: 2, bypass: 3 } as const

function rule(list: keyof typeof LIST, host: string, port: number, priv = false): Buffer {
  return new Writer(0x02).u8(LIST[list]).u8(priv ? 1 : 0).u16(port).text(host).done()
}

export const encodeGate = {
  rules(revision: bigint, rules: GateRules): Buffer {
    return Buffer.concat([
      new Writer(0x01).u64(revision).done(),
      ...rules.allow.map((item) => rule('allow', item.host, item.port, item.private)),
      ...rules.deny.map((item) => rule('deny', item.host, item.port)),
      ...rules.models.map((item) => rule('model', item.host, item.port)),
      ...rules.bypass.map((host) => rule('bypass', host, 0)),
      ...(rules.upstream ? [new Writer(0x03).u16(rules.upstream.port).text(rules.upstream.host).text(rules.upstream.auth, true).done()] : []),
      new Writer(0x04).u64(revision).u16(rules.askSeconds).u8(rules.direct ? 1 : 0).u64(BigInt(rules.uploadLimit)).done(),
    ])
  },
  alive: (revision: bigint): Buffer => new Writer(0x05).u64(revision).done(),
  block: (): Buffer => new Writer(0x06).done(),
  answer: (id: string, allow: boolean): Buffer => new Writer(0x07).u64(idNumber(id)).u8(allow ? 1 : 0).done(),
  external: (request: number, host: string, port: number, bytes: number): Buffer =>
    new Writer(0x08).u32(request).u16(port).u64(BigInt(bytes)).text(host).done(),
}

class Reader {
  private at = 0
  constructor(private readonly bytes: Buffer) {}
  private take(count: number): Buffer {
    if (this.at + count > this.bytes.length) throw new Error('The sandbox’s gate sent a malformed message.')
    this.at += count
    return this.bytes.subarray(this.at - count, this.at)
  }
  u8(): number { return this.take(1).readUInt8() }
  u16(): number { return this.take(2).readUInt16BE() }
  u32(): number { return this.take(4).readUInt32BE() }
  u64(): bigint { return this.take(8).readBigUInt64BE() }
  number(): number { return Number(this.u64()) }
  id(): string { return idText(this.u64()) }
  text(): string { return this.take(this.u8()).toString('utf8') }
  end(): void { if (this.at !== this.bytes.length) throw new Error('The sandbox’s gate sent a malformed message.') }
}

function decode(bytes: Buffer): GateMessage {
  const read = new Reader(bytes)
  const message = ((): GateMessage => {
    switch (read.u8()) {
      case 0x41: return { type: 'hello', version: read.u8(), run: read.u64().toString(16) }
      case 0x42: return { type: 'state', revision: read.u64(), uploaded: read.number() }
      case 0x43: return { type: 'rejected', revision: read.u64(), reason: read.text() }
      case 0x44: {
        const [seq, age, id] = [read.number(), read.number(), read.id()]
        const kind = KINDS[read.u8()]
        const via = VIAS[read.u8()]
        const model = (read.u8() & 1) !== 0
        const [reason, detail, port, sent, received, uploaded] = [read.u8(), read.u16(), read.u16(), read.number(), read.number(), read.number()]
        const [host, provider, method, path] = [read.text(), read.text(), read.text(), read.text()]
        if (!kind || !via) throw new Error('The sandbox’s gate sent a malformed message.')
        return {
          type: 'event', age, uploaded,
          event: {
            seq, kind, id,
            ...(host ? { host } : {}), ...(port ? { port } : {}), ...(kind === 'limit' ? {} : { via }),
            ...(provider ? { provider } : {}), ...(reason ? { reason: reasonText(reason, detail) } : {}),
            ...(model ? { model } : {}), ...(method ? { method } : {}), ...(path ? { path } : {}),
            ...(kind === 'end' || kind === 'limit' ? { sent, received } : {}),
          },
        }
      }
      case 0x45: {
        const [id, left, via, model, port] = [read.id(), read.u32(), VIAS[read.u8()], (read.u8() & 1) !== 0, read.u16()]
        if (!via) throw new Error('The sandbox’s gate sent a malformed message.')
        return { type: 'question', id, left, via, model, port, host: read.text(), provider: read.text(), method: read.text(), path: read.text() }
      }
      case 0x46: return { type: 'question-gone', id: read.id() }
      case 0x47: return { type: 'answer-result', id: read.id(), taken: read.u8() === 1 }
      case 0x48: {
        const [request, reason] = [read.u32(), read.u8()]
        return { type: 'external-result', request, reason: reason ? reasonText(reason) : null }
      }
      default: throw new Error('The sandbox’s gate sent an unknown message.')
    }
  })()
  read.end()
  return message
}

/** Cuts a stream of bytes into the gate's messages. */
export class GateDecoder {
  private rest: Buffer = Buffer.alloc(0)

  push(chunk: Buffer): GateMessage[] {
    this.rest = this.rest.length ? Buffer.concat([this.rest, chunk]) : chunk
    const messages: GateMessage[] = []
    let at = 0
    while (this.rest.length - at >= 2) {
      const size = this.rest.readUInt16BE(at)
      if (size === 0 || size > MAX_MESSAGE) throw new Error('The sandbox’s gate sent a malformed message.')
      if (this.rest.length - at < 2 + size) break
      messages.push(decode(this.rest.subarray(at + 2, at + 2 + size)))
      at += 2 + size
    }
    this.rest = this.rest.subarray(at)
    return messages
  }
}

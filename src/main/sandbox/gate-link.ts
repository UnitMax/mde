import { randomBytes } from 'node:crypto'
import type { SandboxNetworkEvent } from '@shared/sandbox'
import { GATE_PROTOCOL, GateDecoder, encodeGate, type GateMessage, type GateRules } from './gate-wire'
import type { SandboxPipe } from './host'

export type GateQuestion = Extract<GateMessage, { type: 'question' }>

export interface GateLinkHandlers {
  /** The first message of every link. Its whole log and its open questions follow. */
  hello(run: string): void
  event(event: Omit<SandboxNetworkEvent, 'time'>, age: number, uploaded: number): void
  question(question: GateQuestion): void
  questionGone(id: string): void
  /** The link ended, whoever ended it. */
  closed(): void
}

/** What the manager needs of a sandbox's gate; tests replace it. */
export interface GateConnection {
  /** Resolves once the gate has said hello. */
  readonly ready: Promise<void>
  /** Puts rules in force and returns their revision once the gate confirms it. */
  setRules(rules: GateRules): Promise<bigint>
  /** A sign of life for these rules; whether they are still in force. */
  alive(revision: bigint): Promise<boolean>
  /** Resolves once the gate has cut every connection and permits nothing. */
  block(): Promise<void>
  /** Passes the person's answer on; false when the connection no longer waits for it. */
  answer(id: string, allow: boolean): Promise<boolean>
  /** Asks to send something for the sandbox from outside it; the reason when it may not. */
  external(host: string, port: number, bytes: number): Promise<string | null>
  close(): void
}

/** The line of a Docker command's error output that says what went wrong. */
export function dockerProblem(stderr: string): string | undefined {
  return stderr.split('\n').map((line) => line.trim()).filter((line) => line && !/^(?:Run|See) '.*--help'/.test(line)).at(-1)
}

const REPLY_TIMEOUT_MS = 5_000
const HELLO_TIMEOUT_MS = 30_000

interface Waiting {
  accept(message: GateMessage): unknown
  resolve(value: never): void
  reject(error: Error): void
  timer: NodeJS.Timeout
}

/**
 * MDE's side of the link to one gate. Everything goes through one ordered pipe, so a late answer can never overtake
 * a newer rule, and there is no address or token anything else could use.
 */
export class GateLink implements GateConnection {
  readonly ready: Promise<void>
  private readonly waiting = new Set<Waiting>()
  private readonly decoder = new GateDecoder()
  private requests = 0
  private ended = false

  constructor(private readonly pipe: SandboxPipe, private readonly handlers: GateLinkHandlers) {
    this.ready = this.expect((message) => {
      if (message.type !== 'hello') return undefined
      if (message.version !== GATE_PROTOCOL) throw new Error('The sandbox’s gate belongs to another version of MDE.')
      return true
    }, HELLO_TIMEOUT_MS).then(() => undefined)
    this.ready.catch(() => undefined)
    pipe.stream.on('data', (chunk: Buffer) => this.receive(chunk))
    pipe.stream.on('error', () => this.end())
    pipe.stream.on('close', () => this.end())
    void pipe.exited.then((result) => this.end(result.stderr))
  }

  private receive(chunk: Buffer): void {
    if (this.ended) return
    try {
      for (const message of this.decoder.push(chunk)) {
        if (message.type === 'hello') this.handlers.hello(message.run)
        else if (message.type === 'event') this.handlers.event(message.event, message.age, message.uploaded)
        else if (message.type === 'question') this.handlers.question(message)
        else if (message.type === 'question-gone') this.handlers.questionGone(message.id)
        for (const entry of this.waiting) {
          try {
            const value = entry.accept(message)
            if (value === undefined) continue
            entry.resolve(value as never)
          } catch (error) {
            entry.reject(error as Error)
          }
          clearTimeout(entry.timer)
          this.waiting.delete(entry)
          // One message answers one question, the oldest that fits.
          break
        }
      }
    } catch (error) {
      this.end(error instanceof Error ? error.message : '')
      this.pipe.close()
    }
  }

  private expect<T>(accept: (message: GateMessage) => T | undefined, timeoutMs = REPLY_TIMEOUT_MS): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      if (this.ended) return reject(new Error('The sandbox’s gate is not connected.'))
      const entry: Waiting = {
        accept, resolve, reject,
        timer: setTimeout(() => {
          this.waiting.delete(entry)
          reject(new Error('The sandbox’s gate did not answer.'))
        }, timeoutMs),
      }
      this.waiting.add(entry)
    })
  }

  private ask<T>(message: Buffer, accept: (message: GateMessage) => T | undefined): Promise<T> {
    const answer = this.expect(accept)
    if (!this.ended) this.pipe.stream.write(message)
    return answer
  }

  private end(detail = ''): void {
    if (this.ended) return
    this.ended = true
    const line = dockerProblem(detail)?.slice(0, 300)
    for (const entry of this.waiting) {
      clearTimeout(entry.timer)
      entry.reject(new Error(line ? `The link to the sandbox’s gate ended: ${line}` : 'The link to the sandbox’s gate ended.'))
    }
    this.waiting.clear()
    this.handlers.closed()
  }

  async setRules(rules: GateRules): Promise<bigint> {
    // Zero means "no rules in force".
    const revision = randomBytes(8).readBigUInt64BE() | 1n
    return this.ask(encodeGate.rules(revision, rules), (message) => {
      if (message.type === 'rejected' && message.revision === revision) throw new Error(`The sandbox’s gate refused the rules: ${message.reason}`)
      return message.type === 'state' && message.revision === revision ? revision : undefined
    })
  }

  alive(revision: bigint): Promise<boolean> {
    return this.ask(encodeGate.alive(revision), (message) => message.type === 'state' ? message.revision === revision : undefined)
  }

  async block(): Promise<void> {
    await this.ask(encodeGate.block(), (message) => message.type === 'state' && message.revision === 0n ? true : undefined)
  }

  answer(id: string, allow: boolean): Promise<boolean> {
    return this.ask(encodeGate.answer(id, allow), (message) => message.type === 'answer-result' && message.id === id ? message.taken : undefined)
  }

  async external(host: string, port: number, bytes: number): Promise<string | null> {
    const request = this.requests = (this.requests + 1) % 2 ** 32
    const { reason } = await this.ask(encodeGate.external(request, host, port, bytes), (message) =>
      message.type === 'external-result' && message.request === request ? { reason: message.reason } : undefined)
    return reason
  }

  close(): void {
    this.end()
    this.pipe.close()
  }
}

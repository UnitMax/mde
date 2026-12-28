import * as http2 from 'node:http2'
import type { SandboxPipe } from './host'

/** The origin of requests to a sandbox's OpenCode. It is no address: they only ever go through the sandbox's pipe. */
export const SANDBOX_ORIGIN = 'http://sandbox.invalid'
const READY_PATH = '/.mde/ready'
const UNREACHABLE_HEADER = 'mde-unreachable'
const WINDOW_BYTES = 4 * 1024 * 1024

/** What the manager needs of the way to a sandbox's OpenCode; tests replace it. */
export interface ChatConnection {
  /** `fetch` for `SANDBOX_ORIGIN`. It fails like a refused connection when the pipe or OpenCode is gone. */
  readonly fetch: typeof fetch
  /** Whether both helpers hold their ports, which the agent could otherwise take. */
  helpersReady(): Promise<boolean>
  readonly open: boolean
  close(): void
}

function unreachable(cause: string): TypeError {
  return new TypeError('fetch failed', { cause: Object.assign(new Error(cause), { code: 'ECONNREFUSED' }) })
}

/** A response's body, read no faster than whoever wants it. It errors when the stream ends before its end. */
function bodyOf(stream: http2.ClientHttp2Stream, whole: () => boolean, why: () => unknown): ReadableStream<Uint8Array> {
  let done = false
  return new ReadableStream<Uint8Array>({
    start(controller) {
      let ended = false
      stream.on('data', (chunk: Buffer) => {
        if (done) return
        controller.enqueue(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength))
        if ((controller.desiredSize ?? 0) <= 0) stream.pause()
      })
      stream.once('end', () => { ended = true })
      // A stream that was cut "ends" as well; what is known once it closed tells the two apart.
      stream.once('close', () => {
        if (done) return
        done = true
        if (ended && whole()) controller.close()
        else controller.error(why())
      })
      stream.pause()
    },
    pull() { stream.resume() },
    cancel() {
      done = true
      stream.close(http2.constants.NGHTTP2_CANCEL)
    },
  })
}

/** HTTP to the OpenCode in a sandbox, over the pipe of a `docker exec`: many requests and streams at once (HTTP/2). */
export class ChatPipe implements ChatConnection {
  private readonly session: http2.ClientHttp2Session

  constructor(private readonly pipe: SandboxPipe) {
    this.session = http2.connect(SANDBOX_ORIGIN, {
      createConnection: () => pipe.stream,
      settings: { enablePush: false, initialWindowSize: WINDOW_BYTES },
      // Several long conversations can arrive at the same moment.
      maxSessionMemory: 256,
    })
    this.session.on('error', () => undefined)
    this.session.once('connect', () => this.session.setLocalWindowSize(4 * WINDOW_BYTES))
    void pipe.exited.then(() => this.session.destroy())
  }

  get open(): boolean {
    return !this.session.closed && !this.session.destroyed
  }

  readonly fetch: typeof fetch = async (input, init = {}) => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url)
    if (url.origin !== SANDBOX_ORIGIN) throw new TypeError('Only the sandbox can be reached here.')
    if (init.body != null && typeof init.body !== 'string') throw new TypeError('Only text can be sent to the sandbox.')
    const { signal, body } = init
    signal?.throwIfAborted()
    if (!this.open) throw unreachable('The sandbox is not connected.')
    const headers: http2.OutgoingHttpHeaders = { ':method': init.method ?? 'GET', ':path': `${url.pathname}${url.search}` }
    new Headers(init.headers).forEach((value, name) => { headers[name] = value })
    return new Promise<Response>((resolve, reject) => {
      const stream = this.session.request(headers, { endStream: body == null })
      const abort = () => {
        stream.close(http2.constants.NGHTTP2_CANCEL)
        reject(signal!.reason)
      }
      const why = () => signal?.aborted ? signal.reason as unknown : unreachable('The connection to the sandbox ended.')
      signal?.addEventListener('abort', abort, { once: true })
      stream.once('close', () => {
        signal?.removeEventListener('abort', abort)
        reject(why())
      })
      // "close" follows and says why.
      stream.on('error', () => undefined)
      stream.once('response', (answer) => {
        const status = answer[':status'] ?? 0
        if (answer[UNREACHABLE_HEADER]) {
          stream.close(http2.constants.NGHTTP2_CANCEL)
          return reject(unreachable('OpenCode does not answer in the sandbox.'))
        }
        if (status >= 300 && status < 400 && init.redirect === 'error') {
          stream.close(http2.constants.NGHTTP2_CANCEL)
          return reject(new TypeError('fetch failed', { cause: new Error('unexpected redirect') }))
        }
        const received = new Headers()
        for (const [name, value] of Object.entries(answer)) {
          if (name.startsWith(':') || value === undefined) continue
          for (const item of Array.isArray(value) ? value : [value]) received.append(name, String(item))
        }
        const empty = status === 204 || status === 205 || status === 304
        if (empty) stream.resume()
        resolve(new Response(empty ? null : bodyOf(stream, () => stream.rstCode === http2.constants.NGHTTP2_NO_ERROR && this.open, why), { status, headers: received }))
      })
      if (body != null) stream.end(body)
    })
  }

  async helpersReady(): Promise<boolean> {
    const response = await this.fetch(`${SANDBOX_ORIGIN}${READY_PATH}`, { signal: AbortSignal.timeout(5_000) })
    await response.body?.cancel()
    return response.status === 204
  }

  close(): void {
    this.session.destroy()
    this.pipe.close()
  }
}

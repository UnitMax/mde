import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { Duplex } from 'node:stream'
import * as http2 from 'node:http2'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { GateLink, type GateLinkHandlers } from '../src/main/sandbox/gate-link'
import { GateDecoder, encodeGate, type GateRules } from '../src/main/sandbox/gate-wire'
import { ChatPipe, SANDBOX_ORIGIN } from '../src/main/sandbox/chat-pipe'
import type { SandboxPipe } from '../src/main/sandbox/host'

// The Go side checks the same file (sandbox/proxy/control_test.go).
const examples = JSON.parse(readFileSync(join(__dirname, '..', 'sandbox', 'proxy', 'testdata', 'wire.json'), 'utf8')) as Record<string, string>
const bytes = (name: string) => Buffer.from(examples[name]!, 'hex')
const decode = (name: string) => new GateDecoder().push(bytes(name))

const rules: GateRules = {
  allow: [{ host: '*.pypi.org', port: 443, private: true }],
  deny: [{ host: 'bad.example', port: 0 }],
  models: [{ host: 'llm.example', port: 8443 }],
  bypass: ['local.example'],
  upstream: { host: 'proxy.example', port: 3128, auth: 'Basic dTpw' },
  askSeconds: 60, uploadLimit: 1048576, direct: true,
}

describe('gate messages', () => {
  it('writes the bytes the gate reads', () => {
    const revision = 0x0102030405060708n
    const sent = ['rulesBegin', 'allow', 'deny', 'model', 'bypass', 'upstream', 'rulesEnd'].map(bytes)
    expect(encodeGate.rules(revision, rules).toString('hex')).toBe(Buffer.concat(sent).toString('hex'))
    expect(encodeGate.alive(revision)).toEqual(bytes('alive'))
    expect(encodeGate.block()).toEqual(bytes('block'))
    expect(encodeGate.answer('c0000000000000007', true)).toEqual(bytes('answer'))
    expect(encodeGate.external(5, 'llm.example', 443, 512)).toEqual(bytes('external'))
    expect(() => encodeGate.answer('7', true)).toThrow(/Invalid/)
    expect(() => encodeGate.external(5, 'x'.repeat(256), 443, 1)).toThrow(/too long/)
  })

  it('reads the bytes the gate writes', () => {
    const revision = 0x0102030405060708n
    expect(decode('hello')).toEqual([{ type: 'hello', version: 1, run: 'a0b0c0d0e0f0001' }])
    expect(decode('state')).toEqual([{ type: 'state', revision, uploaded: 1234 }])
    expect(decode('rejected')).toEqual([{ type: 'rejected', revision, reason: 'too many rules' }])
    expect(decode('event')).toEqual([{
      type: 'event', age: 1500, uploaded: 1234,
      event: {
        seq: 3, kind: 'end', id: 'c0000000000000007', host: 'llm.example', port: 443, via: 'broker', provider: 'models', model: true,
        method: 'POST', path: '/files', reason: 'the upstream proxy did not open a tunnel (it answered 403)', sent: 10, received: 20,
      },
    }])
    expect(decode('question')).toEqual([{
      type: 'question', id: 'c0000000000000007', left: 5000, via: 'broker', model: true, host: 'llm.example', port: 443, provider: 'models', method: 'POST', path: '/files',
    }])
    expect(decode('questionGone')).toEqual([{ type: 'question-gone', id: 'c0000000000000007' }])
    expect(decode('answerResult')).toEqual([{ type: 'answer-result', id: 'c0000000000000007', taken: true }])
    expect(decode('externalResult')).toEqual([{ type: 'external-result', request: 5, reason: 'not a model endpoint of this sandbox' }])
  })

  it('takes messages in any cut and refuses malformed ones', () => {
    const all = Buffer.concat([bytes('hello'), bytes('event'), bytes('state')])
    const decoder = new GateDecoder()
    const got = [...all].flatMap((byte) => decoder.push(Buffer.from([byte])))
    expect(got.map((message) => message.type)).toEqual(['hello', 'event', 'state'])
    for (const bad of ['0000', 'ffff', '000170', '000242ff', `000a${examples.answerResult!.slice(4)}`.replace(/^000a/, '0009')]) {
      expect(() => new GateDecoder().push(Buffer.from(bad, 'hex')), bad).toThrow()
    }
  })
})

/** Two ends of a pipe in memory: what one writes the other reads. */
function pair(): [Duplex, Duplex] {
  const ends: Duplex[] = []
  for (const other of [1, 0]) {
    ends.push(new Duplex({
      read() {},
      write(chunk, _encoding, done) { ends[other]!.push(chunk); done() },
      final(done) { ends[other]!.push(null); done() },
    }))
  }
  return ends as [Duplex, Duplex]
}

function pipeOf(stream: Duplex) {
  let exit!: (result: { code: number; stderr: string }) => void
  const pipe: SandboxPipe = { stream, exited: new Promise((resolve) => { exit = resolve }), close: () => { stream.end(); exit({ code: 0, stderr: '' }) } }
  return { pipe, exit }
}

describe('gate link', () => {
  function open() {
    const [mine, gate] = pair()
    const { pipe, exit } = pipeOf(mine)
    const log: unknown[] = []
    const handlers: GateLinkHandlers = {
      hello: (run) => log.push(['hello', run]), event: (event) => log.push(['event', event.id]),
      question: (question) => log.push(['question', question.id]), questionGone: (id) => log.push(['gone', id]), closed: () => log.push(['closed']),
    }
    return { link: new GateLink(pipe, handlers), gate, exit, log }
  }
  afterEach(() => { vi.useRealTimers() })

  it('says hello first and matches each reply to what was asked', async () => {
    const { link, gate, log } = open()
    gate.write(Buffer.concat([bytes('hello'), bytes('event'), bytes('question')]))
    await link.ready
    const answered = link.answer('c0000000000000007', true)
    const external = link.external('llm.example', 443, 5)
    gate.write(Buffer.concat([bytes('questionGone'), Buffer.from('0006480000000100', 'hex'), bytes('answerResult')]))
    expect(await answered).toBe(true)
    expect(await external).toBeNull()
    expect(log).toEqual([['hello', 'a0b0c0d0e0f0001'], ['event', 'c0000000000000007'], ['question', 'c0000000000000007'], ['gone', 'c0000000000000007']])
  })

  it('confirms rules only by their own revision, and passes a refusal on', async () => {
    const { link, gate } = open()
    gate.write(bytes('hello'))
    const revisions: Buffer[] = []
    gate.on('data', (chunk: Buffer) => { if (chunk[2] === 0x01) revisions.push(chunk.subarray(3, 11)) })
    const state = (revision: Buffer) => Buffer.concat([Buffer.from('001142', 'hex'), revision, Buffer.alloc(8)])
    const set = link.setRules(rules)
    await vi.waitFor(() => expect(revisions).toHaveLength(1))
    let settled = false
    void set.then(() => { settled = true })
    gate.write(state(Buffer.alloc(8, 9)))
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(settled).toBe(false)
    gate.write(state(revisions[0]!))
    expect(await set).toBe(revisions[0]!.readBigUInt64BE())

    const refused = link.setRules(rules)
    await vi.waitFor(() => expect(revisions).toHaveLength(2))
    gate.write(Buffer.concat([Buffer.from('000d43', 'hex'), revisions[1]!, Buffer.from('03626164', 'hex')]))
    await expect(refused).rejects.toThrow('refused the rules: bad')
  })

  it('fails what waits when the gate is silent, gone, or of another version', async () => {
    vi.useFakeTimers()
    const silent = open()
    silent.gate.write(bytes('hello'))
    const alive = expect(silent.link.alive(1n)).rejects.toThrow(/did not answer/)
    await vi.advanceTimersByTimeAsync(5000)
    await alive

    const gone = open()
    const ready = expect(gone.link.ready).rejects.toThrow(/ended: Error: No such container/)
    gone.exit({ code: 1, stderr: 'Error: No such container\n' })
    await ready
    expect(gone.log).toEqual([['closed']])
    await expect(gone.link.block()).rejects.toThrow(/not connected/)

    const other = open()
    const version = expect(other.link.ready).rejects.toThrow(/another version/)
    other.gate.write(Buffer.from('000a4102' + '00'.repeat(8), 'hex'))
    await version
  })

  it('ends on a malformed message', async () => {
    const { link, gate, log } = open()
    gate.write(bytes('hello'))
    await link.ready
    gate.write(Buffer.from('000170', 'hex'))
    await expect(link.block()).rejects.toThrow()
    expect(log.at(-1)).toEqual(['closed'])
  })
})

describe('chat pipe', () => {
  const cleanups: (() => void)[] = []
  afterEach(() => { for (const cleanup of cleanups.splice(0)) cleanup() })

  function open(handler: (stream: http2.ServerHttp2Stream, headers: http2.IncomingHttpHeaders, body: string) => void) {
    const [mine, theirs] = pair()
    const server = http2.createServer()
    server.on('session', (session) => session.on('error', () => undefined))
    server.on('stream', (stream, headers) => {
      let body = ''
      stream.setEncoding('utf8')
      stream.on('error', () => undefined)
      stream.on('data', (chunk: string) => { body += chunk })
      stream.on('end', () => handler(stream, headers, body))
    })
    server.emit('connection', theirs)
    const { pipe, exit } = pipeOf(mine)
    const chat = new ChatPipe(pipe)
    cleanups.push(() => { chat.close(); server.close() })
    return { chat, exit }
  }

  it('sends requests side by side and answers like fetch', async () => {
    const { chat } = open((stream, headers, body) => {
      stream.respond({ ':status': headers[':path'] === '/gone' ? 404 : 200, 'content-type': 'text/plain' })
      stream.end(`${headers[':method']} ${headers[':path']} ${headers.authorization} ${body}`)
    })
    const answers = await Promise.all([1, 2, 3].map((n) => chat.fetch(`${SANDBOX_ORIGIN}/api?n=${n}`, { method: 'POST', headers: { authorization: 'Basic x' }, body: `b${n}` })))
    expect(await Promise.all(answers.map((answer) => answer.text()))).toEqual(['POST /api?n=1 Basic x b1', 'POST /api?n=2 Basic x b2', 'POST /api?n=3 Basic x b3'])
    expect(answers[0]!.headers.get('content-type')).toBe('text/plain')
    expect((await chat.fetch(`${SANDBOX_ORIGIN}/gone`)).ok).toBe(false)
    await expect(chat.fetch('http://example.org/')).rejects.toThrow(/Only the sandbox/)
  })

  it('streams, stops on abort, and lets the reader know', async () => {
    let closed = false
    const { chat } = open((stream) => {
      stream.respond({ ':status': 200 })
      stream.write('data: 1\n\n')
      stream.on('close', () => { closed = true })
    })
    const abort = new AbortController()
    const response = await chat.fetch(`${SANDBOX_ORIGIN}/api/event`, { signal: abort.signal })
    const reader = response.body!.getReader()
    expect(Buffer.from((await reader.read()).value!).toString()).toBe('data: 1\n\n')
    const next = expect(reader.read()).rejects.toThrow('enough')
    abort.abort(new Error('enough'))
    await next
    await vi.waitFor(() => expect(closed).toBe(true))
    await expect(chat.fetch(`${SANDBOX_ORIGIN}/api/event`, { signal: abort.signal })).rejects.toThrow('enough')
  })

  it('fails like a refused connection when OpenCode or the pipe is gone', async () => {
    const { chat, exit } = open((stream, headers) => {
      if (headers[':path'] === '/half') {
        stream.respond({ ':status': 200 })
        stream.write('half')
        return
      }
      if (headers[':path'] === '/hang') return
      stream.respond(headers[':path'] === '/.mde/ready' ? { ':status': 204 } : { ':status': 502, 'mde-unreachable': '1' })
      stream.end()
    })
    expect(await chat.helpersReady()).toBe(true)
    const refused = { name: 'TypeError', cause: { code: 'ECONNREFUSED' } }
    await expect(chat.fetch(`${SANDBOX_ORIGIN}/api`)).rejects.toMatchObject(refused)
    const waiting = expect(chat.fetch(`${SANDBOX_ORIGIN}/hang`)).rejects.toMatchObject(refused)
    // Half an answer is never taken for a whole one.
    const half = expect((await chat.fetch(`${SANDBOX_ORIGIN}/half`)).text()).rejects.toMatchObject(refused)
    exit({ code: 137, stderr: '' })
    await Promise.all([waiting, half])
    expect(chat.open).toBe(false)
    await expect(chat.fetch(`${SANDBOX_ORIGIN}/api`)).rejects.toMatchObject(refused)
  })
})

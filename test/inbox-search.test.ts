import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { InboxThread } from '../src/shared/types'
import { InboxSearch, SEARCH_BACKGROUND_DELAY_MS, SEARCH_HITS_PER_THREAD, SEARCH_MAX_RESULTS, SEARCH_MAX_TOTAL_CHARS, snippet } from '../src/main/inbox/search'
import type { ServiceOperation, ServiceRequest } from '../src/main/opencode/service/client'

const wsl = { kind: 'wsl' as const, distro: 'Ubuntu-24.04' }
const model = { id: 'model-1', providerID: 'provider-1' }

function thread(id: string, overrides: Partial<InboxThread> = {}): InboxThread {
  return {
    id, title: id, directory: '/home/me/app', target: wsl, branch: null, status: 'idle', createdAt: 1, lastActivityAt: 1_000,
    readAt: 1_000, archived: false, folderId: 'fld_app', ...overrides,
  }
}

const user = (id: string, text: string, created = 1) => ({ id, type: 'user', text, time: { created } })
const agent = (id: string, ...texts: string[]) => ({
  id, type: 'assistant', agent: 'build', model, time: { created: 2 },
  content: texts.map((text) => ({ type: 'text', text })),
})
const tool = { type: 'tool', id: 'call_1', name: 'shell', state: { status: 'completed', input: { command: 'needle in a command' }, output: 'needle in output' } }

type Handler = (thread: string, request: ServiceRequest) => unknown

function setup(threads: InboxThread[], handler: Handler) {
  let now = 10_000
  const list = [...threads]
  const request = vi.fn(async (_target: unknown, operation: ServiceOperation, req: ServiceRequest = {}) => {
    if (operation !== 'session.message.list') throw new Error(`unexpected ${operation}`)
    const result = handler(String(req.params?.sessionID), req)
    if (result instanceof Error) throw result
    return result
  })
  const search = new InboxSearch({ client: { request }, store: { list: () => list }, enabled: () => true, now: () => now })
  const settle = async (query = '', includeParked = false): Promise<Awaited<ReturnType<InboxSearch['search']>>> => {
    let answer = await search.search({ query, includeParked })
    for (let tries = 0; answer.reading && tries < 200; tries += 1) {
      await new Promise((resolve) => setTimeout(resolve, 0))
      answer = await search.search({ query, includeParked })
    }
    return answer
  }
  return { search, settle, request, list, advance: (ms: number) => { now += ms } }
}

describe('snippet', () => {
  it('cuts the text around the match and says where it was cut', () => {
    const text = `${'a'.repeat(300)} needle ${'b'.repeat(600)}`
    const cut = snippet(text, 301, 6)
    expect(cut.match).toBe('needle')
    expect(cut.before.startsWith('…')).toBe(true)
    expect(cut.after.endsWith('…')).toBe(true)
    expect(cut.before.length).toBeLessThan(130)
    expect(cut.after.length).toBeLessThan(290)
  })

  it('keeps a short text whole and folds line breaks into spaces', () => {
    expect(snippet('first line\nthe needle\n\nlast', 15, 6)).toEqual({ before: 'first line the ', match: 'needle', after: ' last' })
  })

  it('leaves out the Markdown marks around the match, but not what only looks like them', () => {
    const text = '## Fixed\nThe **big** needle is in `src/a.ts`, see [the docs](https://example.com/x). Not src/**/b.ts or __init__.'
    expect(snippet(text, text.indexOf('needle'), 6)).toEqual({
      before: 'Fixed The big ', match: 'needle', after: ' is in src/a.ts, see the docs. Not src/**/b.ts or __init__.',
    })
  })
})

describe('InboxSearch', () => {
  it('finds what the person and the agent wrote, ignoring case, and not the tool calls', async () => {
    const { settle } = setup([thread('ses_a')], () => ({ data: [agent('msg_3', 'The NEEDLE is fixed.'), { ...agent('msg_2'), content: [tool] }, user('msg_1', 'Find the needle')] }))
    const answer = await settle('needle')
    expect(answer.results).toHaveLength(1)
    expect(answer.results[0]).toMatchObject({ threadId: 'ses_a', hitCount: 2 })
    // Newest first.
    expect(answer.results[0]!.hits.map((hit) => [hit.messageId, hit.role, hit.match])).toEqual([['msg_3', 'assistant', 'NEEDLE'], ['msg_1', 'user', 'needle']])
  })

  it('lists the threads with the most recent activity first and leaves out those without a match', async () => {
    const { settle } = setup(
      [thread('ses_new', { lastActivityAt: 3_000 }), thread('ses_none', { lastActivityAt: 2_000 }), thread('ses_old', { lastActivityAt: 1_000 })],
      (id) => ({ data: [user('msg_1', id === 'ses_none' ? 'nothing here' : 'a needle')] }),
    )
    expect((await settle('needle')).results.map((result) => result.threadId)).toEqual(['ses_new', 'ses_old'])
  })

  it('lists a few messages of a thread and counts all of them', async () => {
    const { settle } = setup([thread('ses_a')], () => ({ data: Array.from({ length: 6 }, (_, index) => user(`msg_${6 - index}`, 'needle')) }))
    const [result] = (await settle('needle')).results
    expect(result?.hitCount).toBe(6)
    expect(result?.hits).toHaveLength(SEARCH_HITS_PER_THREAD)
    expect(result?.hits[0]?.messageId).toBe('msg_6')
  })

  it('reads every page of a long thread, oldest text first', async () => {
    const pages: Record<string, unknown> = {
      first: { data: Array.from({ length: 50 }, (_, index) => user(`msg_b${50 - index}`, 'new text')), cursor: { next: 'older-1' } },
      'older-1': { data: [user('msg_a1', 'the needle from long ago')] },
    }
    const { settle, request } = setup([thread('ses_a')], (_id, req) => pages[req.query?.cursor ?? 'first'])
    const answer = await settle('needle')
    expect(answer.results[0]?.hits[0]?.messageId).toBe('msg_a1')
    expect(request).toHaveBeenCalledTimes(2)
  })

  it('has nothing to list for an empty query, but starts reading and reports how far it is', async () => {
    const { search, settle } = setup([thread('ses_a'), thread('ses_b')], () => ({ data: [user('msg_1', 'needle')] }))
    expect(await search.search({ query: '  ' })).toMatchObject({ results: [], total: 2, reading: true })
    expect(await settle('')).toMatchObject({ results: [], indexed: 2, total: 2 })
  })

  it('answers with what is read so far while the rest is still being read', async () => {
    const { search } = setup([thread('ses_a')], () => ({ data: [user('msg_1', 'needle')] }))
    expect(await search.search({ query: 'needle' })).toMatchObject({ results: [], indexed: 0, total: 1, reading: true })
  })

  it('reads a thread again once it has had activity, and not before', async () => {
    const { settle, request, list } = setup([thread('ses_a')], () => ({ data: [user('msg_1', 'needle')] }))
    await settle('needle')
    await settle('needle')
    expect(request).toHaveBeenCalledTimes(1)
    list[0] = thread('ses_a', { lastActivityAt: 2_000 })
    await settle('needle')
    expect(request).toHaveBeenCalledTimes(2)
  })

  it('reads a thread that is working again after a few seconds', async () => {
    const { settle, request, advance } = setup([thread('ses_a', { status: 'working' })], () => ({ data: [user('msg_1', 'needle')] }))
    await settle('needle')
    advance(1_000)
    await settle('needle')
    expect(request).toHaveBeenCalledTimes(1)
    advance(5_000)
    await settle('needle')
    expect(request).toHaveBeenCalledTimes(2)
  })

  it('counts a thread that cannot be read as read, keeps going, and tries it again later', async () => {
    let broken = true
    const { settle, request, advance } = setup([thread('ses_bad', { lastActivityAt: 2_000 }), thread('ses_ok')], (id) =>
      id === 'ses_bad' && broken ? new Error('The OpenCode service is not reachable.') : { data: [user('msg_1', 'needle')] })
    const answer = await settle('needle')
    expect(answer).toMatchObject({ indexed: 2, total: 2, unread: 1 })
    expect(answer.results.map((result) => result.threadId)).toEqual(['ses_ok'])
    broken = false
    advance(31_000)
    await settle('needle')
    expect(request).toHaveBeenCalledTimes(3)
    expect((await settle('needle')).results.map((result) => result.threadId)).toEqual(['ses_bad', 'ses_ok'])
  })

  it('forgets a thread that is gone from the Inbox', async () => {
    const { settle, list } = setup([thread('ses_a'), thread('ses_b')], () => ({ data: [user('msg_1', 'needle')] }))
    expect((await settle('needle')).results).toHaveLength(2)
    list.pop()
    expect(await settle('needle')).toMatchObject({ total: 1, results: [{ threadId: 'ses_a' }] })
  })

  it('lists at most so many threads and says when there are more', async () => {
    const threads = Array.from({ length: SEARCH_MAX_RESULTS + 5 }, (_, index) => thread(`ses_${index}`, { lastActivityAt: 10_000 - index }))
    const { settle } = setup(threads, () => ({ data: [user('msg_1', 'needle')] }))
    const answer = await settle('needle')
    expect(answer.results).toHaveLength(SEARCH_MAX_RESULTS)
    expect(answer.matched).toBe(SEARCH_MAX_RESULTS + 5)
  })

  it('asks again in smaller pages when a page is more than the client accepts', async () => {
    const limits: string[] = []
    let first = true
    const { settle } = setup([thread('ses_a')], (_id, req) => {
      limits.push(String(req.query?.limit))
      if (first) {
        first = false
        return new Error('The OpenCode service sent more data than MDE accepts.')
      }
      return { data: [user('msg_1', 'needle')] }
    })
    expect((await settle('needle')).results).toHaveLength(1)
    expect(limits).toEqual(['50', '25'])
  })

  it('leaves parked threads out unless asked for them, and lets go of their text when they are left out again', async () => {
    const { settle, request } = setup([thread('ses_open'), thread('ses_parked', { archived: true })], () => ({ data: [user('msg_1', 'needle')] }))
    expect(await settle('needle')).toMatchObject({ total: 1, results: [{ threadId: 'ses_open' }] })
    expect(request.mock.calls.map((call) => call[2]?.params?.sessionID)).toEqual(['ses_open'])

    expect((await settle('needle', true)).results.map((result) => result.threadId)).toEqual(['ses_open', 'ses_parked'])
    expect(await settle('needle')).toMatchObject({ total: 1, results: [{ threadId: 'ses_open' }] })
    // Asked for again, the parked thread is read again: its text was let go.
    await settle('needle', true)
    expect(request.mock.calls.map((call) => call[2]?.params?.sessionID)).toEqual(['ses_open', 'ses_parked', 'ses_parked'])
  })

  it('holds at most so much text for all threads, the newest first, and says how many older ones are left out', async () => {
    // Each thread fills its own most (2,000,000 characters, in two messages of the most a message keeps), so the total fits 12.
    const half = 'x'.repeat(1_000_000)
    const threads = Array.from({ length: 30 }, (_, index) => thread(`ses_${index}`, { lastActivityAt: 10_000 - index }))
    const { settle, request } = setup(threads, () => ({ data: [user('msg_2', `needle${half.slice(6)}`), user('msg_1', half)] }))
    const answer = await settle('needle')
    const held = SEARCH_MAX_TOTAL_CHARS / 2_000_000
    expect(answer).toMatchObject({ indexed: held, total: held, leftOut: 30 - held })
    expect(answer.results.map((result) => result.threadId)).toEqual(threads.slice(0, held).map((item) => item.id))
    // Threads read side by side may each start before the others are counted; one read past the total is let go again.
    expect(request.mock.calls.length).toBeLessThan(held + 7)
  })

  it('cuts the oldest messages of the thread that reaches the total, keeping its newest', async () => {
    const half = 'x'.repeat(1_000_000)
    const threads = Array.from({ length: 13 }, (_, index) => thread(`ses_${index}`, { lastActivityAt: 10_000 - index }))
    const { settle } = setup(threads, (id) => id === 'ses_11'
      ? { data: [user('msg_3', 'the newest needle'), user('msg_2', half), user('msg_1', `needle${half.slice(6)}`)] }
      : { data: [user('msg_2', half), user('msg_1', half)] })
    // The first 11 threads hold 22,000,000 characters; the 12th gets the 2,000,000 left, its newest message first.
    const answer = await settle('needle')
    expect(answer).toMatchObject({ indexed: 12, leftOut: 1 })
    // Only its newest needle is held: the start of the oldest message, with the other needle, was cut away.
    expect(answer.results).toEqual([expect.objectContaining({ threadId: 'ses_11', hitCount: 1, hits: [expect.objectContaining({ messageId: 'msg_3' })] })])
  })

  it('stops reading when nobody has asked for a while, and goes on with the next question', async () => {
    const threads = Array.from({ length: 10 }, (_, index) => thread(`ses_${index}`, { lastActivityAt: 10_000 - index }))
    let first = true
    const { search, settle, request, advance } = setup(threads, () => {
      // The search is closed while the first threads are being read.
      if (first) advance(31_000)
      first = false
      return { data: [user('msg_1', 'needle')] }
    })
    search.search({ query: '' })
    for (let tick = 0; tick < 10; tick += 1) await new Promise((resolve) => setTimeout(resolve, 0))
    expect(request.mock.calls.length).toBeLessThanOrEqual(6)
    expect((await settle('needle')).results).toHaveLength(10)
  })

  it('is empty where the Inbox is not available', async () => {
    const search = new InboxSearch({ client: { request: vi.fn() }, store: { list: () => [thread('ses_a')] }, enabled: () => false, now: () => 1 })
    expect(await search.search({ query: 'needle' })).toEqual({ results: [], matched: 0, indexed: 0, total: 0, reading: false, unread: 0, leftOut: 0 })
  })

  it('finds a message with every word of the query, wherever they stand, and not one that lacks one', async () => {
    const { settle } = setup([thread('ses_a'), thread('ses_b')], (id) => ({ data: [user('msg_1', id === 'ses_a' ? 'The DNS of the gate' : 'Only the gate')] }))
    const answer = await settle('gate dns')
    expect(answer.results.map((result) => result.threadId)).toEqual(['ses_a'])
  })

  it('lists the phrase before its words apart, a whole word before a part of one, and of equals the newest', async () => {
    const texts: Record<string, string> = {
      ses_inside: 'it reports back', ses_new: 'a port', ses_old: 'the port', ses_start: 'some ports',
    }
    const { settle } = setup([
      thread('ses_inside', { lastActivityAt: 9_000 }), thread('ses_start', { lastActivityAt: 8_000 }),
      thread('ses_new', { lastActivityAt: 2_000 }), thread('ses_old', { lastActivityAt: 1_000 }),
    ], (id) => ({ data: [user('msg_1', texts[id]!)] }))
    expect((await settle('port')).results.map((result) => result.threadId)).toEqual(['ses_new', 'ses_old', 'ses_start', 'ses_inside'])
  })

  it('looks through only the threads it is given, and still reads all', async () => {
    const { search, settle } = setup([thread('ses_a'), thread('ses_b')], () => ({ data: [user('msg_1', 'needle')] }))
    await settle()
    const answer = await search.search({ query: 'needle', only: ['ses_b'] })
    expect(answer).toMatchObject({ matched: 1, total: 2, results: [{ threadId: 'ses_b' }] })
  })

  it('finds the same whether the query is typed letter by letter or at once, and after going back', async () => {
    const texts = ['need less', 'a needle', 'NEEDLES and pins', 'nothing', 'knee deep, needle']
    const threads = texts.map((_, index) => thread(`ses_${index}`, { lastActivityAt: 100 - index }))
    const make = () => setup(threads, (id) => ({ data: [user('msg_1', texts[Number(id.slice(4))]!)] }))
    const typed = make()
    await typed.settle()
    for (const query of ['n', 'ne', 'need', 'needle', 'needle p', 'needle pins', 'needle', 'nee', 'pins needle', 'x', 'nothing']) {
      const once = make()
      expect((await typed.settle(query)).results, query).toEqual((await once.settle(query)).results)
    }
  })

  it('does not go by an earlier search for a thread that was read again since', async () => {
    let text = 'a hay'
    const { settle, list } = setup([thread('ses_a')], () => ({ data: [user('msg_1', text)] }))
    expect((await settle('need')).results).toEqual([])
    text = 'a needle'
    list[0] = thread('ses_a', { lastActivityAt: 2_000 })
    expect((await settle('needle')).results).toHaveLength(1)
  })

  it('drops a search that a newer one replaces, without holding the process up', async () => {
    // Enough text that looking through it takes several slices.
    const filler = 'the quick brown fox jumps over the lazy dog '.repeat(20_000)
    const threads = Array.from({ length: 12 }, (_, index) => thread(`ses_${index}`, { lastActivityAt: 100 - index }))
    const { search, settle } = setup(threads, () => ({ data: [user('msg_2', `${filler}needle`), user('msg_1', filler)] }))
    await settle()
    const first = search.search({ query: 'dog needle' })
    const second = search.search({ query: 'needle' })
    expect((await second).matched).toBe(12)
    // Whether it was done before the second came is a matter of speed; a wrong answer is not.
    expect([0, 12]).toContain((await first).matched)
  })

  it('does not take part of a file or a tool call for text', async () => {
    const { settle } = setup([thread('ses_a')], () => ({
      data: [{ ...user('msg_2', 'see this'), files: [{ mime: 'text/plain', name: 'needle.txt', data: 'bmVlZGxl' }] }, { ...agent('msg_1'), content: [tool] }],
    }))
    expect((await settle('needle')).results).toEqual([])
    expect((await settle('see this')).results).toHaveLength(1)
  })
})

describe('reading more of a thread that was read before', () => {
  const turns = (count: number) => Array.from({ length: count }, (_, index) => user(`msg_${count - index}`, `message ${count - index}`))
  /** A service that pages through `messages`, newest first. */
  const service = (messages: () => ReturnType<typeof user>[]) => (_id: string, req: ServiceRequest) => {
    const from = Number(req.query?.cursor ?? 0)
    const limit = Number(req.query?.limit)
    return { data: messages().slice(from, from + limit), cursor: { next: String(from + limit) } }
  }

  it('asks only for what is new, and keeps the rest', async () => {
    let messages = turns(120)
    const { settle, request, list } = setup([thread('ses_a')], service(() => messages))
    await settle()
    const before = request.mock.calls.length
    messages = [user('msg_121', 'a needle'), ...messages]
    list[0] = thread('ses_a', { lastActivityAt: 2_000 })
    expect((await settle('needle')).results[0]?.hits[0]?.messageId).toBe('msg_121')
    expect(request.mock.calls.slice(before).map((call) => call[2]?.query?.limit)).toEqual(['10'])
    expect((await settle('message')).results[0]?.hitCount).toBe(120)
  })

  it('goes back as far as it has to after a long turn', async () => {
    let messages = turns(20)
    const { settle, request, list } = setup([thread('ses_a')], service(() => messages))
    await settle()
    const before = request.mock.calls.length
    messages = turns(600)
    list[0] = thread('ses_a', { lastActivityAt: 2_000 })
    expect((await settle('message')).results[0]?.hitCount).toBe(600)
    // A small page first, then whole ones up to the first message that is known.
    expect(request.mock.calls.slice(before).map((call) => call[2]?.query?.limit)).toEqual(['10', ...Array.from({ length: 12 }, () => '50')])
  })

  it('takes over a reply that has grown, and lets go of messages a revert took away', async () => {
    let messages = [agent('msg_3', 'half a repl'), user('msg_2', 'question'), user('msg_1', 'start')] as ReturnType<typeof user>[]
    const { search, settle, list } = setup([thread('ses_a')], service(() => messages))
    await settle()
    messages = [agent('msg_3', 'half a reply, now whole') as unknown as ReturnType<typeof user>, ...messages.slice(1)]
    list[0] = thread('ses_a', { lastActivityAt: 2_000 })
    expect((await settle('whole')).results).toHaveLength(1)
    messages = messages.slice(1)
    search.changed('ses_a', true)
    expect((await settle('whole')).results).toEqual([])
    expect((await settle('question')).results).toHaveLength(1)
  })
})

describe('reading in the background', () => {
  beforeEach(() => void vi.useFakeTimers())
  afterEach(() => void vi.useRealTimers())
  const wait = (): Promise<unknown> => vi.advanceTimersByTimeAsync(SEARCH_BACKGROUND_DELAY_MS + 50)
  const read = (request: ReturnType<typeof setup>['request']): unknown[] => request.mock.calls.map((call) => call[2]?.params?.sessionID)

  it('reads the threads of a service MDE is connected to, and no others', async () => {
    const { search, request } = setup([thread('ses_a'), thread('ses_b', { target: { kind: 'native' } }), thread('ses_parked', { archived: true })], () => ({ data: [user('msg_1', 'needle')] }))
    await wait()
    expect(read(request)).toEqual([])
    search.connected(wsl)
    // The conversation being opened goes first.
    expect(read(request)).toEqual([])
    await wait()
    expect(read(request)).toEqual(['ses_a'])
    expect((await search.search({ query: 'needle' })).results.map((result) => result.threadId)).toEqual(['ses_a'])
    search.stop()
  })

  it('reads a thread again after a turn, before anyone searches', async () => {
    const { search, request, list } = setup([thread('ses_a')], () => ({ data: [user('msg_1', 'needle')] }))
    search.connected(wsl)
    await wait()
    list[0] = thread('ses_a', { lastActivityAt: 2_000 })
    search.changed('ses_a')
    await wait()
    expect(read(request)).toEqual(['ses_a', 'ses_a'])
    await wait()
    expect(request).toHaveBeenCalledTimes(2)
    search.stop()
  })

  it('does not go on asking a service that fails, and tries again once it is back', async () => {
    const { search, request } = setup([thread('ses_a')], () => new Error('The OpenCode service is not reachable.'))
    search.connected(wsl)
    await wait()
    await wait()
    expect(request).toHaveBeenCalledTimes(1)
    search.connected(wsl)
    await wait()
    expect(request).toHaveBeenCalledTimes(2)
    search.stop()
  })

  it('reads nothing more of a stopped sandbox, or once MDE quits', async () => {
    const sandbox = { kind: 'sandbox' as const, sandbox: 'sbx_1' }
    const { search, request, list } = setup([thread('ses_a', { target: sandbox })], () => ({ data: [user('msg_1', 'needle')] }))
    search.connected(sandbox)
    await wait()
    expect(request).toHaveBeenCalledTimes(1)
    search.disconnected(sandbox)
    list[0] = thread('ses_a', { target: sandbox, lastActivityAt: 2_000 })
    search.changed('ses_a')
    await wait()
    expect(request).toHaveBeenCalledTimes(1)
    search.connected(sandbox)
    search.stop()
    await wait()
    expect(request).toHaveBeenCalledTimes(1)
  })
})

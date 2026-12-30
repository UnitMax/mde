import type { ChatSearchHit, ChatSearchRequest, ChatSearchResponse, ChatSearchResult, InboxThread, OpenCodeTarget } from '@shared/types'
import { withoutPasteTags } from '@shared/pasted-text'
import { foldCase, matchTerms, narrowsSearch, searchTerms, type SearchTerms, type TextMatch } from '@shared/text-search'
import type { OpenCodeServiceClient } from '../opencode/service/client'
import { serviceTargetKey } from '../opencode/service/discovery'
import { parseMessagesPage } from '../opencode/service/parse'
import type { InboxStore } from './store'

/** Messages are read this many to a page. */
const PAGE_SIZE = 50
/** A thread that was read before is asked for this many first: what one more turn adds is mostly fewer. */
const REFRESH_PAGE_SIZE = 10
/** A thread is read back at most this many pages, and at most this much text, newest first. */
const MAX_PAGES = 40
const MAX_THREAD_CHARS = 2_000_000
/**
 * The most text held for all threads together, each character twice: as it was written and with its case folded. The
 * threads with the most recent activity have it first; older ones past it are not read, and are reported as left out.
 */
export const SEARCH_MAX_TOTAL_CHARS = 24_000_000
/** Threads nobody can wait for are read only while someone searches; that is over when nobody has asked for this long. */
const IDLE_MS = 30_000
/** Threads read at a time while someone searches, and in the background. */
const CONCURRENCY = 6
const BACKGROUND_CONCURRENCY = 2
/** Reading in the background waits this long, so that the conversation being opened goes first. */
export const SEARCH_BACKGROUND_DELAY_MS = 1_500
/** A thread that is working has new text all the time, so what was read of it is read again after this long. */
const WORKING_REREAD_MS = 5_000
/** A thread that could not be read is tried again after this long. */
const FAILED_RETRY_MS = 30_000
/** Looking through the text gives way to everything else in the main process after this long. */
const SLICE_MS = 4

/** The most threads, and the most messages of each, that an answer lists. */
export const SEARCH_MAX_RESULTS = 50
export const SEARCH_HITS_PER_THREAD = 3

/** How much of the text around a match is shown. */
const CONTEXT_BEFORE = 120
const CONTEXT_AFTER = 280

const NOTHING: ChatSearchResponse = { results: [], matched: 0, indexed: 0, total: 0, reading: false, unread: 0, leftOut: 0 }

export interface InboxSearchDependencies {
  client: Pick<OpenCodeServiceClient, 'request'>
  store: Pick<InboxStore, 'list'>
  enabled(): boolean
  now(): number
}

interface Entry {
  id: string
  role: 'user' | 'assistant'
  text: string
  /** `text` with its case folded once, so that a search only has to look. */
  folded: string
}

interface ThreadText {
  /** What the thread's last activity was when it was read; a later one makes the text stale. */
  stamp: number
  at: number
  failed: boolean
  /** Oldest first. */
  entries: Entry[]
  /** Characters in `entries`, as written. */
  size: number
}

interface EntryMatch extends TextMatch {
  entry: Entry
}

function sizeOf(entries: readonly Entry[]): number {
  return entries.reduce((total, entry) => total + entry.text.length, 0)
}

function entryOf(id: string, role: Entry['role'], text: string): Entry {
  const folded = foldCase(text)
  return { id, role, text, folded: folded === text ? text : folded }
}

/** The newest entries that fit in `limit` characters; a single entry bigger than that keeps its end. */
function newestWithin(entries: readonly Entry[], limit: number): Entry[] {
  let size = 0
  let from = entries.length
  while (from > 0 && size + entries[from - 1]!.text.length <= limit) size += entries[(from -= 1)]!.text.length
  const kept = entries.slice(from)
  const cut = entries[from - 1]
  return cut && size < limit ? [entryOf(cut.id, cut.role, cut.text.slice(cut.text.length - (limit - size))), ...kept] : kept
}

/**
 * A page of messages without what a search does not look at (tool calls with their output, attached files), so that
 * no time goes into parsing it.
 */
function textOnly(answer: unknown): unknown {
  const page = answer as { data?: unknown } | null
  if (!page || typeof page !== 'object' || !Array.isArray(page.data)) return answer
  return {
    ...page,
    data: page.data.map((item: unknown) => {
      if (!item || typeof item !== 'object') return item
      const message = item as Record<string, unknown>
      if (message.type === 'user') return { id: message.id, type: 'user', time: message.time, text: message.text }
      if (message.type !== 'assistant' || !Array.isArray(message.content)) return message.type === 'assistant' ? message : null
      return {
        id: message.id, type: 'assistant', time: message.time, agent: message.agent, model: message.model,
        content: message.content.filter((part: unknown) => (part as { type?: unknown } | null)?.type === 'text'),
      }
    }),
  }
}

/** Markdown marks that a reader of the reply does not see; a match can hold them, the text around it need not. */
function readable(text: string): string {
  return text
    .replace(/`+/g, '')
    .replace(/(^|[\s(])\*\*(?=[^\s/*])/g, '$1')
    .replace(/([^\s/*])\*\*(?=$|[\s).,:;!?])/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/\[([^\]\n]+)\]\([^)\s]*\)/g, '$1')
    .replace(/\s+/g, ' ')
}

/** The text around the match at `at`, cut into what comes before it, the match, and what follows; long text is cut with an ellipsis. */
export function snippet(text: string, at: number, length: number): Pick<ChatSearchHit, 'before' | 'match' | 'after'> {
  const from = Math.max(0, at - CONTEXT_BEFORE)
  const to = Math.min(text.length, at + length + CONTEXT_AFTER)
  const before = readable(text.slice(from, at)).trimStart()
  const after = readable(text.slice(at + length, to)).trimEnd()
  return {
    before: `${from > 0 ? '…' : ''}${before}`,
    match: text.slice(at, at + length).replace(/\s+/g, ' '),
    after: `${after}${to < text.length ? '…' : ''}`,
  }
}

/** The best matches first, and of equals the newest. `matches` is oldest first. */
function bestHits(matches: readonly EntryMatch[]): ChatSearchHit[] {
  return matches
    .map((match, index) => ({ match, index }))
    .sort((a, b) => b.match.quality - a.match.quality || b.index - a.index)
    .slice(0, SEARCH_HITS_PER_THREAD)
    .map(({ match: { entry, at, length } }) => ({ messageId: entry.id, role: entry.role, ...snippet(entry.text, at, length) }))
}

/**
 * Search over the text of every thread's messages (parked threads only when asked): what the person and the agent
 * wrote, not the tool calls. OpenCode keeps the conversations, so they are read from it, newest thread first, and the
 * text is held in memory only (never written to disk). The threads of a service MDE is connected to are read in the
 * background, and again after each turn, only what is new; the others when someone searches. An answer has what is read
 * so far; the renderer asks again until it is all read.
 */
export class InboxSearch {
  private readonly texts = new Map<string, ThreadText>()
  /** Threads being read right now. */
  private readonly reads = new Set<string>()
  /** Threads to read again although their last activity has not moved. */
  private readonly again = new Set<string>()
  /** The services MDE is connected to, so reading from them starts nothing. */
  private readonly ready = new Set<string>()
  private includeParked = false
  private lastAsked = -Infinity
  private timer: ReturnType<typeof setTimeout> | null = null
  private stopped = false
  /** Counts the searches, so that one under way can tell that a newer one has replaced it. */
  private latest = 0
  /** What the last finished search found: a query that was typed on can only be in there, unless the text has changed. */
  private last: { terms: SearchTerms; found: Map<string, { text: ThreadText; matches: EntryMatch[] }>; searched: Map<string, ThreadText> } | null = null

  constructor(private readonly dependencies: InboxSearchDependencies) {}

  /** Looks through what is read, a few milliseconds at a time. Replaced by a newer search, it answers with nothing. */
  async search(request: ChatSearchRequest): Promise<ChatSearchResponse> {
    if (!this.dependencies.enabled()) return NOTHING
    const turn = (this.latest += 1)
    this.includeParked = request.includeParked === true
    this.lastAsked = this.dependencies.now()
    const threads = this.scope()
    this.read(threads)

    const terms = searchTerms(request.query)
    let ranked: Array<{ threadId: string; matches: EntryMatch[]; quality: number }> = []
    if (terms) {
      const only = request.only ? new Set(request.only) : null
      const found = await this.find(only ? threads.filter((thread) => only.has(thread.id)) : threads, terms, turn)
      if (!found) return NOTHING
      // The sort keeps the order of equals: the most recent activity first.
      ranked = found.sort((a, b) => b.quality - a.quality)
    }
    const results: ChatSearchResult[] = ranked.slice(0, SEARCH_MAX_RESULTS)
      .map(({ threadId, matches }) => ({ threadId, hits: bestHits(matches), hitCount: matches.length }))
    const allowances = this.allowances(threads)
    const leftOut = threads.filter((thread) => !this.texts.has(thread.id) && allowances.get(thread.id)! <= 0).length
    return {
      results,
      matched: ranked.length,
      indexed: threads.filter((thread) => this.texts.has(thread.id)).length,
      total: threads.length - leftOut,
      reading: this.due(threads, allowances).length > 0 || this.reads.size > 0,
      unread: threads.filter((thread) => this.texts.get(thread.id)?.failed).length,
      leftOut,
    }
  }

  /** MDE is connected to this service: its threads are read in the background, those that failed before again. */
  connected(target: OpenCodeTarget): void {
    const key = serviceTargetKey(target)
    this.ready.add(key)
    for (const thread of this.dependencies.store.list()) {
      if (this.texts.get(thread.id)?.failed && serviceTargetKey(thread.target) === key) this.again.add(thread.id)
    }
    this.soon()
  }

  /** The service was stopped: what was read of its threads stays searchable, and nothing more is read by itself. */
  disconnected(target: OpenCodeTarget): void {
    this.ready.delete(serviceTargetKey(target))
  }

  /** The thread's messages changed. `rewritten` when some were taken away, which its last activity does not tell. */
  changed(threadId: string, rewritten = false): void {
    if (rewritten) this.again.add(threadId)
    this.soon()
  }

  stop(): void {
    this.stopped = true
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
  }

  /** Reads what is due in the background, a moment from now. */
  private soon(): void {
    if (this.timer || this.stopped) return
    this.timer = setTimeout(() => {
      this.timer = null
      if (this.dependencies.enabled()) this.read()
    }, SEARCH_BACKGROUND_DELAY_MS)
    this.timer.unref?.()
  }

  /** The threads with a match, or null when a newer search came in between. */
  private async find(threads: readonly InboxThread[], terms: SearchTerms, turn: number): Promise<Array<{ threadId: string; matches: EntryMatch[]; quality: number }> | null> {
    const last = this.last && narrowsSearch(this.last.terms, terms) ? this.last : null
    const found = new Map<string, { text: ThreadText; matches: EntryMatch[] }>()
    const searched = new Map<string, ThreadText>()
    const results: Array<{ threadId: string; matches: EntryMatch[]; quality: number }> = []
    let sliceEnd = performance.now() + SLICE_MS
    for (const { id } of threads) {
      const text = this.texts.get(id)
      if (!text) continue
      searched.set(id, text)
      // The same text was looked through for a shorter query: only what matched then can match now.
      const before = last?.searched.get(id) === text ? last.found.get(id)?.matches ?? [] : null
      const matches: EntryMatch[] = []
      for (const item of before ?? text.entries) {
        const entry = 'entry' in item ? item.entry : item
        const match = matchTerms(entry.folded, terms)
        if (match) matches.push({ ...match, entry })
        if (performance.now() < sliceEnd) continue
        await new Promise<void>((resolve) => setImmediate(resolve))
        if (turn !== this.latest) return null
        sliceEnd = performance.now() + SLICE_MS
      }
      if (matches.length === 0) continue
      found.set(id, { text, matches })
      results.push({ threadId: id, matches, quality: matches.reduce((best, match) => Math.max(best, match.quality), 0) })
    }
    this.last = { terms, found, searched }
    return results
  }

  /**
   * The threads searched, the most recent activity first: parked ones only when asked for. Text of the others is
   * let go, so leaving parked threads out also frees what was read of them.
   */
  private scope(): InboxThread[] {
    const threads = this.dependencies.store.list().filter((thread) => this.includeParked || !thread.archived)
    const known = new Set(threads.map((thread) => thread.id))
    for (const id of this.texts.keys()) if (!known.has(id)) this.drop(id)
    for (const id of this.again) if (!known.has(id)) this.again.delete(id)
    return threads
  }

  /** Lets go of a thread's text, and of the last search, which may hold some of it too. */
  private drop(id: string): void {
    this.texts.delete(id)
    this.last = null
  }

  /** How many characters each thread may hold: what the threads before it have not used of the total, up to the per-thread most. */
  private allowances(threads: readonly InboxThread[]): Map<string, number> {
    const allowances = new Map<string, number>()
    let used = 0
    for (const thread of threads) {
      allowances.set(thread.id, Math.min(MAX_THREAD_CHARS, SEARCH_MAX_TOTAL_CHARS - used))
      used += this.texts.get(thread.id)?.size ?? 0
    }
    return allowances
  }

  /** Lets go of the text of the oldest threads once the total is over: a newer thread read since has it first. */
  private trim(threads: readonly InboxThread[]): void {
    let used = 0
    for (const thread of threads) {
      const text = this.texts.get(thread.id)
      if (!text) continue
      if (used + text.size > SEARCH_MAX_TOTAL_CHARS) this.drop(thread.id)
      else used += text.size
    }
  }

  /** Someone is searching, or was a moment ago. */
  private asked(): boolean {
    return this.dependencies.now() - this.lastAsked < IDLE_MS
  }

  private stale(thread: InboxThread, asked: boolean): boolean {
    const text = this.texts.get(thread.id)
    if (!text || text.stamp !== thread.lastActivityAt || this.again.has(thread.id)) return true
    if (!asked) return false
    const age = this.dependencies.now() - text.at
    if (text.failed) return age >= FAILED_RETRY_MS
    return (thread.status === 'working' || thread.status === 'attention') && age >= WORKING_REREAD_MS
  }

  /** The threads whose text is missing or stale, that have room left in the total and that may be read now. */
  private due(threads: readonly InboxThread[], allowances: ReadonlyMap<string, number>): InboxThread[] {
    const asked = this.asked()
    return threads.filter((thread) => allowances.get(thread.id)! > 0 && !this.reads.has(thread.id) &&
      (asked || this.ready.has(serviceTargetKey(thread.target))) && this.stale(thread, asked))
  }

  /** Reads what is due, a few threads at a time; each one that is done starts the next until nothing is due. */
  private read(threads = this.scope()): void {
    if (this.stopped) return
    const room = (this.asked() ? CONCURRENCY : BACKGROUND_CONCURRENCY) - this.reads.size
    if (room <= 0) return
    const allowances = this.allowances(threads)
    for (const thread of this.due(threads, allowances).slice(0, room)) {
      this.reads.add(thread.id)
      this.again.delete(thread.id)
      void this.readThread(thread, allowances.get(thread.id)!).finally(() => {
        this.reads.delete(thread.id)
        const now = this.scope()
        this.trim(now)
        this.read(now)
      })
    }
  }

  private async readThread(thread: InboxThread, allowance: number): Promise<void> {
    const stamp = thread.lastActivityAt
    let entries = this.texts.get(thread.id)?.entries ?? []
    let failed = false
    try {
      entries = newestWithin(await this.readMessages(thread, allowance, entries), allowance)
    } catch {
      // The service may be down or the thread gone; what was read before stays searchable, and a retry comes later.
      failed = true
    }
    this.texts.set(thread.id, { stamp, at: this.dependencies.now(), failed, entries, size: sizeOf(entries) })
  }

  /** The thread's text, oldest first. With `known`, only as far back as the first message that was read before. */
  private async readMessages(thread: InboxThread, allowance: number, known: readonly Entry[]): Promise<Entry[]> {
    const places = new Map(known.map((entry, index) => [entry.id, index]))
    // Pages come newest first; each is put in front of the ones read before it.
    let entries: Entry[] = []
    let size = 0
    let cursor: string | undefined
    let pageSize = known.length > 0 ? REFRESH_PAGE_SIZE : PAGE_SIZE
    for (let pages = 0; pages < MAX_PAGES && size < allowance; pages += 1) {
      let answer: unknown
      try {
        answer = await this.dependencies.client.request(thread.target, 'session.message.list', {
          params: { sessionID: thread.id },
          query: { limit: String(pageSize), ...(cursor ? { cursor } : { order: 'desc' }) },
        })
      } catch (error) {
        // A page too big for the client to accept is asked again in smaller pieces, as the conversation view does.
        if (!(error instanceof Error) || error.message !== 'The OpenCode service sent more data than MDE accepts.' || pageSize === 1) throw error
        pageSize = Math.max(1, Math.floor(pageSize / 2))
        pages -= 1
        continue
      }
      const page = parseMessagesPage(textOnly(answer), false, pageSize)
      const found = page.messages.flatMap((message): Entry[] => {
        const text = message.kind === 'user' ? withoutPasteTags(message.text)
          : message.kind === 'assistant' ? message.parts.flatMap((part) => (part.kind === 'text' && part.text.trim() ? [part.text] : [])).join('\n\n') : ''
        return text.trim() && (message.kind === 'user' || message.kind === 'assistant') ? [entryOf(message.id, message.kind, text)] : []
      })
      // From the first message that is known on, the page has what is there now; what was read before it still stands.
      const first = found.findIndex((entry) => places.has(entry.id))
      if (first !== -1) return [...known.slice(0, places.get(found[first]!.id)!), ...found.slice(first), ...entries]
      size += sizeOf(found)
      entries = [...found, ...entries]
      if (!page.older) break
      cursor = page.older
      // More is new than one turn mostly adds: on with whole pages, which reach as far back as a first reading does.
      if (pages === 0 && known.length > 0) pageSize = Math.max(pageSize, PAGE_SIZE)
    }
    return entries
  }
}

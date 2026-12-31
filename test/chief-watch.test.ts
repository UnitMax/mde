import { describe, expect, it, vi } from 'vitest'
import {
  CHIEF_BATCH_MS, CHIEF_FAILED_MS, CHIEF_QUIET_MS, CHIEF_QUIET_SHARE, CHIEF_SETTLE_MS, CHIEF_WAITING_MS, ChiefWatch, chiefNews, localDay,
} from '../src/main/inbox/chief-watch'
import { validateInboxThread } from '../src/main/inbox/store'
import type { ChiefWatchState } from '../src/shared/chief'
import type { InboxThread } from '../src/shared/types'

/** In the computer's own time, as the morning is. */
const AFTERNOON = new Date(2026, 11, 30, 15, 0).getTime()
const MORNING = new Date(2026, 11, 31, 8, 30).getTime()
const MIN = 60_000

const thread = (id: string, extra: Partial<InboxThread> = {}): InboxThread => ({
  id, title: `Title of ${id}`, directory: '/home/me/app', target: { kind: 'native' }, branch: 'main', status: 'completed',
  createdAt: 1, lastActivityAt: AFTERNOON - MIN, readAt: AFTERNOON, archived: false, folderId: 'fld_app', ...extra,
})
const chief = (chiefWatch: ChiefWatchState = {}, extra: Partial<InboxThread> = {}) => thread('ses_chief', { chief: true, chiefWatch, ...extra })
const news = (watch: ChiefWatchState, threads: InboxThread[], now = AFTERNOON, alerts = true) => {
  const record = chief(watch)
  return chiefNews(record, [record, ...threads], now, alerts)
}
const sent = AFTERNOON - 10 * MIN

describe('what the chief of staff reports by itself', () => {
  it('tells once how a thread it sent off ended, by ID and without a toast', () => {
    const { wake } = news({ follows: [{ threadId: 'ses_a', at: sent }] }, [thread('ses_a')])
    expect(wake).toMatchObject({ quiet: true, description: 'A thread you sent off has news', state: { follows: [] } })
    expect(wake!.text).toContain('Thread ses_a, which you started or messaged for the user, has finished')
    // A title is another agent's text, which must not come with MDE's own voice.
    expect(wake!.text).not.toContain('Title of')
    expect(news(wake!.state, [thread('ses_a')]).wake).toBeNull()
  })

  it('takes no older end for the outcome, and waits for a queued message’s turn to start', () => {
    const follows = [{ threadId: 'ses_a', at: sent }]
    expect(news({ follows }, [thread('ses_a', { lastActivityAt: sent - MIN })]).wake).toBeNull()
    expect(news({ follows }, [thread('ses_a', { status: 'working' })]).wake).toBeNull()
    expect(news({ follows }, [thread('ses_a', { lastActivityAt: AFTERNOON - CHIEF_SETTLE_MS + 1 })]).wake).toBeNull()
  })

  it('follows one that asks until it is done, and forgets a stopped or deleted one', () => {
    const asked = news({ follows: [{ threadId: 'ses_a', at: sent }] }, [thread('ses_a', { status: 'attention', attentionReason: 'permission' })])
    expect(asked.wake!.text).toContain('ses_a, which you started or messaged for the user, waits')
    expect(asked.wake!.state.follows).toEqual([{ threadId: 'ses_a', at: AFTERNOON - MIN }])
    expect(news(asked.wake!.state, [thread('ses_a', { status: 'attention' })], AFTERNOON + CHIEF_WAITING_MS).wake).toBeNull()
    expect(news(asked.wake!.state, [thread('ses_a', { lastActivityAt: AFTERNOON + MIN })], AFTERNOON + 2 * MIN).wake!.text).toContain('has finished')
    expect(news({ follows: [{ threadId: 'ses_a', at: sent }, { threadId: 'ses_gone', at: sent }] }, [thread('ses_a', { status: 'idle' })])).toMatchObject({ wake: null, state: { follows: [] } })
  })

  it('tells a batch together, but not for ever, and a failure at once', () => {
    const follows = [{ threadId: 'ses_a', at: sent }, { threadId: 'ses_b', at: sent }]
    const working = thread('ses_b', { status: 'working' })
    expect(news({ follows }, [thread('ses_a'), working]).wake).toBeNull()
    expect(news({ follows }, [thread('ses_a'), thread('ses_b')]).wake!.description).toBe('2 threads you sent off have news')
    expect(news({ follows }, [thread('ses_a', { lastActivityAt: AFTERNOON - CHIEF_BATCH_MS }), working]).wake!.state.follows).toEqual([follows[1]])
    expect(news({ follows }, [thread('ses_a', { status: 'error' }), working]).wake!.text).toContain('has failed')
  })
})

describe('what else the chief of staff writes about', () => {
  const waiting = thread('ses_w', { status: 'attention', attentionReason: 'question', lastActivityAt: AFTERNOON - CHIEF_WAITING_MS })
  const failed = thread('ses_f', { status: 'error', lastActivityAt: AFTERNOON - CHIEF_FAILED_MS, readAt: 1 })

  it('tells of a long wait, with a toast, and of an unseen failure, without, each once', () => {
    const { wake } = news({}, [waiting, failed])
    expect(wake).toMatchObject({ quiet: false, description: 'A thread waits for you, A thread failed' })
    expect(wake!.text).toContain('ses_w has waited for the user for 15 minutes')
    expect(news({}, [failed]).wake!.quiet).toBe(true)
    expect(news(wake!.state, [waiting, failed]).wake).toBeNull()
    // Answered, and then it asked again.
    const again = { ...waiting, lastActivityAt: AFTERNOON + MIN }
    expect(news(wake!.state, [again, failed], AFTERNOON + MIN + CHIEF_WAITING_MS).wake!.description).toBe('A thread waits for you')
  })

  it('leaves out what is fresh, seen, old or put away, and holds back soon after another message', () => {
    const quiet = [
      { ...waiting, lastActivityAt: waiting.lastActivityAt + 1 }, { ...waiting, archived: true }, { ...waiting, snoozedUntil: AFTERNOON + MIN },
      { ...failed, readAt: AFTERNOON }, { ...failed, lastActivityAt: AFTERNOON - 25 * 60 * MIN },
    ]
    for (const item of quiet) expect(news({}, [item]).wake).toBeNull()
    expect(news({}, [waiting], AFTERNOON, false).wake).toBeNull()
  })

  it('briefs once each morning, when something happened', () => {
    const recent = thread('ses_a', { lastActivityAt: MORNING - 60 * MIN })
    const { wake } = news({ briefedOn: localDay(AFTERNOON) }, [recent, { ...waiting, lastActivityAt: MORNING - 60 * MIN }], MORNING)
    expect(wake).toMatchObject({ quiet: true, description: 'Morning briefing', state: { briefedOn: localDay(MORNING) } })
    // What it told in the briefing is not told again after it.
    expect(news(wake!.state, [recent, { ...waiting, lastActivityAt: MORNING - 60 * MIN }], MORNING + MIN).wake).toBeNull()
    expect(news({}, [recent], MORNING + 4 * 60 * MIN).wake).toBeNull()
    expect(news({}, [thread('ses_a', { lastActivityAt: MORNING - 3 * 24 * 60 * MIN })], MORNING).wake).toBeNull()
  })

  it('keeps silent about what was turned off, and does not save it up', () => {
    const off = news({ muted: ['reports', 'alerts', 'morning'], follows: [{ threadId: 'ses_a', at: sent }] }, [thread('ses_a'), waiting, failed])
    expect(off).toMatchObject({ wake: null, state: { follows: [] } })
    expect(news({ muted: ['morning'] }, [thread('ses_a', { lastActivityAt: MORNING - MIN })], MORNING).wake).toBeNull()
  })
})

describe('the watch', () => {
  function setup(record: InboxThread, others: InboxThread[]) {
    let now = AFTERNOON
    let list = [record, ...others]
    const wake = vi.fn(async (_chief: InboxThread, next: { state: ChiefWatchState }) => { list = [{ ...list[0]!, chiefWatch: next.state }, ...list.slice(1)] })
    const watch = new ChiefWatch({ threads: () => list, wake, keep: vi.fn(), now: () => now, setTimer: () => 1, clearTimer: () => {} })
    return { watch, wake, set: (next: InboxThread[]) => { list = next }, advance: (ms: number) => { now += ms } }
  }
  const follows = [{ threadId: 'ses_a', at: sent }]

  it('waits while the chief is at work, and tries again later when OpenCode is not there', async () => {
    const { watch, wake, set, advance } = setup(chief({ follows }, { status: 'working' }), [thread('ses_a')])
    await watch.check()
    expect(wake).not.toHaveBeenCalled()
    set([chief({ follows }), thread('ses_a')])
    wake.mockRejectedValueOnce(new Error('offline'))
    await watch.check()
    await watch.check()
    expect(wake).toHaveBeenCalledTimes(1)
    advance(5 * MIN)
    await watch.check()
    await watch.check()
    expect(wake).toHaveBeenCalledTimes(2)
    watch.stop()
  })

  it('does nothing without a chief of staff', async () => {
    const { watch, wake } = setup(thread('ses_x', { status: 'error', readAt: 1 }), [])
    await watch.check()
    expect(wake).not.toHaveBeenCalled()
    watch.stop()
  })

  it('is kept over a restart, without what is not whole', () => {
    const kept = validateInboxThread(chief({ follows: [...follows, { threadId: 'nope', at: 1 }], briefedOn: 'today', muted: ['morning', 'x' as never] }, { chiefQuiet: true }))
    expect(kept).toMatchObject({ chiefQuiet: true, chiefWatch: { follows, told: [], muted: ['morning'] } })
    expect(kept!.chiefWatch).not.toHaveProperty('briefedOn')
    expect(validateInboxThread(thread('ses_a', { chiefWatch: { follows } }))).not.toHaveProperty('chiefWatch')
  })
})

describe('a quiet moment', () => {
  it('has the size of the conversation looked at once, and not again for hours after it was shortened', async () => {
    let now = AFTERNOON
    let record = chief({ briefedOn: localDay(AFTERNOON) }, { lastActivityAt: AFTERNOON, status: 'working' })
    const tidy = vi.fn(async () => false)
    const watch = new ChiefWatch({ threads: () => [record], wake: vi.fn(), keep: vi.fn(), tidy, now: () => now, setTimer: () => 1, clearTimer: () => {} })
    const look = async (minutes: number, extra: Partial<InboxThread> = {}) => { now += minutes * MIN; record = { ...record, ...extra }; await watch.check() }
    await look(60)
    await look(0, { status: 'completed', lastActivityAt: now - CHIEF_QUIET_MS + 1 })
    expect(tidy).not.toHaveBeenCalled()
    await look(1)
    await look(1)
    expect(tidy).toHaveBeenCalledTimes(1)
    expect(tidy).toHaveBeenCalledWith(record, CHIEF_QUIET_SHARE)
    tidy.mockResolvedValue(true)
    await look(60, { lastActivityAt: now })
    expect(tidy).toHaveBeenCalledTimes(2)
    await look(60, { lastActivityAt: now })
    expect(tidy).toHaveBeenCalledTimes(2)
  })

  it('starts the morning anew, and only the morning', () => {
    expect(news({}, [thread('ses_a')], MORNING).wake).toMatchObject({ fresh: true })
    expect(news({ follows: [{ threadId: 'ses_a', at: sent }] }, [thread('ses_a')]).wake).not.toHaveProperty('fresh')
  })
})

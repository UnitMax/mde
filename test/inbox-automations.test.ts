import { afterEach, describe, expect, it, vi } from 'vitest'
import type { InboxThread } from '../src/shared/types'
import {
  AUTOMATION_PRESETS,
  automationScheduleLabel,
  followingAutomationRun,
  isAutomationSchedule,
  nextAutomationRun,
  upcomingAutomationRuns,
  withAutomationRun,
  type AutomationRun,
  type AutomationSaveRequest,
  type InboxAutomation,
} from '../src/shared/automations'
import { AUTOMATION_CHECK_MS, AUTOMATION_START_DELAY_MS, InboxAutomations } from '../src/main/inbox/automations'
import { memoryDatabase, refuseWrites } from './helpers/database'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const model = { id: 'model-1', providerId: 'provider-1' }
const at = (year: number, month: number, day: number, hour = 0, minute = 0): number => new Date(year, month - 1, day, hour, minute).getTime()

describe('automation schedules', () => {
  it('accepts only whole schedules', () => {
    expect(isAutomationSchedule({ kind: 'interval', minutes: 30 })).toBe(true)
    expect(isAutomationSchedule({ kind: 'daily', time: 540 })).toBe(true)
    expect(isAutomationSchedule({ kind: 'daily', time: 540, days: [1, 5] })).toBe(true)
    for (const bad of [null, {}, { kind: 'interval', minutes: 4 }, { kind: 'interval', minutes: 30.5 }, { kind: 'daily', time: -1 }, { kind: 'daily', time: 540, days: [] }, { kind: 'daily', time: 540, days: [1, 8] }, { kind: 'cron', minutes: 30 }]) {
      expect(isAutomationSchedule(bad)).toBe(false)
    }
    for (const preset of AUTOMATION_PRESETS) expect(isAutomationSchedule(preset.schedule)).toBe(true)
  })

  it('says a schedule in words', () => {
    expect(automationScheduleLabel({ kind: 'interval', minutes: 30 })).toBe('Every 30 minutes')
    expect(automationScheduleLabel({ kind: 'interval', minutes: 60 })).toBe('Every hour')
    expect(automationScheduleLabel({ kind: 'interval', minutes: 240 })).toBe('Every 4 hours')
    expect(automationScheduleLabel({ kind: 'interval', minutes: 2880 })).toBe('Every 2 days')
    expect(automationScheduleLabel({ kind: 'daily', time: 540 })).toBe('Every day at 9:00')
    expect(automationScheduleLabel({ kind: 'daily', time: 545, days: [5, 4, 3, 2, 1] })).toBe('Weekdays at 9:05')
    expect(automationScheduleLabel({ kind: 'daily', time: 540, days: [0, 6] })).toBe('Weekends at 9:00')
    expect(automationScheduleLabel({ kind: 'daily', time: 540, days: [1] })).toBe('Every Monday at 9:00')
    expect(automationScheduleLabel({ kind: 'daily', time: 1110, days: [0, 1, 3] })).toBe('Mon, Wed and Sun at 18:30')
    expect(automationScheduleLabel({ kind: 'daily', time: 540, days: [0, 1, 2, 3, 4, 5, 6] })).toBe('Every day at 9:00')
  })

  it('finds the next time of day, today or on the next chosen day', () => {
    // 2026-11-16 is a Monday.
    const daily = { kind: 'daily' as const, time: 9 * 60 }
    expect(nextAutomationRun(daily, at(2026, 11, 16, 8))).toBe(at(2026, 11, 16, 9))
    expect(nextAutomationRun(daily, at(2026, 11, 16, 9))).toBe(at(2026, 11, 17, 9))
    const weekdays = { ...daily, days: [1, 2, 3, 4, 5] }
    expect(nextAutomationRun(weekdays, at(2026, 11, 20, 10))).toBe(at(2026, 11, 23, 9))
    const mondays = { ...daily, days: [1] }
    expect(nextAutomationRun(mondays, at(2026, 11, 16, 9))).toBe(at(2026, 11, 23, 9))
    expect(nextAutomationRun({ kind: 'interval', minutes: 30 }, 1000)).toBe(1000 + 30 * MINUTE)
  })

  it('skips every missed run but keeps the rhythm of an interval', () => {
    const hourly = { kind: 'interval' as const, minutes: 60 }
    expect(followingAutomationRun(hourly, 10 * HOUR, 10 * HOUR)).toBe(11 * HOUR)
    expect(followingAutomationRun(hourly, 10 * HOUR, 10 * HOUR + 5 * MINUTE)).toBe(11 * HOUR)
    // Three days late: the next run is the first one after now, not three days of runs.
    expect(followingAutomationRun(hourly, 10 * HOUR, 10 * HOUR + 3 * DAY + 20 * MINUTE)).toBe(11 * HOUR + 3 * DAY)
    expect(followingAutomationRun({ kind: 'daily', time: 540 }, at(2026, 11, 10, 9), at(2026, 11, 16, 14))).toBe(at(2026, 11, 17, 9))
  })
})

describe('automation runs', () => {
  it('lists the runs that come up, from now on and up to a limit', () => {
    const now = at(2026, 11, 16, 8)
    const every = (patch: object) => ({ enabled: true, nextRunAt: now + 10 * MINUTE, schedule: { kind: 'interval' as const, minutes: 30 }, ...patch })
    expect(upcomingAutomationRuns(every({}), now, now + HOUR, 10)).toEqual([now + 10 * MINUTE, now + 40 * MINUTE])
    expect(upcomingAutomationRuns(every({}), now, now + DAY, 3)).toHaveLength(3)
    // One that is due and not dealt with yet runs now.
    expect(upcomingAutomationRuns(every({ nextRunAt: now - MINUTE }), now, now + 30 * MINUTE, 10)).toEqual([now, now + 30 * MINUTE])
    expect(upcomingAutomationRuns(every({ enabled: false }), now, now + DAY, 10)).toEqual([])
    expect(upcomingAutomationRuns({ enabled: true, nextRunAt: at(2026, 11, 16, 9), schedule: { kind: 'daily', time: 540, days: [1, 3] } }, now, now + 7 * DAY, 10))
      .toEqual([at(2026, 11, 16, 9), at(2026, 11, 18, 9)])
  })

  it('keeps the newest 30, and runs left out in a row as one', () => {
    let history: AutomationRun[] | undefined
    for (let run = 1; run <= 32; run += 1) history = withAutomationRun(history, { at: run, threadId: `ses_${run}` })
    expect(history!.map((run) => run.at)).toEqual(Array.from({ length: 30 }, (_, index) => 32 - index))
    for (let run = 40; run <= 90; run += 1) history = withAutomationRun(history, { at: run, skipped: 1 })
    expect(history).toHaveLength(30)
    expect(history!.slice(0, 2)).toEqual([{ at: 90, skipped: 51 }, { at: 32, threadId: 'ses_32' }])
  })
})

describe('InboxAutomations', () => {
  /** Every store a test opened. */
  const opened: InboxAutomations[] = []
  afterEach(() => {
    for (const automations of opened.splice(0)) automations.dispose()
  })

  const request = (patch: Partial<AutomationSaveRequest> = {}): AutomationSaveRequest => ({
    folderId: 'fld_app', text: 'Check the build', agent: 'build', model, schedule: { kind: 'interval', minutes: 60 }, ...patch,
  })

  /** One MDE: its clock, its timers, and the threads its automations started. `open` starts another over the same database. */
  function setup(start = at(2026, 11, 16, 8)) {
    const world = {
      now: start,
      folders: new Set(['fld_app']),
      busy: new Set<string>(),
      threads: new Set<string>(),
      runs: [] as InboxAutomation[],
      fail: null as string | null,
      sendError: false,
    }
    const db = memoryDatabase()
    const open = () => {
      const timers: Array<{ callback: () => void; ms: number; cleared: boolean }> = []
      const changes: InboxAutomation[][] = []
      const automations = new InboxAutomations(db, {
        now: () => world.now,
        folderExists: (id) => world.folders.has(id),
        busy: (id) => world.busy.has(id),
        threadExists: (id) => world.threads.has(id),
        run: async (automation) => {
          if (world.fail) throw new Error(world.fail)
          world.runs.push(automation)
          const id = `ses_run${world.runs.length}`
          world.threads.add(id)
          return { id, ...(world.sendError ? { sendError: 'Could not send the first message.' } : {}) } as InboxThread
        },
        onChanged: (list) => changes.push(list),
        setTimer: (callback, ms) => {
          const timer = { callback, ms, cleared: false }
          timers.push(timer)
          return timer
        },
        clearTimer: (timer) => { (timer as { cleared: boolean }).cleared = true },
      })
      opened.push(automations)
      const pending = () => timers.filter((timer) => !timer.cleared)
      /** Lets the pending timer fire, and what it started finish. */
      const tick = async () => {
        const timer = pending()[0]
        if (!timer) throw new Error('No timer is waiting.')
        timer.cleared = true
        timer.callback()
        await settle()
      }
      return { automations, timers, pending, changes, tick }
    }
    return { world, open, db }
  }

  async function settle(): Promise<void> {
    for (let turn = 0; turn < 5; turn += 1) await new Promise((resolve) => setImmediate(resolve))
  }

  it('runs on time, once, and waits for the next time', async () => {
    const { world, open } = setup()
    const { automations, pending, tick } = open()
    automations.load()
    automations.start()
    expect(pending().map((timer) => timer.ms)).toEqual([AUTOMATION_START_DELAY_MS])
    const saved = automations.save(request())
    expect(saved.nextRunAt).toBe(world.now + HOUR)
    // The timer never waits longer than a minute, whatever the schedule.
    expect(pending().map((timer) => timer.ms)).toEqual([AUTOMATION_CHECK_MS])
    world.now += 30 * MINUTE
    await tick()
    expect(world.runs).toHaveLength(0)
    world.now += 30 * MINUTE
    await tick()
    expect(world.runs).toHaveLength(1)
    const [after] = automations.list()
    expect(after).toMatchObject({ runs: 1, lastThreadId: 'ses_run1', lastRunAt: world.now, nextRunAt: saved.nextRunAt + HOUR })
    // The same moment again starts nothing more.
    await tick()
    expect(world.runs).toHaveLength(1)
  })

  it('runs once after MDE was closed over many runs, and not again at the next start', async () => {
    const { world, open } = setup()
    const first = open()
    await first.automations.load()
    first.automations.start()
    const saved = first.automations.save(request({ schedule: { kind: 'interval', minutes: 30 } }))
    first.automations.dispose()

    // Closed for ten days: 480 runs were due.
    world.now += 10 * DAY + 7 * MINUTE
    const second = open()
    second.automations.load()
    second.automations.start()
    await second.tick()
    expect(world.runs).toHaveLength(1)
    const [after] = second.automations.list()
    expect(after!.nextRunAt).toBeGreaterThan(world.now)
    expect(after!.nextRunAt - world.now).toBeLessThanOrEqual(30 * MINUTE)
    expect((after!.nextRunAt - saved.nextRunAt) % (30 * MINUTE)).toBe(0)
    await second.tick()
    expect(world.runs).toHaveLength(1)
    second.automations.dispose()

    // Started again a moment later: the made-up run is not made again.
    world.now += MINUTE
    const third = open()
    third.automations.load()
    third.automations.start()
    await third.tick()
    expect(world.runs).toHaveLength(1)
  })

  it('has saved the next run before the thread starts', async () => {
    const { world, open } = setup()
    const { automations, tick } = open()
    automations.load()
    automations.start()
    automations.save(request())
    world.now += 2 * HOUR
    let stored: InboxAutomation[] = []
    const original = world.runs.push.bind(world.runs)
    world.runs.push = (...items) => {
      // What a crash at this very moment would leave behind.
      const next = open().automations
      next.load()
      stored = next.list()
      return original(...items)
    }
    await tick()
    expect(world.runs).toHaveLength(1)
    expect(stored[0]!.nextRunAt).toBeGreaterThan(world.now)
  })

  it('makes up a missed daily run once when the computer wakes', async () => {
    const { world, open } = setup(at(2026, 11, 16, 8))
    const { automations, tick } = open()
    automations.load()
    automations.start()
    automations.save(request({ schedule: { kind: 'daily', time: 9 * 60 } }))
    // Asleep from Monday morning to Thursday afternoon.
    world.now = at(2026, 11, 19, 15)
    automations.check()
    await settle()
    expect(world.runs).toHaveLength(1)
    expect(automations.list()[0]!.nextRunAt).toBe(at(2026, 11, 20, 9))
    await tick()
    expect(world.runs).toHaveLength(1)
  })

  it('runs nothing while paused, and does not make up for it when turned back on', async () => {
    const { world, open } = setup()
    const { automations, tick, pending } = open()
    automations.load()
    automations.start()
    const saved = automations.save(request())
    automations.setEnabled(saved.id, false)
    expect(pending()).toHaveLength(0)
    world.now += 5 * HOUR
    automations.check()
    await settle()
    expect(world.runs).toHaveLength(0)
    const back = automations.setEnabled(saved.id, true)
    expect(back!.nextRunAt).toBe(world.now + HOUR)
    await tick()
    expect(world.runs).toHaveLength(0)
  })

  it('leaves a run out while the thread of the one before it is still working', async () => {
    const { world, open } = setup()
    const { automations, tick } = open()
    automations.load()
    automations.start()
    automations.save(request())
    world.now += HOUR
    await tick()
    world.busy.add('ses_run1')
    world.now += HOUR
    await tick()
    expect(world.runs).toHaveLength(1)
    expect(automations.list()[0]).toMatchObject({ skippedAt: world.now, runs: 1 })
    world.busy.clear()
    world.now += HOUR
    await tick()
    expect(world.runs).toHaveLength(2)
    expect(automations.list()[0]!.skippedAt).toBeUndefined()
  })

  it('keeps the reason when a run fails, tries again at the next time, and pauses when its project is gone', async () => {
    const { world, open } = setup()
    const { automations, tick } = open()
    automations.load()
    automations.start()
    const saved = automations.save(request())
    world.fail = 'OpenCode is not running.'
    world.now += HOUR
    await tick()
    expect(automations.list()[0]).toMatchObject({ lastError: 'OpenCode is not running.', runs: 0, enabled: true })
    await tick()
    expect(automations.list()[0]!.nextRunAt).toBe(saved.nextRunAt + HOUR)
    world.fail = null
    world.sendError = true
    world.now += HOUR
    await tick()
    expect(automations.list()[0]).toMatchObject({ lastError: 'Could not send the first message.', runs: 1, lastThreadId: 'ses_run1' })
    world.sendError = false
    world.folders.clear()
    world.now += HOUR
    await tick()
    expect(automations.list()[0]).toMatchObject({ enabled: false, runs: 1 })
    expect(automations.list()[0]!.lastError).toContain('project')
    expect(() => automations.setEnabled(saved.id, true)).toThrow(/project/)
  })

  it('remembers its runs: the threads, what failed and what was left out, also after a restart', async () => {
    const { world, open, db } = setup()
    const { automations, tick } = open()
    automations.load()
    automations.start()
    const saved = automations.save(request({ name: '  Watch CI ' }))
    expect(saved.name).toBe('Watch CI')
    expect(saved.history).toBeUndefined()
    const times: number[] = []
    const next = async () => { world.now += HOUR; times.unshift(world.now); await tick() }
    await next()
    world.busy.add('ses_run1')
    await next()
    await next()
    world.busy.clear()
    world.fail = 'OpenCode is not running.'
    await next()
    world.fail = null
    world.sendError = true
    await next()
    const history = [
      { at: times[0], threadId: 'ses_run2', error: 'Could not send the first message.' },
      { at: times[1], error: 'OpenCode is not running.' },
      { at: times[2], skipped: 2 },
      { at: times[4], threadId: 'ses_run1' },
    ]
    expect(automations.list()[0]!.history).toEqual(history)
    // A change keeps the runs; without a name it goes by its message again.
    const edited = automations.save({ ...request({ text: 'Another' }), id: saved.id })
    expect(edited.name).toBeUndefined()
    expect(edited.history).toEqual(history)
    // The thread that left the Inbox is no longer named, but its run stays.
    world.threads.delete('ses_run1')
    expect(automations.list()[0]!.history![3]).toEqual({ at: times[4] })

    const broken = { ...edited, history: [null, 'text', { at: 'x' }, { at: -1 }, { at: 5, threadId: 7, error: '' }, { at: 4, skipped: 0 }, ...history] }
    db.run('UPDATE automation SET data = ? WHERE id = ?', JSON.stringify(broken), saved.id)
    const again = open().automations
    again.load()
    expect(again.list()[0]!.history).toEqual([{ at: 5 }, { at: 4 }, ...history.slice(0, 3), { at: times[4] }])
    again.remove(saved.id)
    again.flush()
    expect(db.all('SELECT id FROM automation')).toEqual([])
  })

  it('pulls a run back when the clock was set back', async () => {
    const { world, open } = setup()
    const { automations } = open()
    automations.load()
    automations.start()
    automations.save(request())
    world.now -= 30 * DAY
    automations.check()
    expect(automations.list()[0]!.nextRunAt).toBe(world.now + HOUR)
  })

  it('runs now without touching the schedule, even when paused', async () => {
    const { world, open } = setup()
    const { automations } = open()
    automations.load()
    automations.start()
    const saved = automations.save(request())
    automations.setEnabled(saved.id, false)
    const after = await automations.runNow(saved.id)
    expect(world.runs).toHaveLength(1)
    expect(after).toMatchObject({ enabled: false, nextRunAt: saved.nextRunAt, runs: 1 })
    expect(await automations.runNow('aut_missing')).toBeNull()
  })

  it('goes on in the thread of the first run when asked to, until it is changed to run somewhere else', async () => {
    const { world, open } = setup()
    const { automations } = open()
    const saved = automations.save(request({ sameThread: true }))
    await automations.runNow(saved.id)
    expect(world.runs[0]).not.toHaveProperty('continues')
    await automations.runNow(saved.id)
    expect(world.runs[1]).toMatchObject({ sameThread: true, continues: 'ses_run1' })
    const again = open().automations
    again.load()
    const [kept] = again.list()
    expect(kept).toMatchObject({ continues: 'ses_run2' })
    world.busy.add('ses_run2')
    await expect(again.runNow(saved.id)).rejects.toThrow('still at work')
    expect(again.save(request({ id: saved.id, sameThread: true, text: 'Other words' }))).toMatchObject({ continues: 'ses_run2' })
    expect(again.save(request({ id: saved.id, sameThread: true, permissionMode: 'full' }))).not.toHaveProperty('continues')
    expect(again.save(request({ id: saved.id }))).not.toHaveProperty('sameThread')
  })

  it('counts a changed schedule from now, keeps the rest, and forgets a thread that left the Inbox', async () => {
    const { world, open } = setup(at(2026, 11, 16, 8))
    const { automations, tick, changes } = open()
    automations.load()
    automations.start()
    const saved = automations.save(request({ permissionMode: 'default', worktree: { base: 'main' } }))
    expect(saved).toMatchObject({ worktree: { base: 'main' } })
    expect(saved.permissionMode).toBeUndefined()
    world.now += HOUR
    await tick()
    const edited = automations.save({ ...request({ text: 'Check the build and the tests' }), id: saved.id })
    expect(edited).toMatchObject({ text: 'Check the build and the tests', runs: 1, nextRunAt: saved.nextRunAt + HOUR })
    expect(edited.worktree).toBeUndefined()
    const moved = automations.save({ ...request({ schedule: { kind: 'daily', time: 18 * 60 } }), id: saved.id })
    expect(moved.nextRunAt).toBe(at(2026, 11, 16, 18))
    expect(changes[changes.length - 1]![0]!.lastThreadId).toBe('ses_run1')
    world.threads.clear()
    expect(automations.list()[0]!.lastThreadId).toBeUndefined()
    automations.remove(saved.id)
    expect(automations.list()).toEqual([])
    expect(() => automations.save({ ...request(), id: saved.id })).toThrow(/no longer exists/)
    expect(() => automations.save(request({ folderId: 'fld_gone' }))).toThrow(/project/)
  })

  it('reads back what it wrote, in its order, and leaves out what is malformed without deleting it', () => {
    const { open, db } = setup()
    const { automations } = open()
    automations.load()
    const saved = automations.save(request({ schedule: { kind: 'daily', time: 540, days: [5, 1] } }))
    const second = automations.save(request({ text: 'Another' }))
    automations.setEnabled(saved.id, false)
    const add = (id: string, value: unknown): unknown => db.run('INSERT INTO automation VALUES (?, 9, ?)', id, JSON.stringify(value))
    add('aut_two', { ...saved, id: 'aut_two', schedule: { kind: 'interval', minutes: 0 } })
    add('bad', { ...saved, id: 'bad' })
    add('aut_text', 'text')
    const again = open().automations
    again.load()
    expect(again.list()).toEqual([{ ...saved, enabled: false, schedule: { kind: 'daily', time: 540, days: [1, 5] } }, second])
    // Only the one that is deleted goes; another version of MDE may understand the others.
    again.remove(second.id)
    again.flush()
    expect(db.all('SELECT id FROM automation ORDER BY id').map((row: any) => row.id)).toEqual([saved.id, 'aut_text', 'aut_two', 'bad'].sort())
  })

  it('goes on in memory while saving fails, and writes all of it once it works again', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const { open, db } = setup()
    const { automations } = open()
    automations.load()
    const allow = refuseWrites(db)
    const first = automations.save(request())
    expect(automations.list()).toEqual([first])
    allow()
    const second = automations.save(request({ text: 'Another' }))
    expect(warn).toHaveBeenCalledOnce()
    warn.mockRestore()
    const again = open().automations
    again.load()
    expect(again.list()).toEqual([first, second])
  })
})

// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LiveView } from '../src/renderer/components/live/LiveView'
import { LiveCast } from '../src/renderer/live/cast'
import type { LiveActor, LiveEvent, LivePerformance, LiveScene, LiveStage } from '../src/renderer/live/scene'
import { liveScene, LIVE_SCENES } from '../src/renderer/live/scenes'
import { useLiveView } from '../src/renderer/store/live-view'
import { useWorkspace } from '../src/renderer/store/workspace'
import type { LiveActivity } from '../src/shared/live'
import type { InboxThread } from '../src/shared/types'

vi.mock('../src/renderer/terminal/terminal-settings', async (original) => ({
  ...(await original<typeof import('../src/renderer/terminal/terminal-settings')>()),
  getTerminalSettings: () => ({ theme: 'slate' }),
}))

const thread = (id: string, status: InboxThread['status'], extra: Partial<InboxThread> = {}): InboxThread => ({
  id, title: `Thread ${id}`, status, directory: '/home/me/app', target: { kind: 'wsl', distro: 'Ubuntu' }, branch: null,
  createdAt: 1, lastActivityAt: 1, readAt: 1, archived: false, folderId: 'fld_1', ...extra,
})
const started = (threadId: string, callId = 'c1'): LiveActivity => ({ type: 'started', threadId, callId, kind: 'run', label: 'npm test', agentId: null })

describe('the cast', () => {
  it('has the threads that work or wait, and keeps those that finish while it is watched', () => {
    const cast = new LiveCast()
    cast.threads([thread('a', 'working'), thread('b', 'completed'), thread('c', 'attention'), thread('d', 'working', { archived: true })])
    expect(cast.onStage(8).actors.map(({ id, state }) => [id, state])).toEqual([['a', 'working'], ['c', 'waiting']])
    cast.activity(started('a'))
    expect(cast.threads([thread('a', 'completed'), thread('c', 'working')])).toEqual([
      // What it still ran is over with it.
      { type: 'call-ended', actorId: 'a', call: expect.objectContaining({ id: 'c1' }), ok: true },
      { type: 'state', actorId: 'a', from: 'working', to: 'done' },
      { type: 'state', actorId: 'c', from: 'waiting', to: 'working' },
    ])
    expect(cast.onStage(8).actors[0]).toMatchObject({ id: 'a', state: 'done', calls: [] })
    // Its subagents go with it as well.
    const other = new LiveCast()
    other.threads([thread('a', 'working')])
    expect(other.activity({ type: 'agent-started', threadId: 'a', agentId: 'ses_x', name: 'Look', by: null })).toEqual([{ type: 'agent', actorId: 'a', agent: { id: 'ses_x', name: 'Look', by: null } }])
    expect(other.onStage(8).actors[0]!.agents).toHaveLength(1)
    expect(other.threads([thread('a', 'completed')])).toMatchObject([{ type: 'agent-ended', ok: true }, { type: 'state', to: 'done' }])
    expect(other.onStage(8).actors[0]!.agents).toEqual([])
    // A call told late is not begun again, and a removed thread is gone.
    expect(cast.activity(started('a', 'c2'))).toEqual([])
    cast.threads([thread('c', 'working')])
    expect(cast.onStage(8).actors.map(({ id }) => id)).toEqual(['c'])
  })

  it('gives the room there is to those that need the person first, then to the busy ones', () => {
    const cast = new LiveCast()
    const all = ['a', 'b', 'c', 'd'].map((id) => thread(id, 'working'))
    cast.threads(all)
    cast.threads([{ ...all[0]!, status: 'completed' }, all[1]!, all[2]!, { ...all[3]!, status: 'attention' }])
    expect(cast.onStage(2)).toMatchObject({ actors: [{ id: 'b' }, { id: 'd' }], unseen: 1 })
    expect(cast.onStage(3)).toMatchObject({ actors: [{ id: 'b' }, { id: 'c' }, { id: 'd' }], unseen: 0 })
  })
})

describe('the live view', () => {
  let root: Root
  let tell: (activity: LiveActivity) => void
  const watch = vi.fn(async () => undefined)
  const chrome = vi.fn(async () => undefined)
  const q = (id: string): HTMLElement | null => document.body.querySelector(`[data-testid="${id}"]`)

  /** A scene as someone would add one: everything it needs is in `scene.ts`. */
  function scene(id: string, broken = 0) {
    const told: { cast: readonly LiveActor[]; events: LiveEvent[]; disposed: number; made: number; stage?: LiveStage } = { cast: [], events: [], disposed: 0, made: 0 }
    const create = (stage: LiveStage): LivePerformance => {
      told.made += 1
      told.stage = stage
      if (told.made <= broken) throw new Error('No graphics.')
      return {
        resize: () => undefined,
        cast: (actors) => { told.cast = actors },
        event: (event) => { told.events.push(event) },
        frame: () => ({
          names: new Map(told.cast.map((item, index) => [item.id, { x: 100 * index, y: 50 }])),
          captions: told.cast.flatMap((item) => item.calls.map((call) => ({ id: call.id, text: call.label, x: 5, y: 6, opacity: 1, tone: 'plain' as const }))),
        }),
        dispose: () => { told.disposed += 1 },
      }
    }
    const definition: LiveScene = { id, label: id.toUpperCase(), description: id, tone: 'light', ground: '#ffffff', capacity: 3, load: async () => create }
    return { told, definition }
  }

  const render = async (scenes: LiveScene[]): Promise<void> => {
    await act(async () => root.render(createElement(LiveView, { scenes })))
    await act(async () => useLiveView.getState().show())
    await frames()
  }
  const frames = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 60)) })
  const press = (key: string) => act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key, code: key, cancelable: true, bubbles: true })) })

  beforeEach(() => {
    localStorage.clear()
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => 800 })
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => 600 })
    vi.stubGlobal('api', {
      live: { watch, onActivity: (listener: typeof tell) => { tell = listener; return () => undefined } },
      windowChrome: { set: chrome },
    })
    watch.mockClear()
    chrome.mockClear()
    useLiveView.setState({ open: false, sceneId: null })
    useWorkspace.setState({ inboxThreads: [thread('a', 'working'), thread('b', 'attention', { attentionReason: 'permission' })], selectedInboxThreadId: null })
    const container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
  })
  afterEach(async () => {
    await act(async () => root.unmount())
    document.body.innerHTML = ''
    Reflect.deleteProperty(HTMLElement.prototype, 'clientWidth')
    Reflect.deleteProperty(HTMLElement.prototype, 'clientHeight')
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('plays a scene it knows nothing about: cast, events, names and captions', async () => {
    const { told, definition } = scene('matrix')
    await render([definition])
    expect(told.cast.map(({ id }) => id)).toEqual(['a', 'b'])
    expect(watch).toHaveBeenLastCalledWith(true)
    expect(chrome).toHaveBeenLastCalledWith({ color: '#ffffff', symbolColor: '#465064' })
    await act(async () => tell(started('a')))
    await frames()
    expect(told.events).toMatchObject([{ type: 'call', actorId: 'a', call: { label: 'npm test' } }])
    expect(q('live-caption')?.textContent).toBe('npm test')
    expect(q('live-thread-b')?.textContent).toBe('Thread bNeeds permission')
    expect(q('live-thread-b')?.parentElement?.style.transform).toBe('translate(100.0px, 50.0px) translate(-50%, 0)')
    await act(async () => tell({ type: 'agent-started', threadId: 'a', agentId: 'ses_x', name: 'Look', by: null }))
    expect(q('live-thread-a')?.textContent).toContain('1 subagent')
    await act(async () => tell({ type: 'ended', threadId: 'a', callId: 'c1', ok: true }))
    await frames()
    expect(q('live-caption')).toBeNull()
    // One scene needs no choice.
    expect(q('live-scenes')).toBeNull()
  })

  it('opens a thread, and is closed and told no more', async () => {
    const { told, definition } = scene('matrix')
    await render([definition])
    await act(async () => q('live-thread-a')!.click())
    expect(q('live-view')).toBeNull()
    expect(useWorkspace.getState().selectedInboxThreadId).toBe('a')
    expect(watch).toHaveBeenLastCalledWith(false)
    expect(told.disposed).toBe(1)
    expect(chrome).toHaveBeenLastCalledWith({ color: '#10141b', symbolColor: '#a7b3c6' })
  })

  it('opens and closes with its key, which a terminal keeps', async () => {
    const { definition } = scene('matrix')
    await act(async () => root.render(createElement(LiveView, { scenes: [definition] })))
    const terminal = document.createElement('div')
    terminal.className = 'xterm'
    terminal.innerHTML = '<textarea></textarea>'
    document.body.append(terminal)
    terminal.querySelector('textarea')!.focus()
    await press('F8')
    expect(q('live-view')).toBeNull()
    terminal.querySelector('textarea')!.blur()
    await press('F8')
    expect(q('live-view')).not.toBeNull()
    await press('F8')
    expect(q('live-view')).toBeNull()
  })

  it('changes to another scene and keeps the choice', async () => {
    const [first, second] = [scene('storm'), scene('office')]
    await render([first.definition, second.definition])
    expect(q('live-scenes')).not.toBeNull()
    await act(async () => useLiveView.getState().chooseScene('office'))
    await frames()
    expect(q('live-view')?.dataset.scene).toBe('office')
    expect(first.told.disposed).toBe(1)
    expect(second.told.cast).toHaveLength(2)
    expect(localStorage.getItem('mde.live-view-scene')).toBe('office')
  })

  it('starts a scene again that lost its graphics, and keeps the threads when none can be shown', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const { told, definition } = scene('matrix')
    await render([definition])
    for (let lost = 0; lost < 2; lost += 1) {
      await act(async () => told.stage!.fail(new Error('Lost.')))
      await frames()
    }
    expect(told.made).toBe(3)
    expect(told.cast).toHaveLength(2)
    await act(async () => told.stage!.fail(new Error('Lost.')))
    await frames()
    expect(q('live-view')?.textContent).toContain('This scene needs the graphics card')
    expect(q('live-thread-a')?.closest('.invisible')).toBeNull()
  })
})

it('has scenes with an ID of their own, and falls back to the first', () => {
  expect(new Set(LIVE_SCENES.map((item) => item.id)).size).toBe(LIVE_SCENES.length)
  expect(liveScene('gone')).toBe(LIVE_SCENES[0])
  for (const { ground } of LIVE_SCENES) expect(ground).toMatch(/^#[0-9a-f]{6}$/)
})

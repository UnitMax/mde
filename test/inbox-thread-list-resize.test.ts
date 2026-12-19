// @vitest-environment happy-dom
import { act, createElement, Fragment } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useThreadListResize } from '../src/renderer/components/inbox/ThreadListResize'
import {
  clampInboxThreadListWidth,
  getInboxThreadListWidth,
  INBOX_CONVERSATION_MIN_WIDTH,
  INBOX_THREAD_LIST_DEFAULT_WIDTH,
  INBOX_THREAD_LIST_MAX_WIDTH,
  INBOX_THREAD_LIST_MIN_WIDTH,
  INBOX_THREAD_LIST_WIDTH_STORAGE_KEY,
} from '../src/renderer/lib/inbox-settings'
import { useInboxView } from '../src/renderer/store/inbox-view'

describe('the thread list width setting', () => {
  beforeEach(() => localStorage.clear())

  it('is the default until it is set, and stays within the minimum and maximum', () => {
    expect(getInboxThreadListWidth()).toBe(INBOX_THREAD_LIST_DEFAULT_WIDTH)
    expect(clampInboxThreadListWidth(10)).toBe(INBOX_THREAD_LIST_MIN_WIDTH)
    expect(clampInboxThreadListWidth(99_999)).toBe(INBOX_THREAD_LIST_MAX_WIDTH)
    expect(clampInboxThreadListWidth(300.6)).toBe(301)
    expect(clampInboxThreadListWidth(Number.NaN)).toBe(INBOX_THREAD_LIST_DEFAULT_WIDTH)
  })

  it('reads back what was stored, and repairs what was hand-edited', () => {
    localStorage.setItem(INBOX_THREAD_LIST_WIDTH_STORAGE_KEY, '340')
    expect(getInboxThreadListWidth()).toBe(340)
    localStorage.setItem(INBOX_THREAD_LIST_WIDTH_STORAGE_KEY, 'wide')
    expect(getInboxThreadListWidth()).toBe(INBOX_THREAD_LIST_DEFAULT_WIDTH)
    localStorage.setItem(INBOX_THREAD_LIST_WIDTH_STORAGE_KEY, '50')
    expect(getInboxThreadListWidth()).toBe(INBOX_THREAD_LIST_MIN_WIDTH)
  })
})

function List({ active, resizable }: { active: boolean; resizable: boolean }): JSX.Element {
  const resize = useThreadListResize(active, resizable)
  return createElement('aside', { ref: resize.ref, style: resize.style, 'data-testid': 'list' }, 'threads', resize.handle)
}

describe('the resizable thread list', () => {
  // A window 1000px wide, with the list at its default width and the conversation taking the rest.
  const WINDOW = 1000
  const room = WINDOW - INBOX_CONVERSATION_MIN_WIDTH
  let root: Root
  let container: HTMLDivElement
  const handle = (): HTMLElement | null => container.querySelector<HTMLElement>('[data-testid="inbox-thread-list-resize"]')
  const list = (): HTMLElement => container.querySelector<HTMLElement>('[data-testid="list"]')!
  const pointer = (type: string, x: number): Promise<void> =>
    act(async () => {
      const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, button: 0 })
      Object.assign(event, { pointerId: 1 })
      handle()!.dispatchEvent(event)
    })
  const key = (name: string, init: KeyboardEventInit = {}): Promise<void> =>
    act(async () => { handle()!.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ...init })) })
  const render = (active: boolean, resizable: boolean): Promise<void> =>
    act(async () => root.render(createElement(Fragment, null,
      createElement(List, { active, resizable }),
      createElement('main', null, 'conversation'))))

  beforeEach(async () => {
    localStorage.clear()
    useInboxView.setState({ threadListWidth: INBOX_THREAD_LIST_DEFAULT_WIDTH })
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const width = this.tagName === 'MAIN' ? WINDOW - INBOX_THREAD_LIST_DEFAULT_WIDTH : INBOX_THREAD_LIST_DEFAULT_WIDTH
      const left = this.tagName === 'MAIN' ? INBOX_THREAD_LIST_DEFAULT_WIDTH : 0
      return { left, right: left + width, top: 0, bottom: 800, width, height: 800, x: left, y: 0, toJSON: () => ({}) } as DOMRect
    })
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    await render(true, true)
  })
  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
    vi.restoreAllMocks()
  })

  it('has its width and a separator on its edge', () => {
    expect(list().style.width).toBe(`${INBOX_THREAD_LIST_DEFAULT_WIDTH}px`)
    expect(handle()?.getAttribute('role')).toBe('separator')
    expect(handle()?.getAttribute('aria-valuemax')).toBe(String(room))
  })

  it('follows a drag to the right, widening, and keeps the width only when the drag ends', async () => {
    await pointer('pointerdown', 260)
    await pointer('pointermove', 340)
    expect(useInboxView.getState().threadListWidth).toBe(340)
    expect(localStorage.getItem(INBOX_THREAD_LIST_WIDTH_STORAGE_KEY)).toBeNull()
    await pointer('pointerup', 340)
    expect(localStorage.getItem(INBOX_THREAD_LIST_WIDTH_STORAGE_KEY)).toBe('340')
    expect(list().style.width).toBe('340px')
  })

  it('stops where the conversation would get narrower than its minimum, and never under its own', async () => {
    await pointer('pointerdown', 260)
    await pointer('pointermove', 2000)
    await pointer('pointerup', 2000)
    expect(useInboxView.getState().threadListWidth).toBe(room)
    // Only the drag is limited by the measured room; the layout is CSS alone (see the sidebar frame's test).
    expect(list().style.maxWidth).toBe('40vw')
    expect(list().style.minWidth).toBe(`${INBOX_THREAD_LIST_MIN_WIDTH}px`)
    await pointer('pointerdown', 260)
    await pointer('pointermove', 0)
    await pointer('pointerup', 0)
    expect(useInboxView.getState().threadListWidth).toBe(INBOX_THREAD_LIST_MIN_WIDTH)
  })

  it('widens with the right arrow, narrows with the left, and resets on a double-click', async () => {
    await key('ArrowRight')
    expect(list().style.width).toBe('276px')
    await key('ArrowLeft', { shiftKey: true })
    expect(list().style.width).toBe(`${INBOX_THREAD_LIST_MIN_WIDTH}px`)
    await key('End')
    expect(list().style.width).toBe(`${room}px`)
    await act(async () => { handle()!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })) })
    expect(list().style.width).toBe(`${INBOX_THREAD_LIST_DEFAULT_WIDTH}px`)
    expect(localStorage.getItem(INBOX_THREAD_LIST_WIDTH_STORAGE_KEY)).toBe(String(INBOX_THREAD_LIST_DEFAULT_WIDTH))
  })

  it('keeps its width but has no handle while hidden, and leaves the other views alone', async () => {
    await act(async () => useInboxView.getState().setThreadListWidth(320))
    await render(true, false)
    expect(handle()).toBeNull()
    expect(list().style.width).toBe('320px')
    await render(false, true)
    expect(handle()).toBeNull()
    expect(list().style.width).toBe('')
  })
})
